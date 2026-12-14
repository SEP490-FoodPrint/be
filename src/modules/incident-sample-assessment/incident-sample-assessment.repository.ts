import { randomUUID } from "node:crypto";
import type { Prisma } from "../../generated/prisma/client";
import { getPrisma } from "../../utils/database";

type Tx = Prisma.TransactionClient;
type IncidentStatus = NonNullable<
  Prisma.FoodSafetyIncidentCreateInput["status"]
>;
export type SampleAssessmentStatusValue =
  Prisma.FoodSafetyIncidentSampleAssessmentCreateManyInput["status"];

const assessmentIncidentSelect = {
  id: true,
  code: true,
  title: true,
  schoolId: true,
  status: true,
  School: { select: { name: true } },
} as const satisfies Prisma.FoodSafetyIncidentSelect;

export type AssessmentIncidentRow = Prisma.FoodSafetyIncidentGetPayload<{
  select: typeof assessmentIncidentSelect;
}>;

export type StoredSampleAssessmentRow = {
  cookingBatchId: string;
  dishId: string;
  status: SampleAssessmentStatusValue;
  description: string | null;
  inspectionId: string;
  revision: number;
  ingredientLotIds: string[];
};

export type StoredMealAssessmentRow = {
  mealDate: Date;
  schoolMealId: string;
  kitchenFault: boolean;
  kitchenFaultDescription: string | null;
  revision: number;
};

export type StoredAssessments = {
  samples: StoredSampleAssessmentRow[];
  meals: StoredMealAssessmentRow[];
};

export type SchoolMealRow = {
  id: string;
  code: string;
  name: string;
  sortOrder: number;
};

export type DeliveryInfoRow = {
  id: string;
  receivedAt: Date | null;
  arrivedAt: Date | null;
  createdAt: Date;
  School: { name: string };
};

export type IncidentSanctionRows = {
  restrictions: {
    supplierId: string;
    sourceFacilityId: string | null;
    restrictionType: string;
  }[];
  pendingActions: { supplierId: string; actionType: string }[];
};

export type AssessmentWriteInput = {
  incidentId: string;
  inspectionId: string;
  revision: number;
  assessedByUserId: string;
  at: Date;
  samples: readonly {
    cookingBatchId: string;
    dishId: string;
    retainedFoodSampleId: string | null;
    status: SampleAssessmentStatusValue;
    description: string | null;
    ingredientLotIds: readonly string[];
  }[];
  meals: readonly {
    mealDate: string;
    schoolMealId: string;
    kitchenFaultDescription: string | null;
  }[];
};

export type EmailRecipient = { fullName: string; email: string };

const mealDateValue = (day: string) => new Date(`${day}T00:00:00.000Z`);

