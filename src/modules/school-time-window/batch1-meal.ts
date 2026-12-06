// Bữa giữa Đợt 1 và Đợt 2 ("bữa sáng", specs/batch1-meal-attendance). File thuần: không truy cập DB.
//
// Bữa đang hoạt động có giờ bắt đầu phát sau mốc "Nhận đơn hàng đợt 1" và trước mốc "Nhận đơn hàng đợt 2"
// của trường chỉ nấu được bằng hàng Đợt 1: Đợt 1 đặt đủ suất cho bữa này, GVCN điểm danh từ hôm trước
// và điểm danh đóng 60 phút trước mốc "Tạo yêu cầu nhập hàng đợt 1" của ngày liền trước ngày ăn.

/** Điểm danh bữa sáng hôm sau đóng trước mốc "Tạo yêu cầu nhập hàng đợt 1" bao nhiêu phút. */
export const BATCH1_ATTENDANCE_LEAD_MINUTES = 60;

const DAY_MS = 24 * 60 * 60 * 1000;
const VIETNAM_OFFSET_MINUTES = 7 * 60;

/** Phút trong ngày của cột `time` (Prisma trả Date 1970-01-01 UTC). */
export const minuteOfTime = (time: Date) =>
  time.getUTCHours() * 60 + time.getUTCMinutes();

/** Mốc của trường dùng để xếp loại bữa và tính hạn điểm danh. */
export interface Batch1Milestones {
  supplyRequestBatch1: Date | null;
  deliveryReceiptBatch1: Date | null;
  deliveryReceiptBatch2: Date | null;
}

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
 * Hạn điểm danh bữa sáng của ngày ăn `mealDate` (00:00 UTC = ngày Việt Nam): mốc "Tạo yêu cầu nhập hàng đợt 1"
 * của ngày liền trước trừ 60 phút. Ăn Thứ Hai thì hạn là Chủ nhật, nên Thứ Sáu điểm danh được qua cuối tuần.
 */
export function batch1AttendanceDeadline(
  mealDate: Date,
  supplyRequestBatch1: Date,
): Date {
  const minutes =
    minuteOfTime(supplyRequestBatch1) -
    BATCH1_ATTENDANCE_LEAD_MINUTES -
    VIETNAM_OFFSET_MINUTES;
  return new Date(mealDate.getTime() - DAY_MS + minutes * 60 * 1000);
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
