import { ROLES } from "./roles";

// Bốn bộ phận được tham gia kiểm tra đầu vào (thay thế deliveryInspectionRoles cũ).
export const DELIVERY_INSPECTION_ROLES = [
  ROLES.SCHOOL_KITCHEN_STAFF,
  ROLES.INGREDIENT_MANAGEMENT, // "INGREDIENT_MANAGEMENT_DEPARTMENT"
  ROLES.SCHOOL_NUTRITION_OFFICER,
  ROLES.PARENTS_COMMITTEE,
] as const;

export type DeliveryInspectionRoleCode =
  (typeof DELIVERY_INSPECTION_ROLES)[number];

// Ba bộ phận BGH được phân nhóm (thứ tự hiển thị trên UI).
export const CONFIGURABLE_INSPECTION_ROLES = [
  ROLES.SCHOOL_KITCHEN_STAFF,
  ROLES.INGREDIENT_MANAGEMENT,
  ROLES.SCHOOL_NUTRITION_OFFICER,
] as const;

export type ConfigurableInspectionRoleCode =
  (typeof CONFIGURABLE_INSPECTION_ROLES)[number];

// Bộ phận cố định nhóm tùy chọn.
export const FIXED_OPTIONAL_INSPECTION_ROLES = [
  ROLES.PARENTS_COMMITTEE,
] as const;

export type DeliveryInspectionTierCode = "PRIMARY" | "REQUIRED" | "OPTIONAL";

export const DEFAULT_INSPECTION_TIERS: Record<
  DeliveryInspectionRoleCode,
  DeliveryInspectionTierCode
> = {
  [ROLES.SCHOOL_KITCHEN_STAFF]: "PRIMARY",
  [ROLES.INGREDIENT_MANAGEMENT]: "REQUIRED",
  [ROLES.SCHOOL_NUTRITION_OFFICER]: "REQUIRED",
  [ROLES.PARENTS_COMMITTEE]: "OPTIONAL",
} as const;

export const INSPECTION_TIER_LABELS: Record<
  DeliveryInspectionTierCode,
  string
> = {
  PRIMARY: "Người duyệt chính",
  REQUIRED: "Bắt buộc duyệt",
  OPTIONAL: "Tùy chọn",
} as const;

export const LEGACY_INSPECTION_TIERS: Record<
  DeliveryInspectionRoleCode,
  DeliveryInspectionTierCode
> = {
  [ROLES.SCHOOL_KITCHEN_STAFF]: "REQUIRED",
  [ROLES.INGREDIENT_MANAGEMENT]: "REQUIRED",
  [ROLES.SCHOOL_NUTRITION_OFFICER]: "REQUIRED",
  [ROLES.PARENTS_COMMITTEE]: "REQUIRED",
} as const;

/**
 * Phân giải cấu hình tier theo trường: lấy cấu hình DB nếu có,
 * thiếu role nào dùng DEFAULT_INSPECTION_TIERS; PARENTS_COMMITTEE luôn OPTIONAL.
 */
export function resolveSchoolTiers(
  rows: Array<{
    tier: DeliveryInspectionTierCode;
    Role?: { code: string } | null;
    roleCode?: string;
  }>,
): Record<DeliveryInspectionRoleCode, DeliveryInspectionTierCode> {
  const result: Record<DeliveryInspectionRoleCode, DeliveryInspectionTierCode> =
    {
      ...DEFAULT_INSPECTION_TIERS,
    };

  for (const row of rows) {
    const code = (row.Role?.code ?? row.roleCode) as DeliveryInspectionRoleCode;
    if (code && code !== ROLES.PARENTS_COMMITTEE) {
      if (
        code === ROLES.SCHOOL_KITCHEN_STAFF ||
        code === ROLES.INGREDIENT_MANAGEMENT ||
        code === ROLES.SCHOOL_NUTRITION_OFFICER
      ) {
        result[code] = row.tier;
      }
    }
  }

  // PARENTS_COMMITTEE luôn là OPTIONAL
  result[ROLES.PARENTS_COMMITTEE] = "OPTIONAL";
  return result;
}

