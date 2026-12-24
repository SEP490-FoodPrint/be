import { batchesServingMeal } from "../kitchen/batch-menu-scope";
import type { Prisma } from "../../generated/prisma/client";
import { getPrisma } from "../../utils/database";
import { listWindow } from "../../utils/list-query";
import {
  mealCodeSelect,
  mealCodeWhere,
  menuMealCodeWhere as mealWhere,
} from "../../utils/school-meal-code";
/** Classes eligible for one concrete menu day, including legacy school-wide menus. */
export function classScopeForMenuDay(
  schoolId: string,
  menuDayId: string,
): Prisma.ClassWhereInput {
  return {
    schoolId,
    OR: [
      {
        School: {
          weeklyMenus: {
            some: { isSchoolWide: true, menuDays: { some: { id: menuDayId } } },
          },
        },
      },
      {
        grade: {
          weeklyMenus: {
            some: { weeklyMenu: { menuDays: { some: { id: menuDayId } } } },
          },
        },
      },
    ],
  };
}

type Tx = Prisma.TransactionClient;
type MenuStatus =
  "DRAFT" | "PENDING_APPROVAL" | "REVISION_REQUIRED" | "APPROVED";
interface MealReference {
  menuDayId: string;
  mealType: string;
}
interface MealWriteReference {
  menuDayId: string;
  schoolMealId: string;
}
interface Pagination {
  page: number;
  limit: number;
}
interface GroupWrite extends MealWriteReference {
  name: string;
  isDefault: boolean;
}
interface IngredientWrite {
  ingredientId: string;
  quantityPerPortion: string;
  unit: string;
}
interface SeasoningWrite {
  ingredientEntryId: string;
  quantityPerPortion: string;
  unit: string;
}
interface StandardsWrite {
  dishes: { dishId: string; ingredients: IngredientWrite[] }[];
  seasonings: SeasoningWrite[];
}
interface DayIngredientWrite extends IngredientWrite, MealWriteReference {
  dishId: string;
}
interface MealDishKey {
  dishId: string;
  mealType: string;
}
interface MenuFilterValues extends Pagination {
  date?: Date;
  weekStartDate?: Date;
  status?: MenuStatus;
  search?: string;
}
interface ReviewWrite {
  menuDayId: string | null;
  decision: "APPROVED" | "REVISION_REQUESTED";
  feedback: string | null;
}
const schoolMealCode = mealCodeSelect.schoolMeal;
const schoolMealNames = {
  select: { schoolMeals: { select: { code: true, name: true } } },
} as const;
export const menuSchoolMealSelect = {
  id: true,
  code: true,
  name: true,
  sortOrder: true,
  isActive: true,
  deletedAt: true,
} as const satisfies Prisma.SchoolMealSelect;
export const menuOptionalMealSelect = {
  select: { schoolMealId: true },
  orderBy: { schoolMealId: "asc" },
} as const;
const menuDetail = {
  School: schoolMealNames,
  optionalMeals: menuOptionalMealSelect,
  grades: { include: { grade: { select: { name: true } } } },
  menuDays: {
    orderBy: { menuDate: "asc" },

    include: {
      menuDayDishes: {
        orderBy: [
          { schoolMeal: { sortOrder: "asc" } },
          { schoolMeal: { code: "asc" } },

          { displayOrder: "asc" },

          { dishId: "asc" },
        ],

        include: {
          schoolMeal: schoolMealCode,
          Dish: {
            select: {
              id: true,
              name: true,
              category: true,
              categoryId: true,
              schoolCategory: { select: { name: true } },
              description: true,
              status: true,
            },
          },

          ingredients: {
            orderBy: { ingredientId: "asc" },

            include: {
              schoolMeal: schoolMealCode,
              ingredient: {
                select: {
                  id: true,

                  name: true,

                  ingredientCategory: { select: { categoryName: true } },

                  defaultUnit: true,
                  supplierId: true,
                  Supplier: { select: { id: true, name: true, phone: true } },
                },
              },
            },
          },
        },
      },

      portionGroups: {
        include: {
          schoolMeal: schoolMealCode,
          dishes: { select: { dishId: true } },

          avoidances: {
            select: {
              ingredientEntryId: true,
              ingredientEntry: {
                select: { Ingredient: { select: { name: true } } },
              },
            },
          },
        },
      },

      mealSeasonings: {
        orderBy: [
          { schoolMeal: { sortOrder: "asc" } },
          { schoolMeal: { code: "asc" } },
          { ingredientEntryId: "asc" },
        ],

        include: {
          schoolMeal: schoolMealCode,
          ingredientEntry: {
            select: {
              ingredientId: true,

              Ingredient: { select: { name: true, defaultUnit: true } },
            },
          },
        },
      },
    },
  },
} as const satisfies Prisma.WeeklyMenuInclude;

