import { Prisma } from "../../generated/prisma/client";
import { HttpError } from "../../utils/http-error";
import { sourceKey } from "../kitchen/sample-planner";

type Tx = Prisma.TransactionClient;

export const MERGE_COOKING_STARTED_MESSAGE =
  "Mẻ cùng món đã vào nấu, không đổi được nguồn cung.";

/** Mẻ của món trong một bữa, kèm các dòng lô dùng để so nguồn. */
type MergeBatch = {
  id: string;
  batchNumber: number | null;
  batchCode: string | null;
  status: string;
  cookingStartedAt: Date | null;
  plannedPortions: Prisma.Decimal;
  cookingModeApplied: string | null;
  dishId: string | null;
  cookingBatchLots: {
    dishId: string;
    ingredientLotId: string;
    quantityUsed: Prisma.Decimal;
    sampleQuantity: Prisma.Decimal;
    unit: string;
    IngredientLot: {
      sourceFacilityId: string | null;
      DeliveryItem: {
        ingredientEntryId: string | null;
        sourceFacilityId: string | null;
        IngredientEntry: { handlingType: string } | null;
      };
    };
  }[];
};

const batchSelect = {
  id: true,
  batchNumber: true,
  batchCode: true,
  status: true,
  cookingStartedAt: true,
  plannedPortions: true,
  cookingModeApplied: true,
  dishId: true,
  menuDayId: true,
  schoolMealId: true,
  cookingBatchLots: {
    select: {
      dishId: true,
      ingredientLotId: true,
      quantityUsed: true,
      sampleQuantity: true,
      unit: true,
      IngredientLot: {
        select: {
          sourceFacilityId: true,
          DeliveryItem: {
            select: {
              ingredientEntryId: true,
              sourceFacilityId: true,
              IngredientEntry: { select: { handlingType: true } },
            },
          },
        },
      },
    },
  },
} satisfies Prisma.CookingBatchSelect;

/** Khóa nguồn của mẻ: với mỗi nguyên liệu tươi đang dùng, tập cơ sở cung ứng (lô không khai cơ sở = lô riêng). */
export function batchSourceKey(batch: MergeBatch): string {
  const fresh = batch.cookingBatchLots.filter(
    (row) =>
      row.quantityUsed.gt(0) &&
      row.IngredientLot.DeliveryItem.IngredientEntry?.handlingType ===
        "DIRECT_USE",
  );
  const facility = new Map(
    fresh.map((row) => [
      row.ingredientLotId,
      row.IngredientLot.sourceFacilityId ??
        row.IngredientLot.DeliveryItem.sourceFacilityId,
    ]),
  );
  return sourceKey(
    batch.dishId ?? "",
    fresh.map((row) => ({
      ingredientEntryId: row.IngredientLot.DeliveryItem.ingredientEntryId ?? "",
      ingredientLotId: row.ingredientLotId,
    })),
    (lotId) => facility.get(lotId) ?? null,
  );
}

const started = (batch: Pick<MergeBatch, "status" | "cookingStartedAt">) =>
  batch.cookingStartedAt !== null || batch.status === "COMPLETED";

/**
 * Sau khi điều chỉnh khai báo đổi nguồn cung: các mẻ (nấu riêng theo lô) cùng món, cùng bữa có cùng khóa nguồn
 * thì gộp thành một mẻ (specs/supply-round-qa-fixes FR-G008). Giữ mẻ có số thứ tự nhỏ nhất; các dòng lô, suất,
 * phần gộp Đợt 2 và phân bổ chuyển sang mẻ giữ lại, phần mẫu đã giữ để nguyên (cộng dồn, không tính lại).
 * Mẻ nào trong nhóm đã vào nấu thì chặn cả điều chỉnh. Trả số mẻ đã gộp vào mẻ khác.
 */
export async function mergeSameSourceBatches(
  tx: Tx,
  deliveryId: string,
): Promise<number> {
  if (!tx.cookingBatch?.findMany) return 0;
  const touched = await tx.cookingBatch.findMany({
    where: {
      status: { not: "CANCELLED" },
      cookingModeApplied: "SEPARATE_BY_LOT",
      cookingBatchLots: {
        some: { IngredientLot: { DeliveryItem: { deliveryId } } },
      },
    },
    select: { dishId: true, menuDayId: true, schoolMealId: true },
  });
  const meals = new Map(
    touched
      .filter((row) => row.dishId && row.menuDayId && row.schoolMealId)
      .map((row) => [
        `${row.dishId}|${row.menuDayId}|${row.schoolMealId}`,
        row,
      ]),
  );
  let merged = 0;
  for (const meal of meals.values()) {
    const batches = (await tx.cookingBatch.findMany({
      where: {
        dishId: meal.dishId,
        menuDayId: meal.menuDayId,
        schoolMealId: meal.schoolMealId,
        status: { not: "CANCELLED" },
        cookingModeApplied: "SEPARATE_BY_LOT",
      },
      select: batchSelect,
      orderBy: [{ batchNumber: "asc" }, { createdAt: "asc" }],
    })) as unknown as MergeBatch[];
    const groups = new Map<string, MergeBatch[]>();
    for (const batch of batches) {
      const key = batchSourceKey(batch);
      groups.set(key, [...(groups.get(key) ?? []), batch]);
    }
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      if (group.some(started))
        throw new HttpError(409, MERGE_COOKING_STARTED_MESSAGE);
      const [target, ...others] = group;
      for (const other of others) {
        await mergeInto(tx, target, other);
        merged += 1;
      }
    }
  }
  return merged;
}

