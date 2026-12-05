import { portionsOrNull } from "../../utils/portions";
import type { Prisma } from "../../generated/prisma/client";
import {
  mealCodeSelect,
  mealCodeWhere,
  type MealCodeSource,
} from "../../utils/school-meal-code";
import { measurementUnitRepository } from "../measurement-unit/measurement-unit.repository";
import { normalizedUnitText } from "../measurement-unit/measurement-unit.validation";

export async function readAllocationDay(
  tx: Prisma.TransactionClient,
  schoolId: string,
  date: Date,
  mealType?: string,
) {
  const mealWhere = mealType === undefined ? {} : mealCodeWhere(mealType);
  const [menus, batches, demands, schoolMeals] = await Promise.all([
    tx.menuDay.findMany({
      where: {
        menuDate: date,
        WeeklyMenu: { schoolId },
        approvalStatus: "APPROVED",
      },
      orderBy: { id: "asc" },
      select: {
        id: true,
        WeeklyMenu: {
          select: {
            isSchoolWide: true,
            grades: {
              orderBy: { gradeId: "asc" },
              select: {
                gradeId: true,
                grade: {
                  select: {
                    name: true,
                    classes: {
                      where: { status: "ACTIVE" },
                      take: 1,
                      select: { id: true },
                    },
                  },
                },
              },
            },
          },
        },
        mealSeasonings: {
          where: mealWhere,
          select: {
            ...mealCodeSelect,
            ingredientEntry: {
              select: {
                ingredientId: true,
                Ingredient: { select: { name: true } },
              },
            },
          },
        },
        menuDayDishes: {
          where: mealWhere,
          select: {
            dishId: true,
            ...mealCodeSelect,
            Dish: { select: { name: true } },
            ingredients: {
              select: {
                ingredientId: true,
                ingredient: { select: { name: true } },
              },
            },
          },
          orderBy: [
            { schoolMeal: { sortOrder: "asc" } },
            { schoolMeal: { code: "asc" } },
            { dishId: "asc" },
          ],
        },
        portionGroups: {
          where: mealWhere,
          orderBy: { id: "asc" },
          select: {
            id: true,
            ...mealCodeSelect,
            isDefault: true,
            dishes: { orderBy: { dishId: "asc" }, select: { dishId: true } },
          },
        },
      },
    }),
    tx.cookingBatch.findMany({
      where: { ...mealWhere, schoolId, serviceDate: date },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: {
        id: true,
        batchCode: true,
        batchNumber: true,
        menuDayId: true,
        ...mealCodeSelect,
        status: true,
        completedAt: true,
        plannedPortions: true,
        supplyBatchNo: true,
        note: true,
        cookingBatchLots: {
          orderBy: { ingredientLotId: "asc" },
          select: {
            dishId: true,
            ingredientLotId: true,
            quantityUsed: true,
            IngredientLot: {
              select: {
                DeliveryItem: {
                  select: {
                    ingredientId: true,
                    Ingredient: { select: { name: true } },
                  },
                },
              },
            },
            unit: true,
          },
        },
        dishes: {
          orderBy: { dishId: "asc" },
          select: {
            dishId: true,
            plannedPortions: true,
            allocationRecipeSnapshot: true,
            menuDishes: {
              orderBy: { menuDayId: "asc" },
              select: { menuDayId: true, plannedPortions: true },
            },
            retainedFoodSamples: { take: 1, select: { id: true } },
            mealAllocationBatches: {
              orderBy: { mealAllocationId: "asc" },
              select: {
                MealAllocation: { select: { dailyMealPortionId: true } },
              },
            },
          },
        },
      },
    }),
    tx.dailyMealPortion.findMany({
      where: { ...mealWhere, mealDate: date, Class: { schoolId } },
      orderBy: { id: "asc" },
      select: {
        id: true,
        ...mealCodeSelect,
        totalPortions: true,
        status: true,
        Class: {
          select: {
            id: true,
            name: true,
            gradeId: true,
            grade: { select: { name: true } },
          },
        },
        portionGroups: {
          orderBy: { portionGroupId: "asc" },
          select: { portionGroupId: true, portionCount: true },
        },
        dailyAllergyPortions: {
          where: { portionCount: { gt: 0 } },
          orderBy: [{ groupNo: "asc" }, { ingredientEntryId: "asc" }],
          select: {
            groupNo: true,
            ingredientEntryId: true,
            portionCount: true,
            IngredientEntry: {
              select: {
                ingredientId: true,
                Ingredient: { select: { name: true } },
              },
            },
          },
        },
        MealAllocation: {
          select: {
            id: true,
            status: true,
            distributedAt: true,
            mealAllocationBatches: {
              select: {
                cookingBatchId: true,
                dishId: true,
                allocatedPortions: true,
                allocationVersion: true,
                theoreticalPortions: true,
                materials: { orderBy: { ingredientLotId: "asc" } },
              },
              orderBy: [{ cookingBatchId: "asc" }, { dishId: "asc" }],
            },
          },
        },
      },
    }),
    tx.schoolMeal.findMany({
      // Dữ liệu lịch sử có thể tham chiếu bữa đã xóa mềm.
      where: { schoolId },
      orderBy: [{ sortOrder: "asc" }, { code: "asc" }],
      select: { code: true, name: true, sortOrder: true },
    }),
  ]);
  return {
    menus,
    schoolMeals,
    // Số suất mẻ là numeric(20,2) (TASK-10 v8); phân bổ tính bằng số thực làm tròn 0,01.
    batches: batches.map((batch) => ({
      ...batch,
      plannedPortions: portionsOrNull(batch.plannedPortions),
      dishes: batch.dishes.map(({ menuDishes, ...dish }) => ({
        ...dish,
        plannedPortions: portionsOrNull(dish.plannedPortions),
        // Dữ liệu giả lập cũ có thể thiếu dòng nối: khi đó không thêm trường (coi như lô chỉ phục vụ thực đơn chính).
        ...((menuDishes as typeof menuDishes | undefined)
          ? {
              menuDishes: menuDishes.map((row) => ({
                menuDayId: row.menuDayId,
                plannedPortions: row.plannedPortions.toNumber(),
              })),
            }
          : {}),
      })),
    })),
    demands: demands.map((demand) => ({
      ...demand,
      MealAllocation: demand.MealAllocation
        ? {
            ...demand.MealAllocation,
            mealAllocationBatches:
              demand.MealAllocation.mealAllocationBatches.map((row) => ({
                ...row,
                allocatedPortions: row.allocatedPortions.toNumber(),
              })),
          }
        : null,
    })),
  };
}

