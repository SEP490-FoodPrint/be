import type { Prisma } from "../../generated/prisma/client";
import type { DishMealType } from "../../generated/prisma/enums";
import { getPrisma } from "../../utils/database";
import { HttpError } from "../../utils/http-error";
import { listWindow, type ListQuery } from "../../utils/list-query";
type Tx = Prisma.TransactionClient;

const schoolMeals = {
  select: { schoolMeal: { select: { code: true, name: true } } },
  orderBy: [
    { schoolMeal: { sortOrder: "asc" } },
    { schoolMeal: { code: "asc" } },
  ],
} as const satisfies Prisma.DishSchoolMealFindManyArgs;

const dishListSelect = {
  id: true,
  schoolId: true,
  name: true,
  category: true,
  mealType: true,
  description: true,
  status: true,
  createdAt: true,
  updatedAt: true,
  schoolMeals,
} as const satisfies Prisma.DishSelect;

type ListRow = Prisma.DishGetPayload<{ select: typeof dishListSelect }>;
type ListArguments = Pick<
  Prisma.DishFindManyArgs,
  "skip" | "take" | "orderBy" | "where"
> & {
  select: typeof dishListSelect;
};
export type DishListReader = (args: ListArguments) => Promise<ListRow[]>;

const readFromDatabase: DishListReader = async (args) =>
  (await getPrisma()).dish.findMany(args);

export function createDishListRepository(
  read: DishListReader = readFromDatabase,
) {
  return {
    list(query: ListQuery, where: Prisma.DishWhereInput) {
      return read({
        ...listWindow(query),
        where,
        select: dishListSelect,
        orderBy: [{ id: "asc" }],
      });
    },
  };
}

const recipeInclude = {
  schoolMeals,
  gradeRecipes: {
    orderBy: { gradeId: "asc" },
    select: {
      gradeId: true,
      portionQuantity: true,
      grade: { select: { id: true, name: true } },
    },
  },
  schoolCategory: true,
  dishIngredientEntries: {
    include: {
      IngredientEntry: {
        include: {
          Ingredient: {
            include: {
              Supplier: { select: { name: true } },
              ingredientCategory: { select: { id: true, categoryName: true } },
            },
          },
        },
      },
    },
  },
} as const;
export const DUPLICATE_DISH_NAME = "Tên món đã có. Đặt tên khác.";

/** Hai lần lưu cùng lúc vẫn vướng ràng buộc tên món duy nhất: báo trùng tên thay vì lỗi hệ thống. */
export function dishWriteError(error: unknown): never {
  if (
    error &&
    typeof error === "object" &&
    "code" in error &&
    error.code === "P2002"
  )
    throw new HttpError(409, DUPLICATE_DISH_NAME);
  throw error;
}

