// Hằng dùng chung của tính năng mốc thời gian quy trình (specs/school-time-windows, bảng "Quy trình").
// File thuần: không truy cập DB, dùng được cho API cấu hình và các job cảnh báo.
import { ROLES } from "../../constants/roles";

/** Các quy trình có mốc do trường cấu hình. */
export const SCHOOL_WINDOW_PROCESSES = [
  "MENU_SUBMISSION",
  "SUPPLY_REQUEST_BATCH_1",
  "DELIVERY_RECEIPT_BATCH_1",
  "MEAL_ATTENDANCE",
  "SUPPLY_REQUEST_BATCH_2",
  "DELIVERY_RECEIPT_BATCH_2",
] as const;

/** Giờ bữa ăn lấy từ school_meals. */
export const MEAL_TIME_PROCESSES = ["MEAL"] as const;
/** Mốc suy ra từ mốc khác của trường, trường không nhập (specs/batch1-meal-attendance). */
export const DERIVED_PROCESSES = ["BATCH1_MEAL_ATTENDANCE"] as const;
export const SCHOOL_PROCESSES = [
  ...SCHOOL_WINDOW_PROCESSES,
  ...MEAL_TIME_PROCESSES,
  ...DERIVED_PROCESSES,
] as const;

export type SchoolProcessCode = (typeof SCHOOL_PROCESSES)[number];
export type SchoolWindowProcessCode = (typeof SCHOOL_WINDOW_PROCESSES)[number];

export const SCHOOL_PROCESS_LABELS: Readonly<
  Record<SchoolProcessCode, string>
> = {
  MENU_SUBMISSION: "Tạo thực đơn",
  SUPPLY_REQUEST_BATCH_1: "Tạo yêu cầu nhập hàng đợt 1",
  DELIVERY_RECEIPT_BATCH_1: "Nhận đơn hàng đợt 1",
  MEAL_ATTENDANCE: "Điểm danh",
  SUPPLY_REQUEST_BATCH_2: "Tạo yêu cầu nhập hàng đợt 2",
  DELIVERY_RECEIPT_BATCH_2: "Nhận đơn hàng đợt 2",
  MEAL: "Bữa ăn",
  BATCH1_MEAL_ATTENDANCE: "Điểm danh bữa sáng hôm sau",
};

/** Quy trình có mốc theo thứ trong tuần (thuộc tuần liền trước tuần áp dụng); các quy trình khác là mốc hằng ngày. */
export const WEEKLY_SCHOOL_PROCESS =
  "MENU_SUBMISSION" satisfies SchoolProcessCode;

/** Hai quy trình nhận hàng: người nhận cảnh báo là nhà cung cấp, cố định trong code. */
export const DELIVERY_RECEIPT_PROCESSES = [
  "DELIVERY_RECEIPT_BATCH_1",
  "DELIVERY_RECEIPT_BATCH_2",
] as const satisfies readonly SchoolProcessCode[];

export type DeliveryReceiptProcessCode =
  (typeof DELIVERY_RECEIPT_PROCESSES)[number];

/** `batchNo` của đơn đồ tươi ứng với từng quy trình nhận hàng (FR-010). */
export const DELIVERY_RECEIPT_BATCH_NO: Readonly<
  Record<DeliveryReceiptProcessCode, 1 | 2>
> = {
  DELIVERY_RECEIPT_BATCH_1: 1,
  DELIVERY_RECEIPT_BATCH_2: 2,
};

/** Vai trò nhà cung cấp nhận cảnh báo của quy trình nhận hàng (FR-010). */
export const DELIVERY_RECEIPT_REMINDER_ROLES = [
  ROLES.INGREDIENT_SUPPLIER_ADMIN,
  ROLES.INGREDIENT_SUPPLIER_STAFF,
] as const;

export type SchoolRoleReminderProcessCode = Exclude<
  SchoolProcessCode,
  DeliveryReceiptProcessCode
>;

/** Vai trò trường nhận cảnh báo khi System Admin chưa chọn vai trò nào cho quy trình (FR-009). */
export const DEFAULT_SCHOOL_REMINDER_ROLES: Readonly<
  Record<SchoolRoleReminderProcessCode, readonly string[]>
> = {
  MENU_SUBMISSION: [ROLES.SCHOOL_NUTRITION_OFFICER],
  SUPPLY_REQUEST_BATCH_1: [ROLES.INGREDIENT_MANAGEMENT],
  MEAL_ATTENDANCE: [ROLES.HOMEROOM_TEACHER],
  SUPPLY_REQUEST_BATCH_2: [ROLES.INGREDIENT_MANAGEMENT],
  MEAL: [ROLES.SCHOOL_KITCHEN_STAFF],
  BATCH1_MEAL_ATTENDANCE: [ROLES.HOMEROOM_TEACHER],
};

/** Tối đa số cảnh báo của một quy trình và khoảng `minutesBefore` hợp lệ (FR-004). */
export const MAX_REMINDERS_PER_PROCESS = 5;
export const MIN_REMINDER_MINUTES_BEFORE = 1;
export const MAX_REMINDER_MINUTES_BEFORE = 10080;

/** Hạn dùng tối thiểu (ngày) khi tiếp nhận đồ lưu kho lúc trường chưa cấu hình, và khoảng cho phép (FR-003, FR-011). */
export const DEFAULT_DRY_STOCK_MIN_SHELF_DAYS = 7;
export const MIN_DRY_STOCK_MIN_SHELF_DAYS = 1;
export const MAX_DRY_STOCK_MIN_SHELF_DAYS = 365;

export function isSchoolProcess(value: unknown): value is SchoolProcessCode {
  return (
    typeof value === "string" &&
    (SCHOOL_PROCESSES as readonly string[]).includes(value)
  );
}

export function isMealTimeProcess(
  process: SchoolProcessCode,
): process is (typeof MEAL_TIME_PROCESSES)[number] {
  return (MEAL_TIME_PROCESSES as readonly string[]).includes(process);
}

export function isDeliveryReceiptProcess(
  process: SchoolProcessCode,
): process is DeliveryReceiptProcessCode {
  return (DELIVERY_RECEIPT_PROCESSES as readonly string[]).includes(process);
}

/** Vai trò trường mặc định của quy trình; rỗng với hai quy trình nhận hàng. */
export function defaultSchoolReminderRoles(
  process: SchoolProcessCode,
): readonly string[] {
  return isDeliveryReceiptProcess(process)
    ? []
    : DEFAULT_SCHOOL_REMINDER_ROLES[process];
}
