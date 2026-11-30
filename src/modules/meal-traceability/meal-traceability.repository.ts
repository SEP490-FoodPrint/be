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
  cookingBatches: ProgressiveCookingBatchRecord[];
  deliveries: ProgressiveDayDeliveryRecord[];
}

export const mealTraceabilityRepository = {
  async findGradeAllocationRecords(params: {
    gradeId: string;
    date: string;
    mealType: "LUNCH" | "AFTERNOON";
    schoolCode?: string;
  }): Promise<MealAllocationTraceRecord[]> {
    const prisma = await getPrisma();
    return prisma.mealAllocation.findMany({
      where: {
        status: { not: "CANCELLED" },
        DailyMealPortion: {
          is: {
            mealDate: new Date(`${params.date}T00:00:00.000Z`),
            mealType: params.mealType,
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
    mealType: "LUNCH" | "AFTERNOON";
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

    const [menuDays, deliveries] = await Promise.all([
      prisma.menuDay.findMany({
        where: {
          menuDate: targetDate,
          WeeklyMenu: { ...weeklyScope, status: "APPROVED" },
        },
        include: {
          WeeklyMenu: { select: { isSchoolWide: true } },
          menuDayDishes: {
            where: { mealType: params.mealType },
            orderBy: [{ displayOrder: "asc" }, { dishId: "asc" }],
            include: {
              Dish: { include: { schoolCategory: true } },
              ingredients: { select: { ingredientId: true } },
            },
          },
        },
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
    const preferredDishIds = (preferredMenuDay?.menuDayDishes ?? []).map(
      (mdd) => mdd.dishId,
    );
    // Mẻ dùng chung không tách theo khối: tìm theo các món thuộc thực đơn khối trong ngày/bữa
    // (đồng thời giữ tương thích với mẻ cũ gắn thẳng vào menuDay của khối nếu chưa có dishId lọc).
    const cookingBatches = await prisma.cookingBatch.findMany({
      where: {
        status: { not: "CANCELLED" },
        mealType: params.mealType,
        MenuDay: {
          menuDate: targetDate,
          WeeklyMenu: preferredDishIds.length
            ? { schoolId: grade.school.id }
            : weeklyScope,
        },
        ...(preferredDishIds.length
          ? { dishes: { some: { dishId: { in: preferredDishIds } } } }
          : {}),
      },
      include: cookingBatchTraceInclude,
      orderBy: [{ batchCode: "asc" }, { id: "asc" }],
    });

    return {
      school: grade.school,
      grade: { id: grade.id, name: grade.name },
      menuDayDishes: (preferredMenuDay?.menuDayDishes ?? []).map((mdd) => ({
        dishId: mdd.dishId,
        dishName: mdd.Dish.name,
        dishCategory: mdd.Dish.schoolCategory?.name ?? null,
        ingredientIds: mdd.ingredients.map((i) => i.ingredientId),
      })),
      cookingBatches,
      deliveries,
    };
  },
};
