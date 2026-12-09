export type RecordCorrectionKind = "DELIVERY_INSPECTION" | "COOKING_BATCH";
export type RecordCorrectionStatus =
  "PENDING" | "APPROVED" | "REJECTED" | "WITHDRAWN";

/** One field of one lot: the value when the request was sent and the value asked for. */
export type RecordCorrectionChangeResponseDTO = {
  /** Lô (kiểm nhận) hoặc lô trong mẻ (mẻ nấu). */
  target: {
    lotId: string;
    dishId: string | null;
  };
  /** Mã lô và tên nguyên liệu, để người duyệt đọc được mà không mở bản ghi. */
  label: string;
  dishName: string | null;
  field: "receivedQuantity" | "manufactureDate" | "expiryDate" | "quantityUsed";
  fieldLabel: string;
  from: string | null;
  to: string | null;
  unit: string | null;
};

export type RecordCorrectionResponseDTO = {
  id: string;
  kind: RecordCorrectionKind;
  kindLabel: string;
  recordId: string;
  /** Số phiếu giao kèm NCC, hoặc mã mẻ kèm món. */
  recordLabel: string;
  /** Thời điểm bản ghi được niêm phong (nhận hàng, hoàn thành mẻ). */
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
  pendingByKind: Record<RecordCorrectionKind, number>;
  /** Thời điểm gửi của yêu cầu chờ duyệt cũ nhất; null khi không có yêu cầu chờ. */
  oldestPendingAt: string | null;
};