async function mergeInto(tx: Tx, target: MergeBatch, other: MergeBatch) {
  // 1. Dòng lô: cùng lô thì cộng dồn lượng và phần mẫu, khác lô thì chuyển sang mẻ giữ lại.
  for (const row of other.cookingBatchLots) {
    const key = {
      cookingBatchId_dishId_ingredientLotId: {
        cookingBatchId: target.id,
        dishId: row.dishId,
        ingredientLotId: row.ingredientLotId,
      },
    };
    const existing = await tx.cookingBatchLot.findUnique({
      where: key,
      select: { unit: true },
    });
    if (existing)
      await tx.cookingBatchLot.update({
        where: key,
        data: {
          quantityUsed: { increment: row.quantityUsed },
          sampleQuantity: { increment: row.sampleQuantity },
        },
      });
    else
      await tx.cookingBatchLot.create({
        data: {
          cookingBatchId: target.id,
          dishId: row.dishId,
          ingredientLotId: row.ingredientLotId,
          quantityUsed: row.quantityUsed,
          sampleQuantity: row.sampleQuantity,
          unit: row.unit,
        },
      });
  }
  await tx.cookingBatchLot.deleteMany({ where: { cookingBatchId: other.id } });

  // 2. Suất theo thực đơn: cộng vào dòng cùng thực đơn của mẻ giữ lại, không có thì chuyển sang.
  const menuRows = await tx.cookingBatchMenuDish.findMany({
    where: { cookingBatchId: other.id },
    select: {
      dishId: true,
      menuDayId: true,
      schoolMealId: true,
      plannedPortions: true,
    },
  });
  for (const row of menuRows) {
    const key = {
      cookingBatchId_dishId_menuDayId: {
        cookingBatchId: target.id,
        dishId: row.dishId,
        menuDayId: row.menuDayId,
      },
    };
    const existing = await tx.cookingBatchMenuDish.findUnique({
      where: key,
      select: { plannedPortions: true },
    });
    if (existing)
      await tx.cookingBatchMenuDish.update({
        where: key,
        data: { plannedPortions: { increment: row.plannedPortions } },
      });
    else
      await tx.cookingBatchMenuDish.create({
        data: {
          cookingBatchId: target.id,
          dishId: row.dishId,
          menuDayId: row.menuDayId,
          schoolMealId: row.schoolMealId,
          plannedPortions: row.plannedPortions,
        },
      });
  }
  await tx.cookingBatchMenuDish.deleteMany({
    where: { cookingBatchId: other.id },
  });

  // 3. Phần gộp Đợt 2 và phân bổ suất trỏ sang mẻ giữ lại.
  await tx.cookingBatchRoundPart.updateMany({
    where: { cookingBatchId: other.id },
    data: { cookingBatchId: target.id },
  });
  const allocations = await tx.mealAllocationBatch.findMany({
    where: { cookingBatchId: other.id },
    select: {
      mealAllocationId: true,
      dishId: true,
      allocatedPortions: true,
    },
  });
  for (const row of allocations) {
    const key = {
      mealAllocationId_cookingBatchId_dishId: {
        mealAllocationId: row.mealAllocationId,
        cookingBatchId: target.id,
        dishId: row.dishId,
      },
    };
    const existing = await tx.mealAllocationBatch.findUnique({
      where: key,
      select: { allocatedPortions: true },
    });
    if (existing)
      await tx.mealAllocationBatch.update({
        where: key,
        data: { allocatedPortions: { increment: row.allocatedPortions } },
      });
    else
      await tx.mealAllocationBatch.update({
        where: {
          mealAllocationId_cookingBatchId_dishId: {
            mealAllocationId: row.mealAllocationId,
            cookingBatchId: other.id,
            dishId: row.dishId,
          },
        },
        data: { cookingBatchId: target.id },
      });
  }
  await tx.mealAllocationBatch.deleteMany({
    where: { cookingBatchId: other.id },
  });

  // 4. Suất của món và của mẻ cộng dồn; mẻ bị gộp hủy.
  const otherDishes = await tx.cookingBatchDish.findMany({
    where: { cookingBatchId: other.id },
    select: { dishId: true, plannedPortions: true },
  });
  for (const dish of otherDishes)
    await tx.cookingBatchDish.updateMany({
      where: { cookingBatchId: target.id, dishId: dish.dishId },
      data: {
        plannedPortions: { increment: dish.plannedPortions ?? 0 },
      },
    });
  await tx.cookingBatchDish.deleteMany({ where: { cookingBatchId: other.id } });
  await tx.cookingBatch.update({
    where: { id: target.id },
    data: { plannedPortions: { increment: other.plannedPortions } },
  });
  await tx.cookingBatch.update({
    where: { id: other.id },
    data: { status: "CANCELLED" },
  });
}
