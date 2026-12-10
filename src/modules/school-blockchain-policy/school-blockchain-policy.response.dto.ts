export type PolicyChangeStatus = "SCHEDULED" | "CURRENT" | "PAST" | "CANCELLED";

export interface PolicyChangeDTO {
  id: string;
  enabled: boolean;
  /** Thứ Hai bắt đầu có hiệu lực, YYYY-MM-DD theo giờ Việt Nam. */
  effectiveFrom: string;
  reason: string;
  requestedBy: { id: string; fullName: string };
  requestedAt: string;
  status: PolicyChangeStatus;
  cancelledBy: { id: string; fullName: string } | null;
  cancelledAt: string | null;
}

export interface SchoolBlockchainPolicyStateDTO {
  /** Hạ tầng blockchain của toàn hệ thống (biến môi trường). Tắt thì không trường nào ghi. */
  systemEnabled: boolean;
  /** Hôm nay theo giờ Việt Nam. */
  today: string;
  current: {
    enabled: boolean;
    /** Ngày bắt đầu của lần đổi đang áp dụng; null khi trường chưa đổi lần nào (mặc định bật). */
    since: string | null;
    isDefault: boolean;
  };
  scheduled: PolicyChangeDTO | null;
  history: PolicyChangeDTO[];
  /** Ngày một yêu cầu gửi hôm nay sẽ có hiệu lực. */
  nextEffectiveFrom: string;
  canManage: boolean;
  /** Lý do chưa được tắt (đang có sự cố ATTP chưa đóng); null khi tắt được. */
  offBlockedReason: string | null;
}