export function createIncidentSampleAssessmentRepository(connect = getPrisma) {
  return {
    connect,
    async lockIncident(tx: Tx, id: string): Promise<void> {
      await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM foodprint.food_safety_incidents
        WHERE id = ${id}::uuid
        FOR UPDATE
      `;
    },
    /** Hồ sơ do đơn vị của cán bộ đang nhận. */
    findOfficerIncident(
      db: Pick<Tx, "foodSafetyIncident">,
      id: string,
      unitId: string,
    ): Promise<AssessmentIncidentRow | null> {
      return db.foodSafetyIncident.findFirst({
        where: { id, recipientCommuneFoodSafetyUnitId: unitId },
        select: assessmentIncidentSelect,
      });
    },
    /** Phạm vi đọc như cây truy xuất (`listScopes["food-safety-incident"]`). */
    findScopedIncident(
      db: Pick<Tx, "foodSafetyIncident">,
      id: string,
      scope: Prisma.FoodSafetyIncidentWhereInput,
    ): Promise<AssessmentIncidentRow | null> {
      return db.foodSafetyIncident.findFirst({
        where: { AND: [{ id }, scope] },
        select: assessmentIncidentSelect,
      });
    },
    findIncident(
      db: Pick<Tx, "foodSafetyIncident">,
      id: string,
    ): Promise<AssessmentIncidentRow | null> {
      return db.foodSafetyIncident.findUnique({
        where: { id },
        select: assessmentIncidentSelect,
      });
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
    /** Bữa của trường theo mã (mã cố định, duy nhất kể cả bữa đã xóa mềm). */
    findSchoolMeals(
      db: Pick<Tx, "schoolMeal">,
      schoolId: string,
      codes: readonly string[],
    ): Promise<SchoolMealRow[]> {
      if (!codes.length) return Promise.resolve([]);
      return db.schoolMeal.findMany({
        where: { schoolId, code: { in: [...codes] } },
        select: { id: true, code: true, name: true, sortOrder: true },
      });
    },
    async findAssessments(
      db: Pick<
        Tx,
        | "foodSafetyIncidentSampleAssessment"
        | "foodSafetyIncidentMealAssessment"
      >,
      incidentId: string,
    ): Promise<StoredAssessments> {
      const [samples, meals] = await Promise.all([
        db.foodSafetyIncidentSampleAssessment.findMany({
          where: { incidentId },
          select: {
            cookingBatchId: true,
            dishId: true,
            status: true,
            description: true,
            inspectionId: true,
            revision: true,
            lots: {
              select: { ingredientLotId: true },
              orderBy: { ingredientLotId: "asc" },
            },
          },
          orderBy: [{ cookingBatchId: "asc" }, { dishId: "asc" }],
        }),
        db.foodSafetyIncidentMealAssessment.findMany({
          where: { incidentId },
          select: {
            mealDate: true,
            schoolMealId: true,
            kitchenFault: true,
            kitchenFaultDescription: true,
            revision: true,
          },
          orderBy: [{ mealDate: "asc" }, { schoolMealId: "asc" }],
        }),
      ]);
      return {
        samples: samples.map(({ lots, ...row }) => ({
          ...row,
          ingredientLotIds: lots.map((lot) => lot.ingredientLotId),
        })),
        meals,
      };
    },
    /** Đợt COMPLETED mới nhất của hồ sơ (nhận finding AT_FAULT suy ra, Q3). */
    async findLatestCompletedInspectionId(
      db: Pick<Tx, "foodSafetyInspection">,
      incidentId: string,
    ): Promise<string | null> {
      const row = await db.foodSafetyInspection.findFirst({
        where: { incidentId, status: "COMPLETED" },
        select: { id: true },
        orderBy: [
          { completedAt: { sort: "desc", nulls: "last" } },
          { createdAt: "desc" },
          { id: "desc" },
        ],
      });
      return row?.id ?? null;
    },
    /** Chế tài còn hiệu lực hoặc đang chờ duyệt của chính hồ sơ (Q1). */
    async findIncidentSanctions(
      db: Pick<Tx, "supplierRestriction" | "supplierEnforcementAction">,
      incidentId: string,
    ): Promise<IncidentSanctionRows> {
      const [restrictions, pendingActions] = await Promise.all([
        db.supplierRestriction.findMany({
          where: { incidentId, isActive: true },
          select: {
            supplierId: true,
            sourceFacilityId: true,
            restrictionType: true,
          },
        }),
        db.supplierEnforcementAction.findMany({
          where: {
            incidentId,
            decisionStatus: "PENDING",
            actionType: { in: ["PAUSE_INTAKE", "LOCK_ACCOUNT"] },
          },
          select: { supplierId: true, actionType: true },
        }),
      ]);
      return { restrictions, pendingActions };
    },
    /** Thay toàn bộ tập xác nhận của hồ sơ (E13); dòng lô xóa theo FK CASCADE. */
    async replaceAssessments(
      tx: Tx,
      data: AssessmentWriteInput,
    ): Promise<void> {
      await tx.foodSafetyIncidentSampleAssessment.deleteMany({
        where: { incidentId: data.incidentId },
      });
      await tx.foodSafetyIncidentMealAssessment.deleteMany({
        where: { incidentId: data.incidentId },
      });
      const samples = data.samples.map((item) => ({
        ...item,
        id: randomUUID(),
      }));
      if (samples.length) {
        await tx.foodSafetyIncidentSampleAssessment.createMany({
          data: samples.map((item) => ({
            id: item.id,
            incidentId: data.incidentId,
            cookingBatchId: item.cookingBatchId,
            dishId: item.dishId,
            retainedFoodSampleId: item.retainedFoodSampleId,
            status: item.status,
            description: item.description,
            inspectionId: data.inspectionId,
            revision: data.revision,
            assessedByUserId: data.assessedByUserId,
            assessedAt: data.at,
          })),
        });
        const lots = samples.flatMap((item) =>
          item.ingredientLotIds.map((ingredientLotId) => ({
            assessmentId: item.id,
            cookingBatchId: item.cookingBatchId,
            dishId: item.dishId,
            ingredientLotId,
          })),
        );
        if (lots.length)
          await tx.foodSafetyIncidentSampleAssessmentLot.createMany({
            data: lots,
          });
      }
      if (data.meals.length)
        await tx.foodSafetyIncidentMealAssessment.createMany({
          data: data.meals.map((meal) => ({
            incidentId: data.incidentId,
            mealDate: mealDateValue(meal.mealDate),
            schoolMealId: meal.schoolMealId,
            kitchenFault: meal.kitchenFaultDescription !== null,
            kitchenFaultDescription: meal.kitchenFaultDescription,
            revision: data.revision,
            assessedByUserId: data.assessedByUserId,
            assessedAt: data.at,
          })),
        });
    },
    /** Culprit suy ra từ lô bị chọn: chỉ hệ thống ghi bảng này. */
    async replaceDerivedCulprits(
      tx: Tx,
      incidentId: string,
      targets: {
        lotIds: readonly string[];
        supplierIds: readonly string[];
        sourceFacilityIds: readonly string[];
      },
      markedByUserId: string,
      at: Date,
    ): Promise<void> {
      await tx.foodSafetyIncidentCulprit.deleteMany({ where: { incidentId } });
      const base = { incidentId, note: null, markedByUserId, markedAt: at };
      const data = [
        ...targets.lotIds.map((ingredientLotId) => ({
          ...base,
          nodeType: "INGREDIENT_LOT" as const,
          ingredientLotId,
        })),
        ...targets.supplierIds.map((supplierId) => ({
          ...base,
          nodeType: "SUPPLIER" as const,
          supplierId,
        })),
        ...targets.sourceFacilityIds.map((sourceFacilityId) => ({
          ...base,
          nodeType: "SOURCE_FACILITY" as const,
          sourceFacilityId,
        })),
      ];
      if (data.length) await tx.foodSafetyIncidentCulprit.createMany({ data });
    },
    /**
     * Finding AT_FAULT suy ra trên một đợt: xóa AT_FAULT của NCC không còn suy ra,
     * thêm/đặt AT_FAULT cho NCC suy ra (giữ ghi chú cũ).
     */
    async syncDerivedFindings(
      tx: Tx,
      inspectionId: string,
      supplierIds: readonly string[],
    ): Promise<void> {
      await tx.foodSafetyInspectionSupplierFinding.deleteMany({
        where: {
          inspectionId,
          finding: "AT_FAULT",
          supplierId: { notIn: [...supplierIds] },
        },
      });
      if (!supplierIds.length) return;
      await tx.foodSafetyInspectionSupplierFinding.updateMany({
        where: {
          inspectionId,
          supplierId: { in: [...supplierIds] },
          finding: { not: "AT_FAULT" },
        },
        data: { finding: "AT_FAULT" },
      });
      await tx.foodSafetyInspectionSupplierFinding.createMany({
        data: supplierIds.map((supplierId) => ({
          inspectionId,
          supplierId,
          finding: "AT_FAULT" as const,
          evidenceNote: null,
        })),
        skipDuplicates: true,
      });
    },
    findDeliveryInfo(
      db: Pick<Tx, "delivery">,
      deliveryIds: readonly string[],
    ): Promise<DeliveryInfoRow[]> {
      if (!deliveryIds.length) return Promise.resolve([]);
      return db.delivery.findMany({
        where: { id: { in: [...deliveryIds] } },
        select: {
          id: true,
          receivedAt: true,
          arrivedAt: true,
          createdAt: true,
          School: { select: { name: true } },
        },
      });
    },
    /** BGH đang hoạt động của trường + người tạo phiếu (nếu còn hoạt động), bỏ trùng email. */
    async findResultRecipients(
      db: Pick<Tx, "foodSafetyIncident" | "user">,
      incidentId: string,
    ): Promise<EmailRecipient[]> {
      const incident = await db.foodSafetyIncident.findUnique({
        where: { id: incidentId },
        select: {
          schoolId: true,
          User: { select: { fullName: true, email: true, status: true } },
        },
      });
      if (!incident) return [];
      const board = await db.user.findMany({
        where: {
          schoolId: incident.schoolId,
          roleCode: "SCHOOL_MANAGEMENT_BOARD",
          status: "ACTIVE",
          email: { not: null },
        },
        select: { fullName: true, email: true },
        orderBy: { id: "asc" },
      });
      const reporter =
        incident.User?.status === "ACTIVE" ? [incident.User] : [];
      const seen = new Set<string>();
      const recipients: EmailRecipient[] = [];
      for (const user of [...board, ...reporter]) {
        const email = user.email?.trim();
        if (!email || seen.has(email.toLowerCase())) continue;
        seen.add(email.toLowerCase());
        recipients.push({ fullName: user.fullName, email });
      }
      return recipients;
    },
    /** Quản trị NCC đang hoạt động có email (cùng điều kiện với supplier-enforcement). */
    async findSupplierAdminRecipients(
      db: Pick<Tx, "user">,
      supplierIds: readonly string[],
    ): Promise<(EmailRecipient & { supplierId: string })[]> {
      if (!supplierIds.length) return [];
      const rows = await db.user.findMany({
        where: {
          supplierId: { in: [...supplierIds] },
          roleCode: "INGREDIENT_SUPPLIER_ADMIN",
          status: "ACTIVE",
          email: { not: null },
        },
        select: { supplierId: true, fullName: true, email: true },
        orderBy: { id: "asc" },
      });
      return rows.flatMap((row) => {
        const email = row.email?.trim();
        return row.supplierId && email
          ? [{ supplierId: row.supplierId, fullName: row.fullName, email }]
          : [];
      });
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
  };
}

export const incidentSampleAssessmentRepository =
  createIncidentSampleAssessmentRepository();
export type IncidentSampleAssessmentRepository = ReturnType<
  typeof createIncidentSampleAssessmentRepository
>;
export type { IncidentStatus as AssessmentIncidentStatus };
