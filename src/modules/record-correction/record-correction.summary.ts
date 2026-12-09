import type {
  RecordCorrectionKind,
  RecordCorrectionStatus,
  RecordCorrectionSummaryResponseDTO,
} from "./record-correction.response.dto";

export type SummaryGroup = {
  kind: string;
  status: string;
  _count: { _all: number };
  _min: { requestedAt: Date | null };
};

/** Gộp các nhóm (loại, trạng thái) thành số liệu cho bộ đếm và việc cần xử lý. */
export function summaryOf(
  groups: SummaryGroup[],
): RecordCorrectionSummaryResponseDTO {
  const byStatus = { PENDING: 0, APPROVED: 0, REJECTED: 0, WITHDRAWN: 0 };
  const pendingByKind = { DELIVERY_INSPECTION: 0, COOKING_BATCH: 0 };
  let oldest: Date | null = null;
  for (const group of groups) {
    const count = group._count._all;
    if (group.status in byStatus)
      byStatus[group.status as RecordCorrectionStatus] += count;
    if (group.status === "PENDING") {
      if (group.kind in pendingByKind)
        pendingByKind[group.kind as RecordCorrectionKind] += count;
      const at = group._min.requestedAt;
      if (at && (!oldest || at < oldest)) oldest = at;
    }
  }
  return {
    byStatus,
    pendingByKind,
    oldestPendingAt: oldest?.toISOString() ?? null,
  };
}