type RawAllocationDay = Awaited<ReturnType<typeof readAllocationDay>>;
type WithMealCode<Row> = Omit<Row, keyof MealCodeSource> & MealCodeSource;
type RawDemand = RawAllocationDay["demands"][number];
type RawRow = NonNullable<
  RawDemand["MealAllocation"]
>["mealAllocationBatches"][number];
type CompatibleRow = Omit<
  RawRow,
  "allocationVersion" | "theoreticalPortions" | "materials"
> &
  Partial<
    Pick<RawRow, "allocationVersion" | "theoreticalPortions" | "materials">
  >;
export type AllocationDay = Omit<
  RawAllocationDay,
  "menus" | "demands" | "batches" | "schoolMeals"
> & {
  schoolMeals?: RawAllocationDay["schoolMeals"];
  batches: (Omit<
    WithMealCode<RawAllocationDay["batches"][number]>,
    "cookingBatchLots" | "dishes" | "supplyBatchNo"
  > & {
    /** Mẻ do luồng đợt giao lập (1|2); null/thiếu với mẻ lập thủ công cũ. */
    supplyBatchNo?: number | null;
    cookingBatchLots?: (Omit<
      RawAllocationDay["batches"][number]["cookingBatchLots"][number],
      "IngredientLot"
    > &
      Partial<
        Pick<
          RawAllocationDay["batches"][number]["cookingBatchLots"][number],
          "IngredientLot"
        >
      >)[];
    dishes: (Omit<
      RawAllocationDay["batches"][number]["dishes"][number],
      "allocationRecipeSnapshot" | "menuDishes"
    > & {
      allocationRecipeSnapshot?: Prisma.JsonValue;
      /** Thực đơn lô phục vụ (bảng nối); thiếu thì coi như chỉ thực đơn chính. */
      menuDishes?: { menuDayId: string; plannedPortions: number }[];
    })[];
  })[];
  menus: (Omit<
    RawAllocationDay["menus"][number],
    "WeeklyMenu" | "portionGroups" | "mealSeasonings" | "menuDayDishes"
  > & {
    mealSeasonings?: WithMealCode<
      RawAllocationDay["menus"][number]["mealSeasonings"][number]
    >[];
    menuDayDishes: (Omit<
      WithMealCode<RawAllocationDay["menus"][number]["menuDayDishes"][number]>,
      "ingredients"
    > & {
      ingredients?: RawAllocationDay["menus"][number]["menuDayDishes"][number]["ingredients"];
    })[];
    WeeklyMenu?: Omit<
      NonNullable<RawAllocationDay["menus"][number]["WeeklyMenu"]>,
      "grades"
    > & {
      grades: {
        gradeId: string;
        grade: { name: string; classes?: { id: string }[] };
      }[];
    };
    portionGroups: (Omit<
      WithMealCode<RawAllocationDay["menus"][number]["portionGroups"][number]>,
      "dishes"
    > & { dishes?: { dishId: string }[] })[];
  })[];
  demands: (Omit<
    WithMealCode<RawAllocationDay["demands"][number]>,
    "Class" | "MealAllocation" | "dailyAllergyPortions"
  > & {
    dailyAllergyPortions: (Pick<
      RawDemand["dailyAllergyPortions"][number],
      "ingredientEntryId"
    > &
      Partial<RawDemand["dailyAllergyPortions"][number]>)[];
    MealAllocation:
      | (Omit<
          NonNullable<RawDemand["MealAllocation"]>,
          "mealAllocationBatches" | "distributedAt"
        > & {
          distributedAt?: Date | null;
          mealAllocationBatches: CompatibleRow[];
        })
      | null;
    Class: {
      id: string;
      name: string;
      gradeId?: string | null;
      grade?: { name: string } | null;
    };
  })[];
};

