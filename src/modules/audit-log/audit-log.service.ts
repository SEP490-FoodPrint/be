import type { Prisma } from "../../generated/prisma/client";
import type { AuthPrincipal } from "../../types/auth";
import { assertPermission } from "../../utils/authorization";
import { HttpError } from "../../utils/http-error";
import {
  AUDIT_ACTION_LABELS,
  AUDIT_ACTIONS,
  AUDIT_ENTITY_LABELS,
  AUDIT_ENTITY_TYPES,
  ROLE_LABELS,
  readChanges,
  type AuditAction,
  type AuditChange,
  type AuditEntityType,
} from "./audit-log.catalog";
import {
  auditLogRepository,
  type AuditLogFilter,
  type AuditLogRepository,
  type AuditLogRow,
} from "./audit-log.repository";
import type { AuditLogListQueryRequestDTO } from "./audit-log.request.dto";
import type {
  AuditLogDetailDTO,
  AuditLogFiltersResponseDTO,
  AuditLogItemDTO,
  AuditLogListResponseDTO,
} from "./audit-log.response.dto";

export const AUDIT_LOG_VIEW_PERMISSION = "audit_log.view";

const DEFAULT_LIMIT = 20;
const MAX_SUMMARY = 300;
const MAX_REASON = 500;

/** Một dòng nhật ký do service nghiệp vụ gửi sang, trong cùng giao dịch với thao tác. */
export interface AuditEntry {
  action: AuditAction;
  entityType: AuditEntityType;
  entityId?: string | null;
  entityCode?: string | null;
  summary: string;
  changes?: AuditChange[];
  reason?: string | null;
  correlationId?: string | null;
}

/** Ghi nhật ký; tách riêng để test của các module khác thay bằng bản giả. */
export interface AuditLogWriter {
  record(
    tx: Prisma.TransactionClient,
    actor: AuthPrincipal | null,
    schoolId: string,
    entry: AuditEntry,
  ): Promise<void>;
}

function clip(value: string, max: number) {
  const text = value.trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function schoolOf(principal: AuthPrincipal) {
  if (principal.orgType !== "SCHOOL" || !principal.schoolId)
    throw new HttpError(403, "Nhật ký thao tác chỉ xem trong phạm vi trường");
  return principal.schoolId;
}

/** Ngày theo giờ Việt Nam → mốc UTC; `to` bao gồm cả ngày cuối. */
function rangeOf(query: AuditLogListQueryRequestDTO) {
  const start = (day: string) => new Date(`${day}T00:00:00.000+07:00`);
  return {
    from: query.from ? start(query.from) : undefined,
    to: query.to
      ? new Date(start(query.to).getTime() + 24 * 60 * 60 * 1000)
      : undefined,
  };
}

function labelOf<T extends string>(labels: Record<T, string>, value: string) {
  return (labels as Record<string, string>)[value] ?? value;
}

function itemOf(row: AuditLogRow): AuditLogItemDTO {
  return {
    id: row.id,
    occurredAt: row.occurredAt.toISOString(),
    actor: row.actor
      ? { id: row.actor.id, fullName: row.actor.fullName }
      : null,
    actorRole: row.actorRole,
    actorRoleLabel: row.actorRole
      ? (ROLE_LABELS[row.actorRole] ?? row.actorRole)
      : null,
    action: row.action,
    actionLabel: labelOf(AUDIT_ACTION_LABELS, row.action),
    entityType: row.entityType,
    entityTypeLabel: labelOf(AUDIT_ENTITY_LABELS, row.entityType),
    entityId: row.entityId,
    entityCode: row.entityCode,
    summary: row.summary,
    reason: row.reason,
    changeCount: readChanges(row.changes).length,
  };
}

export function createAuditLogService(
  repository: AuditLogRepository = auditLogRepository,
) {
  return {
    async record(
      tx: Prisma.TransactionClient,
      actor: AuthPrincipal | null,
      schoolId: string,
      entry: AuditEntry,
    ): Promise<void> {
      await repository.insert(tx, {
        schoolId,
        actorUserId: actor?.id ?? null,
        actorRole: actor ? actor.role : null,
        action: entry.action,
        entityType: entry.entityType,
        entityId: entry.entityId ?? null,
        entityCode: entry.entityCode ? clip(entry.entityCode, 60) : null,
        summary: clip(entry.summary, MAX_SUMMARY),
        changes: (entry.changes ?? []).map((change) => ({ ...change })),
        reason: entry.reason ? clip(entry.reason, MAX_REASON) : null,
        correlationId: entry.correlationId ?? null,
      });
    },

    async list(
      query: AuditLogListQueryRequestDTO,
      principal: AuthPrincipal,
    ): Promise<AuditLogListResponseDTO> {
      assertPermission(principal, AUDIT_LOG_VIEW_PERMISSION);
      const schoolId = schoolOf(principal);
      const page = query.page ?? 1;
      const limit = query.limit ?? DEFAULT_LIMIT;
      const filter: AuditLogFilter = {
        action: query.action,
        entityType: query.entityType,
        actorUserId: query.actorUserId,
        entityId: query.entityId,
        q: query.q,
        ...rangeOf(query),
      };
      const db = await repository.connect();
      const [rows, total] = await Promise.all([
        repository.list(db, schoolId, filter, {
          skip: (page - 1) * limit,
          take: limit,
        }),
        repository.count(db, schoolId, filter),
      ]);
      const totalPages = Math.max(1, Math.ceil(total / limit));
      return {
        items: rows.map(itemOf),
        pagination: {
          page,
          limit,
          total,
          totalPages,
          hasNext: page < totalPages,
        },
      };
    },

    async get(
      id: string,
      principal: AuthPrincipal,
    ): Promise<AuditLogDetailDTO> {
      assertPermission(principal, AUDIT_LOG_VIEW_PERMISSION);
      const schoolId = schoolOf(principal);
      const db = await repository.connect();
      const row = await repository.find(db, schoolId, id);
      if (!row) throw new HttpError(404, "Không tìm thấy dòng nhật ký");
      const related = row.correlationId
        ? await repository.related(db, schoolId, row.correlationId, row.id)
        : [];
      return {
        ...itemOf(row),
        changes: readChanges(row.changes).map((change) => ({
          field: change.field,
          label: change.label,
          before: change.before,
          after: change.after,
          masked: change.masked === true,
        })),
        correlationId: row.correlationId,
        related: related.map(itemOf),
      };
    },

    async filters(
      principal: AuthPrincipal,
    ): Promise<AuditLogFiltersResponseDTO> {
      assertPermission(principal, AUDIT_LOG_VIEW_PERMISSION);
      const schoolId = schoolOf(principal);
      const db = await repository.connect();
      const actors = await repository.actors(db, schoolId);
      return {
        actions: AUDIT_ACTIONS.map((value) => ({
          value,
          label: AUDIT_ACTION_LABELS[value],
        })),
        entityTypes: AUDIT_ENTITY_TYPES.map((value) => ({
          value,
          label: AUDIT_ENTITY_LABELS[value],
        })),
        actors: actors.map((actor) => ({
          id: actor.id,
          fullName: actor.fullName,
        })),
      };
    },
  };
}

export type AuditLogService = ReturnType<typeof createAuditLogService>;
export const auditLogService = createAuditLogService();
/** Bản ghi dùng chung cho các service nghiệp vụ. */
export const auditLogWriter: AuditLogWriter = auditLogService;
