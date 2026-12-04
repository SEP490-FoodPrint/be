import { mealCodeWhere, mealNameSelect } from "../../utils/school-meal-code";
import type { Prisma } from "../../generated/prisma/client";
import { getPrisma } from "../../utils/database";

const deliveryTraceInclude = {
  inspectionRoles: {
    select: {
      tier: true,
      Role: { select: { code: true } },
    },
  },
  School: {
    select: {
      deliveryInspectionRoles: {
        select: {
          tier: true,
          Role: { select: { code: true } },
        },
      },
    },
  },
  SupplyRequest: {
    select: { batchNo: true, orderType: true },
  },
  Supplier: {
    include: {
      supplierCertifications: {
        where: { status: "ACTIVE" },
        orderBy: { certificationType: "asc" },
      },
    },
  },
  deliveryApprovals: {
    include: {
      Role: { select: { code: true, name: true } },
    },
    orderBy: { decidedAt: "asc" },
  },
} satisfies Prisma.DeliveryInclude;

const cookingBatchTraceInclude = {
  schoolMeal: mealNameSelect,
  completedByUser: { select: { fullName: true } },
  dishes: {
    include: {
      Dish: {
        include: {
          schoolCategory: true,
        },
      },
      retainedFoodSamples: {
        include: {
          storageUnit: {
            select: {
              code: true,
              name: true,
              location: true,
              temperatureRange: true,
            },
          },
        },
      },
    },
  },
  cookingBatchLots: {
    include: {
      IngredientLot: {
        include: {
          SourceFacility: true,
          DeliveryItem: {
            include: {
              Ingredient: { select: { name: true } },
              SourceFacility: true,
              Delivery: {
                include: deliveryTraceInclude,
              },
            },
          },
        },
      },
    },
  },
} satisfies Prisma.CookingBatchInclude;

export const mealAllocationTraceInclude = {
  DailyMealPortion: {
    include: {
      schoolMeal: mealNameSelect,
      Class: {
        include: {
          School: true,
          grade: { select: { id: true, name: true } },
        },
      },
    },
  },
  mealAllocationBatches: {
    include: {
      materials: true,
      CookingBatch: {
        include: cookingBatchTraceInclude,
      },
    },
  },
} satisfies Prisma.MealAllocationInclude;

const dayDeliveryTraceInclude = {
  ...deliveryTraceInclude,
  deliveryItems: {
    include: {
      Ingredient: { select: { id: true, name: true } },
      SourceFacility: true,
      ingredientLots: {
        include: {
          SourceFacility: true,
        },
      },
    },
  },
} satisfies Prisma.DeliveryInclude;

export type MealAllocationTraceRecord = Prisma.MealAllocationGetPayload<{
  include: typeof mealAllocationTraceInclude;
}>;

export type ProgressiveCookingBatchRecord = Prisma.CookingBatchGetPayload<{
  include: typeof cookingBatchTraceInclude;
}>;

export type ProgressiveDayDeliveryRecord = Prisma.DeliveryGetPayload<{
  include: typeof dayDeliveryTraceInclude;
}>;

export interface ProgressiveGradeContext {
  school: {
    id: string;
    name: string;
    code: string | null;
    address: string | null;
  };
  grade: {
    id: string;
    name: string;
  };
  menuDayDishes: Array<{
    dishId: string;
    dishName: string;
    dishCategory: string | null;
    ingredientIds: string[];
  }>;
  mealName: string | null;
  cookingBatches: ProgressiveCookingBatchRecord[];
  deliveries: ProgressiveDayDeliveryRecord[];
}