export const dishRecipeRepository = {
  schoolMealsByCode(tx: Tx, schoolId: string, codes: string[]) {
    return tx.schoolMeal.findMany({
      where: { schoolId, code: { in: codes } },
      select: { id: true, code: true },
    });
  },
  async replaceSchoolMeals(
    tx: Tx,
    schoolId: string,
    dishId: string,
    schoolMealIds: string[],
    isUpdate: boolean,
  ) {
    if (isUpdate)
      await tx.dishSchoolMeal.deleteMany({ where: { dishId, schoolId } });
    if (schoolMealIds.length) {
      await tx.dishSchoolMeal.createMany({
        data: schoolMealIds.map((schoolMealId) => ({
          dishId,
          schoolId,
          schoolMealId,
        })),
      });
    }
  },
  dishByName(tx: Tx, schoolId: string, name: string) {
    return tx.dish.findFirst({
      where: { schoolId, name: { equals: name, mode: "insensitive" } },
      select: { id: true, status: true },
    });
  },
  grades(tx: Tx, schoolId: string, ids: string[]) {
    return tx.schoolGrade.findMany({
      where: { schoolId, id: { in: ids } },
      select: { id: true, name: true },
    });
  },
  async saveGradeRecipes(
    tx: Tx,
    schoolId: string,
    dishId: string,
    profiles: { gradeId: string; portionQuantity: string }[],
  ) {
    // Khối chỉ lưu khẩu phần; định lượng từng nguyên liệu tính từ công thức mốc chuẩn.
    for (const profile of profiles)
      await tx.dishGradeRecipe.upsert({
        where: { dishId_gradeId: { dishId, gradeId: profile.gradeId } },
        create: {
          dishId,
          gradeId: profile.gradeId,
          schoolId,
          portionQuantity: profile.portionQuantity,
        },
        update: { portionQuantity: profile.portionQuantity },
      });
  },

  categories(tx: Tx, schoolId: string) {
    return tx.schoolDishCategory.findMany({
      where: { schoolId },
      orderBy: [{ name: "asc" }, { id: "asc" }],
    });
  },
  category(tx: Tx, schoolId: string, id: string) {
    return tx.schoolDishCategory.findFirst({
      where: { id, schoolId },
      include: { _count: { select: { dishes: true } } },
    });
  },
  categoryByName(tx: Tx, schoolId: string, name: string) {
    return tx.schoolDishCategory.findFirst({
      where: { schoolId, name: { equals: name, mode: "insensitive" } },
    });
  },
  createCategory(tx: Tx, schoolId: string, name: string) {
    return tx.schoolDishCategory.create({ data: { schoolId, name } });
  },
  updateCategory(tx: Tx, id: string, name: string) {
    return tx.schoolDishCategory.update({ where: { id }, data: { name } });
  },
  deleteCategory(tx: Tx, id: string) {
    return tx.schoolDishCategory.delete({ where: { id } });
  },
  removable(tx: Tx, schoolId: string, id: string) {
    return tx.dish.findFirst({
      where: { id, schoolId },
      select: {
        id: true,
        _count: {
          select: {
            menuDayDishes: true,
            cookingBatches: true,
            cookingBatchDishes: true,
          },
        },
      },
    });
  },
  /**
   * Ngày ăn cuối cùng còn khóa của từng món: món nằm trong ngày thực đơn đã gửi duyệt
   * hoặc đã duyệt có ngày ăn từ `today` trở đi. Món không có trong map là sửa được.
   */
  async editLocks(tx: Tx, schoolId: string, dishIds: string[], today: Date) {
    const locks = new Map<string, Date>();
    if (!dishIds.length) return locks;
    const rows = await tx.menuDayDish.findMany({
      where: {
        dishId: { in: dishIds },
        MenuDay: {
          approvalStatus: { in: ["PENDING_APPROVAL", "APPROVED"] },
          menuDate: { gte: today },
          WeeklyMenu: { schoolId },
        },
      },
      select: { dishId: true, MenuDay: { select: { menuDate: true } } },
    });
    for (const row of rows) {
      const current = locks.get(row.dishId);
      if (!current || row.MenuDay.menuDate > current)
        locks.set(row.dishId, row.MenuDay.menuDate);
    }
    return locks;
  },
  remove(tx: Tx, id: string) {
    return tx.dish.delete({ where: { id }, select: { id: true } });
  },
  catalog(tx: Tx, schoolId: string, skip: number, take: number) {
    return tx.dish.findMany({
      where: { schoolId, status: "ACTIVE" },
      include: recipeInclude,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip,
      take,
    });
  },
  recipes(tx: Tx, schoolId: string, ids: string[]) {
    return tx.dish.findMany({
      where: { schoolId, status: "ACTIVE", id: { in: ids } },
      include: recipeInclude,
    });
  },
  entries(tx: Tx, schoolId: string, ids?: string[]) {
    return tx.ingredientEntry.findMany({
      where: {
        schoolId,
        ...(ids ? { id: { in: ids } } : {}),
        status: "ACTIVE",
        Ingredient: { status: "ACTIVE" },
      },
      include: {
        Ingredient: {
          include: {
            ingredientCategory: { select: { id: true, categoryName: true } },
            Supplier: {
              include: {
                schoolSupplierRelationships: {
                  where: { schoolId, status: "ACTIVE" },
                },
              },
            },
          },
        },
      },
      orderBy: { id: "asc" },
    });
  },
  async save(
    tx: Tx,
    schoolId: string,
    id: string | undefined,
    name: string,
    description: string | null,
    standard: { quantity: string; unit: string },
    categoryId: string | null | undefined,
    lines: {
      ingredientEntryId: string;
      ingredientRole: string;
      requiredQuantity: string;
      unit: string;
    }[],
    mealType?: DishMealType | null,
  ) {
    if (id) {
      const found = await tx.dish.findFirst({
        where: { id, schoolId, status: "ACTIVE" },
        select: { id: true },
      });
      if (!found) return null;
      await tx.dishIngredientEntry.deleteMany({ where: { dishId: id } });
    }
    const data = {
      name,
      description,
      standardQuantity: standard.quantity,
      standardUnit: standard.unit,
      ...(mealType !== undefined ? { mealType } : {}),
      ...(categoryId !== undefined ? { categoryId, category: null } : {}),
      dishIngredientEntries: { create: lines },
    };
    try {
      return await (id
        ? tx.dish.update({ where: { id }, data, include: recipeInclude })
        : tx.dish.create({
            data: { schoolId, ...data },
            include: recipeInclude,
          }));
    } catch (error) {
      dishWriteError(error);
    }
  },
};
