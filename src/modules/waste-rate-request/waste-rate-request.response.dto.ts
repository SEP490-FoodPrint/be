export type WasteRateRequestStatus =
  "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED";
export type WasteRateItemApplyStatus = "WAITING" | "APPLIED" | "SUPERSEDED";

/** Một nguyên liệu trong đề xuất; tỷ lệ là chuỗi thập phân 4 chữ số ("0.2000" = 20%). */
export interface WasteRateRequestItemDTO {
  id: string;
  ingredientEntryId: string;
  ingredientName: string;
  unit: string;
  oldRate: string;
  newRate: string;
  applyStatus: WasteRateItemApplyStatus;
  appliedAt: string | null;
  note: string | null;
}

export interface WasteRateRequestDTO {
  id: string;
  status: WasteRateRequestStatus;
  reason: string;
  requestedBy: { id: string; fullName: string };
  requestedAt: string;
  reviewedBy: { id: string; fullName: string } | null;
  reviewedAt: string | null;
  reviewNote: string | null;
  items: WasteRateRequestItemDTO[];
}

export interface WasteRateRequestListResponseDTO {
  items: WasteRateRequestDTO[];
  page: number;
  limit: number;
  total: number;
  /** Số đề xuất đang chờ duyệt của trường (0 hoặc 1). */
  pendingCount: number;
}
