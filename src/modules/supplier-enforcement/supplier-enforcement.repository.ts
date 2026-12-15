import { Prisma } from "../../generated/prisma/client";
import { getPrisma } from "../../utils/database";
import { createFoodSafetyInspectionRepository } from "../food-safety-inspection/food-safety-inspection.repository";

type Tx = Prisma.TransactionClient;
type Db = Tx;
export type EnforcementActionType =
  Prisma.SupplierEnforcementActionCreateInput["actionType"];
export type RestrictionType =
  Prisma.SupplierRestrictionCreateManyInput["restrictionType"];
export type IntakeStateValue = NonNullable<
  Prisma.SupplierCreateInput["intakeState"]
>;
export type IncidentStatus = NonNullable<
  Prisma.FoodSafetyIncidentCreateInput["status"]
>;

const actorSelect = {
  id: true,
  fullName: true,
  roleCode: true,
} as const satisfies Prisma.UserSelect;

const actionSelect = {
  id: true,
  sourceFacilityId: true,
  actionType: true,
  requestReason: true,
  decisionStatus: true,
  decidedAt: true,
  decisionNote: true,
  executionStatus: true,
  executedAt: true,
  executionNote: true,
  createdAt: true,
  updatedAt: true,
  Incident: { select: { id: true, code: true, title: true, status: true } },
  Supplier: { select: { id: true, name: true } },
  SourceFacility: { select: { id: true, name: true, facilityCode: true } },
  EvidenceInspection: {
    select: {
      id: true,
      status: true,
      overallConclusion: true,
      completedAt: true,
    },
  },
  requestedByUser: { select: actorSelect },
  decidedByUser: { select: actorSelect },
} as const satisfies Prisma.SupplierEnforcementActionSelect;

export type SupplierEnforcementActionRow =
  Prisma.SupplierEnforcementActionGetPayload<{ select: typeof actionSelect }>;

/** E23: hạn chế do một quyết định chế tài tạo ra, chỉ các cột NCC được xem. */
const ownRestrictionSelect = {
  id: true,
  restrictionType: true,
  isActive: true,
  activatedAt: true,
  liftedAt: true,
  Supplier: { select: { id: true, name: true } },
  SourceFacility: { select: { id: true, name: true, facilityCode: true } },
  SourceAction: { select: { id: true, requestReason: true } },
} as const satisfies Prisma.SupplierRestrictionSelect;

export type OwnRestrictionRow = Prisma.SupplierRestrictionGetPayload<{
  select: typeof ownRestrictionSelect;
}>;

export type OwnRestrictionStatus = "ACTIVE" | "LIFTED";

export type EnforcementIncidentTarget = {
  id: string;
  schoolId: string;
  status: IncidentStatus;
};

export type DecisionTarget = {
  id: string;
  incidentId: string;
  supplierId: string;
  sourceFacilityId: string | null;
  actionType: EnforcementActionType;
  evidenceInspectionId: string | null;
  decisionStatus: string;
  executionStatus: string;
};

export type ActiveRestriction = {
  id: string;
  incidentId: string | null;
  sourceFacilityId: string | null;
  sourceFacilityName: string | null;
  sourceFacilityCode: string | null;
  restrictionType: RestrictionType;
  activatedAt: Date;
  lockedAccountCount: number;
};

export type ActiveSourceSuspension = {
  id: string;
  incidentId: string | null;
  sourceActionId: string | null;
  issuingUnitId: string | null;
};

export type EnforcementCulpritRow = {
  nodeType: "INGREDIENT_LOT" | "SUPPLIER" | "SOURCE_FACILITY";
  ingredientLotId: string | null;
  supplierId: string | null;
  sourceFacilityId: string | null;
};

export type AffectedStockLotRow = {
  id: string;
  lotCode: string;
  availableQuantity: string;
  unit: string;
  ingredientName: string;
  schoolId: string;
  schoolName: string;
};

export type OpenLock = {
  restrictionId: string;
  userId: string;
  lockedAt: Date;
  userStatus: string;
};

