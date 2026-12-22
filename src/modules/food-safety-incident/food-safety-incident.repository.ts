import { findSchoolMealNames } from "../school-meal/school-meal.repository";
import { mealCodeSelect, mealNameSelect } from "../../utils/school-meal-code";
import type { Prisma } from "../../generated/prisma/client";
import { getPrisma } from "../../utils/database";
import { allocateBusinessCode } from "../../utils/business-code";
import { listWindow, type ListQuery } from "../../utils/list-query";
import type { StoredEvidence } from "../../utils/evidence-files";
import {
  findSuspendedSourceFacilityIds,
  findSuspendedSupplierIds,
} from "../../utils/source-facility-guard";

type Tx = Prisma.TransactionClient;
type Db = Pick<
  Tx,
  | "foodSafetyIncident"
  | "foodSafetyIncidentTraceSnapshot"
  | "foodSafetyIncidentCulprit"
  | "incidentSchoolAlert"
  | "delivery"
  | "deliveryItem"
  | "mealAllocation"
  | "class"
  | "classHomeroomAssignment"
  | "supplierRestriction"
  | "schoolMeal"
  | "user"
>;
type Status = Prisma.FoodSafetyIncidentCreateInput["status"];

const culpritSelect = {
  id: true,
  nodeType: true,
  ingredientLotId: true,
  supplierId: true,
  sourceFacilityId: true,
  note: true,
  markedAt: true,
} as const satisfies Prisma.FoodSafetyIncidentCulpritSelect;

const listSelect = {
  id: true,
  code: true,
  schoolId: true,
  reportedByUserId: true,
  title: true,
  description: true,
  status: true,
  source: true,
  reportedSymptomaticCount: true,
  recipientCommuneFoodSafetyUnitId: true,
  occurredAt: true,
  resolvedAt: true,
  createdAt: true,
  updatedAt: true,
  ReportedClass: { select: { id: true, name: true } },
  classes: {
    select: { Class: { select: { id: true, name: true } } },
    orderBy: { classId: "asc" },
  },
  culprits: {
    select: culpritSelect,
    orderBy: [{ markedAt: "asc" }, { id: "asc" }],
  },
  foodSafetyIncidentAllocations: {
    select: {
      mealAllocationId: true,
      MealAllocation: {
        select: {
          DailyMealPortion: { select: { totalPortions: true } },
          mealAllocationBatches: {
            select: { dishId: true, allocatedPortions: true },
          },
        },
      },
    },
  },
} as const satisfies Prisma.FoodSafetyIncidentSelect;

const person = { select: { id: true, fullName: true } } as const;

const historyActorSelect = {
  select: {
    id: true,
    fullName: true,
    schoolId: true,
    supplierId: true,
    communeFoodSafetyUnitId: true,
  },
} as const;

const snapshotSummarySelect = {
  id: true,
  version: true,
  completeness: true,
  missingReasons: true,
  payloadVersion: true,
  hashAlgorithm: true,
  payloadHash: true,
  createdAt: true,
  createdByUser: person,
} as const satisfies Prisma.FoodSafetyIncidentTraceSnapshotSelect;

const snapshotSelect = {
  ...snapshotSummarySelect,
  incidentId: true,
  payload: true,
} as const satisfies Prisma.FoodSafetyIncidentTraceSnapshotSelect;

/** specs/update-tree-map (FR-003): kèm trạng thái và nguyên nhân để lọc NCC, nguồn cung. */
const incidentSnapshotSelect = {
  ...snapshotSelect,
  Incident: {
    select: { status: true, culprits: { select: culpritSelect } },
  },
} as const satisfies Prisma.FoodSafetyIncidentTraceSnapshotSelect;

