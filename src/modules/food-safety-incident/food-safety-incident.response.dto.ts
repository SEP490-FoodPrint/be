import type {
  CANCELLATION_REASONS,
  CULPRIT_NODE_TYPES,
  FOOD_SAFETY_INCIDENT_STATUSES,
  PRELIMINARY_ASSESSMENTS,
} from "./food-safety-incident.validation";

export type FoodSafetyIncidentStatusDTO =
  (typeof FOOD_SAFETY_INCIDENT_STATUSES)[number];
export type FoodSafetyIncidentSourceDTO =
  "PARENT_REPORT" | "TEACHER_REPORT" | "SCHOOL_DIRECT" | "LEGACY_IMPORT";
export type FoodSafetyIncidentActionDTO =
  | "FORWARD"
  | "CANCEL"
  | "PLAN_INSPECTION"
  | "RECORD_INSPECTION_RESULT"
  | "UPDATE_INSPECTION_TEAM"
  | "CLOSE";
export type CulpritNodeTypeDTO = (typeof CULPRIT_NODE_TYPES)[number];

export interface FoodSafetyIncidentClassDTO {
  id: string;
  name: string;
}

export interface FoodSafetyIncidentCulpritDTO {
  id: string;
  nodeType: CulpritNodeTypeDTO;
  ingredientLotId: string | null;
  supplierId: string | null;
  sourceFacilityId: string | null;
  note: string | null;
  markedAt: string;
}

/** v6 (PR-G): file đính kèm hồ sơ; `url` là URL ký 10 phút (`null` khi chưa ký được). */
export interface FoodSafetyIncidentAttachmentDTO {
  id: string;
  stage: "REPORT" | "SCHOOL_REVIEW" | "INSPECTION_RESULT";
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
  url: string | null;
}

/** PR6a: đợt kiểm tra theo projection người báo (Q23) — không có teamDescription/members, người ghi chỉ tên/vai trò. */
export interface FoodSafetyIncidentInspectionReporterDTO {
  id: string;
  status: "PLANNED" | "COMPLETED";
  scheduledAt: string;
  completedAt: string | null;
  resultSummary: string | null;
  overallConclusion:
    | "SUPPLIER_AT_FAULT"
    | "SCHOOL_AT_FAULT"
    | "MIXED_FAULT"
    | "NOT_FOOD_RELATED"
    | "INCONCLUSIVE"
    | null;
  recordedBy: { fullName: string; roleCode: string } | null;
  findings: {
    supplier: { id: string; name: string };
    finding: "AT_FAULT" | "CLEARED" | "INCONCLUSIVE";
    evidenceNote: string | null;
  }[];
  /** v6: file kết quả kiểm tra (INSPECTION_RESULT) của đợt. */
  attachments: FoodSafetyIncidentAttachmentDTO[];
}

export interface FoodSafetyIncidentInspectionFullDTO extends Omit<
  FoodSafetyIncidentInspectionReporterDTO,
  "recordedBy"
> {
  /** Chỉ đợt cũ có mô tả tự do; đoàn mới trả `null` và dùng `members`. */
  teamDescription: string | null;
  /** Thành viên đoàn theo thứ tự nhập (specs/simplified-inspection-result); đợt cũ trả `[]`. */
  members: { fullName: string; jobTitle: string }[];
  createdAt: string;
  createdBy: { id: string; fullName: string };
  recordedBy: { id: string; fullName: string; roleCode: string } | null;
}

