import type {
  ENFORCEMENT_ACTION_TYPES,
  ENFORCEMENT_DECISION_STATUSES,
  ENFORCEMENT_EXECUTION_STATUSES,
  OWN_ENFORCEMENT_STATUSES,
  RESTRICTION_TYPES,
} from "./supplier-enforcement.validation";

export interface EnforcementActorDTO {
  id: string;
  fullName: string;
  roleCode: string;
}

export interface AffectedSchoolWithStockDTO {
  schoolId: string;
  schoolName: string;
  lotCount: number;
  lots: {
    id: string;
    lotCode: string;
    ingredientName: string;
    availableQuantity: string;
    unit: string;
  }[];
}

export interface SupplierEnforcementActionDTO {
  id: string;
  incident: { id: string; code: string | null; title: string; status: string };
  supplier: { id: string; name: string };
  sourceFacilityId: string | null;
  sourceFacilityName: string | null;
  sourceFacilityCode: string | null;
  actionType: (typeof ENFORCEMENT_ACTION_TYPES)[number];
  requestReason: string;
  evidenceInspection: {
    id: string;
    status: "PLANNED" | "COMPLETED";
    overallConclusion: string | null;
    completedAt: string | null;
  } | null;
  requestedBy: EnforcementActorDTO;
  decisionStatus: (typeof ENFORCEMENT_DECISION_STATUSES)[number];
  decidedBy: EnforcementActorDTO | null;
  decidedAt: string | null;
  decisionNote: string | null;
  executionStatus: (typeof ENFORCEMENT_EXECUTION_STATUSES)[number];
  executedAt: string | null;
  executionNote: string | null;
  createdAt: string;
  updatedAt: string;
  /** GĐ3 (Q4): gợi ý danh sách trường đang giữ lô tồn từ nguồn vừa bị đình chỉ. */
  affectedSchoolsWithStock?: AffectedSchoolWithStockDTO[];
}

export interface SupplierRestrictionDTO {
  id: string;
  restrictionType: (typeof RESTRICTION_TYPES)[number];
  incidentId: string | null;
  sourceFacilityId: string | null;
  sourceFacilityName: string | null;
  sourceFacilityCode: string | null;
  activatedAt: string;
  lockedAccountCount: number;
}

export interface SupplierEnforcementActionDetailDTO extends SupplierEnforcementActionDTO {
  /** Chỉ System Admin: hạn chế đang hiệu lực của NCC (mọi sự cố). */
  activeRestrictions: SupplierRestrictionDTO[] | null;
}

export interface SupplierEnforcementListResponseDTO {
  items: SupplierEnforcementActionDTO[];
  pagination: { page: number; limit: number; hasNext: boolean };
}

export interface SupplierEnforcementDecisionResponseDTO {
  action: SupplierEnforcementActionDTO;
  /** Số tài khoản chuyển LOCKED/ACTIVE trong lần thực thi này. */
  lockedAccountCount: number;
  unlockedAccountCount: number;
  supplierIntakeState: string;
}

/**
 * E23: một quyết định chế tài đã áp dụng (có tạo hạn chế) trên trang chỉ đọc của NCC.
 * Allowlist cố định: không có `incidentId`, mã phiếu, `evidenceInspectionId`, người đề nghị hay người duyệt.
 */
export interface SupplierOwnEnforcementTargetDTO {
  type: "SUPPLIER" | "SOURCE_FACILITY";
  id: string;
  name: string;
  facilityCode: string | null;
}

export interface SupplierOwnEnforcementItemDTO {
  id: string;
  actionType: "SUSPEND_SOURCE" | "PAUSE_INTAKE" | "LOCK_ACCOUNT";
  target: SupplierOwnEnforcementTargetDTO;
  reason: string;
  effectiveAt: string;
  liftedAt: string | null;
  status: (typeof OWN_ENFORCEMENT_STATUSES)[number];
}

export interface SupplierOwnEnforcementListResponseDTO {
  items: SupplierOwnEnforcementItemDTO[];
  pagination: { page: number; limit: number; hasNext: boolean };
}
