import { Prisma } from "../../generated/prisma/client";
import type { PrismaClient } from "../../generated/prisma/client";
import { getPrisma } from "../../utils/database";

type Db = PrismaClient | Prisma.TransactionClient;

export interface AuditLogInsert {
  schoolId: string;
  actorUserId: string | null;
  actorRole: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  entityCode: string | null;
  summary: string;
  changes: Prisma.InputJsonValue;
  reason: string | null;
  correlationId: string | null;
}

export interface AuditLogFilter {
  action?: string;
  entityType?: string;
  actorUserId?: string;
  entityId?: string;
  q?: string;
  /** Bao gồm, theo `occurred_at`. */
  from?: Date;
  /** Không bao gồm. */
  to?: Date;
}

export const auditLogSelect = {
  id: true,
  schoolId: true,
  actorUserId: true,
  actorRole: true,
  action: true,
  entityType: true,
  entityId: true,
  entityCode: true,
  summary: true,
  changes: true,
  reason: true,
  correlationId: true,
  occurredAt: true,
  actor: { select: { id: true, fullName: true } },
} as const;

export type AuditLogRow = Prisma.AuditLogGetPayload<{
  select: typeof auditLogSelect;
}>;

function listWhere(
  schoolId: string,
  filter: AuditLogFilter,
): Prisma.AuditLogWhereInput {
  const contains = (value: string) => ({
    contains: value,
    mode: "insensitive" as const,
  });
  return {
    schoolId,
    ...(filter.action ? { action: filter.action } : {}),
    ...(filter.entityType ? { entityType: filter.entityType } : {}),
    ...(filter.actorUserId ? { actorUserId: filter.actorUserId } : {}),
    ...(filter.entityId ? { entityId: filter.entityId } : {}),
    ...(filter.from || filter.to
      ? {
          occurredAt: {
            ...(filter.from ? { gte: filter.from } : {}),
            ...(filter.to ? { lt: filter.to } : {}),
          },
        }
      : {}),
    ...(filter.q
      ? {
          OR: [
            { summary: contains(filter.q) },
            { entityCode: contains(filter.q) },
            { reason: contains(filter.q) },
            { actor: { fullName: contains(filter.q) } },
          ],
        }
      : {}),
  };
}

export function createAuditLogRepository() {
  return {
    connect: getPrisma,

    async insert(db: Db, row: AuditLogInsert): Promise<void> {
      await db.auditLog.create({ data: row, select: { id: true } });
    },

    list(
      db: Db,
      schoolId: string,
      filter: AuditLogFilter,
      page: { skip: number; take: number },
    ): Promise<AuditLogRow[]> {
      return db.auditLog.findMany({
        where: listWhere(schoolId, filter),
        select: auditLogSelect,
        orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
        skip: page.skip,
        take: page.take,
      });
    },

    count(db: Db, schoolId: string, filter: AuditLogFilter): Promise<number> {
      return db.auditLog.count({ where: listWhere(schoolId, filter) });
    },

    find(db: Db, schoolId: string, id: string): Promise<AuditLogRow | null> {
      return db.auditLog.findFirst({
        where: { id, schoolId },
        select: auditLogSelect,
      });
    },

    /** Các dòng khác sinh ra từ cùng một thao tác. */
    related(
      db: Db,
      schoolId: string,
      correlationId: string,
      exceptId: string,
    ): Promise<AuditLogRow[]> {
      return db.auditLog.findMany({
        where: { schoolId, correlationId, id: { not: exceptId } },
        select: auditLogSelect,
        orderBy: [{ occurredAt: "asc" }, { id: "asc" }],
        take: 20,
      });
    },

    /** Người đã từng có dòng nhật ký trong trường, cho bộ lọc theo người thao tác. */
    actors(db: Db, schoolId: string) {
      return db.user.findMany({
        where: { auditLogs: { some: { schoolId } } },
        select: { id: true, fullName: true },
        orderBy: { fullName: "asc" },
        take: 200,
      });
    },
  };
}

export type AuditLogRepository = ReturnType<typeof createAuditLogRepository>;
export const auditLogRepository = createAuditLogRepository();