/** Chuỗi truy xuất của các suất ăn gắn với hồ sơ (PR5b). */
const traceSourceSelect = {
  mealAllocationId: true,
  MealAllocation: {
    select: {
      id: true,
      status: true,
      distributedAt: true,
      finalizedAt: true,
      DailyMealPortion: {
        select: {
          id: true,
          mealDate: true,
          ...mealCodeSelect,
          schoolMeal: mealNameSelect,
          totalPortions: true,
          Class: { select: { id: true, name: true } },
        },
      },
      mealAllocationBatches: {
        select: {
          cookingBatchId: true,
          dishId: true,
          allocatedPortions: true,
          CookingBatch: {
            select: {
              id: true,
              batchCode: true,
              menuDayId: true,
              ...mealCodeSelect,
              schoolMeal: mealNameSelect,
              status: true,
              completedAt: true,
            },
          },
          CookingBatchDish: {
            select: {
              Dish: { select: { name: true } },
              cookingBatchLots: {
                select: {
                  ingredientLotId: true,
                  quantityUsed: true,
                  unit: true,
                  IngredientLot: {
                    select: {
                      id: true,
                      lotCode: true,
                      manufactureDate: true,
                      expiryDate: true,
                      unit: true,
                      SourceFacility: {
                        select: {
                          id: true,
                          supplierId: true,
                          name: true,
                          facilityCode: true,
                        },
                      },
                      DeliveryItem: {
                        select: {
                          ingredientId: true,
                          ingredientNameSnapshot: true,
                          Ingredient: { select: { name: true } },
                          Delivery: {
                            select: {
                              id: true,
                              deliveryNo: true,
                              Supplier: { select: { id: true, name: true } },
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
              retainedFoodSamples: {
                select: {
                  id: true,
                  sampledAt: true,
                  status: true,
                  quantity: true,
                  unit: true,
                  storageLocation: true,
                  photoHash: true,
                },
              },
            },
          },
        },
      },
    },
  },
} as const satisfies Prisma.FoodSafetyIncidentAllocationSelect;

/** v6 (PR-G): file đính kèm; service lọc theo bước khi ánh xạ projection. */
const attachmentSelect = {
  id: true,
  stage: true,
  inspectionId: true,
  storagePublicId: true,
  mimeType: true,
  sizeBytes: true,
  originalFilename: true,
  createdAt: true,
} as const satisfies Prisma.FoodSafetyIncidentAttachmentSelect;

const detailSelect = {
  id: true,
  code: true,
  schoolId: true,
  reportedByUserId: true,
  title: true,
  description: true,
  status: true,
  source: true,
  reportedSymptomaticCount: true,
  recipientCommuneFoodSafetyUnitId: true,
  occurredAt: true,
  resolvedAt: true,
  createdAt: true,
  updatedAt: true,
  reportedRoleCode: true,
  symptomDescription: true,
  schoolPreliminaryAssessment: true,
  schoolPreliminaryNote: true,
  schoolReviewedAt: true,
  cancellationReason: true,
  cancellationNote: true,
  traceCompleteness: true,
  School: { select: { id: true, name: true } },
  User: person,
  SchoolReviewedBy: person,
  ReportedClass: { select: { id: true, name: true } },
  classes: {
    select: { Class: { select: { id: true, name: true } } },
    orderBy: { classId: "asc" },
  },
  culprits: {
    select: culpritSelect,
    orderBy: [{ markedAt: "asc" }, { id: "asc" }],
  },
  RecipientUnit: { select: { id: true, name: true } },
  foodSafetyReportForwardings: {
    select: {
      id: true,
      recipientCommuneFoodSafetyUnitId: true,
      recipientOrganization: true,
      status: true,
      forwardedAt: true,
      receivedAt: true,
      createdAt: true,
      TraceSnapshot: { select: { version: true } },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  },
  traceSnapshots: {
    select: snapshotSummarySelect,
    orderBy: { version: "asc" },
  },
  inspections: {
    select: {
      id: true,
      status: true,
      teamDescription: true,
      scheduledAt: true,
      resultSummary: true,
      overallConclusion: true,
      completedAt: true,
      createdAt: true,
      recordedByUser: {
        select: { id: true, fullName: true, roleCode: true },
      },
      createdByUser: person,
      findings: {
        select: {
          finding: true,
          evidenceNote: true,
          Supplier: { select: { id: true, name: true } },
        },
        orderBy: { supplierId: "asc" },
      },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  },
  foodSafetyIncidentAllocations: {
    select: {
      mealAllocationId: true,
      MealAllocation: {
        select: {
          DailyMealPortion: {
            select: {
              mealDate: true,
              totalPortions: true,
              ...mealCodeSelect,
              schoolMeal: mealNameSelect,
              Class: { select: { id: true, name: true } },
            },
          },
          mealAllocationBatches: {
            select: { dishId: true, allocatedPortions: true },
          },
        },
      },
    },
    orderBy: { mealAllocationId: "asc" },
  },
  statusHistories: {
    select: {
      fromStatus: true,
      toStatus: true,
      note: true,
      createdAt: true,
      actorRoleCode: true,
      actorUser: historyActorSelect,
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  },
  attachments: {
    select: attachmentSelect,
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  },
} as const satisfies Prisma.FoodSafetyIncidentSelect;

const mealOptionCandidateSelect = {
  id: true,
  dailyMealPortionId: true,
  status: true,
  distributedAt: true,
  createdAt: true,
  DailyMealPortion: {
    select: {
      id: true,
      classId: true,
      mealDate: true,
      totalPortions: true,
      Class: { select: { id: true, name: true } },
      schoolMeal: {
        select: {
          code: true,
          name: true,
          servingStart: true,
          servingEnd: true,
        },
      },
    },
  },
  mealAllocationBatches: {
    select: {
      dishId: true,
      cookingBatchId: true,
      allocatedPortions: true,
      CookingBatchDish: {
        select: {
          Dish: { select: { name: true } },
        },
      },
    },
    orderBy: [{ dishId: "asc" }, { cookingBatchId: "asc" }],
  },
} as const satisfies Prisma.MealAllocationSelect;

const traceTreeIncidentSelect = {
  id: true,
  code: true,
  schoolId: true,
  status: true,
  reportedSymptomaticCount: true,
  culprits: {
    select: culpritSelect,
    orderBy: [{ markedAt: "asc" }, { id: "asc" }],
  },
  traceSnapshots: {
    select: snapshotSelect,
    orderBy: { version: "desc" },
    take: 1,
  },
  /** specs/incident-sample-assessment: tô đỏ theo đường đi (E11, E12). */
  sampleAssessments: {
    select: {
      cookingBatchId: true,
      dishId: true,
      status: true,
      description: true,
      lots: {
        select: { ingredientLotId: true },
        orderBy: { ingredientLotId: "asc" },
      },
    },
    orderBy: [{ cookingBatchId: "asc" }, { dishId: "asc" }],
  },
} as const satisfies Prisma.FoodSafetyIncidentSelect;

/** specs/incident-trace-after-publish (FR-004): lớp nhận món từ một mẻ nấu. */
const batchDishServingSelect = {
  mealAllocationId: true,
  cookingBatchId: true,
  dishId: true,
  allocatedPortions: true,
  MealAllocation: {
    select: {
      DailyMealPortion: {
        select: {
          mealDate: true,
          ...mealCodeSelect,
          Class: { select: { id: true, name: true } },
        },
      },
    },
  },
} as const satisfies Prisma.MealAllocationBatchSelect;

const relatedSchoolDeliveryItemSelect = {
  id: true,
  ingredientId: true,
  ingredientNameSnapshot: true,
  sourceFacilityId: true,
  sourceFacilityNameSnapshot: true,
  Ingredient: { select: { name: true } },
  SourceFacility: { select: { id: true, name: true, facilityCode: true } },
  Delivery: {
    select: {
      id: true,
      schoolId: true,
      supplierId: true,
      receivedAt: true,
      arrivedAt: true,
      createdAt: true,
      School: {
        select: {
          id: true,
          name: true,
          location: {
            select: {
              name: true,
              parent: {
                select: {
                  name: true,
                  parent: { select: { name: true } },
                },
              },
            },
          },
        },
      },
      Supplier: { select: { id: true, name: true } },
    },
  },
  ingredientLots: {
    select: {
      id: true,
      lotCode: true,
      sourceFacilityId: true,
      SourceFacility: { select: { id: true, name: true, facilityCode: true } },
    },
  },
} as const satisfies Prisma.DeliveryItemSelect;

export type IncidentCulpritRow = Prisma.FoodSafetyIncidentCulpritGetPayload<{
  select: typeof culpritSelect;
}>;
export type FoodSafetyIncidentListRow = Prisma.FoodSafetyIncidentGetPayload<{
  select: typeof listSelect;
}>;
export type FoodSafetyIncidentDetailRow = Prisma.FoodSafetyIncidentGetPayload<{
  select: typeof detailSelect;
}>;
export type MealOptionCandidateRow = Prisma.MealAllocationGetPayload<{
  select: typeof mealOptionCandidateSelect;
}>;
export type TraceTreeIncidentRow = Prisma.FoodSafetyIncidentGetPayload<{
  select: typeof traceTreeIncidentSelect;
}>;
export type RelatedSchoolDeliveryItemRow = Prisma.DeliveryItemGetPayload<{
  select: typeof relatedSchoolDeliveryItemSelect;
}>;
export type FoodSafetyIncidentTarget = {
  id: string;
  code: string | null;
  schoolId: string;
  status: NonNullable<Status>;
  source: Prisma.FoodSafetyIncidentCreateInput["source"];
  recipientCommuneFoodSafetyUnitId: string | null;
};
export type OfficerIncidentTarget = {
  id: string;
  code: string | null;
  schoolId: string;
  status: NonNullable<Status>;
  recipientCommuneFoodSafetyUnitId: string | null;
};
export type TraceSourceRow = Prisma.FoodSafetyIncidentAllocationGetPayload<{
  select: typeof traceSourceSelect;
}>;
export type BatchDishServingRow = Prisma.MealAllocationBatchGetPayload<{
  select: typeof batchDishServingSelect;
}>;
export type IncidentTraceSnapshotRow =
  Prisma.FoodSafetyIncidentTraceSnapshotGetPayload<{
    select: typeof incidentSnapshotSelect;
  }>;
export type TraceSnapshotRow =
  Prisma.FoodSafetyIncidentTraceSnapshotGetPayload<{
    select: typeof snapshotSelect;
  }>;
export type TraceCompletenessValue = NonNullable<
  Prisma.FoodSafetyIncidentCreateInput["traceCompleteness"]
>;
export type NewTraceSnapshot = {
  incidentId: string;
  completeness: TraceCompletenessValue;
  missingReasons: readonly object[];
  payload: object;
  payloadVersion: number;
  payloadHash: string;
  createdByUserId: string;
  at: Date;
  syncIncidentCompleteness?: boolean;
};
export type IncidentActor = { id: string; roleCode: string };
export type IncidentAttachmentRow =
  Prisma.FoodSafetyIncidentAttachmentGetPayload<{
    select: typeof attachmentSelect;
  }>;
export type IncidentAttachmentStage = IncidentAttachmentRow["stage"];
/** File REPORT/SCHOOL_REVIEW đưa vào payload snapshot (chỉ dữ liệu không đổi). */
export type SnapshotEvidenceRow = {
  id: string;
  stage: IncidentAttachmentStage;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
};
export type IncidentRecipient = {
  unitId: string;
  unitName: string;
  officerId: string;
};
export type SchoolAlertStatRow = {
  targetSchoolId: string;
  alertCount: number;
  lastAlertedAt: Date | null;
};

export function createFoodSafetyIncidentRepository(connect = getPrisma) {
  return {
    connect,
    async list(
      query: ListQuery,
      where: Prisma.FoodSafetyIncidentWhereInput,
    ): Promise<FoodSafetyIncidentListRow[]> {
      const db = await connect();
      return db.foodSafetyIncident.findMany({
        ...listWindow(query),
        where,
        select: listSelect,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      });
    },
    findDetail(
      db: Pick<Tx, "foodSafetyIncident">,
      id: string,
      scope: Prisma.FoodSafetyIncidentWhereInput,
    ): Promise<FoodSafetyIncidentDetailRow | null> {
      return db.foodSafetyIncident.findFirst({
        where: { AND: [{ id }, scope] },
        select: detailSelect,
      });
    },
    findIncidentForTraceTree(
      db: Pick<Tx, "foodSafetyIncident">,
      id: string,
      scope: Prisma.FoodSafetyIncidentWhereInput,
    ): Promise<TraceTreeIncidentRow | null> {
      return db.foodSafetyIncident.findFirst({
        where: { AND: [{ id }, scope] },
        select: traceTreeIncidentSelect,
      });
    },
    /** Mọi suất ăn đã phát trong trường nhận món từ các (mẻ nấu, món) cho trước. */
    findBatchDishServings(
      db: Pick<Tx, "mealAllocationBatch">,
      schoolId: string,
      batchDishes: readonly { cookingBatchId: string; dishId: string }[],
    ): Promise<BatchDishServingRow[]> {
      return db.mealAllocationBatch.findMany({
        where: {
          OR: batchDishes.map(({ cookingBatchId, dishId }) => ({
            cookingBatchId,
            dishId,
          })),
          MealAllocation: {
            status: { in: ["DISTRIBUTED", "FINALIZED"] },
            DailyMealPortion: { Class: { schoolId } },
          },
        },
        select: batchDishServingSelect,
        orderBy: [
          { cookingBatchId: "asc" },
          { dishId: "asc" },
          { mealAllocationId: "asc" },
        ],
      });
    },
    async lockIncident(tx: Tx, id: string): Promise<void> {
      await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM foodprint.food_safety_incidents
        WHERE id = ${id}::uuid
        FOR UPDATE
      `;
    },
    findTarget(
      tx: Tx,
      id: string,
      schoolId: string,
    ): Promise<FoodSafetyIncidentTarget | null> {
      return tx.foodSafetyIncident.findFirst({
        where: { id, schoolId },
        select: {
          id: true,
          code: true,
          schoolId: true,
          status: true,
          source: true,
          recipientCommuneFoodSafetyUnitId: true,
        },
      });
    },
    findOfficerTarget(
      db: Pick<Tx, "foodSafetyIncident">,
      id: string,
      unitId: string,
    ): Promise<OfficerIncidentTarget | null> {
      return db.foodSafetyIncident.findFirst({
        where: { id, recipientCommuneFoodSafetyUnitId: unitId },
        select: {
          id: true,
          code: true,
          schoolId: true,
          status: true,
          recipientCommuneFoodSafetyUnitId: true,
        },
      });
    },
    findActiveClasses(
      db: Pick<Tx, "class">,
      classIds: readonly string[],
      schoolId: string,
    ): Promise<{ id: string }[]> {
      return db.class.findMany({
        where: { id: { in: [...classIds] }, schoolId, status: "ACTIVE" },
        select: { id: true },
      });
    },
    /** Danh sách classId trong tập yêu cầu mà GVCN đang chủ nhiệm tại thời điểm `at`. */
    async findCurrentHomeroomClassIds(
      db: Pick<Tx, "classHomeroomAssignment">,
      classIds: readonly string[],
      teacherUserId: string,
      at: Date,
    ): Promise<string[]> {
      const rows = await db.classHomeroomAssignment.findMany({
        where: {
          classId: { in: [...classIds] },
          teacherUserId,
          assignedAt: { lte: at },
          OR: [{ endedAt: null }, { endedAt: { gt: at } }],
        },
        select: { classId: true },
        distinct: ["classId"],
      });
      return rows.map((row) => row.classId);
    },
    /** Ứng viên MealAllocation (DISTRIBUTED/FINALIZED) của các lớp trong khoảng ngày lân cận `occurredAt`. */
    findMealAllocationCandidates(
      db: Pick<Tx, "mealAllocation">,
      input: {
        schoolId: string;
        classIds: readonly string[];
        fromMealDate: Date;
        toMealDate: Date;
        mealAllocationIds?: readonly string[];
      },
    ): Promise<MealOptionCandidateRow[]> {
      return db.mealAllocation.findMany({
        where: {
          ...(input.mealAllocationIds
            ? { id: { in: [...input.mealAllocationIds] } }
            : {}),
          status: { in: ["DISTRIBUTED", "FINALIZED"] },
          DailyMealPortion: {
            classId: { in: [...input.classIds] },
            mealDate: { gte: input.fromMealDate, lte: input.toMealDate },
            Class: { schoolId: input.schoolId, status: "ACTIVE" },
          },
        },
        select: mealOptionCandidateSelect,
        orderBy: [
          { DailyMealPortion: { mealDate: "desc" } },
          { distributedAt: "desc" },
          { id: "asc" },
        ],
      });
    },
    async findSchoolLocationId(
      tx: Tx,
      schoolId: string,
    ): Promise<string | null> {
      const row = await tx.school.findUnique({
        where: { id: schoolId },
        select: { locationId: true },
      });
      return row?.locationId ?? null;
    },
    /** Đơn vị ATTP đang hoạt động phụ trách phường/xã (Q10). */
    findRecipientUnit(
      tx: Tx,
      locationId: string,
    ): Promise<{ id: string; name: string } | null> {
      return tx.communeFoodSafetyUnit.findFirst({
        where: { locationId, status: "ACTIVE" },
        select: { id: true, name: true },
      });
    },
    /** Mỗi đơn vị có tối đa một cán bộ (uq_users_commune_officer); chỉ nhận cán bộ đang hoạt động. */
    findUnitOfficer(tx: Tx, unitId: string): Promise<{ id: string } | null> {
      return tx.user.findFirst({
        where: {
          communeFoodSafetyUnitId: unitId,
          roleCode: "COMMUNE_FOOD_SAFETY_OFFICER",
          status: "ACTIVE",
        },
        select: { id: true },
      });
    },
    allocateCode(tx: Tx): Promise<string> {
      return allocateBusinessCode(tx, "IC", async (codes) => {
        const rows = await tx.foodSafetyIncident.findMany({
          where: { code: { in: [...codes] } },
          select: { code: true },
        });
        return new Set(rows.flatMap((row) => (row.code ? [row.code] : [])));
      });
    },
    allocateSchoolAlertCode(tx: Tx): Promise<string> {
      return allocateBusinessCode(tx, "SA", async (codes) => {
        const rows = await tx.incidentSchoolAlert.findMany({
          where: { code: { in: [...codes] } },
          select: { code: true },
        });
        return new Set(rows.flatMap((row) => (row.code ? [row.code] : [])));
      });
    },
    async create(
      tx: Tx,
      data: Prisma.FoodSafetyIncidentUncheckedCreateInput,
    ): Promise<string> {
      const row = await tx.foodSafetyIncident.create({
        data,
        select: { id: true },
      });
      return row.id;
    },
    async addClasses(
      tx: Tx,
      incidentId: string,
      classIds: readonly string[],
    ): Promise<void> {
      if (!classIds.length) return;
      await tx.foodSafetyIncidentClass.createMany({
        data: classIds.map((classId) => ({ incidentId, classId })),
        skipDuplicates: true,
      });
    },
    async addAllocations(
      tx: Tx,
      incidentId: string,
      ids: readonly string[],
    ): Promise<number> {
      if (!ids.length) return 0;
      const result = await tx.foodSafetyIncidentAllocation.createMany({
        data: ids.map((mealAllocationId) => ({ incidentId, mealAllocationId })),
        skipDuplicates: true,
      });
      return result.count;
    },
    async recordHistory(
      tx: Tx,
      data: {
        incidentId: string;
        fromStatus: Status | null;
        toStatus: NonNullable<Status>;
        actor: IncidentActor;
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
    /** Chuyển có điều kiện PENDING_SCHOOL_REVIEW → SUBMITTED_TO_AUTHORITY kèm nhận định sơ bộ. */
    async markForwarded(
      tx: Tx,
      id: string,
      data: {
        assessment: NonNullable<
          Prisma.FoodSafetyIncidentCreateInput["schoolPreliminaryAssessment"]
        >;
        note: string | null;
        reviewerId: string;
        unitId: string;
        at: Date;
      },
    ): Promise<number> {
      const result = await tx.foodSafetyIncident.updateMany({
        where: { id, status: "PENDING_SCHOOL_REVIEW" },
        data: {
          status: "SUBMITTED_TO_AUTHORITY",
          schoolPreliminaryAssessment: data.assessment,
          schoolPreliminaryNote: data.note,
          schoolReviewedByUserId: data.reviewerId,
          schoolReviewedAt: data.at,
          recipientCommuneFoodSafetyUnitId: data.unitId,
        },
      });
      return result.count;
    },
    async createForwarding(
      tx: Tx,
      data: {
        incidentId: string;
        recipient: IncidentRecipient;
        forwardedByUserId: string;
        traceSnapshotId: string;
        referenceNumber: string | null;
        at: Date;
      },
    ): Promise<void> {
      await tx.foodSafetyReportForwarding.create({
        data: {
          incidentId: data.incidentId,
          traceSnapshotId: data.traceSnapshotId,
          referenceNumber: data.referenceNumber,
          recipientCommuneFoodSafetyUnitId: data.recipient.unitId,
          recipientUserId: data.recipient.officerId,
          recipientOrganization: data.recipient.unitName,
          forwardingChannel: "IN_APP",
          status: "SENT",
          forwardedByUserId: data.forwardedByUserId,
          attemptedAt: data.at,
          forwardedAt: data.at,
          createdAt: data.at,
        },
      });
    },
    async markCancelled(
      tx: Tx,
      id: string,
      data: {
        reason: NonNullable<
          Prisma.FoodSafetyIncidentCreateInput["cancellationReason"]
        >;
        note: string;
      },
    ): Promise<number> {
      const result = await tx.foodSafetyIncident.updateMany({
        where: { id, status: "PENDING_SCHOOL_REVIEW" },
        data: {
          status: "CANCELLED_BY_SCHOOL",
          cancellationReason: data.reason,
          cancellationNote: data.note,
        },
      });
      return result.count;
    },
    /** File chỉ được tạo, không sửa/xóa (Q31); không có file thì không ghi. */
    async addAttachments(
      tx: Tx,
      data: {
        incidentId: string;
        stage: Exclude<IncidentAttachmentStage, "INSPECTION_RESULT">;
        uploaderUserId: string;
        files: readonly StoredEvidence[];
        at: Date;
      },
    ): Promise<void> {
      if (!data.files.length) return;
      await tx.foodSafetyIncidentAttachment.createMany({
        data: data.files.map((file) => ({
          incidentId: data.incidentId,
          stage: data.stage,
          inspectionId: null,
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
    findSnapshotEvidence(
      tx: Tx,
      incidentId: string,
    ): Promise<SnapshotEvidenceRow[]> {
      return tx.foodSafetyIncidentAttachment.findMany({
        where: { incidentId, stage: { in: ["REPORT", "SCHOOL_REVIEW"] } },
        select: {
          id: true,
          stage: true,
          mimeType: true,
          sizeBytes: true,
          sha256: true,
        },
        orderBy: { id: "asc" },
      });
    },
    findTraceSource(tx: Tx, incidentId: string): Promise<TraceSourceRow[]> {
      return tx.foodSafetyIncidentAllocation.findMany({
        where: { incidentId },
        select: traceSourceSelect,
        orderBy: { mealAllocationId: "asc" },
      });
    },
    async nextSnapshotVersion(tx: Tx, incidentId: string): Promise<number> {
      const result = await tx.foodSafetyIncidentTraceSnapshot.aggregate({
        where: { incidentId },
        _max: { version: true },
      });
      return (result._max.version ?? 0) + 1;
    },
    /** Snapshot chỉ được tạo, không sửa/xóa (FR-007); cập nhật mức đầy đủ trên hồ sơ cùng lúc. */
    async createSnapshot(
      tx: Tx,
      version: number,
      data: NewTraceSnapshot,
    ): Promise<string> {
      const row = await tx.foodSafetyIncidentTraceSnapshot.create({
        data: {
          incidentId: data.incidentId,
          version,
          completeness: data.completeness,
          missingReasons: data.missingReasons,
          payload: data.payload,
          payloadVersion: data.payloadVersion,
          payloadHash: data.payloadHash,
          createdByUserId: data.createdByUserId,
          createdAt: data.at,
        },
        select: { id: true },
      });
      if (data.syncIncidentCompleteness !== false) {
        await tx.foodSafetyIncident.update({
          where: { id: data.incidentId },
          data: { traceCompleteness: data.completeness },
        });
      }
      return row.id;
    },
    async setTraceCompleteness(
      tx: Tx,
      incidentId: string,
      completeness: TraceCompletenessValue,
    ): Promise<void> {
      await tx.foodSafetyIncident.update({
        where: { id: incidentId },
        data: { traceCompleteness: completeness },
      });
    },
    findLatestSnapshot(
      db: Pick<Tx, "foodSafetyIncidentTraceSnapshot">,
      incidentId: string,
    ): Promise<TraceSnapshotRow | null> {
      return db.foodSafetyIncidentTraceSnapshot.findFirst({
        where: { incidentId },
        select: snapshotSelect,
        orderBy: { version: "desc" },
      });
    },
    findSchoolMealNames,
    findSnapshot(
      db: Pick<Tx, "foodSafetyIncidentTraceSnapshot">,
      incidentId: string,
      version: number,
      scope: Prisma.FoodSafetyIncidentWhereInput,
    ): Promise<IncidentTraceSnapshotRow | null> {
      return db.foodSafetyIncidentTraceSnapshot.findFirst({
        where: { incidentId, version, Incident: scope },
        select: incidentSnapshotSelect,
      });
    },
    /** Nguyên nhân đã kết luận của hồ sơ (suy ra từ mẫu lưu; hồ sơ cũ do ATTP đánh dấu). */
    findIncidentCulprits(
      db: Pick<Tx, "foodSafetyIncidentCulprit">,
      incidentId: string,
    ): Promise<IncidentCulpritRow[]> {
      return db.foodSafetyIncidentCulprit.findMany({
        where: { incidentId },
        select: culpritSelect,
      });
    },
    findDeliveryDates(
      db: Pick<Tx, "delivery">,
      deliveryIds: readonly string[],
    ): Promise<
      {
        id: string;
        receivedAt: Date | null;
        arrivedAt: Date | null;
        createdAt: Date;
      }[]
    > {
      if (!deliveryIds.length) return Promise.resolve([]);
      return db.delivery.findMany({
        where: { id: { in: [...deliveryIds] } },
        select: {
          id: true,
          receivedAt: true,
          arrivedAt: true,
          createdAt: true,
        },
      });
    },
    findRelatedSchoolDeliveryItems(
      db: Pick<Tx, "deliveryItem">,
      input: {
        excludeSchoolId: string;
        supplierIds: readonly string[];
        sourceFacilityIds: readonly string[];
        lotCodes: readonly string[];
        minDate: Date | null;
        maxDate: Date | null;
      },
    ): Promise<RelatedSchoolDeliveryItemRow[]> {
      const orClauses: Prisma.DeliveryItemWhereInput[] = [];
      if (input.lotCodes.length && input.supplierIds.length) {
        orClauses.push({
          Delivery: { supplierId: { in: [...input.supplierIds] } },
          ingredientLots: { some: { lotCode: { in: [...input.lotCodes] } } },
        });
      }
      if (input.minDate && input.maxDate) {
        const deliveryDateFilter: Prisma.DeliveryWhereInput = {
          OR: [
            { receivedAt: { gte: input.minDate, lte: input.maxDate } },
            {
              receivedAt: null,
              arrivedAt: { gte: input.minDate, lte: input.maxDate },
            },
            {
              receivedAt: null,
              arrivedAt: null,
              createdAt: { gte: input.minDate, lte: input.maxDate },
            },
          ],
        };
        if (input.sourceFacilityIds.length) {
          orClauses.push({
            OR: [
              { sourceFacilityId: { in: [...input.sourceFacilityIds] } },
              {
                ingredientLots: {
                  some: {
                    sourceFacilityId: { in: [...input.sourceFacilityIds] },
                  },
                },
              },
            ],
            Delivery: deliveryDateFilter,
          });
        }
        if (input.supplierIds.length) {
          orClauses.push({
            Delivery: {
              supplierId: { in: [...input.supplierIds] },
              ...deliveryDateFilter,
            },
          });
        }
      }
      if (!orClauses.length) return Promise.resolve([]);
      return db.deliveryItem.findMany({
        where: {
          Delivery: { schoolId: { not: input.excludeSchoolId } },
          OR: orClauses,
        },
        select: relatedSchoolDeliveryItemSelect,
        orderBy: [{ id: "asc" }],
      });
    },
    async findIncidentAlertStats(
      db: Pick<Tx, "incidentSchoolAlert">,
      incidentId: string,
    ): Promise<SchoolAlertStatRow[]> {
      const rows = await db.incidentSchoolAlert.groupBy({
        by: ["targetSchoolId"],
        where: { incidentId },
        _count: { _all: true },
        _max: { createdAt: true },
      });
      return rows.map((row) => ({
        targetSchoolId: row.targetSchoolId,
        alertCount: row._count._all,
        lastAlertedAt: row._max.createdAt,
      }));
    },
    findActiveSchoolBoardRecipients(
      tx: Tx,
      schoolIds: readonly string[],
    ): Promise<
      {
        id: string;
        schoolId: string | null;
        fullName: string;
        email: string | null;
      }[]
    > {
      if (!schoolIds.length) return Promise.resolve([]);
      return tx.user.findMany({
        where: {
          schoolId: { in: [...schoolIds] },
          roleCode: "SCHOOL_MANAGEMENT_BOARD",
          status: "ACTIVE",
          email: { not: null },
        },
        select: { id: true, schoolId: true, fullName: true, email: true },
        orderBy: { id: "asc" },
      });
    },
    createSchoolAlert(
      tx: Tx,
      data: {
        code: string;
        incidentId: string;
        targetSchoolId: string;
        sentByUserId: string;
        matchLevel: string;
        contextSummary: Prisma.InputJsonValue;
        message: string;
        status: "PENDING" | "SENT" | "FAILED";
        attemptedAt: Date;
        sentAt: Date | null;
        createdAt: Date;
      },
    ) {
      return tx.incidentSchoolAlert.create({
        data,
        select: {
          id: true,
          code: true,
          incidentId: true,
          targetSchoolId: true,
          matchLevel: true,
          contextSummary: true,
          message: true,
          status: true,
          createdAt: true,
        },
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
    findSuspendedSourceFacilityIds(
      db: Pick<Db, "supplierRestriction">,
      sourceFacilityIds: readonly string[],
    ): Promise<Set<string>> {
      return findSuspendedSourceFacilityIds(
        db as unknown as Tx,
        sourceFacilityIds,
      );
    },
    findSuspendedSupplierIds(
      db: Pick<Db, "supplierRestriction">,
      supplierIds: readonly string[],
    ): Promise<Set<string>> {
      return findSuspendedSupplierIds(db as unknown as Tx, supplierIds);
    },
  };
}

export const foodSafetyIncidentRepository =
  createFoodSafetyIncidentRepository();
export type FoodSafetyIncidentRepository = ReturnType<
  typeof createFoodSafetyIncidentRepository
>;
