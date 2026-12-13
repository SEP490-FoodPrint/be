import type { Prisma } from "../../generated/prisma/client";
import { getPrisma } from "../../utils/database";
import type { StoredEvidence } from "../../utils/evidence-files";

type Tx = Prisma.TransactionClient;
type Db = Pick<
  Tx,
  | "foodSafetyIncident"
  | "foodSafetyIncidentTraceSnapshot"
  | "supplier"
  | "schoolSupplierRelationship"
>;
export type IncidentStatus = Prisma.FoodSafetyIncidentCreateInput["status"];
export type SupplierFindingValue =
  Prisma.FoodSafetyInspectionSupplierFindingCreateManyInput["finding"];

const inspectionSelect = {
  id: true,
  incidentId: true,
  status: true,
  teamDescription: true,
  scheduledAt: true,
  resultSummary: true,
  overallConclusion: true,
  completedAt: true,
  createdAt: true,
  findings: {
    select: {
      finding: true,
      evidenceNote: true,
      Supplier: { select: { id: true, name: true } },
    },
    orderBy: { supplierId: "asc" },
  },
  /** v6 (PR-G): file kết quả kiểm tra của đợt. */
  attachments: {
    select: {
      id: true,
      stage: true,
      storagePublicId: true,
      mimeType: true,
      sizeBytes: true,
      originalFilename: true,
      createdAt: true,
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  },
} as const satisfies Prisma.FoodSafetyInspectionSelect;

export type FoodSafetyInspectionRow = Prisma.FoodSafetyInspectionGetPayload<{
  select: typeof inspectionSelect;
}>;
export type InspectionIncidentTarget = {
  id: string;
  schoolId: string;
  status: IncidentStatus;
  source: Prisma.FoodSafetyIncidentCreateInput["source"];
};
export type InspectionActor = { id: string; roleCode: string };
export type InspectionCulpritWriteInput = {
  nodeType: "INGREDIENT_LOT" | "SUPPLIER" | "SOURCE_FACILITY";
  targetId: string;
  note?: string;
};
export type InspectionResultEmailContext = {
  code: string | null;
  title: string;
  schoolName: string;
  recipients: { fullName: string; email: string }[];
};

export function createFoodSafetyInspectionRepository(connect = getPrisma) {
  return {
    connect,
    async lockIncident(tx: Tx, id: string): Promise<void> {
      await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM foodprint.food_safety_incidents
        WHERE id = ${id}::uuid
        FOR UPDATE
      `;
    },
    /** Hồ sơ do đơn vị của cán bộ đang nhận (FR-004). */
    findOfficerTarget(
      db: Pick<Tx, "foodSafetyIncident">,
      id: string,
      unitId: string,
    ): Promise<InspectionIncidentTarget | null> {
      return db.foodSafetyIncident.findFirst({
        where: { id, recipientCommuneFoodSafetyUnitId: unitId },
        select: { id: true, schoolId: true, status: true, source: true },
      });
    },
    async countInspections(
      tx: Tx,
      incidentId: string,
    ): Promise<{ planned: number; completed: number }> {
      const rows = await tx.foodSafetyInspection.groupBy({
        by: ["status"],
        where: { incidentId },
        _count: { _all: true },
      });
      const count = (status: string) =>
        rows.find((row) => row.status === status)?._count._all ?? 0;
      return { planned: count("PLANNED"), completed: count("COMPLETED") };
    },
    createInspection(
      tx: Tx,
      data: {
        incidentId: string;
        teamDescription: string;
        scheduledAt: Date;
        createdByUserId: string;
        at: Date;
      },
    ): Promise<FoodSafetyInspectionRow> {
      return tx.foodSafetyInspection.create({
        data: {
          incidentId: data.incidentId,
          teamDescription: data.teamDescription,
          scheduledAt: data.scheduledAt,
          createdByUserId: data.createdByUserId,
          createdAt: data.at,
          updatedAt: data.at,
        },
        select: inspectionSelect,
      });
    },
    findInspection(
      tx: Tx,
      incidentId: string,
      inspectionId: string,
    ): Promise<{ id: string; status: string } | null> {
      return tx.foodSafetyInspection.findFirst({
        where: { id: inspectionId, incidentId },
        select: { id: true, status: true },
      });
    },
    /** Sửa đoàn: chỉ đoàn còn PLANNED (chưa có kết quả). */
    async updateTeam(
      tx: Tx,
      inspectionId: string,
      data: { teamDescription: string; at: Date },
    ): Promise<number> {
      const result = await tx.foodSafetyInspection.updateMany({
        where: { id: inspectionId, status: "PLANNED" },
        data: { teamDescription: data.teamDescription, updatedAt: data.at },
      });
      return result.count;
    },
    /**
     * Ghi kết quả một lần: chỉ đợt còn PLANNED (Q26). Kết quả mới không có kết luận chung
     * (`overall_conclusion` giữ NULL, specs/simplified-inspection-result).
     */
    async recordResult(
      tx: Tx,
      inspectionId: string,
      data: {
        resultSummary: string;
        recordedByUserId: string;
        at: Date;
      },
    ): Promise<number> {
      const result = await tx.foodSafetyInspection.updateMany({
        where: { id: inspectionId, status: "PLANNED" },
        data: {
          status: "COMPLETED",
          resultSummary: data.resultSummary,
          recordedByUserId: data.recordedByUserId,
          completedAt: data.at,
        },
      });
      return result.count;
    },
    async createFindings(
      tx: Tx,
      inspectionId: string,
      findings: readonly {
        supplierId: string;
        finding: SupplierFindingValue;
        evidenceNote: string | null;
      }[],
    ): Promise<void> {
      if (!findings.length) return;
      await tx.foodSafetyInspectionSupplierFinding.createMany({
        data: findings.map((item) => ({ inspectionId, ...item })),
      });
    },
    /** File INSPECTION_RESULT ghi cùng transaction với kết quả (bất biến, Q26/Q31). */
    async addResultAttachments(
      tx: Tx,
      data: {
        incidentId: string;
        inspectionId: string;
        uploaderUserId: string;
        files: readonly StoredEvidence[];
        at: Date;
      },
    ): Promise<void> {
      if (!data.files.length) return;
      await tx.foodSafetyIncidentAttachment.createMany({
        data: data.files.map((file) => ({
          incidentId: data.incidentId,
          stage: "INSPECTION_RESULT" as const,
          inspectionId: data.inspectionId,
          uploadedByUserId: data.uploaderUserId,
          storagePublicId: file.publicId,
          mimeType: file.mimeType,
          sizeBytes: file.sizeBytes,
          originalFilename: file.fileName,
          sha256: file.sha256,
          createdAt: data.at,
        })),
      });
    },
    readInspection(
      tx: Tx,
      id: string,
    ): Promise<FoodSafetyInspectionRow | null> {
      return tx.foodSafetyInspection.findUnique({
        where: { id },
        select: inspectionSelect,
      });
    },
    async moveIncident(
      tx: Tx,
      id: string,
      from: NonNullable<IncidentStatus>,
      to: NonNullable<IncidentStatus>,
      resolvedAt?: Date,
    ): Promise<number> {
      const result = await tx.foodSafetyIncident.updateMany({
        where: { id, status: from },
        data: { status: to, ...(resolvedAt ? { resolvedAt } : {}) },
      });
      return result.count;
    },
    async recordHistory(
      tx: Tx,
      data: {
        incidentId: string;
        fromStatus: NonNullable<IncidentStatus>;
        toStatus: NonNullable<IncidentStatus>;
        actor: InspectionActor;
        note?: string;
        at: Date;
      },
    ): Promise<void> {
      await tx.foodSafetyIncidentStatusHistory.create({
        data: {
          incidentId: data.incidentId,
          fromStatus: data.fromStatus,
          toStatus: data.toStatus,
          actorUserId: data.actor.id,
          actorRoleCode: data.actor.roleCode,
          note: data.note ?? null,
          createdAt: data.at,
        },
      });
    },
    async snapshotPayloads(db: Db, incidentId: string): Promise<unknown[]> {
      const rows = await db.foodSafetyIncidentTraceSnapshot.findMany({
        where: { incidentId },
        select: { payload: true },
      });
      return rows.map((row) => row.payload);
    },
    async findLatestSnapshotPayload(
      db: Pick<Tx, "foodSafetyIncidentTraceSnapshot">,
      incidentId: string,
    ): Promise<unknown> {
      const row = await db.foodSafetyIncidentTraceSnapshot.findFirst({
        where: { incidentId },
        select: { payload: true },
        orderBy: { version: "desc" },
      });
      return row?.payload ?? null;
    },
    async replaceCulprits(
      tx: Tx,
      incidentId: string,
      culprits: readonly InspectionCulpritWriteInput[],
      markedByUserId: string,
      at: Date,
    ): Promise<void> {
      await tx.foodSafetyIncidentCulprit.deleteMany({
        where: { incidentId },
      });
      if (!culprits.length) return;
      await tx.foodSafetyIncidentCulprit.createMany({
        data: culprits.map((item) => ({
          incidentId,
          nodeType: item.nodeType,
          ingredientLotId:
            item.nodeType === "INGREDIENT_LOT" ? item.targetId : null,
          supplierId: item.nodeType === "SUPPLIER" ? item.targetId : null,
          sourceFacilityId:
            item.nodeType === "SOURCE_FACILITY" ? item.targetId : null,
          note: item.note ?? null,
          markedByUserId,
          markedAt: at,
        })),
      });
    },
    async findResultEmailContext(
      tx: Tx,
      incidentId: string,
    ): Promise<InspectionResultEmailContext | null> {
      const incident = await tx.foodSafetyIncident.findUnique({
        where: { id: incidentId },
        select: {
          code: true,
          title: true,
          schoolId: true,
          School: { select: { name: true } },
          User: {
            select: {
              fullName: true,
              email: true,
              status: true,
            },
          },
        },
      });
      if (!incident) return null;
      const boardUsers = await tx.user.findMany({
        where: {
          schoolId: incident.schoolId,
          roleCode: "SCHOOL_MANAGEMENT_BOARD",
          status: "ACTIVE",
          email: { not: null },
        },
        select: { fullName: true, email: true },
        orderBy: { id: "asc" },
      });
      const seen = new Set<string>();
      const recipients: { fullName: string; email: string }[] = [];
      const addRecipient = (fullName: string, email: string | null) => {
        const trimmed = email?.trim();
        if (!trimmed) return;
        const key = trimmed.toLowerCase();
        if (seen.has(key)) return;
        seen.add(key);
        recipients.push({ fullName, email: trimmed });
      };
      for (const user of boardUsers) {
        addRecipient(user.fullName, user.email);
      }
      if (incident.User && incident.User.status === "ACTIVE") {
        addRecipient(incident.User.fullName, incident.User.email);
      }
      return {
        code: incident.code,
        title: incident.title,
        schoolName: incident.School.name,
        recipients,
      };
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
    suppliersByIds(
      db: Db,
      ids: readonly string[],
    ): Promise<{ id: string; name: string }[]> {
      return db.supplier.findMany({
        where: { id: { in: [...ids] } },
        select: { id: true, name: true },
        orderBy: { id: "asc" },
      });
    },
    /** NCC có quan hệ cung cấp với trường (khác UNLINKED). */
    schoolSuppliers(
      db: Db,
      schoolId: string,
    ): Promise<{ id: string; name: string }[]> {
      return db.supplier.findMany({
        where: {
          schoolSupplierRelationships: {
            some: { schoolId, status: { not: "UNLINKED" } },
          },
        },
        select: { id: true, name: true },
        orderBy: { id: "asc" },
      });
    },
  };
}

export const foodSafetyInspectionRepository =
  createFoodSafetyInspectionRepository();
export type FoodSafetyInspectionRepository = ReturnType<
  typeof createFoodSafetyInspectionRepository
>;