export const mealTraceabilityRepository = {
  async findGradeAllocationRecords(params: {
    gradeId: string;
    date: string;
    mealType: string;
    schoolCode?: string;
  }): Promise<MealAllocationTraceRecord[]> {
    const prisma = await getPrisma();
    return prisma.mealAllocation.findMany({
      where: {
        status: { not: "CANCELLED" },
        DailyMealPortion: {
          is: {
            mealDate: new Date(`${params.date}T00:00:00.000Z`),
            ...mealCodeWhere(params.mealType),
            Class: {
              gradeId: params.gradeId,
              ...(params.schoolCode
                ? {
                    School: {
                      code: {
                        equals: params.schoolCode.trim(),
                        mode: "insensitive" as const,
                      },
                    },
                  }
                : {}),
            },
          },
        },
      },
      include: mealAllocationTraceInclude,
      orderBy: { id: "asc" },
    });
  },

  /**
   * Truy xuất theo từng chặng đã hoàn thành (NCC xuất hàng / kiểm nhận / nấu / lưu mẫu)
   * ngay cả khi chưa phân bổ suất ăn (`MealAllocation`).
   */
  async findProgressiveGradeContext(params: {
    gradeId: string;
    date: string;
    mealType: string;
    schoolCode?: string;
  }): Promise<ProgressiveGradeContext | null> {
    const prisma = await getPrisma();
    const grade = await prisma.schoolGrade.findFirst({
      where: {
        id: params.gradeId,
        school: {
          status: "ACTIVE",
          ...(params.schoolCode
            ? {
                code: {
                  equals: params.schoolCode.trim(),
                  mode: "insensitive" as const,
                },
              }
            : {}),
        },
      },
      select: {
        id: true,
        name: true,
        school: {
          select: { id: true, name: true, code: true, address: true },
        },
      },
    });
    if (!grade) return null;

    const targetDate = new Date(`${params.date}T00:00:00.000Z`);
    const nextDay = new Date(targetDate.getTime() + 24 * 60 * 60 * 1000);
    const weeklyScope: Prisma.WeeklyMenuWhereInput = {
      schoolId: grade.school.id,
      OR: [{ isSchoolWide: true }, { grades: { some: { gradeId: grade.id } } }],
    };

    const [menuDays, cookingBatches, deliveries] = await Promise.all([
      prisma.menuDay.findMany({
        where: {
          menuDate: targetDate,
          WeeklyMenu: { ...weeklyScope, status: "APPROVED" },
        },
        include: {
          WeeklyMenu: { select: { isSchoolWide: true } },
          menuDayDishes: {
            where: mealCodeWhere(params.mealType),
            orderBy: [{ displayOrder: "asc" }, { dishId: "asc" }],
            include: {
              Dish: { include: { schoolCategory: true } },
              schoolMeal: mealNameSelect,
              ingredients: { select: { ingredientId: true } },
            },
          },
        },
      }),
      prisma.cookingBatch.findMany({
        where: {
          ...mealCodeWhere(params.mealType),
          serviceDate: targetDate,
          // Lô phục vụ thực đơn của khối (bảng nối), kể cả lô nấu chung với khối khác.
          dishes: {
            some: {
              menuDishes: {
                some: { MenuDayDish: { MenuDay: { WeeklyMenu: weeklyScope } } },
              },
            },
          },
        },
        include: cookingBatchTraceInclude,
        orderBy: [{ batchCode: "asc" }, { id: "asc" }],
      }),
      prisma.delivery.findMany({
        where: {
          schoolId: grade.school.id,
          status: { not: "CANCELLED" },
          OR: [
            { SupplyRequest: { requestedDeliveryDate: targetDate } },
            {
              supplyRequestId: null,
              expectedArrivalAt: { gte: targetDate, lt: nextDay },
            },
          ],
        },
        include: dayDeliveryTraceInclude,
        orderBy: [{ expectedArrivalAt: "asc" }, { id: "asc" }],
      }),
    ]);

    // Ưu tiên thực đơn riêng của khối trước thực đơn toàn trường
    const preferredMenuDay =
      menuDays.find((d) => !d.WeeklyMenu.isSchoolWide) ?? menuDays[0] ?? null;

    return {
      school: grade.school,
      grade: { id: grade.id, name: grade.name },
      menuDayDishes: (preferredMenuDay?.menuDayDishes ?? []).map((mdd) => ({
        dishId: mdd.dishId,
        dishName: mdd.Dish.name,
        dishCategory: mdd.Dish.schoolCategory?.name ?? null,
        ingredientIds: mdd.ingredients.map((i) => i.ingredientId),
      })),
      mealName:
        preferredMenuDay?.menuDayDishes[0]?.schoolMeal.name ??
        cookingBatches[0]?.schoolMeal.name ??
        null,
      cookingBatches,
      deliveries,
    };
  },
};