/**
 * Phân giải snapshot tier của đợt giao: nếu snapshot rỗng trả về null.
 */
/** Xe chỉ chở đồ lưu kho: Ban quản lý nguyên liệu duyệt chính, các bộ phận khác tùy chọn. */
export const DRY_STOCK_INSPECTION_TIERS: Record<
  DeliveryInspectionRoleCode,
  DeliveryInspectionTierCode
> = {
  [ROLES.SCHOOL_KITCHEN_STAFF]: "OPTIONAL",
  [ROLES.INGREDIENT_MANAGEMENT]: "PRIMARY",
  [ROLES.SCHOOL_NUTRITION_OFFICER]: "OPTIONAL",
  [ROLES.PARENTS_COMMITTEE]: "OPTIONAL",
} as const;

/** Trạng thái xe chưa đến trường hoặc đã hủy trước khi kiểm tra: chưa có snapshot là bình thường. */
const NOT_INSPECTED_STATUSES = new Set([
  "CREATED",
  "PREPARING",
  "IN_TRANSIT",
  "CANCELLED",
]);

/**
 * Nhóm duyệt hiệu lực của một xe: snapshot lúc xe đến nếu có; chưa có snapshot thì xe đồ khô
 * theo nhóm đồ khô, xe chưa đến trường (hoặc đã hủy) theo cấu hình hiện tại của trường.
 * LEGACY (cả 4 bộ phận bắt buộc) chỉ còn cho dữ liệu cũ đã qua kiểm tra mà không có snapshot.
 */
export function resolveInspectionTiers(
  row: {
    status: string;
    inspectionRoles?: Parameters<typeof resolveDeliveryTiers>[0];
  },
  isDryOnly: boolean,
  schoolTiers?: Record<
    DeliveryInspectionRoleCode,
    DeliveryInspectionTierCode
  > | null,
): Record<DeliveryInspectionRoleCode, DeliveryInspectionTierCode> {
  return (
    resolveDeliveryTiers(row.inspectionRoles) ??
    (isDryOnly
      ? DRY_STOCK_INSPECTION_TIERS
      : NOT_INSPECTED_STATUSES.has(row.status)
        ? (schoolTiers ?? DEFAULT_INSPECTION_TIERS)
        : LEGACY_INSPECTION_TIERS)
  );
}

export function resolveDeliveryTiers(
  snapshotRows?: Array<{
    tier: DeliveryInspectionTierCode;
    Role?: { code: string } | null;
    roleCode?: string;
  }> | null,
): Record<DeliveryInspectionRoleCode, DeliveryInspectionTierCode> | null {
  if (!snapshotRows || snapshotRows.length === 0) {
    return null;
  }

  const result: Record<DeliveryInspectionRoleCode, DeliveryInspectionTierCode> =
    {
      ...DEFAULT_INSPECTION_TIERS,
    };

  let hasValid = false;
  for (const row of snapshotRows) {
    const code = (row.Role?.code ?? row.roleCode) as DeliveryInspectionRoleCode;
    if (code && DELIVERY_INSPECTION_ROLES.includes(code)) {
      result[code] = row.tier;
      hasValid = true;
    }
  }

  return hasValid ? result : null;
}

/**
 * Kiểm tra hoàn tất kiểm nhận: mọi role PRIMARY và REQUIRED đều đã APPROVE.
 */
export function isInspectionComplete(
  tiers: Record<DeliveryInspectionRoleCode, DeliveryInspectionTierCode>,
  approvedRoleCodes: string[],
): boolean {
  const approvedSet = new Set(approvedRoleCodes);
  for (const role of DELIVERY_INSPECTION_ROLES) {
    const tier = tiers[role];
    if (tier === "PRIMARY" || tier === "REQUIRED") {
      if (!approvedSet.has(role)) {
        return false;
      }
    }
  }
  return true;
}
