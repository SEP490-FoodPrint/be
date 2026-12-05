/**
 * Bữa giữa Đợt 1 và Đợt 2 (specs/batch1-mid-meal).
 *
 * Bữa phát trước khi Đợt 2 về không chờ được Đợt 2: Đợt 1 đặt đủ 100% suất cho bữa đó,
 * bữa đó nấu ngay khi Đợt 1 nhận đủ và không có phần ở Đợt 2.
 * Loại bữa và suất chốt khi tạo Đợt 1 (`supply_batch1_meal_portions`).
 */
import type { Prisma } from "../../generated/prisma/client";

type Tx = Prisma.TransactionClient;

/** Mã bữa → khối → suất Đợt 1 (100% sĩ số đăng ký) của bữa giữa. */
export type MidMealPortions = Map<string, Map<string, number>>;

export type MidMealCandidate = {
  code: string;
  isActive: boolean;
  deletedAt: Date | null;
  servingStart: Date | null;
  cookCutoff: Date | null;
};

const minutesOf = (value: Date) =>
  value.getUTCHours() * 60 + value.getUTCMinutes();

/**
 * Bữa đang hoạt động có hạn nấu xong (thiếu thì giờ bắt đầu phát) sớm hơn mốc nhận Đợt 2.
 * Chưa có mốc nhận Đợt 2 hoặc bữa chưa có giờ: không phải bữa giữa.
 */
export function midMealCodes(
  meals: readonly MidMealCandidate[],
  batch2ReceiptTime: Date | null,
): Set<string> {
  if (!batch2ReceiptTime) return new Set();
  const receipt = minutesOf(batch2ReceiptTime);
  return new Set(
    meals
      .filter((meal) => {
        const ready = meal.cookCutoff ?? meal.servingStart;
        return (
          meal.isActive &&
          !meal.deletedAt &&
          ready !== null &&
          minutesOf(ready) < receipt
        );
      })
      .map((meal) => meal.code),
  );
}

/** Suất Đợt 1 của bữa giữa: 100% suất kế hoạch từng khối, chỉ cho khối có thực đơn ở bữa đó. */
export function midMealPortionsFor(
  codes: ReadonlySet<string>,
  planned: ReadonlyMap<string, number>,
  mealsOfGrade: (gradeId: string) => ReadonlySet<string>,
): MidMealPortions {
  const result: MidMealPortions = new Map();
  for (const code of codes)
    for (const [gradeId, portions] of planned) {
      if (!(portions > 0) || !mealsOfGrade(gradeId).has(code)) continue;
      const byGrade = result.get(code) ?? new Map<string, number>();
      byGrade.set(gradeId, portions);
      result.set(code, byGrade);
    }
  return result;
}

/** Bữa giữa hiện tại của trường theo giờ bữa và mốc "Nhận đơn hàng đợt 2". */
export async function currentMidMealCodes(tx: Tx, schoolId: string) {
  if (!tx.schoolProcessWindow?.findUnique) return new Set<string>();
  const [meals, window] = await Promise.all([
    tx.schoolMeal.findMany({
      where: { schoolId },
      select: {
        code: true,
        isActive: true,
        deletedAt: true,
        servingStart: true,
        cookCutoff: true,
      },
    }),
    tx.schoolProcessWindow.findUnique({
      where: {
        schoolId_process: { schoolId, process: "DELIVERY_RECEIPT_BATCH_2" },
      },
      select: { timeOfDay: true },
    }),
  ]);
  return midMealCodes(meals, window?.timeOfDay ?? null);
}

/** Suất bữa giữa đã chốt khi tạo Đợt 1 của ngày (rỗng nếu chưa có). */
export async function savedMidMealPortions(
  tx: Tx,
  schoolId: string,
  deliveryDate: Date,
): Promise<MidMealPortions> {
  const result: MidMealPortions = new Map();
  if (!tx.supplyBatch1MealPortion?.findMany) return result;
  const rows = await tx.supplyBatch1MealPortion.findMany({
    where: { schoolId, deliveryDate },
    select: {
      gradeId: true,
      portions: true,
      schoolMeal: { select: { code: true } },
    },
  });
  for (const row of rows) {
    const byGrade =
      result.get(row.schoolMeal.code) ?? new Map<string, number>();
    byGrade.set(row.gradeId, row.portions);
    result.set(row.schoolMeal.code, byGrade);
  }
  return result;
}

/** Id bữa giữa đã chốt của ngày (để lọc mẻ theo `school_meal_id`). */
export async function savedMidMealIds(
  tx: Tx,
  schoolId: string,
  deliveryDate: Date,
): Promise<string[]> {
  if (!tx.supplyBatch1MealPortion?.findMany) return [];
  const rows = await tx.supplyBatch1MealPortion.findMany({
    where: { schoolId, deliveryDate },
    select: { schoolMealId: true },
    distinct: ["schoolMealId"],
  });
  return rows.map((row) => row.schoolMealId);
}

/** Lưu suất bữa giữa của ngày nếu chưa có (các đơn cùng ngày dùng chung mốc đầu tiên). */
export async function saveMidMealPortions(
  tx: Tx,
  schoolId: string,
  deliveryDate: Date,
  portions: MidMealPortions,
  mealIds: ReadonlyMap<string, string>,
) {
  const data = [...portions].flatMap(([code, byGrade]) => {
    const schoolMealId = mealIds.get(code);
    return schoolMealId
      ? [...byGrade].map(([gradeId, value]) => ({
          schoolId,
          deliveryDate,
          schoolMealId,
          gradeId,
          portions: value,
        }))
      : [];
  });
  if (!data.length || !tx.supplyBatch1MealPortion?.createMany) return;
  await tx.supplyBatch1MealPortion.createMany({
    data,
    skipDuplicates: true,
  });
}