const menuListInclude = {
  School: schoolMealNames,
  optionalMeals: menuOptionalMealSelect,
  grades: { include: { grade: { select: { name: true } } } },
  menuDays: {
    orderBy: { menuDate: "asc" },

    include: {
      menuDayDishes: {
        orderBy: [
          { schoolMeal: { sortOrder: "asc" } },
          { schoolMeal: { code: "asc" } },

          { displayOrder: "asc" },

          { dishId: "asc" },
        ],

        include: {
          schoolMeal: schoolMealCode,
          Dish: {
            select: {
              id: true,
              name: true,
              category: true,
              categoryId: true,
              schoolCategory: { select: { name: true } },
              description: true,
              status: true,
            },
          },

          ingredients: {
            orderBy: { ingredientId: "asc" },

            include: {
              schoolMeal: schoolMealCode,
              ingredient: {
                select: {
                  id: true,
                  name: true,
                  defaultUnit: true,
                  supplierId: true,
                  Supplier: { select: { id: true, name: true, phone: true } },
                  ingredientCategory: { select: { categoryName: true } },
                },
              },
            },
          },
        },
      },

      portionGroups: {
        select: {
          id: true,

          name: true,

          isDefault: true,

          schoolMeal: schoolMealCode,
        },
      },

      mealSeasonings: {
        orderBy: [
          { schoolMeal: { sortOrder: "asc" } },
          { schoolMeal: { code: "asc" } },
          { ingredientEntryId: "asc" },
        ],

        include: {
          schoolMeal: schoolMealCode,
          ingredientEntry: {
            select: {
              ingredientId: true,

              Ingredient: { select: { name: true, defaultUnit: true } },
            },
          },
        },
      },
    },
  },
} as const satisfies Prisma.WeeklyMenuInclude;

function mainIngredientWhere(schoolId: string): Prisma.IngredientWhereInput {
  return {
    status: "ACTIVE",

    ingredientEntries: {
      some: { schoolId },
    },

    Supplier: {
      status: "ACTIVE",

      schoolSupplierRelationships: {
        some: { schoolId, status: "ACTIVE" },
      },
    },
  };
}
function seasoningWhere(schoolId: string): Prisma.IngredientEntryWhereInput {
  return {
    schoolId,

    status: "ACTIVE",

    handlingType: "DRY_STOCK",

    // TASK-13: gia vị chung của bữa chỉ lấy đồ lưu kho loại Gia vị.
    dryStockKind: "SEASONING",

    Ingredient: { status: "ACTIVE" },
  };
}
function removedDishWhere(
  menuDayId: string,
  desired: MealDishKey[],
): Prisma.MenuDayDishWhereInput {
  return {
    menuDayId: menuDayId,

    ...(desired.length ? { NOT: { OR: desired.map(mealDishWhere) } } : {}),
  };
}

function mealDishWhere({ dishId, mealType }: MealDishKey) {
  return { dishId, ...mealCodeWhere(mealType) };
}

function batchesServingMenuMeal(
  meal: MealReference,
): Prisma.CookingBatchWhereInput {
  return { dishes: { some: { menuDishes: { some: mealWhere(meal) } } } };
}
const assignedMenuScope = {
  OR: [{ isSchoolWide: true }, { grades: { some: {} } }],
} satisfies Prisma.WeeklyMenuWhereInput;

