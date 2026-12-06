import type { Prisma } from "../../generated/prisma/client";
import { mealCodeOf, mealCodeSelect } from "../../utils/school-meal-code";
import {
  batch1MealIngredientIds,
  isBatch1Meal,
} from "../school-time-window/batch1-meal";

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
    where: { schoolId, isActive: true, deletedAt: null },
    select: { code: true, servingStart: true },
  });
  return new Set(
    meals
      .filter((meal) => isBatch1Meal(meal.servingStart, milestones))
      .map((meal) => meal.code),
  );
}

/** Id của các bữa giữa Đợt 1 và Đợt 2 (specs/batch1-mid-meal): lọc mẻ theo `school_meal_id`. */
export async function loadFullBatch1MealIds(
  tx: Prisma.TransactionClient,
  schoolId: string,
): Promise<string[]> {
  const codes = await loadFullBatch1Meals(tx, schoolId);
  if (!codes.size) return [];
  const meals = await tx.schoolMeal.findMany({
    where: { schoolId, code: { in: [...codes] } },
    select: { id: true },
  });
  return meals.map(({ id }) => id);
}

/**
 * Trường có bữa giữa Đợt 1 và Đợt 2 phải nhập Đợt 1 theo ngày (specs/batch1-auto-send): sau khi BGH đổi
 * giờ bữa hoặc mốc làm xuất hiện bữa này, chuyển trường đang "theo tuần" sang "theo ngày".
 * Yêu cầu tuần đã tạo vẫn chạy đến hết tuần. Trả true nếu đã chuyển.
 */
export async function enforceDailyForBatch1Meal(
  tx: Prisma.TransactionClient,
  schoolId: string,
): Promise<boolean> {
  if (!(await loadFullBatch1Meals(tx, schoolId)).size) return false;
  const { count } = await tx.school.updateMany({
    where: { id: schoolId, batch1OrderMode: "WEEKLY_AUTO" },
    data: { batch1OrderMode: "DAILY_MANUAL" },
  });
  return count > 0;
}

/** Tập `ingredientEntryId` thuộc các món bữa Đợt 1 trong thực đơn đã duyệt của ngày giao. */
export async function loadBatch1MealIngredientIds(
  tx: Prisma.TransactionClient,
  schoolId: string,
  deliveryDate: Date,
): Promise<Set<string>> {
  const batch1Meals = await loadFullBatch1Meals(tx, schoolId);
  if (!batch1Meals.size || !tx.menuDayDish?.findMany) return new Set();
  const rows = await tx.menuDayDish.findMany({
    where: {
      MenuDay: {
        menuDate: deliveryDate,
        approvalStatus: "APPROVED",
        WeeklyMenu: { schoolId },
      },
      Dish: { schoolId, status: "ACTIVE" },
    },
    select: {
      dishId: true,
      ...mealCodeSelect,
      Dish: {
        select: {
          dishIngredientEntries: {
            select: { ingredientEntryId: true },
          },
        },
      },
    },
  });
  return batch1MealIngredientIds(
    rows.map((row) => ({
      dishId: row.dishId,
      mealType: mealCodeOf(row),
      ingredientEntryIds: row.Dish.dishIngredientEntries.map(
        (entry) => entry.ingredientEntryId,
      ),
    })),
    batch1Meals,
  );
}