export interface FoodSafetyIncidentListItemDTO {
  id: string;
  code: string | null;
  schoolId: string;
  reportedByUserId: string | null;
  title: string;
  description: string;
  status: FoodSafetyIncidentStatusDTO;
  source: FoodSafetyIncidentSourceDTO;
  reportedSymptomaticCount: number | null;
  exposedPortionCount: number;
  classes: FoodSafetyIncidentClassDTO[];
  culprits: FoodSafetyIncidentCulpritDTO[];
  recipientCommuneFoodSafetyUnitId: string | null;
  occurredAt: string | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface FoodSafetyIncidentListResponseDTO {
  items: FoodSafetyIncidentListItemDTO[];
  pagination: { page: number; limit: number; hasNext: boolean };
}

export interface FoodSafetyIncidentHistoryDTO {
  fromStatus: FoodSafetyIncidentStatusDTO | null;
  toStatus: FoodSafetyIncidentStatusDTO;
  actorName: string | null;
  actorOrgType: string | null;
  createdAt: string;
}

/** Projection cho người báo (Q23): chỉ nội dung đã gửi, tiến độ và lý do hủy. */
export interface FoodSafetyIncidentReporterDetailDTO {
  view: "REPORTER";
  id: string;
  code: string | null;
  title: string;
  description: string;
  status: FoodSafetyIncidentStatusDTO;
  source: FoodSafetyIncidentSourceDTO;
  reportedSymptomaticCount: number | null;
  exposedPortionCount: number;
  symptomDescription: string | null;
  occurredAt: string | null;
  reportedClass: { id: string; name: string } | null;
  classes: FoodSafetyIncidentClassDTO[];
  culprits: FoodSafetyIncidentCulpritDTO[];
  cancellationReason: (typeof CANCELLATION_REASONS)[number] | null;
  cancellationNote: string | null;
  histories: FoodSafetyIncidentHistoryDTO[];
  inspections: FoodSafetyIncidentInspectionReporterDTO[];
  /** v6: người báo chỉ thấy file REPORT; projection đầy đủ thêm SCHOOL_REVIEW. */
  attachments: FoodSafetyIncidentAttachmentDTO[];
  allowedActions: FoodSafetyIncidentActionDTO[];
  createdAt: string;
  updatedAt: string;
}

/** Projection đầy đủ cho BGH, ATTP nhận hồ sơ và System Admin. */
export interface FoodSafetyIncidentFullDetailDTO extends Omit<
  FoodSafetyIncidentReporterDetailDTO,
  "view" | "histories" | "inspections"
> {
  inspections: FoodSafetyIncidentInspectionFullDTO[];
  view: "FULL";
  school: { id: string; name: string };
  reportedBy: { id: string; fullName: string } | null;
  reportedRoleCode: string | null;
  preliminaryAssessment: (typeof PRELIMINARY_ASSESSMENTS)[number] | null;
  preliminaryNote: string | null;
  reviewedBy: { id: string; fullName: string } | null;
  reviewedAt: string | null;
  recipientUnit: { id: string; name: string } | null;
  resolvedAt: string | null;
  forwardings: {
    id: string;
    recipientCommuneFoodSafetyUnitId: string | null;
    recipientOrganization: string;
    status: "PENDING" | "SENT" | "FAILED";
    forwardedAt: string | null;
    receivedAt: string | null;
    createdAt: string;
    /** PR5b: phiên bản snapshot gửi kèm; NULL với bản chuyển cũ. */
    traceSnapshotVersion: number | null;
  }[];
  traceCompleteness: TraceCompletenessDTO | null;
  traceSnapshots: FoodSafetyIncidentTraceSnapshotSummaryDTO[];
  /** Bữa nghi ngờ đã gắn; không trả trạng thái phát (luôn là đã phát khi gắn). */
  allocations: {
    mealAllocationId: string;
    mealDate: string;
    mealType: string;
    mealName: string | null;
    classId: string;
    className: string;
  }[];
  histories: (FoodSafetyIncidentHistoryDTO & {
    actor: { id: string; fullName: string; roleCode: string } | null;
    note: string | null;
  })[];
}

export type TraceCompletenessDTO = "COMPLETE" | "PARTIAL" | "MISSING";

export type TraceMissingReasonDTO =
  | { code: "NO_ALLOCATIONS" }
  | { code: "ALLOCATION_WITHOUT_COOKING_BATCH"; mealAllocationId: string }
  | {
      code:
        | "COOKING_BATCH_DISH_WITHOUT_LOTS"
        | "COOKING_BATCH_DISH_WITHOUT_RETAINED_SAMPLE";
      cookingBatchId: string;
      dishId: string;
    };

export interface FoodSafetyIncidentTraceSnapshotSummaryDTO {
  id: string;
  version: number;
  completeness: TraceCompletenessDTO;
  missingReasons: TraceMissingReasonDTO[];
  payloadVersion: number;
  hashAlgorithm: string;
  payloadHash: string;
  createdAt: string;
  createdBy: { id: string; fullName: string };
}

/** Payload chuẩn hóa v1: chỉ kiểu nguyên thủy, mảng sắp xếp theo ID. */
export interface TracePayloadV1DTO {
  incident: { id: string; code: string | null; schoolId: string };
  allocations: {
    id: string;
    dailyMealPortionId: string;
    classId: string;
    className: string;
    mealDate: string;
    mealType: string;
    totalPortions: number;
    status: string;
    distributedAt: string | null;
    finalizedAt: string | null;
  }[];
  cookingBatches: {
    id: string;
    batchCode: string;
    menuDayId: string;
    mealType: string;
    status: string;
    completedAt: string | null;
  }[];
  allocationBatches: {
    mealAllocationId: string;
    cookingBatchId: string;
    dishId: string;
    dishName: string;
    allocatedPortions: string;
  }[];
  lotUsages: {
    cookingBatchId: string;
    dishId: string;
    ingredientLotId: string;
    quantityUsed: string;
    unit: string;
  }[];
  ingredientLots: {
    id: string;
    lotCode: string;
    ingredientId: string;
    ingredientName: string;
    supplierId: string;
    deliveryId: string;
    deliveryNo: string;
    sourceFacilityId: string | null;
    manufactureDate: string | null;
    expiryDate: string | null;
    unit: string;
  }[];
  suppliers: { id: string; name: string }[];
  sourceFacilities: {
    id: string;
    supplierId: string;
    name: string;
    facilityCode: string | null;
  }[];
  retainedSamples: {
    id: string;
    cookingBatchId: string;
    dishId: string;
    sampledAt: string;
    status: string;
    quantity: string | null;
    unit: string | null;
    storageLocation: string | null;
    photoHash: string | null;
  }[];
  potentialExposedPortionCount: number;
}

/** Payload v2 (PR-G): v1 + file REPORT/SCHOOL_REVIEW (sha256) để neo chứng cứ. */
export interface TracePayloadV2DTO extends TracePayloadV1DTO {
  evidenceFiles: {
    id: string;
    stage: "REPORT" | "SCHOOL_REVIEW";
    mimeType: string;
    sizeBytes: number;
    sha256: string;
  }[];
}

export interface FoodSafetyIncidentTraceSnapshotDTO extends FoodSafetyIncidentTraceSnapshotSummaryDTO {
  incidentId: string;
  /** Snapshot cũ giữ payload v1; snapshot mới dùng v2. */
  payload: Omit<
    TracePayloadV1DTO | TracePayloadV2DTO,
    "allocations" | "cookingBatches"
  > & {
    allocations: (TracePayloadV1DTO["allocations"][number] & {
      mealName: string | null;
    })[];
    cookingBatches: (TracePayloadV1DTO["cookingBatches"][number] & {
      mealName: string | null;
    })[];
    evidenceFiles?: TracePayloadV2DTO["evidenceFiles"];
  };
  /** Hash tính lại từ payload đã lưu khớp `payloadHash`. */
  hashMatches: boolean;
}

export type FoodSafetyIncidentDetailResponseDTO =
  FoodSafetyIncidentReporterDetailDTO | FoodSafetyIncidentFullDetailDTO;

/** GĐ1: Tùy chọn bữa nghi ngờ trong 24 giờ trước `occurredAt`. */
export interface FoodSafetyIncidentMealOptionDishDTO {
  dishId: string;
  dishName: string;
  cookingBatchId: string;
  allocatedPortions: number;
}

export interface FoodSafetyIncidentMealOptionDTO {
  mealAllocationId: string;
  dailyMealPortionId: string;
  classId: string;
  className: string;
  mealDate: string;
  mealType: string;
  mealName: string | null;
  allocationStatus: "DISTRIBUTED" | "FINALIZED";
  distributedAt: string | null;
  totalPortions: number;
  dishes: FoodSafetyIncidentMealOptionDishDTO[];
}

export interface FoodSafetyIncidentMealOptionsResponseDTO {
  items: FoodSafetyIncidentMealOptionDTO[];
}

/**
 * specs/incident-trace-after-publish.
 * Chưa có kết quả, `investigationTree`: lớp học → bữa ăn → món ăn → mẻ nấu → mẫu lưu → lô nguyên liệu.
 * Có kết quả, hai cây có gốc `RETAINED_SAMPLE`:
 * `affectedClassTree`: mẫu lưu → mẻ nấu → món ăn → bữa ăn → lớp học.
 * `violatingLotTree`: mẫu lưu → nguyên liệu → NCC → nguồn cung.
 */
export type TraceTreeNodeTypeDTO =
  | "RETAINED_SAMPLE"
  | "COOKING_BATCH"
  | "DISH"
  | "MEAL"
  | "CLASS"
  | "INGREDIENT"
  | "INGREDIENT_LOT"
  | "SUPPLIER"
  | "SOURCE_FACILITY";

export interface TraceTreeLotDTO {
  id: string;
  lotCode: string;
  quantityUsed: string;
  unit: string;
  expiryDate: string | null;
}

export interface TraceTreeNodeDTO {
  type: TraceTreeNodeTypeDTO;
  id: string;
  label: string;
  meta?: Record<string, unknown>;
  /**
   * `affectedClassTree`, CLASS: số suất của món này nhận từ mẻ nấu này.
   * `investigationTree`: số suất của lớp (CLASS), số suất lớp nhận từ mẻ (COOKING_BATCH).
   */
  portionCount?: number;
  /** `affectedClassTree`, CLASS: suất ăn có trong phiếu báo cáo; `false` là lớp khác ăn chung mẻ. */
  reported?: boolean;
  /** INGREDIENT, SUPPLIER: các lô nguyên nhân của nút. */
  lots?: TraceTreeLotDTO[];
  /** Chính đối tượng này được kết luận là nguyên nhân; không lan theo đường đi. */
  flagged: boolean;
  suspended?: boolean;
  /** RETAINED_SAMPLE: món trong mẻ nấu có mẫu lưu theo snapshot. */
  hasRetainedSample?: boolean;
  retainedSampleStatus?: "STORED" | "DISPOSED" | null;
  /** RETAINED_SAMPLE: `null` khi hồ sơ chưa có kết quả hoặc hồ sơ cũ không có xác nhận. */
  assessmentStatus?: "NO_ISSUE" | "HAS_ISSUE" | null;
  assessmentDescription?: string | null;
  children: TraceTreeNodeDTO[];
}

export interface FoodSafetyIncidentTraceTreeResponseDTO {
  incidentId: string;
  incidentCode: string | null;
  incidentStatus: FoodSafetyIncidentStatusDTO;
  snapshotVersion: number | null;
  snapshotCreatedAt: string | null;
  reportedSymptomaticCount: number | null;
  exposedPortionCount: number;
  culpritsVisible: boolean;
  culprits: FoodSafetyIncidentCulpritDTO[];
  /** Rỗng khi hồ sơ đã có kết quả. */
  investigationTree: TraceTreeNodeDTO[];
  /** Rỗng khi hồ sơ chưa có kết quả. */
  affectedClassTree: TraceTreeNodeDTO[];
  /** Rỗng khi hồ sơ chưa có kết quả. */
  violatingLotTree: TraceTreeNodeDTO[];
}

/** GĐ2: Trường liên đới 3 mức trên toàn hệ thống. */
export type RelatedSchoolMatchLevelDTO =
  "SAME_LOT" | "SAME_SOURCE_SAME_DAY" | "SAME_SUPPLIER_SAME_DAY";

export interface RelatedSchoolItemDTO {
  schoolId: string;
  schoolName: string;
  wardName: string | null;
  provinceName: string | null;
  matchLevel: RelatedSchoolMatchLevelDTO;
  matchedIngredients: string[];
  matchedLots: string[];
  matchedSuppliers: string[];
  matchedSourceFacilities: string[];
  alertCount: number;
  lastAlertedAt: string | null;
}

export interface FoodSafetyIncidentRelatedSchoolsResponseDTO {
  incidentId: string;
  items: RelatedSchoolItemDTO[];
}

export interface CreatedIncidentSchoolAlertDTO {
  id: string;
  code: string | null;
  incidentId: string;
  targetSchoolId: string;
  targetSchoolName: string;
  matchLevel: RelatedSchoolMatchLevelDTO;
  contextSummary: {
    matchLevel: RelatedSchoolMatchLevelDTO;
    matchedIngredients: string[];
    matchedLots: string[];
    matchedSuppliers: string[];
    matchedSourceFacilities: string[];
  };
  message: string;
  status: "PENDING" | "SENT" | "FAILED";
  recipientCount: number;
  createdAt: string;
}

export interface FoodSafetyIncidentSchoolAlertsResponseDTO {
  incidentId: string;
  items: CreatedIncidentSchoolAlertDTO[];
}
