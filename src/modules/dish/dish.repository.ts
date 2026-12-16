import type { EntityStatus, Prisma } from "../../generated/prisma/client";
import { getPrisma } from "../../utils/database";
import { HttpError } from "../../utils/http-error";
import { listWindow, type ListQuery } from "../../utils/list-query";
import { canEditMenuDay } from "../menu/menu-dish-replacement";
import type { DishEditMode } from "./dish.response.dto";
type Tx = Prisma.TransactionClient;

const schoolMeals = {
  select: {
    schoolMealId: true,
    schoolMeal: { select: { code: true, name: true } },
  },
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
export const CONCURRENT_DISH_VERSION =
  "Món vừa được người khác sửa. Tải lại để sửa bản mới nhất.";

export interface DishEditState {
  mode: DishEditMode;
  lockedUntil: Date | null;
}

export interface DishUsageSummary {
  lockedUntil: Date | null;
  usedOutsideMenu: boolean;
  weeklyMenuCount: number;
  allMenuDaysEditable: boolean;
}

/**
 * Quyết định chế độ sửa món theo thứ tự ưu tiên:
 * 1. Nằm trong ngày PENDING_APPROVAL/APPROVED có menuDate >= today -> LOCKED
 * 2. Đã dùng ngoài thực đơn (mẻ nấu / kế hoạch đợt) -> NEW_VERSION
 * 3. Chưa có trong thực đơn nào -> IN_PLACE
 * 4. Nằm trong đúng 1 WeeklyMenu và mọi MenuDay chứa món đều sửa được -> IN_PLACE
 * 5. Còn lại -> NEW_VERSION
 */
export function decideDishEditMode(usage: DishUsageSummary): DishEditState {
  if (usage.lockedUntil) {
    return { mode: "LOCKED", lockedUntil: usage.lockedUntil };
  }
  if (usage.usedOutsideMenu) {
    return { mode: "NEW_VERSION", lockedUntil: null };
  }
  if (usage.weeklyMenuCount === 0) {
    return { mode: "IN_PLACE", lockedUntil: null };
  }
  if (usage.weeklyMenuCount === 1 && usage.allMenuDaysEditable) {
    return { mode: "IN_PLACE", lockedUntil: null };
  }
  return { mode: "NEW_VERSION", lockedUntil: null };
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object"
    ? (value as Record<string, unknown>)
    : undefined;
}

function isPreviousDishConstraint(value: unknown): boolean {
  if (Array.isArray(value)) {
    return (
      value.includes("previous_dish_id") || value.includes("previousDishId")
    );
  }
  return (
    typeof value === "string" &&
    (value === "uq_dishes_previous_dish_id" ||
      value.includes("uq_dishes_previous_dish_id"))
  );
}

/** Hai lần lưu cùng lúc vướng ràng buộc tên món hoặc chuỗi phiên bản. */
export function dishWriteError(error: unknown): never {
  const outer = record(error);
  const meta = record(outer?.meta);
  const adapter = record(meta?.driverAdapterError);
  const cause = record(adapter?.cause);
  const constraint = record(cause?.constraint);
  const unique =
    outer?.code === "P2002" ||
    outer?.code === "23505" ||
    cause?.code === "23505" ||
    cause?.originalCode === "23505";
  if (unique) {
    if (
      [
        meta?.target,
        outer?.constraint,
        cause?.constraint,
        constraint?.name,
        constraint?.index,
        constraint?.fields,
        outer?.message,
      ].some(isPreviousDishConstraint)
    ) {
      throw new HttpError(409, CONCURRENT_DISH_VERSION);
    }
    throw new HttpError(409, DUPLICATE_DISH_NAME);
  }
  throw error;
}

export const dishRecipeRepository = {
  schoolMealsByCode(tx: Tx, schoolId: string, codes: string[]) {
    return tx.schoolMeal.findMany({
      where: { schoolId, code: { in: codes }, isActive: true, deletedAt: null },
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
      where: {
        schoolId,
        name: { equals: name, mode: "insensitive" },
        status: "ACTIVE",
      },
      select: { id: true, status: true },
    });
  },
  grades(tx: Tx, schoolId: string, ids: string[]) {
    return tx.schoolGrade.findMany({
      where: { schoolId, id: { in: ids } },
      select: { id: true, name: true },
    });
  },
  schoolGrades(tx: Tx, schoolId: string) {
    if (typeof tx.schoolGrade?.findMany !== "function") return null;
    return tx.schoolGrade.findMany({
      where: { schoolId },
      select: { id: true, name: true },
      orderBy: [{ name: "asc" }, { id: "asc" }],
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
  async editModes(tx: Tx, schoolId: string, dishIds: string[], today: Date) {
    const result = new Map<string, DishEditState>();
    const uniqueIds = [...new Set(dishIds)];
    if (!uniqueIds.length) return result;

    const menuRows = await tx.menuDayDish.findMany({
      where: {
        dishId: { in: uniqueIds },
        MenuDay: { WeeklyMenu: { schoolId } },
      },
      select: {
        dishId: true,
        MenuDay: {
          select: {
            menuDate: true,
            approvalStatus: true,
            weeklyMenuId: true,
            WeeklyMenu: { select: { status: true } },
          },
        },
      },
    });
    const batchRows = await tx.cookingBatch.findMany({
      where: { schoolId, dishId: { in: uniqueIds } },
      select: { dishId: true },
    });
    const batchDishRows = await tx.cookingBatchDish.findMany({
      where: { dishId: { in: uniqueIds }, CookingBatch: { schoolId } },
      select: { dishId: true },
    });
    const planRows = await tx.supplyRoundDishPlan.findMany({
      where: { dishId: { in: uniqueIds }, supplyRound: { schoolId } },
      select: { dishId: true },
    });
    const leftoverRows = await tx.supplyRoundLeftover.findMany({
      where: { dishId: { in: uniqueIds }, supplyRound: { schoolId } },
      select: { dishId: true },
    });

    const usedOutside = new Set<string>();
    for (const row of batchRows) if (row.dishId) usedOutside.add(row.dishId);
    for (const row of batchDishRows) usedOutside.add(row.dishId);
    for (const row of planRows) usedOutside.add(row.dishId);
    for (const row of leftoverRows) usedOutside.add(row.dishId);

    const byDish = new Map<
      string,
      {
        lockedUntil: Date | null;
        weeklyMenuIds: Set<string>;
        allMenuDaysEditable: boolean;
      }
    >();
    for (const row of menuRows) {
      const state = byDish.get(row.dishId) ?? {
        lockedUntil: null,
        weeklyMenuIds: new Set<string>(),
        allMenuDaysEditable: true,
      };
      state.weeklyMenuIds.add(row.MenuDay.weeklyMenuId);
      if (
        !canEditMenuDay(
          row.MenuDay.approvalStatus,
          row.MenuDay.WeeklyMenu.status,
        )
      ) {
        state.allMenuDaysEditable = false;
      }
      if (
        (row.MenuDay.approvalStatus === "PENDING_APPROVAL" ||
          row.MenuDay.approvalStatus === "APPROVED") &&
        row.MenuDay.menuDate >= today &&
        (!state.lockedUntil || row.MenuDay.menuDate > state.lockedUntil)
      ) {
        state.lockedUntil = row.MenuDay.menuDate;
      }
      byDish.set(row.dishId, state);
    }

    for (const dishId of uniqueIds) {
      const menuState = byDish.get(dishId);
      result.set(
        dishId,
        decideDishEditMode({
          lockedUntil: menuState?.lockedUntil ?? null,
          usedOutsideMenu: usedOutside.has(dishId),
          weeklyMenuCount: menuState?.weeklyMenuIds.size ?? 0,
          allMenuDaysEditable: menuState?.allMenuDaysEditable ?? true,
        }),
      );
    }
    return result;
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
  async forkDish(
    tx: Tx,
    schoolId: string,
    oldId: string,
    name: string,
    description: string | null,
    standard: { quantity: string; unit: string },
    categoryId: string | null,
    lines: {
      ingredientEntryId: string;
      ingredientRole: string;
      requiredQuantity: string;
      unit: string;
    }[],
  ) {
    const locked = await tx.$queryRaw<{ id: string; status: string }[]>`
      SELECT id, status::text AS status
      FROM foodprint.dishes
      WHERE id = ${oldId}::uuid AND school_id = ${schoolId}::uuid
      FOR UPDATE
    `;
    if (!locked.length) return null;
    // Lần sửa đồng thời khác đã thay món này trong lúc chờ khóa dòng.
    if (locked[0].status !== "ACTIVE")
      throw new HttpError(409, CONCURRENT_DISH_VERSION);

    await tx.dish.update({
      where: { id: oldId },
      data: { status: "INACTIVE" },
    });

    try {
      return await tx.dish.create({
        data: {
          schoolId,
          previousDishId: oldId,
          name,
          description,
          standardQuantity: standard.quantity,
          standardUnit: standard.unit,
          categoryId,
          category: null,
          dishIngredientEntries: { create: lines },
        },
        include: recipeInclude,
      });
    } catch (error) {
      dishWriteError(error);
    }
  },
  async versionChain(tx: Tx, schoolId: string, id: string) {
    return tx.$queryRaw<
      { id: string; name: string; status: EntityStatus; createdAt: Date }[]
    >`
      WITH RECURSIVE older AS (
        SELECT
          id,
          name,
          status::text AS status,
          created_at AS "createdAt",
          previous_dish_id AS "previousDishId",
          0 AS depth
        FROM foodprint.dishes
        WHERE id = ${id}::uuid AND school_id = ${schoolId}::uuid
        UNION
        SELECT
          d.id,
          d.name,
          d.status::text AS status,
          d.created_at AS "createdAt",
          d.previous_dish_id AS "previousDishId",
          o.depth - 1
        FROM foodprint.dishes d
        JOIN older o ON d.id = o."previousDishId"
        WHERE d.school_id = ${schoolId}::uuid
      ),
      newer AS (
        SELECT
          d.id,
          d.name,
          d.status::text AS status,
          d.created_at AS "createdAt",
          d.previous_dish_id AS "previousDishId",
          1 AS depth
        FROM foodprint.dishes d
        WHERE d.previous_dish_id = ${id}::uuid
          AND d.school_id = ${schoolId}::uuid
          AND EXISTS (SELECT 1 FROM older)
        UNION
        SELECT
          d.id,
          d.name,
          d.status::text AS status,
          d.created_at AS "createdAt",
          d.previous_dish_id AS "previousDishId",
          n.depth + 1
        FROM foodprint.dishes d
        JOIN newer n ON d.previous_dish_id = n.id
        WHERE d.school_id = ${schoolId}::uuid
      )
      SELECT id, name, status, "createdAt"
      FROM (
        SELECT id, name, status, "createdAt", depth FROM older
        UNION ALL
        SELECT id, name, status, "createdAt", depth FROM newer
      ) chain
      ORDER BY depth DESC, "createdAt" DESC, id DESC
    `;
  },
  async latestActive(tx: Tx, schoolId: string, ids: string[]) {
    const result = new Map<string, string>();
    const uniqueIds = [...new Set(ids)];
    if (!uniqueIds.length) return result;
    const rows = await tx.$queryRaw<{ oldId: string; latestId: string }[]>`
      WITH RECURSIVE walk AS (
        SELECT
          d.id AS start_id,
          n.id AS current_id,
          n.status::text AS status
        FROM foodprint.dishes d
        JOIN foodprint.dishes n
          ON n.previous_dish_id = d.id AND n.school_id = ${schoolId}::uuid
        WHERE d.school_id = ${schoolId}::uuid
          AND d.status = 'INACTIVE'
          AND d.id = ANY(${uniqueIds}::uuid[])
        UNION
        SELECT
          w.start_id,
          n.id AS current_id,
          n.status::text AS status
        FROM walk w
        JOIN foodprint.dishes n
          ON n.previous_dish_id = w.current_id AND n.school_id = ${schoolId}::uuid
      )
      SELECT start_id AS "oldId", current_id AS "latestId"
      FROM walk
      WHERE status = 'ACTIVE'
    `;
    for (const row of rows) result.set(row.oldId, row.latestId);
    return result;
  },
};