export type ActionListFilter = {
  incidentId?: string;
  supplierId?: string;
  actionType?: EnforcementActionType;
  decisionStatus?: Prisma.SupplierEnforcementActionWhereInput["decisionStatus"];
  executionStatus?: Prisma.SupplierEnforcementActionWhereInput["executionStatus"];
};

function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2002"
  );
}

export function createSupplierEnforcementRepository(connect = getPrisma) {
  const inspections = createFoodSafetyInspectionRepository(connect);
  return {
    connect,
    async lockIncident(tx: Tx, id: string): Promise<void> {
      await inspections.lockIncident(tx, id);
    },
    /** Khóa dòng NCC trước mọi thay đổi hạn chế/tài khoản (§5.2 mục 4). */
    async lockSupplier(tx: Tx, supplierId: string): Promise<void> {
      await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM foodprint.suppliers
        WHERE id = ${supplierId}::uuid
        FOR UPDATE
      `;
    },
    async lockAction(tx: Tx, id: string): Promise<void> {
      await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM foodprint.supplier_enforcement_actions
        WHERE id = ${id}::uuid
        FOR UPDATE
      `;
    },
    findOfficerTarget(
      db: Db,
      id: string,
      unitId: string,
    ): Promise<EnforcementIncidentTarget | null> {
      return db.foodSafetyIncident.findFirst({
        where: { id, recipientCommuneFoodSafetyUnitId: unitId },
        select: { id: true, schoolId: true, status: true },
      });
    },
    findIncidentCulprits(
      db: Db,
      incidentId: string,
    ): Promise<EnforcementCulpritRow[]> {
      return db.foodSafetyIncidentCulprit.findMany({
        where: { incidentId },
        select: {
          nodeType: true,
          ingredientLotId: true,
          supplierId: true,
          sourceFacilityId: true,
        },
      });
    },
    findSourceFacility(
      db: Db,
      sourceFacilityId: string,
      supplierId: string,
    ): Promise<{
      id: string;
      supplierId: string;
      name: string;
      facilityCode: string | null;
    } | null> {
      return db.sourceFacility.findFirst({
        where: { id: sourceFacilityId, supplierId },
        select: { id: true, supplierId: true, name: true, facilityCode: true },
      });
    },
    async findActiveSourceSuspension(
      db: Db,
      sourceFacilityId: string,
    ): Promise<ActiveSourceSuspension | null> {
      const row = await db.supplierRestriction.findFirst({
        where: {
          sourceFacilityId,
          restrictionType: "SOURCE_SUSPENDED",
          isActive: true,
        },
        select: {
          id: true,
          incidentId: true,
          sourceActionId: true,
          SourceAction: {
            select: {
              Incident: { select: { recipientCommuneFoodSafetyUnitId: true } },
            },
          },
          Incident: { select: { recipientCommuneFoodSafetyUnitId: true } },
        },
      });
      if (!row) return null;
      return {
        id: row.id,
        incidentId: row.incidentId,
        sourceActionId: row.sourceActionId,
        issuingUnitId:
          row.SourceAction?.Incident?.recipientCommuneFoodSafetyUnitId ??
          row.Incident?.recipientCommuneFoodSafetyUnitId ??
          null,
      };
    },
    async findAffectedStockLots(
      db: Db,
      sourceFacilityId: string,
    ): Promise<AffectedStockLotRow[]> {
      const rows = await db.ingredientLot.findMany({
        where: {
          status: "AVAILABLE",
          availableQuantity: { gt: 0 },
          OR: [{ sourceFacilityId }, { DeliveryItem: { sourceFacilityId } }],
        },
        select: {
          id: true,
          lotCode: true,
          availableQuantity: true,
          unit: true,
          DeliveryItem: {
            select: {
              ingredientNameSnapshot: true,
              Ingredient: { select: { name: true } },
              Delivery: {
                select: {
                  schoolId: true,
                  School: { select: { id: true, name: true } },
                },
              },
            },
          },
        },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      });
      return rows.map((row) => ({
        id: row.id,
        lotCode: row.lotCode,
        availableQuantity: row.availableQuantity.toString(),
        unit: row.unit,
        ingredientName:
          row.DeliveryItem.ingredientNameSnapshot ??
          row.DeliveryItem.Ingredient.name,
        schoolId: row.DeliveryItem.Delivery.School.id,
        schoolName: row.DeliveryItem.Delivery.School.name,
      }));
    },
    /**
     * Quản trị NCC đang `ACTIVE` có email. `alsoUserIds`: thêm các tài khoản này dù không còn `ACTIVE`
     * (E21: quản trị đã bị khóa bởi chính yêu cầu `LOCK_ACCOUNT` khi chạy lại thu hồi phiên).
     */
    async findSupplierAdminRecipients(
      db: Db,
      supplierId: string,
      alsoUserIds: readonly string[] = [],
    ): Promise<{ id: string; fullName: string; email: string }[]> {
      const rows = await db.user.findMany({
        where: {
          supplierId,
          roleCode: "INGREDIENT_SUPPLIER_ADMIN",
          email: { not: null },
          ...(alsoUserIds.length
            ? { OR: [{ status: "ACTIVE" }, { id: { in: [...alsoUserIds] } }] }
            : { status: "ACTIVE" }),
        },
        select: { id: true, fullName: true, email: true },
        orderBy: { id: "asc" },
      });
      return rows
        .filter((row): row is typeof row & { email: string } =>
          Boolean(row.email?.trim()),
        )
        .map((row) => ({
          id: row.id,
          fullName: row.fullName,
          email: row.email.trim(),
        }));
    },
    async enqueueEmails(
      tx: Tx,
      rows: readonly {
        menuEventKey: string;
        recipientEmail: string;
        subject: string;
        text: string;
        html: string;
      }[],
    ): Promise<void> {
      if (!rows.length) return;
      await tx.emailOutbox.createMany({
        data: [...rows],
        skipDuplicates: true,
      });
    },
    snapshotPayloads(db: Db, incidentId: string): Promise<unknown[]> {
      return inspections.snapshotPayloads(db, incidentId);
    },
    async schoolSupplierIds(db: Db, schoolId: string): Promise<string[]> {
      return (await inspections.schoolSuppliers(db, schoolId)).map(
        (item) => item.id,
      );
    },
    async findingSupplierIds(db: Db, incidentId: string): Promise<string[]> {
      const rows = await db.foodSafetyInspectionSupplierFinding.findMany({
        where: { Inspection: { incidentId } },
        select: { supplierId: true },
        distinct: ["supplierId"],
      });
      return rows.map((row) => row.supplierId);
    },
    /** Đợt kiểm tra thuộc hồ sơ và kết luận của đúng NCC (nếu có). */
    async findEvidence(
      db: Db,
      incidentId: string,
      inspectionId: string,
      supplierId: string,
    ): Promise<{ status: string; finding: string | null } | null> {
      const row = await db.foodSafetyInspection.findFirst({
        where: { id: inspectionId, incidentId },
        select: {
          status: true,
          findings: { where: { supplierId }, select: { finding: true } },
        },
      });
      if (!row) return null;
      return { status: row.status, finding: row.findings[0]?.finding ?? null };
    },
    async activeRestrictions(
      db: Db,
      supplierId: string,
      incidentId?: string,
      types?: readonly RestrictionType[],
    ): Promise<ActiveRestriction[]> {
      const rows = await db.supplierRestriction.findMany({
        where: {
          supplierId,
          isActive: true,
          ...(incidentId ? { incidentId } : {}),
          ...(types?.length ? { restrictionType: { in: [...types] } } : {}),
        },
        select: {
          id: true,
          incidentId: true,
          sourceFacilityId: true,
          SourceFacility: { select: { name: true, facilityCode: true } },
          restrictionType: true,
          activatedAt: true,
          _count: {
            select: { lockedAccounts: { where: { unlockedAt: null } } },
          },
        },
        orderBy: [{ activatedAt: "asc" }, { id: "asc" }],
      });
      return rows.map(({ _count, SourceFacility, ...row }) => ({
        ...row,
        sourceFacilityName: SourceFacility?.name ?? null,
        sourceFacilityCode: SourceFacility?.facilityCode ?? null,
        lockedAccountCount: _count.lockedAccounts,
      }));
    },
    async hasPending(
      db: Db,
      incidentId: string,
      supplierId: string,
      actionType: EnforcementActionType,
    ): Promise<boolean> {
      return Boolean(
        await db.supplierEnforcementAction.findFirst({
          where: {
            incidentId,
            supplierId,
            actionType,
            decisionStatus: "PENDING",
          },
          select: { id: true },
        }),
      );
    },
    /** Trùng yêu cầu PENDING (đồng thời) → null. */
    async createAction(
      tx: Tx,
      data: {
        incidentId: string;
        supplierId: string;
        sourceFacilityId?: string | null;
        actionType: EnforcementActionType;
        requestedByUserId: string;
        requestReason: string;
        evidenceInspectionId: string | null;
        at: Date;
      },
    ): Promise<SupplierEnforcementActionRow | null> {
      try {
        return await tx.supplierEnforcementAction.create({
          data: {
            incidentId: data.incidentId,
            supplierId: data.supplierId,
            sourceFacilityId: data.sourceFacilityId ?? null,
            actionType: data.actionType,
            requestedByUserId: data.requestedByUserId,
            requestReason: data.requestReason,
            evidenceInspectionId: data.evidenceInspectionId,
            createdAt: data.at,
            updatedAt: data.at,
          },
          select: actionSelect,
        });
      } catch (error) {
        if (isUniqueViolation(error)) return null;
        throw error;
      }
    },
    /** GĐ3: hành động hiệu lực ngay do cán bộ ATTP quyết định (`SUSPEND_SOURCE` / `RESTORE_SOURCE`). */
    async createImmediateAction(
      tx: Tx,
      data: {
        incidentId: string;
        supplierId: string;
        sourceFacilityId: string;
        actionType: "SUSPEND_SOURCE" | "RESTORE_SOURCE";
        actorUserId: string;
        requestReason: string;
        executionNote: string;
        at: Date;
      },
    ): Promise<SupplierEnforcementActionRow> {
      return tx.supplierEnforcementAction.create({
        data: {
          incidentId: data.incidentId,
          supplierId: data.supplierId,
          sourceFacilityId: data.sourceFacilityId,
          actionType: data.actionType,
          requestedByUserId: data.actorUserId,
          requestReason: data.requestReason,
          evidenceInspectionId: null,
          decisionStatus: "APPROVED",
          decidedByUserId: data.actorUserId,
          decidedAt: data.at,
          decisionNote: data.requestReason,
          executionStatus: "APPLIED",
          executedAt: data.at,
          executionNote: data.executionNote,
          createdAt: data.at,
          updatedAt: data.at,
        },
        select: actionSelect,
      });
    },
    async listActions(
      db: Db,
      scope: Prisma.SupplierEnforcementActionWhereInput,
      filter: ActionListFilter,
      page: { skip: number; take: number },
    ): Promise<SupplierEnforcementActionRow[]> {
      return db.supplierEnforcementAction.findMany({
        where: {
          AND: [
            scope,
            {
              ...(filter.incidentId ? { incidentId: filter.incidentId } : {}),
              ...(filter.supplierId ? { supplierId: filter.supplierId } : {}),
              ...(filter.actionType ? { actionType: filter.actionType } : {}),
              ...(filter.decisionStatus
                ? { decisionStatus: filter.decisionStatus }
                : {}),
              ...(filter.executionStatus
                ? { executionStatus: filter.executionStatus }
                : {}),
            },
          ],
        },
        select: actionSelect,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: page.skip,
        take: page.take,
      });
    },
    /** E23: hạn chế (kèm quyết định tạo ra nó) trong phạm vi NCC của phiên; mới nhất trước. */
    listOwnRestrictions(
      db: Db,
      scope: Prisma.SupplierRestrictionWhereInput,
      status: OwnRestrictionStatus | undefined,
      page: { skip: number; take: number },
    ): Promise<OwnRestrictionRow[]> {
      return db.supplierRestriction.findMany({
        where: {
          AND: [
            scope,
            { SourceAction: { isNot: null } },
            ...(status ? [{ isActive: status === "ACTIVE" }] : []),
          ],
        },
        select: ownRestrictionSelect,
        orderBy: [{ activatedAt: "desc" }, { id: "desc" }],
        skip: page.skip,
        take: page.take,
      });
    },
    findAction(
      db: Db,
      scope: Prisma.SupplierEnforcementActionWhereInput,
      id: string,
    ): Promise<(SupplierEnforcementActionRow & { supplierId: string }) | null> {
      return db.supplierEnforcementAction.findFirst({
        where: { AND: [scope, { id }] },
        select: { ...actionSelect, supplierId: true },
      });
    },
    findDecisionTarget(tx: Tx, id: string): Promise<DecisionTarget | null> {
      return tx.supplierEnforcementAction.findUnique({
        where: { id },
        select: {
          id: true,
          incidentId: true,
          supplierId: true,
          sourceFacilityId: true,
          actionType: true,
          evidenceInspectionId: true,
          decisionStatus: true,
          executionStatus: true,
        },
      });
    },
    /** Chỉ yêu cầu còn PENDING; 0 dòng ⇒ đã có quyết định khác. */
    async decide(
      tx: Tx,
      id: string,
      data: {
        decisionStatus: "APPROVED" | "REJECTED";
        decidedByUserId: string;
        decisionNote: string | null;
        executionStatus: "NOT_APPLIED" | "APPLIED";
        executionNote: string | null;
        at: Date;
      },
    ): Promise<number> {
      const result = await tx.supplierEnforcementAction.updateMany({
        where: { id, decisionStatus: "PENDING" },
        data: {
          decisionStatus: data.decisionStatus,
          decidedByUserId: data.decidedByUserId,
          decidedAt: data.at,
          decisionNote: data.decisionNote,
          executionStatus: data.executionStatus,
          executedAt: data.executionStatus === "APPLIED" ? data.at : null,
          executionNote: data.executionNote,
        },
      });
      return result.count;
    },
    async markExecution(
      db: Db,
      id: string,
      from: "APPLIED" | "FAILED",
      to: "APPLIED" | "FAILED",
      note: string,
    ): Promise<number> {
      const result = await db.supplierEnforcementAction.updateMany({
        where: { id, decisionStatus: "APPROVED", executionStatus: from },
        data: { executionStatus: to, executionNote: note },
      });
      return result.count;
    },
    readAction(
      tx: Tx,
      id: string,
    ): Promise<SupplierEnforcementActionRow | null> {
      return tx.supplierEnforcementAction.findUnique({
        where: { id },
        select: actionSelect,
      });
    },
    async createRestriction(
      tx: Tx,
      data: {
        supplierId: string;
        incidentId: string;
        sourceFacilityId?: string | null;
        restrictionType: RestrictionType;
        sourceActionId: string;
        at: Date;
      },
    ): Promise<string> {
      const row = await tx.supplierRestriction.create({
        data: {
          supplierId: data.supplierId,
          incidentId: data.incidentId,
          sourceFacilityId: data.sourceFacilityId ?? null,
          restrictionType: data.restrictionType,
          sourceActionId: data.sourceActionId,
          activatedAt: data.at,
        },
        select: { id: true },
      });
      return row.id;
    },
    async liftRestrictions(
      tx: Tx,
      ids: readonly string[],
      actionId: string,
      at: Date,
    ): Promise<number> {
      if (!ids.length) return 0;
      const result = await tx.supplierRestriction.updateMany({
        where: { id: { in: [...ids] }, isActive: true },
        data: { isActive: false, liftedAt: at, liftedByActionId: actionId },
      });
      return result.count;
    },
    async supplierIntake(
      tx: Tx,
      supplierId: string,
    ): Promise<IntakeStateValue> {
      const row = await tx.supplier.findUniqueOrThrow({
        where: { id: supplierId },
        select: { intakeState: true },
      });
      return row.intakeState;
    },
    async setSupplierIntake(
      tx: Tx,
      supplierId: string,
      state: IntakeStateValue,
    ): Promise<void> {
      await tx.supplier.update({
        where: { id: supplierId },
        data: { intakeState: state },
      });
    },
    async activeSupplierUserIds(tx: Tx, supplierId: string): Promise<string[]> {
      const rows = await tx.user.findMany({
        where: { supplierId, status: "ACTIVE" },
        select: { id: true },
        orderBy: { id: "asc" },
      });
      return rows.map((row) => row.id);
    },
    async setUserStatus(
      tx: Tx,
      ids: readonly string[],
      from: "ACTIVE" | "LOCKED",
      to: "ACTIVE" | "LOCKED",
    ): Promise<number> {
      if (!ids.length) return 0;
      const result = await tx.user.updateMany({
        where: { id: { in: [...ids] }, status: from },
        data: { status: to },
      });
      return result.count;
    },
    async createLocks(
      tx: Tx,
      restrictionId: string,
      rows: readonly { userId: string; lockedAt: Date }[],
    ): Promise<void> {
      if (!rows.length) return;
      await tx.supplierRestrictionLockedAccount.createMany({
        data: rows.map((row) => ({
          restrictionId,
          userId: row.userId,
          previousStatus: "ACTIVE" as const,
          lockedAt: row.lockedAt,
        })),
        skipDuplicates: true,
      });
    },
    async openLocks(
      tx: Tx,
      restrictionIds: readonly string[],
    ): Promise<OpenLock[]> {
      if (!restrictionIds.length) return [];
      const rows = await tx.supplierRestrictionLockedAccount.findMany({
        where: { restrictionId: { in: [...restrictionIds] }, unlockedAt: null },
        select: {
          restrictionId: true,
          userId: true,
          lockedAt: true,
          User: { select: { status: true } },
        },
        orderBy: [{ userId: "asc" }, { restrictionId: "asc" }],
      });
      return rows.map(({ User, ...row }) => ({
        ...row,
        userStatus: User.status,
      }));
    },
    async closeLocks(
      tx: Tx,
      restrictionIds: readonly string[],
      at: Date,
    ): Promise<void> {
      if (!restrictionIds.length) return;
      await tx.supplierRestrictionLockedAccount.updateMany({
        where: { restrictionId: { in: [...restrictionIds] }, unlockedAt: null },
        data: { unlockedAt: at },
      });
    },
    /** Hạn chế do yêu cầu này tạo còn hiệu lực (E21: chưa bị `RESTORE` gỡ). */
    async hasActiveRestrictionOfAction(
      tx: Tx,
      actionId: string,
    ): Promise<boolean> {
      return Boolean(
        await tx.supplierRestriction.findFirst({
          where: { sourceActionId: actionId, isActive: true },
          select: { id: true },
        }),
      );
    },
    /** Tài khoản còn LOCKED bởi hạn chế do yêu cầu này tạo (để thu hồi phiên lại). */
    async lockedUserIdsOfAction(tx: Tx, actionId: string): Promise<string[]> {
      const rows = await tx.supplierRestrictionLockedAccount.findMany({
        where: {
          unlockedAt: null,
          Restriction: { sourceActionId: actionId, isActive: true },
          User: { status: "LOCKED" },
        },
        select: { userId: true },
        orderBy: { userId: "asc" },
      });
      return rows.map((row) => row.userId);
    },
    async recordStatusHistories(
      tx: Tx,
      rows: readonly {
        userId: string;
        supplierId: string;
        fromStatus: "ACTIVE" | "LOCKED";
        toStatus: "ACTIVE" | "LOCKED";
        reason: string;
        sourceActionId: string;
        actorUserId: string;
        at: Date;
      }[],
    ): Promise<void> {
      if (!rows.length) return;
      await tx.accountStatusHistory.createMany({
        data: rows.map(({ at, ...row }) => ({ ...row, createdAt: at })),
      });
    },
  };
}

export const supplierEnforcementRepository =
  createSupplierEnforcementRepository();
export type SupplierEnforcementRepository = ReturnType<
  typeof createSupplierEnforcementRepository
>;
