// Bữa nhóm A dùng hàng Đợt 1. Các bữa đang hoạt động còn lại thuộc nhóm B.
//
// Bữa đang hoạt động có giờ bắt đầu phát sau mốc "Nhận đơn hàng đợt 1" và trước mốc "Nhận đơn hàng đợt 2"
// của trường chỉ nấu được bằng hàng Đợt 1: Đợt 1 đặt đủ suất cho bữa này. Đợt 1 của ngày D tạo vào chính
// ngày D theo mốc BGH. Hạn điểm danh của từng nhóm tính trên chính ngày ăn.

/**
 * Điểm danh ngày học kế tiếp đóng trước mốc "Tạo yêu cầu nhập hàng đợt 1" bao nhiêu phút: 0, đóng đúng mốc.
 * Tạo Đợt 1 trước mốc đã tự chốt bữa nhóm A của lớp chưa điểm danh (specs/batch1-order-finalize-breakfast).
 */
export const BATCH1_ATTENDANCE_LEAD_MINUTES = 0;

const DAY_MS = 24 * 60 * 60 * 1000;
const VIETNAM_OFFSET_MINUTES = 7 * 60;

/** Phút trong ngày của cột `time` (Prisma trả Date 1970-01-01 UTC). */
export const minuteOfTime = (time: Date) =>
  time.getUTCHours() * 60 + time.getUTCMinutes();

/** Giờ giao xong (mốc "Nhận đơn hàng đợt N") của ngày giao, tính theo giờ Việt Nam. */
export const deliveryDueAt = (deliveryDate: Date, timeOfDay: Date) =>
  new Date(
    deliveryDate.getTime() +
      (minuteOfTime(timeOfDay) - VIETNAM_OFFSET_MINUTES) * 60 * 1000,
  );

/** Mốc của trường dùng để xếp loại bữa và tính hạn điểm danh. */
export interface Batch1Milestones {
  supplyRequestBatch1: Date | null;
  deliveryReceiptBatch1: Date | null;
  deliveryReceiptBatch2: Date | null;
}

export interface MealAttendanceMilestones extends Batch1Milestones {
  mealAttendance: Date | null;
}

export type AttendanceMealGroup = "A" | "B";

/** Bữa nằm giữa giờ nhận hàng Đợt 1 và giờ nhận hàng Đợt 2 (thiếu một trong hai mốc thì không phải). */
export function isBatch1Meal(
  servingStart: Date | null,
  milestones: Pick<
    Batch1Milestones,
    "deliveryReceiptBatch1" | "deliveryReceiptBatch2"
  >,
): boolean {
  const { deliveryReceiptBatch1: first, deliveryReceiptBatch2: second } =
    milestones;
  if (!servingStart || !first || !second) return false;
  const start = minuteOfTime(servingStart);
  return start > minuteOfTime(first) && start < minuteOfTime(second);
}

/**
 * Hạn điểm danh của ngày ăn `mealDate` (00:00 UTC = ngày Việt Nam): mốc "Tạo yêu cầu nhập hàng đợt 1"
 * của chính ngày ăn (Đợt 1 tạo đúng ngày giao).
 */
export function batch1AttendanceDeadline(
  mealDate: Date,
  supplyRequestBatch1: Date,
): Date {
  const minutes =
    minuteOfTime(supplyRequestBatch1) -
    BATCH1_ATTENDANCE_LEAD_MINUTES -
    VIETNAM_OFFSET_MINUTES;
  return new Date(mealDate.getTime() + minutes * 60 * 1000);
}

export function attendanceMealGroup(
  servingStart: Date | null,
  milestones: Batch1Milestones,
): AttendanceMealGroup {
  return isBatch1Meal(servingStart, milestones) ? "A" : "B";
}

export function mealAttendanceDeadline(
  mealDate: Date,
  group: AttendanceMealGroup,
  milestones: MealAttendanceMilestones,
): Date | null {
  if (group === "A")
    return milestones.supplyRequestBatch1
      ? batch1AttendanceDeadline(mealDate, milestones.supplyRequestBatch1)
      : null;
  return milestones.mealAttendance
    ? deliveryDueAt(mealDate, milestones.mealAttendance)
    : null;
}

