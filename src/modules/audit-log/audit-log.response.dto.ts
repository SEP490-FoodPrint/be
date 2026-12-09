export interface AuditLogChangeDTO {
  field: string;
  label: string;
  before: string | null;
  after: string | null;
  /** Dữ liệu nhạy cảm: chỉ biết trường này đã đổi, không lưu giá trị. */
  masked: boolean;
}

export interface AuditLogItemDTO {
  id: string;
  occurredAt: string;
  /** null khi hệ thống tự làm. */
  actor: { id: string; fullName: string } | null;
  actorRole: string | null;
  actorRoleLabel: string | null;
  action: string;
  actionLabel: string;
  entityType: string;
  entityTypeLabel: string;
  entityId: string | null;
  entityCode: string | null;
  summary: string;
  reason: string | null;
  changeCount: number;
}

export interface AuditLogDetailDTO extends AuditLogItemDTO {
  changes: AuditLogChangeDTO[];
  correlationId: string | null;
  /** Các dòng khác của cùng một thao tác. */
  related: AuditLogItemDTO[];
}

export interface AuditLogListResponseDTO {
  items: AuditLogItemDTO[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
    hasNext: boolean;
  };
}

export interface AuditLogFiltersResponseDTO {
  actions: { value: string; label: string }[];
  entityTypes: { value: string; label: string }[];
  actors: { id: string; fullName: string }[];
}
