import { classScopeForMenuDay } from "../menu/menu.repository";
import { batchesServingMeal } from "./batch-menu-scope";
import { Prisma } from "../../generated/prisma/client";
import {
  mealCodeOf,
  mealCodeSelect,
  mealCodeWhere,
  menuMealCodeWhere,
  type MealCodeSource,
  type MenuMealCode,
} from "../../utils/school-meal-code";
import { getPrisma } from "../../utils/database";
import { assertSourceFacilitiesNotSuspended } from "../../utils/source-facility-guard";

export type Tx = Prisma.TransactionClient;

const schoolMealSelect = {
  id: true,
  code: true,
  name: true,
  sortOrder: true,
  servingStart: true,
} as const;

export const kitchenDetailSelect = {
  id: true,
  batchGroupId: true,
  BatchGroup: { select: { id: true, batchCode: true, supplyRoundId: true } },
  dishes: {
    select: {
      dishId: true,
      plannedPortions: true,
      sampleQuantity: true,
      sampleUnit: true,
      sampleRatio: true,
      standardQuantitySnapshot: true,
      Dish: { select: { name: true } },
      // Thực đơn mẻ phục vụ (lô nấu chung nhiều khối): nguồn sự thật là bảng nối.
      menuDishes: {
        select: { menuDayId: true },
        orderBy: { menuDayId: "asc" },
      },
    },
    orderBy: { dishId: "asc" },
  },
  batchCode: true,
  batchNumber: true,
  menuDayId: true,
  serviceDate: true,
  dishId: true,
  ...mealCodeSelect,
  cookingModeApplied: true,
  status: true,
  plannedPortions: true,
  note: true,
  confirmedAt: true,
  cookingStartedAt: true,
  completedAt: true,
  createdAt: true,
  updatedAt: true,
  Dish: { select: { name: true } },
  MenuDay: { select: { menuDate: true } },
  cookingBatchLots: {
    select: {
      dishId: true,
      ingredientLotId: true,
      quantityUsed: true,
      sampleQuantity: true,
      unit: true,
      IngredientLot: {
        select: {
          lotCode: true,
          expiryDate: true,
          DeliveryItem: {
            select: {
              Ingredient: {
                select: { name: true, Supplier: { select: { name: true } } },
              },
              IngredientEntry: {
                select: {
                  handlingType: true,
                  wasteRate: true,
                  Ingredient: {
                    select: {
                      name: true,
                      Supplier: { select: { name: true } },
                    },
                  },
                },
              },
              SupplyRequestItem: {
                select: {
                  IngredientEntry: {
                    select: {
                      handlingType: true,
                      wasteRate: true,
                      Ingredient: {
                        select: {
                          name: true,
                          Supplier: { select: { name: true } },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    orderBy: { ingredientLotId: "asc" },
  },
  RetainedFoodSample: {
    select: {
      id: true,
      dishId: true,
      status: true,
      sampledAt: true,
      disposedAt: true,
      quantity: true,
      unit: true,
      storageLocation: true,
      photoPublicId: true,
    },
  },
} as const satisfies Prisma.CookingBatchSelect;

export const kitchenListSelect = {
  ...kitchenDetailSelect,
} as const satisfies Prisma.CookingBatchSelect;

export const kitchenSummarySelect = {
  id: true,
  batchGroupId: true,
  BatchGroup: kitchenDetailSelect.BatchGroup,
  dishes: {
    select: {
      dishId: true,
      plannedPortions: true,
      sampleQuantity: true,
      sampleUnit: true,
      sampleRatio: true,
      standardQuantitySnapshot: true,
      Dish: { select: { name: true } },
      // Thực đơn mẻ phục vụ (lô nấu chung nhiều khối): nguồn sự thật là bảng nối.
      menuDishes: {
        select: { menuDayId: true },
        orderBy: { menuDayId: "asc" },
      },
    },
    orderBy: { dishId: "asc" },
  },
  batchCode: true,
  batchNumber: true,
  menuDayId: true,
  dishId: true,
  ...mealCodeSelect,
  cookingModeApplied: true,
  status: true,
  plannedPortions: true,
  confirmedAt: true,
  cookingStartedAt: true,
  completedAt: true,
  createdAt: true,
  updatedAt: true,
} as const satisfies Prisma.CookingBatchSelect;

export type KitchenDetailRow = Prisma.CookingBatchGetPayload<{
  select: typeof kitchenDetailSelect;
}>;

export type KitchenListRow = Prisma.CookingBatchGetPayload<{
  select: typeof kitchenListSelect;
}>;

export type KitchenSummaryRow = Prisma.CookingBatchGetPayload<{
  select: typeof kitchenSummarySelect;
}>;

export type ListArguments = Pick<
  Prisma.CookingBatchFindManyArgs,
  "skip" | "take" | "orderBy" | "where"
> & {
  select: typeof kitchenSummarySelect;
};

export type KitchenListReader = (
  args: ListArguments,
) => Promise<KitchenSummaryRow[]>;

export const readFromDatabase: KitchenListReader = async (args) => {
  const prisma = await getPrisma();
  return prisma.cookingBatch.findMany(args);
};

interface KitchenFilterValues {
  page: number;
  limit: number;
  date?: Date;
  startDate?: Date;
  endDate?: Date;
  mealType?: string;
  status?: NonNullable<
    Extract<Prisma.CookingBatchWhereInput["status"], string>
  >;
  menuDayId?: string;
  dishId?: string;
  cookingModeApplied?: "COMBINE_LOTS" | "SEPARATE_BY_LOT";
  search?: string;
  hasSample?: boolean;
}

function kitchenFilterWhere(
  query: KitchenFilterValues,
  scope: Prisma.CookingBatchWhereInput,
): Prisma.CookingBatchWhereInput {
  const search = query.search;
  const searchPortions =
    search && /^[0-9]+$/.test(search) ? Number(search) : undefined;
  return {
    AND: [
      scope,
      ...(query.dishId ? [{ dishes: { some: { dishId: query.dishId } } }] : []),
      {
        status: query.status,
        ...(query.mealType ? { AND: [mealCodeWhere(query.mealType)] } : {}),
        // Lô phục vụ thực đơn (bảng nối lô ↔ thực đơn).
        ...(query.menuDayId
          ? {
              dishes: {
                some: { menuDishes: { some: { menuDayId: query.menuDayId } } },
              },
            }
          : {}),
        cookingModeApplied: query.cookingModeApplied,
        ...(query.hasSample === undefined
          ? {}
          : query.hasSample
            ? { dishes: { every: { retainedFoodSamples: { some: {} } } } }
            : { dishes: { some: { retainedFoodSamples: { none: {} } } } }),
        ...(query.startDate && query.endDate
          ? { serviceDate: { gte: query.startDate, lte: query.endDate } }
          : query.startDate
            ? { serviceDate: { gte: query.startDate } }
            : query.endDate
              ? { serviceDate: { lte: query.endDate } }
              : query.date
                ? { serviceDate: query.date }
                : {}),
        ...(search
          ? {
              OR: [
                {
                  batchCode: {
                    contains: search,
                    mode: "insensitive" as const,
                  },
                },
                {
                  dishes: {
                    some: {
                      Dish: {
                        name: {
                          contains: search,
                          mode: "insensitive" as const,
                        },
                      },
                    },
                  },
                },
                {
                  BatchGroup: {
                    batchCode: {
                      contains: search,
                      mode: "insensitive" as const,
                    },
                  },
                },
                ...(searchPortions !== undefined &&
                Number.isSafeInteger(searchPortions) &&
                searchPortions <= 2147483647
                  ? [{ plannedPortions: searchPortions }]
                  : []),
              ],
            }
          : {}),
      },
    ],
  };
}

export const kitchenRepository = {
  /**
   * Thông tin đợt giao của mẻ (UC 22-1): cách lấy mẫu, trạng thái Đợt 2 của ngày
   * và phần thừa Đợt 1 của cùng bữa – món.
   */
  async findBatchRoundInfo(db: Tx, batchId: string) {
    const batch = await db.cookingBatch.findUnique({
      where: { id: batchId },
      select: {
        sampleStrategy: true,
        supplyBatchNo: true,
        menuDayId: true,
        ...mealCodeSelect,
        dishId: true,
        dishes: { select: { menuDishes: { select: { menuDayId: true } } } },
        BatchGroup: {
          select: {
            SupplyRound: { select: { schoolId: true, deliveryDate: true } },
          },
        },
      },
    });
    const round = batch?.BatchGroup.SupplyRound;
    if (!batch || !round) return null;
    const [round2, leftovers] = await Promise.all([
      db.supplyRound.findUnique({
        where: {
          schoolId_deliveryDate_batchNo: {
            schoolId: round.schoolId,
            deliveryDate: round.deliveryDate,
            batchNo: 2,
          },
        },
        select: { status: true },
      }),
      batch.dishId
        ? db.supplyRoundLeftover.findMany({
            where: {
              // Lô nấu chung: phần dư Đợt 1 của mọi thực đơn lô phục vụ.
              menuDayId: {
                in: [
                  batch.menuDayId,
                  ...batch.dishes.flatMap((dish) =>
                    dish.menuDishes.map((row) => row.menuDayId),
                  ),
                ],
              },
              ...mealCodeWhere(mealCodeOf(batch)),
              dishId: batch.dishId,
              supplyRound: {
                schoolId: round.schoolId,
                deliveryDate: round.deliveryDate,
                batchNo: 1,
              },
            },
            orderBy: { id: "asc" },
            select: {
              quantity: true,
              unit: true,
              releasedAt: true,
              ingredientLot: {
                select: {
                  lotCode: true,
                  DeliveryItem: {
                    select: {
                      ingredientNameSnapshot: true,
                      sourceFacilityNameSnapshot: true,
                    },
                  },
                },
              },
            },
          })
        : Promise.resolve([]),
    ]);
    return { batch, round2Status: round2?.status ?? null, leftovers };
  },
  async unfinalizedClasses(
    client: Tx,
    meal: MenuMealCode,
    schoolId: string,
    menuDate: Date,
  ) {
    const year = await client.schoolAcademicYear.findFirst({
      where: {
        schoolId,
        startDate: { lte: menuDate },
        endDate: { gte: menuDate },
      },
      select: { academicYear: true },
      orderBy: { startDate: "desc" },
    });
    return client.class.findMany({
      where: {
        AND: [
          classScopeForMenuDay(schoolId, meal.menuDayId),
          ...(year
            ? [
                {
                  OR: [
                    { academicYear: year.academicYear },
                    { academicYear: null },
                  ],
                },
              ]
            : []),
          {
            status: "ACTIVE",
            dailyMealPortions: {
              none: {
                mealDate: menuDate,
                ...mealCodeWhere(meal.mealType),
                status: "FINALIZED",
              },
            },
          },
        ],
      },
      select: { id: true, name: true },
      orderBy: [{ name: "asc" }, { id: "asc" }],
    });
  },
  /** Suất đã lập cho từng món của bữa thực đơn, theo dòng nối lô ↔ thực đơn (lô nấu chung chỉ tính phần của thực đơn). */
  async findMealDishPlans(client: Tx, meal: MenuMealCode) {
    const rows = await client.cookingBatchMenuDish.findMany({
      where: {
        ...menuMealCodeWhere(meal),
        CookingBatchDish: { CookingBatch: { status: { not: "CANCELLED" } } },
      },
      select: {
        dishId: true,
        plannedPortions: true,
        CookingBatchDish: {
          select: { CookingBatch: { select: { status: true } } },
        },
      },
    });
    return rows.map((row) => ({
      dishId: row.dishId,
      plannedPortions: row.plannedPortions,
      CookingBatch: row.CookingBatchDish.CookingBatch,
    }));
  },
  /** Các bữa thực đơn mà lô phục vụ (dòng nối); thực đơn chính đứng đầu. */
  async findBatchMeals(
    client: Tx,
    batch: { id: string; menuDayId: string } & MealCodeSource,
  ) {
    const rows = await client.cookingBatchMenuDish.findMany({
      where: { cookingBatchId: batch.id },
      select: { menuDayId: true, ...mealCodeSelect },
      orderBy: { menuDayId: "asc" },
    });
    const meals = new Map<string, MenuMealCode>();
    for (const row of [batch, ...rows]) {
      const mealType = mealCodeOf(row);
      meals.set(`${row.menuDayId}:${mealType}`, {
        menuDayId: row.menuDayId,
        mealType,
      });
    }
    return [...meals.values()];
  },
  allocationGradeRecipes(client: Tx, schoolId: string, dishIds: string[]) {
    return client.dish.findMany({
      where: { schoolId, id: { in: dishIds } },
      orderBy: { id: "asc" },
      select: {
        id: true,
        standardQuantity: true,
        gradeRecipes: {
          orderBy: { gradeId: "asc" },
          select: { gradeId: true, portionQuantity: true },
        },
        dishIngredientEntries: {
          orderBy: { ingredientEntryId: "asc" },
          where: { ingredientRole: "MAIN" },
          select: {
            requiredQuantity: true,
            unit: true,
            IngredientEntry: { select: { ingredientId: true } },
          },
        },
      },
    });
  },
  findPlanMeal(
    client: Tx,
    menuDayId: string,
    mealType: string,
    schoolId: string,
  ) {
    return client.menuDay.findFirst({
      where: { id: menuDayId, WeeklyMenu: { schoolId } },
      select: {
        WeeklyMenu: {
          select: { isSchoolWide: true, grades: { select: { gradeId: true } } },
        },
        menuDate: true,
        approvalStatus: true,
        // Gia vị chung của bữa: đã giữ kho riêng, không giữ thêm theo công thức từng món
        mealSeasonings: {
          where: mealCodeWhere(mealType),
          select: { ingredientEntryId: true },
        },
        menuDayDishes: {
          where: mealCodeWhere(mealType),
          orderBy: { dishId: "asc" },
          select: {
            dishId: true,
            schoolMealId: true,
            Dish: { select: { schoolId: true, status: true, name: true } },
            ingredients: {
              orderBy: { ingredientId: "asc" },
              include: {
                ingredient: {
                  select: {
                    name: true,
                    ingredientEntries: {
                      where: { schoolId },
                      select: { id: true, handlingType: true, wasteRate: true },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });
  },
  /** Lô phục vụ bữa của thực đơn: thực đơn chính hoặc có dòng nối tới thực đơn (cooking-batch-shared-planning). */
  listMealBatches(client: Tx, meal: MenuMealCode) {
    return client.cookingBatch.findMany({
      where: {
        AND: [mealCodeWhere(meal.mealType)],
        OR: [{ menuDayId: meal.menuDayId }, batchesServingMeal(meal)],
      },
      select: {
        ...kitchenDetailSelect,
        BatchGroup: {
          select: {
            ...kitchenDetailSelect.BatchGroup.select,
            supplyRoundId: true,
          },
        },
      },
      orderBy: { id: "asc" },
    });
  },
  hasRecipeAllergy(
    client: Tx,
    menuDate: Date,
    mealType: string,
    schoolId: string,
    entryIds: string[],
    menuDayId?: string,
  ) {
    return client.dailyAllergyPortion.findFirst({
      where: {
        DailyMealPortion: {
          mealDate: menuDate,
          ...mealCodeWhere(mealType),
          status: "FINALIZED",
          Class: menuDayId
            ? classScopeForMenuDay(schoolId, menuDayId)
            : { schoolId },
        },
        ingredientEntryId: { in: entryIds },
        portionCount: { gt: 0 },
      },
      select: { dailyMealPortionId: true },
    });
  },
  createPlanGroup(
    client: Tx,
    input: Prisma.CookingBatchGroupUncheckedCreateInput & {
      schoolMealId: string;
    },
  ) {
    return client.cookingBatchGroup.create({
      data: input,
      select: { id: true, batchCode: true },
    });
  },
  async createPlannedChild(
    client: Tx,
    input: Prisma.CookingBatchUncheckedCreateInput & { schoolMealId: string },
    lots: {
      dishId: string;
      ingredientLotId: string;
      quantityUsed: string;
      sampleQuantity?: string;
      unit: string;
    }[],
    /** Thực đơn lô phục vụ (cooking-batch-shared-planning); bỏ trống: chỉ thực đơn chính như PR 1. */
    menuDishes?: {
      dishId: string;
      menuDayId: string;
      schoolMealId: string;
      plannedPortions: Prisma.Decimal | string | number;
    }[],
  ) {
    if (
      lots.length > 0 &&
      typeof client.ingredientLot?.findMany === "function"
    ) {
      const lotIds = [...new Set(lots.map((lot) => lot.ingredientLotId))];
      const lotRows = await client.ingredientLot.findMany({
        where: { id: { in: lotIds } },
        select: {
          sourceFacilityId: true,
          DeliveryItem: { select: { sourceFacilityId: true } },
        },
      });
      const sourceFacilityIds = lotRows
        .map(
          (row) =>
            row.sourceFacilityId ?? row.DeliveryItem?.sourceFacilityId ?? null,
        )
        .filter((id): id is string => Boolean(id));
      await assertSourceFacilitiesNotSuspended(
        client,
        sourceFacilityIds,
        "đưa lô nguyên liệu vào mẻ nấu",
      );
    }
    const child = await client.cookingBatch.create({
      data: input,
      select: {
        id: true,
        menuDayId: true,
        plannedPortions: true,
        dishes: {
          select: { dishId: true, plannedPortions: true },
        },
      },
    });
    // Bảng nối lô ↔ thực đơn (cooking-batch-menu-dishes): mặc định lô phục vụ đúng thực đơn chính.
    await client.cookingBatchMenuDish.createMany({
      data: menuDishes?.length
        ? menuDishes.map((row) => ({ ...row, cookingBatchId: child.id }))
        : child.dishes.map((dish) => ({
            cookingBatchId: child.id,
            dishId: dish.dishId,
            menuDayId: child.menuDayId,
            schoolMealId: input.schoolMealId,
            plannedPortions: dish.plannedPortions ?? child.plannedPortions ?? 0,
          })),
    });
    // Dish rows must exist before the new composite lot FK can be satisfied.
    await client.cookingBatchLot.createMany({
      data: lots.map((lot) => ({ ...lot, cookingBatchId: child.id })),
    });
    return client.cookingBatch.findUniqueOrThrow({
      where: { id: child.id },
      select: kitchenDetailSelect,
    });
  },
  findGroup(client: Tx, id: string, schoolId: string) {
    return client.cookingBatchGroup.findFirst({
      where: { id, schoolId },
      select: {
        id: true,
        batchCode: true,
        menuDayId: true,
        ...mealCodeSelect,
        createdAt: true,
        cookingBatches: {
          select: kitchenDetailSelect,
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        },
      },
    });
  },
  /** Thực đơn đã duyệt của trường trong ngày, kèm món và các lô nấu/mẫu lưu của từng món. */
  findDayProgress(client: Tx, schoolId: string, menuDate: Date) {
    return client.menuDay.findMany({
      where: {
        menuDate,
        approvalStatus: "APPROVED",
        WeeklyMenu: { schoolId },
      },
      orderBy: [{ weeklyMenuId: "asc" }],
      select: {
        id: true,
        WeeklyMenu: {
          select: {
            id: true,
            isSchoolWide: true,
            grades: {
              select: { grade: { select: { id: true, name: true } } },
            },
          },
        },
        menuDayDishes: {
          orderBy: [{ displayOrder: "asc" }, { dishId: "asc" }],
          select: {
            ...mealCodeSelect,
            dishId: true,
            Dish: { select: { name: true } },
            // Nhóm suất chứa món: món chỉ của suất riêng mà khối không có suất thì không tính tiến độ.
            portionGroups: {
              select: {
                portionGroup: {
                  select: {
                    isDefault: true,
                    dailyPortions: { select: { portionCount: true } },
                  },
                },
              },
            },
            // Lô phục vụ món của thực đơn này (bảng nối), kể cả lô nấu chung với khối khác.
            cookingBatchMenuDishes: {
              select: {
                CookingBatchDish: {
                  select: {
                    CookingBatch: { select: { status: true } },
                    retainedFoodSamples: { select: { id: true } },
                  },
                },
              },
            },
          },
        },
      },
    });
  },
  findSchoolMeals(client: Tx, schoolId: string) {
    return client.schoolMeal.findMany({
      where: { schoolId },
      select: schoolMealSelect,
    });
  },
  findSchoolContext(client: Tx, schoolId: string) {
    return client.school.findFirst({
      where: { id: schoolId, status: "ACTIVE" },
      select: {
        id: true,
        name: true,
        cookingMode: true,
        grades: {
          select: { id: true, name: true },
          orderBy: [{ name: "asc" }, { id: "asc" }],
        },
        schoolMeals: {
          where: { deletedAt: null, isActive: true },
          orderBy: [{ sortOrder: "asc" }, { code: "asc" }],
          select: {
            ...schoolMealSelect,
            servingEnd: true,
          },
        },
        academicYears: {
          select: {
            id: true,
            academicYear: true,
            startDate: true,
            endDate: true,
            holidays: true,
          },
          orderBy: [{ startDate: "desc" }, { id: "asc" }],
        },
      },
    });
  },
  findBatch(
    client: Tx,
    id: string,
    whereScope?: Prisma.CookingBatchWhereInput,
  ) {
    return client.cookingBatch.findFirst({
      where: whereScope ? { AND: [whereScope, { id }] } : { id },
      select: kitchenDetailSelect,
    });
  },

  findBatchesPaged(
    client: Tx,
    query: KitchenFilterValues,
    scope: Prisma.CookingBatchWhereInput,
  ) {
    return client.cookingBatch.findMany({
      where: kitchenFilterWhere(query, scope),
      select: kitchenListSelect,
      skip: (query.page - 1) * query.limit,
      take: query.limit,
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    });
  },

  countBatches(
    client: Tx,
    query: KitchenFilterValues,
    scope: Prisma.CookingBatchWhereInput,
  ) {
    const where = kitchenFilterWhere(query, scope);
    return client.cookingBatch.count({ where });
  },

  groupBatchStatus(
    client: Tx,
    query: KitchenFilterValues,
    scope: Prisma.CookingBatchWhereInput,
  ) {
    const where = kitchenFilterWhere(query, scope);
    return client.cookingBatch.groupBy({
      by: ["status"],
      where,
      _count: true,
    });
  },

  groupSampleStatus(
    client: Tx,
    query: KitchenFilterValues,
    scope: Prisma.CookingBatchWhereInput,
  ) {
    const where = kitchenFilterWhere(query, scope);
    return client.retainedFoodSample.groupBy({
      by: ["status"],
      where: { CookingBatch: where },
      _count: true,
    });
  },

  countPendingSamples(
    client: Tx,
    query: KitchenFilterValues,
    scope: Prisma.CookingBatchWhereInput,
  ) {
    const where = kitchenFilterWhere(query, scope);
    return client.cookingBatch.count({
      where: {
        AND: [
          where,
          {
            status: "COMPLETED",
            dishes: { some: { retainedFoodSamples: { none: {} } } },
          },
        ],
      },
    });
  },
};

export type KitchenDayProgressRow = Awaited<
  ReturnType<typeof kitchenRepository.findDayProgress>
>[number];
