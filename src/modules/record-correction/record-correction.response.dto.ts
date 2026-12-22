export type RecordCorrectionKind =
  | "DELIVERY_DECLARATION"
  | "DELIVERY_INSPECTION"
  | "RETAINED_SAMPLE"
  | "MEAL_DISTRIBUTION"
  | "COOKING_BATCH";
export type RecordCorrectionStatus =
  "PENDING" | "APPROVED" | "REJECTED" | "WITHDRAWN";

export type RecordCorrectionField =
  | "vehiclePlate"
  | "driverName"
  | "driverPhone"
  | "sourceFacilityId"
  | "lotCode"
  | "receivedQuantity"
  | "manufactureDate"
  | "expiryDate"
  | "decision"
  | "inspectionNote"
  | "photoHash"
  | "storageUnitId"
  | "storageLocation"
  | "quantity"
  | "sampledAt"
  | "mealAllocation";

/** One stored change: a single field of one record/lot/allocation, with readable labels. */
export type RecordCorrectionChangeResponseDTO = {
  target: {
    deliveryItemId?: string | null;
    lotId?: string | null;
    dishId?: string | null;
    mealAllocationId?: string | null;
    storageUnitId?: string | null;
    roleId?: string | null;
  };
  label: string;
  dishName: string | null;
  field: RecordCorrectionField | "quantityUsed";
  fieldLabel: string;
  from: string | null;
  to: string | null;
  unit: string | null;
  /** Readable summary values when raw IDs/JSON are stored in `from`/`to`. */
  fromDisplay?: string | null;
  toDisplay?: string | null;
  /** Internal metadata (e.g., new photoPublicId/photoHash or allocation batch rows). */
  meta?: Record<string, unknown> | null;
  /** Chỉ thay đổi ảnh: link xem ảnh trước và sau khi sửa (null khi không có ảnh). */
  fromPhotoUrl?: string | null;
  toPhotoUrl?: string | null;
};

export type RecordCorrectionResponseDTO = {
  id: string;
  kind: RecordCorrectionKind;
  kindLabel: string;
  recordId: string;
  /** Số phiếu giao kèm NCC/trường, mẫu lưu món, hoặc bữa ăn ngày. */
  recordLabel: string;
  /** Thời điểm bản ghi được niêm phong. */
  sealedAt: string | null;
  status: RecordCorrectionStatus;
  reason: string;
  changes: RecordCorrectionChangeResponseDTO[];
  requestedBy: { id: string; fullName: string };
  requestedAt: string;
  decidedBy: { id: string; fullName: string } | null;
  decidedAt: string | null;
  decisionNote: string | null;
  /** Bằng chứng mới nhất lúc gửi, và bằng chứng phiên bản mới sau khi duyệt. */
  baseProof: { id: string; version: number } | null;
  newProof: {
    id: string;
    version: number;
    transactionStatus: "PREPARED" | "SUBMITTED" | "CONFIRMED" | "FAILED";
    transactionHash: string | null;
  } | null;
  /**
   * Yêu cầu chờ duyệt không còn duyệt được nữa (bước sau đã bắt đầu, bản ghi đã đổi...):
   * lý do đọc lúc xem; null khi còn duyệt được hoặc không còn chờ duyệt.
   */
  approvalBlockedReason: string | null;
  /** Người đang xem được làm gì với yêu cầu này. */
  allowedActions: ("APPROVE" | "REJECT" | "WITHDRAW")[];
};

export type RecordCorrectionHistoryResponseDTO = {
  kind: RecordCorrectionKind;
  recordId: string;
  recordLabel: string;
  corrections: RecordCorrectionResponseDTO[];
  /** Mọi phiên bản bằng chứng của bản ghi, mới nhất trước. */
  proofs: {
    id: string;
    version: number;
    changeReason: string | null;
    transactionStatus: "PREPARED" | "SUBMITTED" | "CONFIRMED" | "FAILED";
    transactionHash: string | null;
    createdAt: string;
  }[];
};

/** Số yêu cầu theo trạng thái và loại, để làm bộ đếm và việc cần xử lý (không kèm nội dung). */
export type RecordCorrectionSummaryResponseDTO = {
  byStatus: Record<RecordCorrectionStatus, number>;
  pendingByKind: Record<
    | "DELIVERY_DECLARATION"
    | "DELIVERY_INSPECTION"
    | "RETAINED_SAMPLE"
    | "MEAL_DISTRIBUTION",
    number
  >;
  /** Thời điểm gửi của yêu cầu chờ duyệt cũ nhất; null khi không có yêu cầu chờ. */
  oldestPendingAt: string | null;
};
