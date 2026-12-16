/**
 * Từ vựng của nhật ký thao tác (specs/audit-log-management, BC-07) và các hàm thuần dựng
 * danh sách thay đổi. Danh sách mã nằm ở đây chứ không ở CHECK của DB, để thêm nghiệp vụ
 * mới không cần migration; DB chỉ kiểm định dạng.
 */

export const AUDIT_ACTIONS = [
  "CREATE",
  "UPDATE",
  "DELETE",
  "STATUS_CHANGE",
  "SUBMIT",
  "APPROVE",
  "REJECT",
  "WITHDRAW",
  "CONFIGURATION_CHANGE",
  "PERMISSION_CHANGE",
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export const AUDIT_ACTION_LABELS: Record<AuditAction, string> = {
  CREATE: "Tạo mới",
  UPDATE: "Cập nhật",
  DELETE: "Xoá",
  STATUS_CHANGE: "Đổi trạng thái",
  SUBMIT: "Gửi duyệt",
  APPROVE: "Duyệt",
  REJECT: "Từ chối",
  WITHDRAW: "Rút yêu cầu",
  CONFIGURATION_CHANGE: "Đổi cấu hình",
  PERMISSION_CHANGE: "Đổi quyền",
};

export const AUDIT_ENTITY_TYPES = [
  "SCHOOL_USER",
  "USER_PERMISSION",
  "RECORD_CORRECTION",
  "WEEKLY_MENU",
  "SCHOOL_CONFIGURATION",
  "BLOCKCHAIN_POLICY",
  "CONTRACT_TERMINATION",
  "SCHOOL_MEAL_PAUSE",
] as const;
export type AuditEntityType = (typeof AUDIT_ENTITY_TYPES)[number];

export const AUDIT_ENTITY_LABELS: Record<AuditEntityType, string> = {
  SCHOOL_USER: "Tài khoản",
  USER_PERMISSION: "Quyền tài khoản",
  RECORD_CORRECTION: "Điều chỉnh dữ liệu đã niêm phong",
  WEEKLY_MENU: "Thực đơn tuần",
  SCHOOL_CONFIGURATION: "Cấu hình trường",
  BLOCKCHAIN_POLICY: "Chính sách blockchain",
  CONTRACT_TERMINATION: "Chấm dứt hợp đồng NCC",
  SCHOOL_MEAL_PAUSE: "Tạm dừng bán trú",
};

export const ROLE_LABELS: Record<string, string> = {
  SCHOOL_ADMINISTRATION: "Quản trị trường",
  SCHOOL_MANAGEMENT_BOARD: "Ban Giám hiệu",
  SCHOOL_KITCHEN_STAFF: "Nhân viên bếp",
  SCHOOL_NUTRITION_OFFICER: "Cán bộ dinh dưỡng",
  HOMEROOM_TEACHER: "Giáo viên chủ nhiệm",
  PARENTS_COMMITTEE: "Ban đại diện phụ huynh",
  INGREDIENT_MANAGEMENT_DEPARTMENT: "Bộ phận quản lý nguyên liệu",
  INGREDIENT_SUPPLIER_ADMIN: "Quản trị nhà cung cấp",
  SYSTEM_ADMIN: "Quản trị hệ thống",
};

/** Một trường đã đổi. `masked` thì không lưu giá trị, chỉ nói trường này đã đổi. */
export interface AuditChange {
  field: string;
  label: string;
  before: string | null;
  after: string | null;
  masked?: true;
}

export interface AuditFieldSpec {
  key: string;
  label: string;
  /** Dữ liệu nhạy cảm (sức khoẻ học sinh, nội dung khiếu nại…): chỉ ghi là đã đổi. */
  sensitive?: boolean;
  format?: (value: unknown) => string | null;
}

/** Không bao giờ ghi giá trị của các khoá này, kể cả khi ai đó lỡ khai báo vào danh sách. */
const SECRET_KEY =
  /(password|passcode|token|secret|private.?key|api.?key|connection|credential)/i;
const MAX_VALUE_LENGTH = 200;

function plain(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") return value;
  if (
    typeof value === "number" ||
    typeof value === "boolean" ||
    typeof value === "bigint"
  )
    return String(value);
  if (
    typeof value === "object" &&
    "toString" in value &&
    value.constructor?.name === "Decimal"
  )
    return (value as { toString(): string }).toString();
  return JSON.stringify(value);
}

function clip(value: string | null): string | null {
  if (value === null) return null;
  return value.length > MAX_VALUE_LENGTH
    ? `${value.slice(0, MAX_VALUE_LENGTH - 1)}…`
    : value;
}

/**
 * Các trường đã đổi giữa `before` và `after`, theo danh sách khai báo; trường không khai báo
 * thì bỏ qua, nên không có gì lọt vào nhật ký ngoài ý muốn. `before` null là tạo mới,
 * `after` null là xoá.
 */
export function diffFields(
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null,
  fields: readonly AuditFieldSpec[],
): AuditChange[] {
  const changes: AuditChange[] = [];
  for (const spec of fields) {
    const format = spec.format ?? plain;
    const from = before ? format(before[spec.key]) : null;
    const to = after ? format(after[spec.key]) : null;
    if (from === to) continue;
    if (spec.sensitive || SECRET_KEY.test(spec.key))
      changes.push({
        field: spec.key,
        label: spec.label,
        before: null,
        after: null,
        masked: true,
      });
    else
      changes.push({
        field: spec.key,
        label: spec.label,
        before: clip(from),
        after: clip(to),
      });
  }
  return changes;
}

/** Đọc lại `changes` từ DB; dòng hỏng bị bỏ chứ không làm hỏng cả trang. */
export function readChanges(value: unknown): AuditChange[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): AuditChange[] => {
    if (!item || typeof item !== "object") return [];
    const row = item as Record<string, unknown>;
    if (typeof row.field !== "string" || typeof row.label !== "string")
      return [];
    const text = (v: unknown) => (typeof v === "string" ? v : null);
    return [
      row.masked === true
        ? {
            field: row.field,
            label: row.label,
            before: null,
            after: null,
            masked: true,
          }
        : {
            field: row.field,
            label: row.label,
            before: text(row.before),
            after: text(row.after),
          },
    ];
  });
}
