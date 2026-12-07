import type { Prisma } from "../../generated/prisma/client";
import { vietnamToday } from "../../utils/date-time";
import {
  excludedCookingStatuses,
  unusedOrderStatuses,
} from "../class/class-meal-lock";

type Tx = Prisma.TransactionClient;

export function readIngredientOrderDays(
  tx: Tx,
  today: Date,
  scope: { schoolId?: string; entryId?: string; ingredientIds?: string[] },
) {
  return tx.supplyRequest.findMany({
    where: {
      requestedDeliveryDate: { gte: today },
      schoolId: scope.schoolId,
      status: { notIn: [...unusedOrderStatuses] },
      supplyRequestItems: {
        some: {
          ingredientEntryId: scope.entryId,
          IngredientEntry: scope.ingredientIds
            ? { ingredientId: { in: scope.ingredientIds } }
            : undefined,
        },
      },
    },
    select: { schoolId: true, requestedDeliveryDate: true },
    distinct: ["schoolId", "requestedDeliveryDate"],
    orderBy: { requestedDeliveryDate: "asc" },
  });
}

export async function readOpenDeliveryDay(
  tx: Tx,
  scope: { schoolId?: string; ingredientIds?: string[]; today?: Date },
) {
  const rows = await tx.delivery.findMany({
    where: {
      schoolId: scope.schoolId,
      deliveryItems: scope.ingredientIds
        ? { some: { ingredientId: { in: scope.ingredientIds } } }
        : undefined,
      status: { notIn: ["RECEIVED", "REJECTED", "CANCELLED"] },
    },
    select: {
      deliveryNo: true,
      SupplyRequest: { select: { requestedDeliveryDate: true } },
      expectedArrivalAt: true,
      arrivedAt: true,
      createdAt: true,
    },
  });
  const dates = rows.map((row) => ({
    deliveryNo: row.deliveryNo,
    day:
      row.SupplyRequest?.requestedDeliveryDate ??
      vietnamToday(row.expectedArrivalAt ?? row.arrivedAt ?? row.createdAt),
  }));
  return (
    dates
      .filter(({ day }) => !scope.today || day >= scope.today)
      .sort((a, b) => a.day.getTime() - b.day.getTime())[0] ?? null
  );
}

export function readWasteRateBatchDays(
  tx: Tx,
  schoolId: string,
  ingredientEntryId: string,
  today: Date,
) {
  const recipe = { dishIngredientEntries: { some: { ingredientEntryId } } };
  return tx.menuDay.findMany({
    where: {
      menuDate: { gte: today },
      WeeklyMenu: { schoolId },
      cookingBatches: {
        some: {
          status: { notIn: [...excludedCookingStatuses] },
          OR: [
            { dishes: { some: { Dish: recipe } } },
            { Dish: recipe },
            {
              cookingBatchLots: {
                some: {
                  IngredientLot: {
                    DeliveryItem: {
                      OR: [
                        { ingredientEntryId },
                        { SupplyRequestItem: { ingredientEntryId } },
                      ],
                    },
                  },
                },
              },
            },
          ],
        },
      },
    },
    select: { menuDate: true },
    orderBy: { menuDate: "asc" },
  });
}

export async function readIngredientMenuDay(
  tx: Tx,
  ingredientId: string,
  today: Date,
): Promise<Date | null> {
  const row = await tx.menuDay.findFirst({
    where: {
      menuDate: { gte: today },
      approvalStatus: { in: ["PENDING_APPROVAL", "APPROVED"] },
      OR: [
        { mealSeasonings: { some: { ingredientEntry: { ingredientId } } } },
        {
          menuDayDishes: {
            some: {
              OR: [
                { ingredients: { some: { ingredientId } } },
                {
                  Dish: {
                    dishIngredientEntries: {
                      some: { IngredientEntry: { ingredientId } },
                    },
                  },
                },
              ],
            },
          },
        },
      ],
    },
    select: { menuDate: true },
    orderBy: { menuDate: "asc" },
  });
  return row?.menuDate ?? null;
}

const schoolName = { select: { name: true } } as const;

/**
 * TASK-28: trường còn liên kết với nguyên liệu của NCC.
 * L1 hợp đồng ACTIVE chưa hết hạn; L2 món ACTIVE dùng (chính hoặc gia vị);
 * L3 gia vị chung của bữa từ hôm nay trở đi.
 */
export async function readIngredientSchoolLinks(
  tx: Tx,
  ingredientId: string,
  today: Date,
) {
  const [contracts, dishes, seasonings] = await Promise.all([
    tx.supplierContractItem.findMany({
      where: {
        ingredientId,
        contract: {
          status: "ACTIVE",
          OR: [{ endsOn: null }, { endsOn: { gte: today } }],
        },
      },
      select: { contract: { select: { school: schoolName } } },
    }),
    tx.dishIngredientEntry.findMany({
      where: {
        IngredientEntry: { ingredientId },
        Dish: { status: "ACTIVE" },
      },
      select: { IngredientEntry: { select: { School: schoolName } } },
    }),
    tx.menuMealSeasoning.findMany({
      where: {
        ingredientEntry: { ingredientId },
        menuDay: { menuDate: { gte: today } },
      },
      select: { ingredientEntry: { select: { School: schoolName } } },
    }),
  ]);
  const names = (rows: string[]) =>
    [...new Set(rows)].sort((a, b) => a.localeCompare(b, "vi"));
  return {
    contract: names(contracts.map((row) => row.contract.school.name)),
    dish: names(dishes.map((row) => row.IngredientEntry.School.name)),
    seasoning: names(seasonings.map((row) => row.ingredientEntry.School.name)),
  };
}

export function readRoundTwoOrder(tx: Tx, schoolId: string, day: Date) {
  return tx.supplyRequest.findFirst({
    where: {
      schoolId,
      requestedDeliveryDate: day,
      orderType: "DIRECT_USE",
      batchNo: 2,
      status: { notIn: [...unusedOrderStatuses] },
    },
    select: { id: true },
  });
}