/** Ngày Việt Nam (00:00 UTC) của thời điểm `at`. */
export function vietnamDate(at: Date): Date {
  const shifted = new Date(at.getTime() + VIETNAM_OFFSET_MINUTES * 60 * 1000);
  return new Date(
    Date.UTC(
      shifted.getUTCFullYear(),
      shifted.getUTCMonth(),
      shifted.getUTCDate(),
    ),
  );
}

export const addDays = (date: Date, days: number) =>
  new Date(date.getTime() + days * DAY_MS);

/** HH:mm dd/MM/yyyy (giờ Việt Nam) để ghi vào thông báo. */
export function formatVietnamDateTime(at: Date): string {
  const shifted = new Date(at.getTime() + VIETNAM_OFFSET_MINUTES * 60 * 1000);
  const iso = shifted.toISOString();
  return `${iso.slice(11, 16)} ${iso.slice(0, 10).split("-").reverse().join("/")}`;
}

export interface Batch1DayDishOccurrence {
  dishId: string;
  mealType: string;
  ingredientEntryIds: readonly string[];
}

/** Tập mã món thuộc bữa Đợt 1 của ngày giao (bữa nằm giữa mốc nhận Đợt 1 và Đợt 2). */
export function batch1MealDishIds(
  occurrences: readonly Pick<Batch1DayDishOccurrence, "dishId" | "mealType">[],
  batch1Meals: ReadonlySet<string>,
): Set<string> {
  if (!batch1Meals.size) return new Set();
  return new Set(
    occurrences
      .filter((row) => batch1Meals.has(row.mealType))
      .map((row) => row.dishId),
  );
}

/** Tập nguyên liệu thuộc các món bữa Đợt 1 của ngày giao. */
export function batch1MealIngredientIds(
  occurrences: readonly Batch1DayDishOccurrence[],
  batch1Meals: ReadonlySet<string>,
): Set<string> {
  const dishes = batch1MealDishIds(occurrences, batch1Meals);
  if (!dishes.size) return new Set();
  const entryIds = new Set<string>();
  for (const row of occurrences) {
    if (!dishes.has(row.dishId)) continue;
    for (const entryId of row.ingredientEntryIds) entryIds.add(entryId);
  }
  return entryIds;
}

/** Tập nguyên liệu chỉ xuất hiện ở bữa Đợt 1, không dùng cho bất kỳ bữa nào khác trong ngày. */
export function batch1OnlyIngredientIds(
  occurrences: readonly Pick<
    Batch1DayDishOccurrence,
    "mealType" | "ingredientEntryIds"
  >[],
  batch1Meals: ReadonlySet<string>,
): Set<string> {
  if (!batch1Meals.size) return new Set();
  const inBatch1 = new Set<string>();
  const inOther = new Set<string>();
  for (const row of occurrences) {
    const target = batch1Meals.has(row.mealType) ? inBatch1 : inOther;
    for (const entryId of row.ingredientEntryIds) target.add(entryId);
  }
  return new Set([...inBatch1].filter((entryId) => !inOther.has(entryId)));
}

export interface SupplyRoundSampleStepInput {
  orderType: string | null | undefined;
  batchNo: number | null | undefined;
  cookingMode: string | null | undefined;
  requestedDeliveryDate: Date | null | undefined;
  requestIngredientEntryIds: readonly string[];
  batch1MealIngredientEntryIds: ReadonlySet<string>;
}

/**
 * Đơn có đi qua luồng 4 bước (khai báo lô → lập/duyệt mẻ → xác nhận bổ sung lưu mẫu → giao) hay không:
 * - Đợt 2 DIRECT_USE của trường nấu riêng (như cũ);
 * - hoặc Đợt 1 DIRECT_USE của trường nấu riêng có nguyên liệu thuộc món bữa Đợt 1 (D1, D2).
 */
export function requiresSupplyRoundSampleStep(
  input: SupplyRoundSampleStepInput,
): boolean {
  if (
    input.orderType !== "DIRECT_USE" ||
    input.cookingMode !== "SEPARATE_BY_LOT"
  ) {
    return false;
  }
  if (input.batchNo === 2) return true;
  if (input.batchNo === 1 && input.requestedDeliveryDate) {
    return input.requestIngredientEntryIds.some((entryId) =>
      input.batch1MealIngredientEntryIds.has(entryId),
    );
  }
  return false;
}