export async function confirmAllocationDistribution(
  tx: Prisma.TransactionClient,
  schoolId: string,
  date: Date,
  mealType: string,
  allocationIds: string[],
  actorId: string,
  distributedAt: Date,
) {
  return tx.mealAllocation.updateMany({
    where: {
      id: { in: allocationIds },
      status: "ALLOCATED",
      DailyMealPortion: {
        mealDate: date,
        ...mealCodeWhere(mealType),
        Class: { schoolId },
      },
    },
    data: {
      status: "DISTRIBUTED",
      distributedAt,
      distributedByUserId: actorId,
    },
  });
}

interface AllocationChange {
  demandId: string;
  allocationId?: string;
  rows: { cookingBatchId: string; dishId: string; allocatedPortions: number }[];
}

export async function writeAllocationDay(
  tx: Prisma.TransactionClient,
  actorId: string,
  schoolId: string,
  date: Date,
  changes: AllocationChange[],
) {
  for (const change of changes) {
    const { allocationId } = change;
    if (allocationId) {
      await tx.mealAllocation.update({
        where: {
          id: allocationId,
          status: "ALLOCATED",
          DailyMealPortion: {
            id: change.demandId,
            mealDate: date,
            Class: { schoolId },
          },
        },
        data: { mealAllocationBatches: { deleteMany: {} } },
      });
      if (change.rows.length) {
        await tx.mealAllocationBatch.createMany({
          data: change.rows.map((row) => ({
            ...row,
            mealAllocationId: allocationId,
          })),
        });
      }
    } else {
      await tx.mealAllocation.create({
        data: {
          DailyMealPortion: {
            connect: {
              id: change.demandId,
              mealDate: date,
              Class: { schoolId },
            },
          },
          createdByUser: { connect: { id: actorId } },
          mealAllocationBatches: { createMany: { data: change.rows } },
        },
      });
    }
  }
}