function menuFilterWhere(
  scope: Prisma.WeeklyMenuWhereInput,
  query: MenuFilterValues,
): Prisma.WeeklyMenuWhereInput {
  return {
    AND: [
      scope,
      {
        status: query.status,

        weekStartDate: query.weekStartDate,

        ...(query.date ? { menuDays: { some: { menuDate: query.date } } } : {}),
        ...(query.search
          ? {
              OR: [
                {
                  title: {
                    contains: query.search,
                    mode: "insensitive" as const,
                  },
                },
                {
                  menuDays: {
                    some: {
                      menuDayDishes: {
                        some: {
                          Dish: {
                            name: {
                              contains: query.search,
                              mode: "insensitive" as const,
                            },
                          },
                        },
                      },
                    },
                  },
                },
              ],
            }
          : {}),
      },
      assignedMenuScope,
    ],
  };
}
export const menuRepository = {
  schoolMealIds(client: Tx, schoolId: string) {
    return client.schoolMeal.findMany({
      where: { schoolId },
      select: { id: true, code: true },
    });
  },
  activeSchoolMeals(client: Tx, schoolId: string) {
    return client.schoolMeal.findMany({
      where: { schoolId, isActive: true, deletedAt: null },
      orderBy: [{ sortOrder: "asc" }, { code: "asc" }],
      select: menuSchoolMealSelect,
    });
  },
  schoolMealsForMenu(client: Tx, schoolId: string) {
    return client.schoolMeal.findMany({
      where: { schoolId },
      orderBy: [{ sortOrder: "asc" }, { code: "asc" }],
      select: menuSchoolMealSelect,
    });
  },
  academicYears(client: Tx, schoolId: string) {
    return client.schoolAcademicYear.findMany({
      where: { schoolId },
      orderBy: [{ startDate: "desc" }, { id: "asc" }],
      select: {
        id: true,
        academicYear: true,
        startDate: true,
        endDate: true,
        holidays: true,
      },
    });
  },
  async existingUnitNorms(
    client: Tx,
    schoolId: string,
    menuDayId: string,
    mealType?: string,
  ) {
    const filter = mealType === undefined ? {} : mealCodeWhere(mealType);
    const [ingredients, seasonings] = await Promise.all([
      client.menuDayDishIngredient.findMany({
        where: {
          menuDayId,
          ...filter,
          menuDish: { MenuDay: { WeeklyMenu: { schoolId } } },
        },
        select: { dishId: true, ingredientId: true, unit: true },
      }),
      client.menuMealSeasoning.findMany({
        where: { menuDayId, ...filter, menuDay: { WeeklyMenu: { schoolId } } },
        select: { ingredientEntryId: true, unit: true },
      }),
    ]);
    return { ingredients, seasonings };
  },
  mealDay(client: Tx, meal: MealReference, schoolId: string) {
    return client.menuDay.findFirst({
      where: { id: meal.menuDayId, WeeklyMenu: { schoolId } },

      select: {
        menuDate: true,
        weeklyMenuId: true,

        approvalStatus: true,

        WeeklyMenu: { select: { status: true } },

        menuDayDishes: {
          where: mealCodeWhere(meal.mealType),

          select: {
            dishId: true,

            Dish: { select: { schoolId: true, status: true } },
          },
        },
      },
    });
  },
  linkedIngredients(client: Tx, ingredientIds: string[], schoolId: string) {
    return client.ingredient.findMany({
      where: {
        id: { in: ingredientIds },

        status: "ACTIVE",

        Supplier: {
          status: "ACTIVE",

          schoolSupplierRelationships: {
            some: { schoolId, status: "ACTIVE" },
          },
        },
      },

      select: { id: true, defaultUnit: true },
    });
  },
  async ingredientEntryNames(
    client: Tx,
    ingredientEntryIds: string[],
    schoolId: string,
  ) {
    const rows = await client.ingredientEntry.findMany({
      where: { id: { in: ingredientEntryIds }, schoolId },
      select: { Ingredient: { select: { name: true } } },
    });
    return rows.map((row) => row.Ingredient.name);
  },
  activeSeasoningEntries(
    client: Tx,
    ingredientEntryIds: string[],
    schoolId: string,
  ) {
    return client.ingredientEntry.findMany({
      where: {
        id: { in: ingredientEntryIds },

        schoolId,

        status: "ACTIVE",

        handlingType: "DRY_STOCK",

        dryStockKind: "SEASONING",

        Ingredient: { status: "ACTIVE" },
      },

      select: { id: true, Ingredient: { select: { defaultUnit: true } } },
    });
  },
  portionGroups(client: Tx, meal: MealReference) {
    return client.menuMealPortionGroup.findMany({
      where: mealWhere(meal),

      include: {
        schoolMeal: schoolMealCode,
        dishes: { select: { dishId: true } },

        avoidances: {
          select: {
            ingredientEntryId: true,
            ingredientEntry: {
              select: { Ingredient: { select: { name: true } } },
            },
          },
        },
      },

      orderBy: [{ isDefault: "desc" }, { id: "asc" }],
    });
  },
  mealBatchCount(client: Tx, meal: MealReference) {
    return client.cookingBatch.count({ where: batchesServingMenuMeal(meal) });
  },
  mealSeasoningLotCount(client: Tx, meal: MealReference) {
    return client.menuMealSeasoningLot.count({ where: mealWhere(meal) });
  },
  dailyGroupCount(client: Tx, meal: MealReference) {
    return client.dailyMealPortionGroup.count({
      where: { portionGroup: mealWhere(meal) },
    });
  },
  portionGroupIds(client: Tx, meal: MealReference) {
    return client.menuMealPortionGroup.findMany({
      where: mealWhere(meal),

      select: { id: true },
    });
  },
  /** Tên nguyên liệu cần tránh của các nhóm suất riêng (để so với dị ứng đã đăng ký theo tên). */
  avoidanceNames(client: Tx, ids: string[], schoolId: string) {
    return client.ingredientEntry.findMany({
      where: { id: { in: ids }, schoolId },
      select: { id: true, Ingredient: { select: { name: true } } },
    });
  },
  activeAvoidanceCount(client: Tx, avoided: string[], schoolId: string) {
    return client.ingredientEntry.count({
      where: { id: { in: avoided }, schoolId, status: "ACTIVE" },
    });
  },
  clearDefaultGroups(client: Tx, meal: MealReference) {
    return client.menuMealPortionGroup.updateMany({
      where: mealWhere(meal),

      data: { isDefault: false },
    });
  },
  removeObsoleteGroups(
    client: Tx,
    meal: MealReference,
    groups: { id?: string }[],
  ) {
    return client.menuMealPortionGroup.deleteMany({
      where: {
        ...mealWhere(meal),

        id: { notIn: groups.flatMap((g) => (g.id ? [g.id] : [])) },
      },
    });
  },
  updateGroup(client: Tx, id: string, data: GroupWrite) {
    return client.menuMealPortionGroup.update({
      where: { id: id },

      data,
    });
  },
  createGroup(client: Tx, data: GroupWrite) {
    return client.menuMealPortionGroup.create({ data });
  },
  clearGroupDishes(client: Tx, id: string) {
    return client.menuMealPortionGroupDish.deleteMany({
      where: { portionGroupId: id },
    });
  },
  clearGroupAvoidances(client: Tx, id: string) {
    return client.menuMealPortionGroupAvoidance.deleteMany({
      where: { portionGroupId: id },
    });
  },
  insertGroupDishes(
    client: Tx,
    meal: MealWriteReference,
    portionGroupId: string,
    dishIds: string[],
  ) {
    return client.menuMealPortionGroupDish.createMany({
      data: dishIds.map((dishId) => ({
        ...meal,

        portionGroupId: portionGroupId,

        dishId,
      })),
    });
  },
  insertGroupAvoidances(
    client: Tx,
    portionGroupId: string,
    ingredientEntryIds: string[],
  ) {
    return client.menuMealPortionGroupAvoidance.createMany({
      data: ingredientEntryIds.map((ingredientEntryId) => ({
        portionGroupId: portionGroupId,

        ingredientEntryId,
      })),
    });
  },
  savedPortionGroups(client: Tx, meal: MealReference) {
    return client.menuMealPortionGroup.findMany({
      where: mealWhere(meal),

      include: {
        schoolMeal: schoolMealCode,
        dishes: { select: { dishId: true } },

        avoidances: {
          select: {
            ingredientEntryId: true,
            ingredientEntry: {
              select: { Ingredient: { select: { name: true } } },
            },
          },
        },
      },

      orderBy: { id: "asc" },
    });
  },
  allergyIngredients(client: Tx, ingredientIds: string[], schoolId: string) {
    return client.ingredient.findMany({
      where: {
        id: { in: ingredientIds },

        status: "ACTIVE",

        OR: [
          { ingredientEntries: { some: { schoolId, status: "ACTIVE" } } },
          {
            Supplier: {
              status: "ACTIVE",

              schoolSupplierRelationships: {
                some: { schoolId, status: "ACTIVE" },
              },
            },
          },
        ],
      },

      select: { id: true, name: true },
    });
  },
  /**
   * Dị ứng của các lớp trong phạm vi (cả trường, theo ngày thực đơn hoặc theo khối). Chỉ tính dị ứng
   * khai báo bằng nguyên liệu của NCC đang liên kết (ACTIVE) với trường. Việc so với nguyên liệu
   * thực đơn làm theo TÊN ở service (utils/allergy-match.ts), không theo mã.
   */
  classAllergies(
    client: Tx,
    schoolId: string,
    menuDayId?: string,
    gradeIds: string[] = [],
  ) {
    return client.classAllergy.findMany({
      where: {
        Class: {
          ...(menuDayId
            ? classScopeForMenuDay(schoolId, menuDayId)
            : { schoolId }),
          status: "ACTIVE",
          ...(gradeIds.length ? { gradeId: { in: gradeIds } } : {}),
        },

        IngredientEntry: {
          schoolId,
          Ingredient: {
            Supplier: {
              schoolSupplierRelationships: {
                some: { schoolId, status: "ACTIVE" },
              },
            },
          },
        },

        affectedCount: { gt: 0 },
      },

      select: {
        ingredientEntryId: true,
        classId: true,
        groupNo: true,

        affectedCount: true,

        Class: { select: { name: true } },

        IngredientEntry: {
          select: {
            ingredientId: true,
            Ingredient: { select: { name: true } },
          },
        },
      },
    });
  },
  mealIngredients(client: Tx, meal: MealReference) {
    return client.menuDayDishIngredient.findMany({
      where: mealWhere(meal),
      include: { schoolMeal: schoolMealCode },

      orderBy: [{ dishId: "asc" }, { ingredientId: "asc" }],
    });
  },
  mealSeasonings(client: Tx, meal: MealReference) {
    return client.menuMealSeasoning.findMany({
      where: mealWhere(meal),
      include: { schoolMeal: schoolMealCode },

      orderBy: { ingredientEntryId: "asc" },
    });
  },
  mealSeasoningLots(client: Tx, meal: MealReference) {
    return client.menuMealSeasoningLot.findMany({
      where: mealWhere(meal),
      include: { schoolMeal: schoolMealCode },

      orderBy: { id: "asc" },
    });
  },
  deleteMealIngredients(client: Tx, meal: MealReference) {
    return client.menuDayDishIngredient.deleteMany({ where: mealWhere(meal) });
  },
  deleteMealSeasonings(client: Tx, meal: MealReference) {
    return client.menuMealSeasoning.deleteMany({ where: mealWhere(meal) });
  },
  deleteMealIngredientsByMealId(client: Tx, meal: MealWriteReference) {
    return client.menuDayDishIngredient.deleteMany({ where: meal });
  },
  deleteMealSeasoningsByMealId(client: Tx, meal: MealWriteReference) {
    return client.menuMealSeasoning.deleteMany({ where: meal });
  },
  insertMealIngredients(
    client: Tx,
    meal: MealWriteReference,
    input: StandardsWrite,
  ) {
    return client.menuDayDishIngredient.createMany({
      data: input.dishes.flatMap((dish) =>
        dish.ingredients.map((row) => ({
          ...meal,

          dishId: dish.dishId,

          ...row,
        })),
      ),
    });
  },
  insertMealSeasonings(
    client: Tx,
    meal: MealWriteReference,
    seasonings: SeasoningWrite[],
  ) {
    // Chỉ ghi đúng cột của bảng: công thức tính lại từ món (TASK-27) còn kèm `name`.
    return client.menuMealSeasoning.createMany({
      data: seasonings.map(
        ({ ingredientEntryId, quantityPerPortion, unit }) => ({
          ...meal,
          ingredientEntryId,
          quantityPerPortion,
          unit,
        }),
      ),
    });
  },
  touchMenuDay(client: Tx, menuDayId: string) {
    return client.menuDay.update({
      where: { id: menuDayId },

      data: { updatedAt: new Date() },
    });
  },
  mainIngredientOptions(client: Tx, schoolId: string, query: Pagination) {
    return client.ingredient.findMany({
      where: mainIngredientWhere(schoolId),

      select: {
        id: true,

        supplierId: true,

        name: true,

        ingredientCategory: { select: { categoryName: true } },

        defaultUnit: true,

        Supplier: { select: { name: true } },
      },

      orderBy: { id: "asc" },

      skip: (query.page - 1) * query.limit,

      take: query.limit,
    });
  },
  mainIngredientCount(client: Tx, schoolId: string) {
    return client.ingredient.count({ where: mainIngredientWhere(schoolId) });
  },
  seasoningOptions(client: Tx, schoolId: string, query: Pagination) {
    return client.ingredientEntry.findMany({
      where: seasoningWhere(schoolId),

      select: {
        id: true,

        ingredientId: true,

        handlingType: true,

        dryStockKind: true,

        Ingredient: {
          select: {
            name: true,

            ingredientCategory: { select: { categoryName: true } },

            defaultUnit: true,
          },
        },
      },

      orderBy: { id: "asc" },

      skip: (query.page - 1) * query.limit,

      take: query.limit,
    });
  },
  seasoningOptionCount(client: Tx, schoolId: string) {
    return client.ingredientEntry.count({ where: seasoningWhere(schoolId) });
  },
  recipeRequirements(client: Tx, meal: MealReference) {
    return client.menuDayDishIngredient.findMany({
      where: mealWhere(meal),

      include: { ingredient: true },
    });
  },
  seasoningRequirements(client: Tx, meal: MealReference) {
    return client.menuMealSeasoning.findMany({
      where: mealWhere(meal),

      include: { ingredientEntry: { include: { Ingredient: true } } },
    });
  },
  ingredientStockEntries(
    client: Tx,
    schoolId: string,
    ingredientIds: string[],
  ) {
    return client.ingredientEntry.findMany({
      where: { schoolId, ingredientId: { in: ingredientIds } },

      select: {
        id: true,
        ingredientId: true,
        handlingType: true,
        wasteRate: true,
      },
    });
  },
  batchAssignments(client: Tx, meal: MealReference) {
    return client.cookingBatchLot.findMany({
      where: { CookingBatch: batchesServingMenuMeal(meal) },

      select: {
        ingredientLotId: true,

        quantityUsed: true,

        unit: true,

        CookingBatch: { select: { status: true } },

        // Lô nấu chung: phần của thực đơn theo suất dòng nối.
        CookingBatchDish: {
          select: {
            menuDishes: { select: { menuDayId: true, plannedPortions: true } },
          },
        },

        IngredientLot: {
          select: {
            DeliveryItem: {
              select: {
                ingredientEntryId: true,
                SupplyRequestItem: {
                  select: { ingredientEntryId: true },
                },
              },
            },
          },
        },
      },
    });
  },
  seasoningAssignments(client: Tx, meal: MealReference) {
    return client.menuMealSeasoningLot.findMany({
      where: mealWhere(meal),
    });
  },
  ownedMenu(client: Tx, id: string, schoolId: string) {
    return client.weeklyMenu.findFirst({
      where: { id, schoolId },

      include: menuDetail,
    });
  },
  dayBatchCount(client: Tx, menuDayId: string) {
    return client.cookingBatch.count({
      where: batchesServingMeal({ menuDayId }),
    });
  },
  daySeasoningLotCount(client: Tx, menuDayId: string) {
    return client.menuMealSeasoningLot.count({ where: { menuDayId } });
  },
  menuEditHeader(client: Tx, id: string) {
    return client.weeklyMenu.findUniqueOrThrow({
      where: { id },

      select: {
        status: true,
        submittedAt: true,
        grades: { select: { gradeId: true } },
      },
    });
  },
  menuDayHeaders(client: Tx, id: string) {
    return client.menuDay.findMany({
      where: { weeklyMenuId: id },

      select: { id: true, menuDate: true, approvalStatus: true },
    });
  },
  dayReviewCount(client: Tx, id: string) {
    return client.menuReviewRecord.count({ where: { menuDayId: id } });
  },
  // Phải xoá nhóm suất trước ngày/thực đơn: fk_portion_group_dish_menu là
  // ON DELETE RESTRICT nên cascade xoá món bị chặn khi nhóm còn gắn món.
  // Danh sách món và nguyên liệu tránh của nhóm tự cascade theo nhóm.
  deleteDayPortionGroups(client: Tx, menuDayId: string) {
    return client.menuMealPortionGroup.deleteMany({ where: { menuDayId } });
  },
  deleteMenuPortionGroups(client: Tx, weeklyMenuId: string) {
    return client.menuMealPortionGroup.deleteMany({
      where: { menuDay: { weeklyMenuId } },
    });
  },
  deleteDay(client: Tx, id: string) {
    return client.menuDay.delete({ where: { id: id } });
  },
  updateDayNote(client: Tx, id: string, note: string | null) {
    return client.menuDay.update({
      where: { id: id },

      data: { note: note, approvalStatus: "DRAFT" },
    });
  },
  createDay(
    client: Tx,
    weeklyMenuId: string,
    menuDate: Date,
    note: string | null,
  ) {
    return client.menuDay.create({
      data: {
        weeklyMenuId,

        menuDate: menuDate,

        note: note,

        approvalStatus: "DRAFT",
      },
    });
  },
  deleteDayIngredients(client: Tx, menuDayId: string) {
    return client.menuDayDishIngredient.deleteMany({
      where: { menuDayId: menuDayId },
    });
  },
  deleteDaySeasonings(client: Tx, menuDayId: string) {
    return client.menuMealSeasoning.deleteMany({
      where: { menuDayId: menuDayId },
    });
  },
  activeSchoolDish(client: Tx, schoolId: string, dishId: string) {
    return client.dish.findFirst({
      where: { id: dishId, schoolId, status: "ACTIVE" },
    });
  },
  namedSchoolDish(client: Tx, schoolId: string, name: string) {
    return client.dish.findFirst({
      where: { schoolId, name: name, status: "ACTIVE" },
    });
  },
  saveMealDish(
    client: Tx,
    menuDayId: string,
    dishId: string,
    displayOrder: number,
    schoolMealId: string,
  ) {
    return client.menuDayDish.upsert({
      where: {
        menuDayId_dishId_schoolMealId: { menuDayId, dishId, schoolMealId },
      },

      create: {
        menuDayId: menuDayId,

        dishId: dishId,

        displayOrder: displayOrder,
        schoolMealId,
      },

      update: { displayOrder },
    });
  },
  createMealDishes(client: Tx, meal: MealWriteReference, dishIds: string[]) {
    return client.menuDayDish.createMany({
      data: dishIds.map((dishId, index) => ({
        ...meal,
        dishId,
        displayOrder: index + 1,
      })),
    });
  },
  insertDayIngredients(client: Tx, ingredients: DayIngredientWrite[]) {
    return client.menuDayDishIngredient.createMany({ data: ingredients });
  },
  insertDaySeasonings(
    client: Tx,
    menuDayId: string,
    seasonings: SeasoningWrite[],
    schoolMealId: string,
  ) {
    return menuRepository.insertMealSeasonings(
      client,
      { menuDayId, schoolMealId },
      seasonings,
    );
  },
  removedMealDishes(client: Tx, menuDayId: string, desired: MealDishKey[]) {
    return client.menuDayDish.findMany({
      where: removedDishWhere(menuDayId, desired),

      select: { dishId: true, schoolMeal: schoolMealCode },
    });
  },
  referencedMealDishCount(
    client: Tx,
    menuDayId: string,
    oldDishes: MealDishKey[],
  ) {
    return client.menuMealPortionGroupDish.count({
      where: { menuDayId, OR: oldDishes.map(mealDishWhere) },
    });
  },
  deleteRemovedMealDishes(
    client: Tx,
    menuDayId: string,
    desired: MealDishKey[],
  ) {
    return client.menuDayDish.deleteMany({
      where: removedDishWhere(menuDayId, desired),
    });
  },
  listMenus(
    client: Tx,
    scope: Prisma.WeeklyMenuWhereInput,
    query: MenuFilterValues,
  ) {
    return client.weeklyMenu.findMany({
      where: menuFilterWhere(scope, query),

      include: menuListInclude,

      skip: (query.page - 1) * query.limit,

      take: query.limit,

      orderBy: [{ weekStartDate: "desc" }, { id: "asc" }],
    });
  },
  countMenus(
    client: Tx,
    scope: Prisma.WeeklyMenuWhereInput,
    query: MenuFilterValues,
  ) {
    return client.weeklyMenu.count({ where: menuFilterWhere(scope, query) });
  },
  scopedMenu(client: Tx, id: string, scope: Prisma.WeeklyMenuWhereInput) {
    return client.weeklyMenu.findFirst({
      where: { AND: [scope, { id }] },

      include: menuDetail,
    });
  },
  schoolGrades(client: Tx, schoolId: string, gradeIds: string[]) {
    return client.schoolGrade.findMany({
      where: { schoolId, id: { in: gradeIds } },
      select: { id: true, name: true },
    });
  },
  countSchoolGrades(client: Tx, schoolId: string) {
    return client.schoolGrade.count({ where: { schoolId } });
  },
  lockSchoolWeek(client: Tx, schoolId: string, weekStartDate: Date) {
    // Transaction Serializable vẫn cần thử lại nếu snapshot đã được lấy trước khi đợi khóa.
    const week = weekStartDate.toISOString().slice(0, 10);
    return client.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtextextended(${schoolId}::uuid::text || ':' || ${week}::text, 0))
    `;
  },
  gradesWithMenusForWeek(client: Tx, schoolId: string, weekStartDate: Date) {
    return client.weeklyMenuGrade.findMany({
      where: { schoolId, weekStartDate, weeklyMenu: { isSchoolWide: false } },
      select: { grade: { select: { name: true } } },
      orderBy: [{ grade: { name: "asc" } }, { gradeId: "asc" }],
    });
  },
  menuForWeek(
    client: Tx,
    schoolId: string,
    weekStartDate: Date,
    gradeIds: string[] = [],
  ) {
    return client.weeklyMenu.findFirst({
      where: {
        schoolId,
        weekStartDate,
        ...(gradeIds.length
          ? {
              OR: [
                { isSchoolWide: true },
                { grades: { some: { gradeId: { in: gradeIds } } } },
              ],
            }
          : { isSchoolWide: true }),
      },

      orderBy: [{ isSchoolWide: "desc" }, { id: "asc" }],
      include: menuDetail,
    });
  },
  async replaceOptionalMeals(
    client: Tx,
    menu: { id: string; schoolId: string; weekStartDate: Date },
    currentIds: readonly string[],
    selectedIds: readonly string[],
  ) {
    const current = new Set(currentIds);
    const selected = new Set(selectedIds);
    const removed = currentIds.filter((id) => !selected.has(id));
    const added = selectedIds.filter((id) => !current.has(id));
    for (let start = 0; start < removed.length; start += 1000) {
      await client.weeklyMenuOptionalMeal.deleteMany({
        where: {
          weeklyMenuId: menu.id,
          schoolId: menu.schoolId,
          schoolMealId: { in: removed.slice(start, start + 1000) },
        },
      });
    }
    for (let start = 0; start < added.length; start += 1000) {
      await client.weeklyMenuOptionalMeal.createMany({
        data: added.slice(start, start + 1000).map((schoolMealId) => ({
          weeklyMenuId: menu.id,
          schoolId: menu.schoolId,
          weekStartDate: menu.weekStartDate,
          schoolMealId,
        })),
      });
    }
  },
  updateMenuTitle(client: Tx, id: string, title: string | null) {
    return client.weeklyMenu.update({
      where: { id: id },

      data: { title: title },
    });
  },
  async resetForEditing(client: Tx, id: string) {
    await client.menuDay.updateMany({
      where: {
        weeklyMenuId: id,
        approvalStatus: { in: ["PENDING_APPROVAL", "REVISION_REQUIRED"] },
      },
      data: { approvalStatus: "DRAFT" },
    });
    return client.weeklyMenu.update({
      where: { id },
      data: { status: "DRAFT", submittedAt: null, approvedAt: null },
    });
  },
  createWeeklyMenu(
    client: Tx,
    schoolId: string,
    createdByUserId: string,
    weekStartDate: Date,
    title: string | null,
    gradeIds: string[] = [],
  ) {
    return client.weeklyMenu.create({
      data: {
        schoolId,

        createdByUserId,
        isSchoolWide: gradeIds.length === 0,
        ...(gradeIds.length
          ? {
              grades: {
                createMany: { data: gradeIds.map((gradeId) => ({ gradeId })) },
              },
            }
          : {}),

        weekStartDate: weekStartDate,

        title: title,

        status: "DRAFT",
      },
    });
  },
  revisionRequestCount(client: Tx, id: string) {
    return client.menuReviewRecord.count({
      where: { weeklyMenuId: id, decision: "REVISION_REQUESTED" },
    });
  },
  weeklyReviewCount(client: Tx, id: string) {
    return client.menuReviewRecord.count({ where: { weeklyMenuId: id } });
  },
  deleteWeeklyMenu(client: Tx, id: string) {
    return client.weeklyMenu.delete({ where: { id } });
  },
  submitDraftDays(client: Tx, id: string) {
    return client.menuDay.updateMany({
      where: {
        weeklyMenuId: id,

        approvalStatus: { in: ["DRAFT", "REVISION_REQUIRED"] },
      },

      data: { approvalStatus: "PENDING_APPROVAL" },
    });
  },
  submitWeeklyMenu(client: Tx, id: string, submittedAt: Date) {
    return client.weeklyMenu.update({
      where: { id },

      data: {
        status: "PENDING_APPROVAL",

        submittedAt,

        approvedAt: null,
      },
    });
  },
  insertReview(
    client: Tx,
    id: string,
    input: ReviewWrite,
    reviewerUserId: string,
  ) {
    return client.menuReviewRecord.create({
      data: { weeklyMenuId: id, ...input, reviewerUserId },

      include: { User: { select: { id: true, fullName: true } } },
    });
  },
  setDayApproval(
    client: Tx,
    dayIds: string[],
    status: "APPROVED" | "REVISION_REQUIRED",
  ) {
    return client.menuDay.updateMany({
      where: { id: { in: dayIds } },

      data: { approvalStatus: status },
    });
  },
  dayApprovalStates(client: Tx, id: string) {
    return client.menuDay.findMany({
      where: { weeklyMenuId: id },

      select: { approvalStatus: true },
    });
  },
  setWeeklyApproval(
    client: Tx,
    id: string,
    weeklyStatus: MenuStatus,
    reviewedAt: Date,
  ) {
    return client.weeklyMenu.update({
      where: { id },

      data: {
        status: weeklyStatus,

        approvedAt: weeklyStatus === "APPROVED" ? reviewedAt : null,
      },
    });
  },
  weekScheduleMenu(
    client: Tx,
    scope: Prisma.WeeklyMenuWhereInput,
    weekStartDate: Date,
  ) {
    return client.weeklyMenu.findMany({
      where: {
        AND: [
          scope,
          {
            weekStartDate,
          },
          assignedMenuScope,
        ],
      },

      select: {
        id: true,

        status: true,

        title: true,
        isSchoolWide: true,
        optionalMeals: menuOptionalMealSelect,
        grades: {
          select: { gradeId: true, grade: { select: { name: true } } },
        },

        menuDays: {
          select: {
            id: true,

            menuDate: true,

            approvalStatus: true,

            note: true,

            menuDayDishes: {
              select: {
                dishId: true,
                schoolMeal: schoolMealCode,
              },
            },
          },

          orderBy: { menuDate: "asc" },
        },
      },
    });
  },
  menuExists(client: Tx, id: string, scope: Prisma.WeeklyMenuWhereInput) {
    return client.weeklyMenu.findFirst({
      where: { AND: [scope, { id }] },

      select: { id: true },
    });
  },
  reviews(client: Tx, id: string, query: Pagination) {
    return client.menuReviewRecord.findMany({
      where: { weeklyMenuId: id },

      ...listWindow(query),

      orderBy: [{ reviewedAt: "desc" }, { id: "asc" }],

      select: {
        id: true,

        weeklyMenuId: true,

        menuDayId: true,

        decision: true,

        feedback: true,

        reviewedAt: true,

        User: { select: { id: true, fullName: true } },
      },
    });
  },
};
const select = {
  optionalMeals: menuOptionalMealSelect,
  isSchoolWide: true,
  grades: { select: { gradeId: true, grade: { select: { name: true } } } },
  id: true,

  schoolId: true,

  weekStartDate: true,

  title: true,

  status: true,

  submittedAt: true,

  approvedAt: true,

  createdAt: true,

  updatedAt: true,
} as const satisfies Prisma.WeeklyMenuSelect;

type ListRow = Prisma.WeeklyMenuGetPayload<{ select: typeof select }>;

type ListArguments = Pick<
  Prisma.WeeklyMenuFindManyArgs,
  "skip" | "take" | "orderBy" | "where"
> & {
  select: typeof select;
};

export type MenuListReader = (args: ListArguments) => Promise<ListRow[]>;

const readFromDatabase: MenuListReader = async (args) => {
  const prisma = await getPrisma();

  return prisma.weeklyMenu.findMany(args);
};

export type MenuDetailRow = Prisma.WeeklyMenuGetPayload<{
  include: typeof menuDetail;
}>;
export type MenuListRow = Prisma.WeeklyMenuGetPayload<{
  include: typeof menuListInclude;
}>;
export type PortionGroupRow = Awaited<
  ReturnType<typeof menuRepository.portionGroups>
>[number];
export type MenuSummaryRow = ListRow;
export function createMenuSummaryRepository(
  read: MenuListReader = readFromDatabase,
) {
  return {
    list(query: Pagination, scope: Prisma.WeeklyMenuWhereInput) {
      return read({
        ...listWindow(query),
        where: { AND: [scope, assignedMenuScope] },
        select,
        orderBy: [{ id: "asc" }],
      });
    },
  };
}
