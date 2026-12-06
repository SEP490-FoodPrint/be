import type { Prisma } from "../../generated/prisma/client";
import { isBatch1Meal } from "../school-time-window/batch1-meal";

/**
 * Bữa của trường nằm giữa mốc "Nhận đơn hàng đợt 1" và "Nhận đơn hàng đợt 2" (specs/batch1-meal-full-order):
 * nấu bằng hàng Đợt 1 nên Đợt 1 đặt và lập mẻ đủ suất, Đợt 2 không đặt, không lập mẻ bữa này.
 * Thiếu một trong hai mốc thì không có bữa nào như vậy.
 */
export async function loadFullBatch1Meals(
  tx: Prisma.TransactionClient,
  schoolId: string,
): Promise<Set<string>> {
  // Dữ liệu giả trong test cũ có thể không có hai bảng này.
  if (!tx.schoolProcessWindow?.findMany || !tx.schoolMeal?.findMany)
    return new Set();
  const windows = await tx.schoolProcessWindow.findMany({
    where: {
      schoolId,
      process: { in: ["DELIVERY_RECEIPT_BATCH_1", "DELIVERY_RECEIPT_BATCH_2"] },
    },
    select: { process: true, timeOfDay: true },
  });
  const time = (process: string) =>
    windows.find((row) => row.process === process)?.timeOfDay ?? null;
  const milestones = {
    deliveryReceiptBatch1: time("DELIVERY_RECEIPT_BATCH_1"),
    deliveryReceiptBatch2: time("DELIVERY_RECEIPT_BATCH_2"),
  };
  if (!milestones.deliveryReceiptBatch1 || !milestones.deliveryReceiptBatch2)
    return new Set();
  const meals = await tx.schoolMeal.findMany({
    where: { schoolId, deletedAt: null },
    select: { code: true, servingStart: true },
  });
  return new Set(
    meals
      .filter((meal) => isBatch1Meal(meal.servingStart, milestones))
      .map((meal) => meal.code),
  );
}