export async function readMaterialAllocationData(
  tx: Prisma.TransactionClient,
  schoolId: string,
  date: Date,
  mealType: string,
) {
  const day = await readAllocationDay(tx, schoolId, date, mealType);
  const mealWhere = mealCodeWhere(mealType);
  const batches = await tx.cookingBatch.findMany({
    where: { ...mealWhere, schoolId, serviceDate: date },
    orderBy: [{ batchNumber: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      menuDayId: true,
      batchNumber: true,
      status: true,
      supplyBatchNo: true,
      MenuDay: {
        select: {
          menuDayDishes: {
            where: mealWhere,
            select: {
              dishId: true,
              ingredients: {
                orderBy: { ingredientId: "asc" },
                select: {
                  ingredientId: true,
                  quantityPerPortion: true,
                  unit: true,
                },
              },
            },
          },
        },
      },
      dishes: {
        select: {
          dishId: true,
          allocationRecipeSnapshot: true,
          // Lô nấu chung: suất từng thực đơn (giới hạn phân bổ theo khối) và định mức dự phòng theo thực đơn.
          menuDishes: {
            orderBy: { menuDayId: "asc" },
            select: {
              menuDayId: true,
              plannedPortions: true,
              MenuDayDish: {
                select: {
                  ingredients: {
                    orderBy: { ingredientId: "asc" },
                    select: {
                      ingredientId: true,
                      quantityPerPortion: true,
                      unit: true,
                    },
                  },
                },
              },
            },
          },
          Dish: {
            select: {
              standardQuantity: true,
              standardUnit: true,
              gradeRecipes: {
                orderBy: { gradeId: "asc" },
                select: { gradeId: true, portionQuantity: true },
              },
              dishIngredientEntries: {
                where: { ingredientRole: "MAIN" },
                orderBy: { ingredientEntryId: "asc" },
                select: {
                  requiredQuantity: true,
                  unit: true,
                  IngredientEntry: { select: { ingredientId: true } },
                },
              },
            },
          },
          retainedFoodSamples: { select: { id: true }, take: 1 },
        },
      },
      cookingBatchLots: {
        orderBy: { ingredientLotId: "asc" },
        select: {
          dishId: true,
          ingredientLotId: true,
          quantityUsed: true,
          unit: true,
          IngredientLot: {
            select: {
              DeliveryItem: {
                select: {
                  Ingredient: { select: { name: true } },
                  IngredientEntry: {
                    select: {
                      ingredientId: true,
                      handlingType: true,
                      wasteRate: true,
                    },
                  },
                  SupplyRequestItem: {
                    select: {
                      IngredientEntry: {
                        select: {
                          ingredientId: true,
                          handlingType: true,
                          wasteRate: true,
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
  });
  const allocations = await tx.mealAllocation.findMany({
    where: {
      DailyMealPortion: { mealDate: date, ...mealWhere, Class: { schoolId } },
    },
    orderBy: { id: "asc" },
    select: {
      id: true,
      dailyMealPortionId: true,
      status: true,
      mealAllocationBatches: {
        orderBy: [{ cookingBatchId: "asc" }, { dishId: "asc" }],
        include: { materials: { orderBy: { ingredientLotId: "asc" } } },
      },
    },
  });
  const standardUnitAliases = [
    ...new Set(
      batches.flatMap((batch) =>
        batch.dishes.flatMap(({ Dish }) =>
          Dish?.standardUnit ? [normalizedUnitText(Dish.standardUnit)] : [],
        ),
      ),
    ),
  ];
  const unitGroups = standardUnitAliases.length
    ? await measurementUnitRepository.findAliasGroups(tx, standardUnitAliases)
    : [];
  const countStandardUnits = unitGroups
    .filter(({ group }) => group === "COUNT")
    .map(({ alias }) => alias)
    .sort();
  return { day, batches, allocations, countStandardUnits };
}

export async function writeMaterialAllocation(
  tx: Prisma.TransactionClient,
  schoolId: string,
  date: Date,
  actorId: string,
  entries: import("./material-allocation").MaterialEntry[],
  allocations: { id: string; dailyMealPortionId: string; status: string }[],
) {
  const demandIds = [...new Set(entries.map((entry) => entry.demandId))];
  await tx.mealAllocationBatch.deleteMany({
    where: {
      mealAllocationId: {
        in: allocations
          .filter((row) => row.status === "ALLOCATED")
          .map((row) => row.id),
      },
      MealAllocation: {
        status: "ALLOCATED",
        DailyMealPortion: { mealDate: date, Class: { schoolId } },
      },
    },
  });
  for (const demandId of demandIds) {
    const existing = allocations.find(
      (row) => row.dailyMealPortionId === demandId,
    );
    if (existing && existing.status !== "ALLOCATED")
      throw new Error("Locked allocation");
    const allocation =
      existing ??
      (await tx.mealAllocation.create({
        data: {
          DailyMealPortion: {
            connect: { id: demandId, mealDate: date, Class: { schoolId } },
          },
          createdByUser: { connect: { id: actorId } },
        },
        select: { id: true },
      }));
    for (const entry of entries.filter(
      (entry) => entry.demandId === demandId,
    )) {
      await tx.mealAllocationBatch.create({
        data: {
          mealAllocationId: allocation.id,
          cookingBatchId: entry.batchId,
          dishId: entry.dishId,
          allocatedPortions: entry.allocatedPortions,
          allocationVersion: 2,
          theoreticalPortions: entry.theoreticalPortions,
          materials: {
            create: entry.materials.map((material) => ({
              ingredientLotId: material.ingredientLotId,
              ingredientId: material.ingredientId,
              quantity: material.quantity,
              quantityPerPortion: material.quantityPerPortion,
              unit: material.unit,
            })),
          },
        },
      });
    }
  }
}
