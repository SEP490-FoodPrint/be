import { findSchoolMealNames } from "../school-meal/school-meal.repository";
import {
  mealCodeWhere,
  mealNameKey,
  mealNameSelect,
} from "../../utils/school-meal-code";
import { portionsOrNull } from "../../utils/portions";
import {
  emptyNames,
  type LotUsage,
  type NameIds,
  type NameKey,
  type Names,
  type RelatedRefs,
} from "./blockchain-proof.lookup";
import { mealCodeOf } from "./blockchain-proof.meal-code";
import type {
  TraceAllocationRow,
  TraceBatchLink,
  TraceBatchRow,
  TraceDeliveryRow,
  TraceLotRow,
  TraceSampleRow,
  TraceSeasoningRow,
} from "./blockchain-proof.trace";
import type { TraceNodeType } from "./blockchain-proof.response.dto";
import type {
  BlockchainProofEntityType,
  BlockchainProofEventType,
  Prisma,
} from "../../generated/prisma/client";
import { Prisma as RuntimePrisma } from "../../generated/prisma/client";

type Db = Prisma.TransactionClient;
export type ProofKind =
  | "deliveries"
  | "delivery-declarations"
  | "cooking-batches"
  | "retained-samples"
  | "registrations"
  | "meal-distributions";
export type ProofEventType =
  | "DELIVERY_DECLARED"
  | "DELIVERY_INSPECTED"
  | "COOKING_COMPLETED"
  | "SAMPLE_STORED"
  | "SAMPLE_DISPOSED"
  | "REGISTRATION_SUBMITTED"
  | "REGISTRATION_APPROVED"
  | "MEAL_DISTRIBUTED";

/** Who may see a proof: null is unrestricted (SYSTEM or an internal sender). */
export type ProofScope = null | { schoolId: string } | { supplierId: string };

export const ENTITY_TYPES: Record<ProofKind, BlockchainProofEntityType> = {
  deliveries: "DELIVERY_INSPECTION",
  "delivery-declarations": "DELIVERY_DECLARATION",
  "cooking-batches": "COOKING_BATCH",
  "retained-samples": "RETAINED_SAMPLE",
  registrations: "REGISTRATION",
  "meal-distributions": "MEAL_DISTRIBUTION",
};
const KINDS = Object.fromEntries(
  Object.entries(ENTITY_TYPES).map(([kind, type]) => [type, kind]),
) as Record<BlockchainProofEntityType, ProofKind>;

function apiEvent(
  entityType: BlockchainProofEntityType,
  eventType: BlockchainProofEventType,
): ProofEventType {
  switch (entityType) {
    case "REGISTRATION":
      return eventType === "APPROVED"
        ? "REGISTRATION_APPROVED"
        : "REGISTRATION_SUBMITTED";
    case "DELIVERY_DECLARATION":
      return "DELIVERY_DECLARED";
    case "DELIVERY_INSPECTION":
      return "DELIVERY_INSPECTED";
    case "COOKING_BATCH":
      return "COOKING_COMPLETED";
    case "RETAINED_SAMPLE":
      return eventType === "DISPOSED" ? "SAMPLE_DISPOSED" : "SAMPLE_STORED";
    case "MEAL_DISTRIBUTION":
      return "MEAL_DISTRIBUTED";
  }
}

const proofSelect = {
  id: true,
  entityType: true,
  eventType: true,
  version: true,
  previousProofId: true,
  registrationRequestId: true,
  deliveryId: true,
  cookingBatchId: true,
  retainedFoodSampleId: true,
  schoolId: true,
  subjectDate: true,
  dataHash: true,
  hashAlgorithm: true,
  payloadVersion: true,
  snapshot: true,
  changeReason: true,
  networkName: true,
  contractAddress: true,
  transactionHash: true,
  blockNumber: true,
  transactionStatus: true,
  attemptCount: true,
  lastError: true,
  recordedAt: true,
  verificationStatus: true,
  verificationResult: true,
  verifiedAt: true,
  createdByUserId: true,
  createdAt: true,
  // specs/blockchain-correction-workflow: whether a later version exists, and the
  // approval behind this version when it is a correction.
  nextProofs: {
    select: {
      id: true,
      correctionRecord: { select: { status: true } },
    },
  },
  correctionRecord: { select: { status: true } },
  // The supplier declaration shares the lot and quantity columns with the inspection;
  // an approved inspection correction rewrites them (see `declarationCorrected`).
  Delivery: {
    select: {
      recordCorrections: {
        where: { status: "APPROVED", kind: "DELIVERY_INSPECTION" },
        select: { id: true },
        take: 1,
      },
    },
  },
} as const;

type ProofRow = Prisma.BlockchainProofGetPayload<{
  select: typeof proofSelect;
}>;
export type VersionRow = Omit<
  ProofRow,
  | "entityType"
  | "eventType"
  | "previousProofId"
  | "registrationRequestId"
  | "deliveryId"
  | "cookingBatchId"
  | "retainedFoodSampleId"
  | "schoolId"
  | "subjectDate"
  | "nextProofs"
  | "correctionRecord"
  | "Delivery"
> & {
  kind: ProofKind;
  /** Business record id; for meal distributions `<schoolId>:<YYYY-MM-DD>`. */
  recordId: string;
  eventType: ProofEventType;
  previousVersionId: string | null;
  /** Meal distributions only: the school-day the proof covers. */
  subject?: { schoolId: string; date: string };
  /** A later version of the same record exists (specs/blockchain-correction-workflow). */
  superseded?: boolean;
  /** A later version created via an approved record correction exists. */
  supersededByCorrection?: boolean;
  /** Delivery records only: an approved correction rewrote the shared lot columns. */
  deliveryCorrected?: boolean;
  /** Status of the correction request this version was created by; null when none. */
  correctionStatus?: string | null;
};

async function findMealName(db: Db, schoolId: string, code: string) {
  const names = await findSchoolMealNames(
    db,
    new Map([[schoolId, new Set([code])]]),
  );
  return names.get(mealNameKey(schoolId, code)) ?? null;
}

const day = (value: Date) => value.toISOString().slice(0, 10);
const iso = (value: Date | null) => (value ? value.toISOString() : null);

/**
 * Investigation trace: each tier of the traversal reads at most this many rows
 * and reports the real total, so nothing is dropped silently
 * (specs/reverse-trace-graph).
 */
export const TRACE_TIER_CAP = 500;

/** One search candidate before the service turns it into a response DTO. */
export type TraceSearchRow = {
  nodeType: TraceNodeType;
  id: string;
  code: string;
  name: string;
  date: Date | null;
};
const mealCodeSelect = {
  schoolMeal: mealNameSelect,
} as const;

function toVersion(row: ProofRow): VersionRow {
  const {
    entityType,
    eventType,
    previousProofId,
    registrationRequestId,
    deliveryId,
    cookingBatchId,
    retainedFoodSampleId,
    schoolId,
    subjectDate,
    nextProofs,
    correctionRecord,
    Delivery,
    ...rest
  } = row;
  const subject =
    schoolId && subjectDate ? { schoolId, date: day(subjectDate) } : undefined;
  return {
    ...rest,
    kind: KINDS[entityType],
    eventType: apiEvent(entityType, eventType),
    previousVersionId: previousProofId,
    recordId:
      registrationRequestId ??
      deliveryId ??
      cookingBatchId ??
      retainedFoodSampleId ??
      (subject ? `${subject.schoolId}:${subject.date}` : ""),
    ...(subject ? { subject } : {}),
    superseded: nextProofs.length > 0,
    supersededByCorrection: nextProofs.some(
      (next) => next.correctionRecord?.status === "APPROVED",
    ),
    correctionStatus: correctionRecord?.status ?? null,
    deliveryCorrected: (Delivery?.recordCorrections.length ?? 0) > 0,
  };
}

/** Readable facts of each step of a meal, shown even when a step has no proof. */
export type ChainDeliveryStep = {
  id: string;
  deliveryNo: string;
  supplierName: string;
  status: string;
  vehiclePlate: string | null;
  expectedArrivalAt: string | null;
  receivedAt: string | null;
};
export type ChainCookingBatchStep = {
  id: string;
  batchCode: string;
  status: string;
  dishes: string[];
  plannedPortions: number | null;
  allocatedPortions: number | string;
  completedAt: string | null;
};
export type ChainSampleStep = {
  id: string;
  cookingBatchId: string;
  dishName: string;
  status: string;
  sampledAt: string | null;
  disposedAt: string | null;
};
export type ChainGradeMealSummary = {
  /** `<gradeId|none>:<mealCode>`, unique within one school and day. */
  key: string;
  schoolId: string;
  schoolName: string;
  gradeId: string | null;
  gradeName: string | null;
  mealType: string;
  mealName: string | null;
  classCount: number;
  portions: number;
  status: string;
  distributedAt: string | null;
};

/**
 * One status for the classes of a meal: FINALIZED or DISTRIBUTED when every
 * class is, PARTIAL when only some are, CANCELLED when all are, else ALLOCATED.
 */
export function mealStatus(statuses: string[]): string {
  const open = statuses.filter((status) => status !== "CANCELLED");
  if (!open.length) return "CANCELLED";
  if (open.every((status) => status === "FINALIZED")) return "FINALIZED";
  const served = open.filter(
    (status) => status === "DISTRIBUTED" || status === "FINALIZED",
  ).length;
  if (served === open.length) return "DISTRIBUTED";
  return served ? "PARTIAL" : "ALLOCATED";
}

const earliest = (times: Date[]) =>
  times.length
    ? times.reduce((a, b) => (a.getTime() <= b.getTime() ? a : b))
    : null;

/**
 * Steps of the meals matched by `where`, which must stay within one school and
 * day: deliveries, batches and samples behind them, merged across classes.
 */
async function mealSubjects(db: Db, where: Prisma.MealAllocationWhereInput) {
  const allocations = await db.mealAllocation.findMany({
    where,
    select: {
      id: true,
      status: true,
      distributedAt: true,
      DailyMealPortion: {
        select: {
          mealDate: true,
          ...mealCodeSelect,
          totalPortions: true,
          Class: {
            select: {
              schoolId: true,
              name: true,
              gradeId: true,
              grade: { select: { name: true } },
            },
          },
        },
      },
      mealAllocationBatches: {
        select: {
          allocatedPortions: true,
          allocationVersion: true,
          dishId: true,
          CookingBatchDish: { select: { Dish: { select: { name: true } } } },
          CookingBatch: {
            select: {
              id: true,
              batchCode: true,
              status: true,
              plannedPortions: true,
              completedAt: true,
              RetainedFoodSample: {
                select: {
                  id: true,
                  status: true,
                  sampledAt: true,
                  disposedAt: true,
                  CookingBatchDish: {
                    select: { Dish: { select: { name: true } } },
                  },
                },
              },
              cookingBatchLots: {
                select: {
                  ingredientLotId: true,
                  IngredientLot: {
                    select: {
                      DeliveryItem: {
                        select: {
                          Delivery: {
                            select: {
                              id: true,
                              deliveryNo: true,
                              status: true,
                              vehiclePlate: true,
                              expectedArrivalAt: true,
                              receivedAt: true,
                              Supplier: { select: { name: true } },
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  });
  if (!allocations.length) return null;
  const first = allocations[0].DailyMealPortion;
  const lotDeliveries = new Map<string, string>();
  // Which lots each batch actually used, as the business data has it now. The
  // relation-set comparison needs this beside the snapshot; `lotDeliveries` alone
  // flattens it and loses which batch a lot belonged to.
  const batchLots = new Map<string, Set<string>>();
  const deliveries = new Map<string, ChainDeliveryStep>();
  const batches = new Map<string, ChainCookingBatchStep>();
  const portionsByDish = new Map<string, Map<string, RuntimePrisma.Decimal>>();
  const samples = new Map<string, ChainSampleStep>();
  for (const allocation of allocations)
    for (const row of allocation.mealAllocationBatches) {
      const batch = row.CookingBatch;
      const step = batches.get(batch.id) ?? {
        id: batch.id,
        batchCode: batch.batchCode,
        status: batch.status,
        dishes: [],
        plannedPortions: portionsOrNull(batch.plannedPortions),
        allocatedPortions: 0,
        completedAt: iso(batch.completedAt),
      };
      const dishCounts =
        portionsByDish.get(batch.id) ??
        new Map<string, RuntimePrisma.Decimal>();
      dishCounts.set(
        row.dishId,
        (dishCounts.get(row.dishId) ?? new RuntimePrisma.Decimal(0)).add(
          row.allocatedPortions,
        ),
      );
      portionsByDish.set(batch.id, dishCounts);
      const allocated = RuntimePrisma.Decimal.max(...dishCounts.values());
      step.allocatedPortions =
        row.allocationVersion === 2 ||
        typeof step.allocatedPortions === "string"
          ? allocated.toFixed(2)
          : allocated.toNumber();
      const dish = row.CookingBatchDish.Dish.name;
      if (!step.dishes.includes(dish)) step.dishes.push(dish);
      batches.set(batch.id, step);
      for (const sample of batch.RetainedFoodSample)
        samples.set(sample.id, {
          id: sample.id,
          cookingBatchId: batch.id,
          dishName: sample.CookingBatchDish.Dish.name,
          status: sample.status,
          sampledAt: iso(sample.sampledAt),
          disposedAt: iso(sample.disposedAt),
        });
      for (const lot of batch.cookingBatchLots) {
        const delivery = lot.IngredientLot.DeliveryItem.Delivery;
        lotDeliveries.set(lot.ingredientLotId, delivery.id);
        const used = batchLots.get(batch.id) ?? new Set<string>();
        used.add(lot.ingredientLotId);
        batchLots.set(batch.id, used);
        deliveries.set(delivery.id, {
          id: delivery.id,
          deliveryNo: delivery.deliveryNo,
          supplierName: delivery.Supplier.name,
          status: delivery.status,
          vehiclePlate: delivery.vehiclePlate,
          expectedArrivalAt: iso(delivery.expectedArrivalAt),
          receivedAt: iso(delivery.receivedAt),
        });
      }
    }
  const schoolId = first.Class.schoolId;
  const mealType = mealCodeOf(first);
  const mealName = await findMealName(db, schoolId, mealType);
  const date = day(first.mealDate);
  const classes = allocations
    .map((allocation) => ({
      id: allocation.id,
      className: allocation.DailyMealPortion.Class.name,
      portions: allocation.DailyMealPortion.totalPortions,
      status: allocation.status,
      distributedAt: iso(allocation.distributedAt),
    }))
    .sort((a, b) =>
      a.className.localeCompare(b.className, "vi", { numeric: true }),
    );
  return {
    schoolId,
    date,
    cookingBatchIds: [...batches.keys()],
    sampleIds: [...samples.keys()],
    deliveryIds: [...deliveries.keys()],
    lotDeliveries,
    batchLots,
    meal: {
      gradeId: first.Class.gradeId,
      gradeName: first.Class.grade?.name ?? null,
      mealType,
      mealName,
      portions: classes.reduce((sum, item) => sum + item.portions, 0),
      status: mealStatus(classes.map((item) => item.status)),
      distributedAt: iso(
        earliest(
          allocations
            .map((allocation) => allocation.distributedAt)
            .filter((value): value is Date => value !== null),
        ),
      ),
      classes,
    },
    steps: {
      deliveries: [...deliveries.values()],
      cookingBatches: [...batches.values()],
      retainedSamples: [...samples.values()],
      distribution: { recordId: `${schoolId}:${date}`, date },
    },
  };
}

export type ChainSubjects = NonNullable<
  Awaited<ReturnType<typeof mealSubjects>>
>;

/** Business link of a new proof; exactly one per entity type (CHECK in SQL). */
export type ProofSubject =
  | { kind: "registrations"; registrationRequestId: string }
  | { kind: "deliveries" | "delivery-declarations"; deliveryId: string }
  | { kind: "cooking-batches"; cookingBatchId: string }
  | { kind: "retained-samples"; retainedFoodSampleId: string }
  | { kind: "meal-distributions"; schoolId: string; date: string };

export type NewVersion = {
  id: string;
  recordId: string;
  eventType: BlockchainProofEventType;
  version: number;
  dataHash: string;
  hashAlgorithm: string;
  payloadVersion: number;
  snapshot: Prisma.InputJsonObject;
  previousVersionId: string | null;
  changeReason: string | null;
  networkName: string;
  contractAddress: string | null;
  createdByUserId: string;
  /** Lần đổi chính sách của trường đã cho phép tạo bằng chứng này (BC-08). */
  policyId: string | null;
};

function subjectData(subject: ProofSubject) {
  switch (subject.kind) {
    case "registrations":
      return { registrationRequestId: subject.registrationRequestId };
    case "deliveries":
    case "delivery-declarations":
      return { deliveryId: subject.deliveryId };
    case "cooking-batches":
      return { cookingBatchId: subject.cookingBatchId };
    case "retained-samples":
      return { retainedFoodSampleId: subject.retainedFoodSampleId };
    case "meal-distributions":
      return {
        schoolId: subject.schoolId,
        subjectDate: new Date(`${subject.date}T00:00:00.000Z`),
      };
  }
}

const schoolMenu = (schoolId: string) => ({
  MenuDay: { WeeklyMenu: { schoolId } },
});

/** Ownership filter; null when the scope can never see this kind. */
function scopeWhere(
  kind: ProofKind,
  scope: ProofScope,
): Prisma.BlockchainProofWhereInput | null {
  if (!scope) return {};
  if ("supplierId" in scope)
    return kind === "delivery-declarations"
      ? { Delivery: { supplierId: scope.supplierId } }
      : null;
  const { schoolId } = scope;
  switch (kind) {
    case "registrations":
      return null;
    case "deliveries":
    case "delivery-declarations":
      return { Delivery: { schoolId } };
    case "cooking-batches":
      return { CookingBatch: schoolMenu(schoolId) };
    case "retained-samples":
      return { RetainedFoodSample: { CookingBatch: schoolMenu(schoolId) } };
    case "meal-distributions":
      return { schoolId };
  }
}

const orderBy = { version: "asc" } as const;

/** Kinds a hash lookup may reveal; registration proofs are never among them. */
const LOOKUP_KINDS: ProofKind[] = [
  "deliveries",
  "delivery-declarations",
  "cooking-batches",
  "retained-samples",
  "meal-distributions",
];

/** Proofs the scope may see, across every lookup kind. */
function visibleWhere(scope: ProofScope): Prisma.BlockchainProofWhereInput {
  return {
    OR: LOOKUP_KINDS.flatMap((kind) => {
      const where = scopeWhere(kind, scope);
      return where ? [{ entityType: ENTITY_TYPES[kind], ...where }] : [];
    }),
  };
}

/** Records whose newest proof backs a `seal` view; ids must already be scope-checked. */
export type SealQuery = {
  deliveryIds?: string[];
  cookingBatchIds?: string[];
  sampleIds?: string[];
  /** School-days whose distribution proofs may cover the given allocations. */
  distributions?: { schoolId: string; date: string }[];
};

const sealSelect = {
  entityType: true,
  deliveryId: true,
  cookingBatchId: true,
  retainedFoodSampleId: true,
  transactionStatus: true,
  transactionHash: true,
  networkName: true,
  createdAt: true,
} as const;

export type SealProofRow = Prisma.BlockchainProofGetPayload<{
  select: typeof sealSelect;
}>;

export type SealDistributionRow = SealProofRow & { snapshot: unknown };

/**
 * Nested select for a record's own proofs (`blockchainProofs` relation), newest first, so detail
 * queries carry their seal without an extra round trip.
 */
export const recordSealProofsSelect = {
  select: {
    entityType: true,
    transactionStatus: true,
    transactionHash: true,
    networkName: true,
    createdAt: true,
  },
  orderBy: { version: "desc" },
} as const satisfies Prisma.BlockchainProofFindManyArgs;

export type RecordSealProofRow = Prisma.BlockchainProofGetPayload<{
  select: (typeof recordSealProofsSelect)["select"];
}>;

export function createBlockchainProofRepository() {
  async function distributionSubject(
    db: Db,
    mealAllocationId: string,
  ): Promise<{ schoolId: string; date: string } | null> {
    const row = await db.mealAllocation.findUnique({
      where: { id: mealAllocationId },
      select: {
        DailyMealPortion: {
          select: { mealDate: true, Class: { select: { schoolId: true } } },
        },
      },
    });
    return row
      ? {
          schoolId: row.DailyMealPortion.Class.schoolId,
          date: day(row.DailyMealPortion.mealDate),
        }
      : null;
  }

  async function hashesBy(
    db: Db,
    where: Prisma.BlockchainProofWhereInput,
    key: (row: {
      deliveryId: string | null;
      cookingBatchId: string | null;
    }) => string | null,
  ) {
    const rows = await db.blockchainProof.findMany({
      where,
      select: {
        id: true,
        deliveryId: true,
        cookingBatchId: true,
        dataHash: true,
      },
      orderBy: { version: "desc" },
    });
    const hashes = new Map<string, { hash: string; proofId: string }>();
    for (const row of rows) {
      const id = key(row);
      if (id && !hashes.has(id))
        hashes.set(id, { hash: row.dataHash, proofId: row.id });
    }
    return hashes;
  }

  return {
    readDelivery(db: Db, id: string) {
      return db.delivery.findUnique({
        where: { id },
        select: {
          id: true,
          deliveryNo: true,
          schoolId: true,
          supplierId: true,
          supplyRequestId: true,
          creationMode: true,
          status: true,
          expectedArrivalAt: true,
          arrivedAt: true,
          receivedAt: true,
          receivedByUserId: true,
          vehiclePlate: true,
          deliveryApprovals: {
            select: {
              userId: true,
              decision: true,
              reason: true,
              photoHash: true,
              decidedAt: true,
              Role: { select: { code: true } },
            },
          },
          deliveryItems: {
            select: {
              id: true,
              ingredientId: true,
              supplyRequestItemId: true,
              sourceFacilityId: true,
              actualQuantity: true,
              unit: true,
              SupplyRequestItem: {
                select: { requestedQuantity: true, unit: true },
              },
              ingredientLots: {
                select: {
                  id: true,
                  lotCode: true,
                  manufactureDate: true,
                  expiryDate: true,
                  receivedQuantity: true,
                  unit: true,
                  sourceFacilityId: true,
                },
              },
            },
          },
        },
      });
    },
    readCookingBatch(db: Db, id: string) {
      return db.cookingBatch.findUnique({
        where: { id },
        select: {
          id: true,
          batchCode: true,
          batchGroupId: true,
          menuDayId: true,
          ...mealCodeSelect,
          cookingModeApplied: true,
          plannedPortions: true,
          completedAt: true,
          completedByUserId: true,
          dishes: {
            select: {
              dishId: true,
              Dish: { select: { name: true } },
              plannedPortions: true,
              menuDishes: {
                select: { menuDayId: true, plannedPortions: true },
              },
            },
          },
          cookingBatchLots: {
            select: {
              ingredientLotId: true,
              dishId: true,
              quantityUsed: true,
              sampleQuantity: true,
              unit: true,
              IngredientLot: {
                select: { DeliveryItem: { select: { deliveryId: true } } },
              },
            },
          },
        },
      });
    },
    readSample(db: Db, id: string) {
      return db.retainedFoodSample.findUnique({
        where: { id },
        select: {
          id: true,
          cookingBatchId: true,
          dishId: true,
          sampledAt: true,
          recordedByUserId: true,
          quantity: true,
          unit: true,
          storageUnitId: true,
          storageLocation: true,
          photoHash: true,
          disposedAt: true,
          disposalNote: true,
        },
      });
    },
    readRegistration(db: Db, id: string) {
      return db.registrationRequest.findUnique({
        where: { id },
        select: {
          id: true,
          requestType: true,
          status: true,
          applicantUserId: true,
          profileData: true,
          supportingDocuments: true,
          submittedAt: true,
          reviewedAt: true,
          reviewedByUserId: true,
          applicantUser: { select: { schoolId: true, supplierId: true } },
        },
      });
    },
    /** Allocations of one school-day that were confirmed as distributed. */
    readDistribution(db: Db, schoolId: string, date: string) {
      return db.mealAllocation.findMany({
        where: {
          status: "DISTRIBUTED",
          DailyMealPortion: {
            mealDate: new Date(`${date}T00:00:00.000Z`),
            Class: { schoolId },
          },
        },
        select: {
          id: true,
          dailyMealPortionId: true,
          distributedAt: true,
          distributedByUserId: true,
          DailyMealPortion: {
            select: { classId: true, ...mealCodeSelect, totalPortions: true },
          },
          mealAllocationBatches: {
            select: {
              cookingBatchId: true,
              dishId: true,
              allocatedPortions: true,
              allocationVersion: true,
              theoreticalPortions: true,
              materials: true,
            },
          },
        },
        orderBy: { id: "asc" },
      });
    },
    /** Planned portions per cooking batch, for the distribution cross-check. */
    async plannedPortions(db: Db, cookingBatchIds: string[]) {
      const rows = await db.cookingBatch.findMany({
        where: { id: { in: [...new Set(cookingBatchIds)] } },
        select: { id: true, plannedPortions: true },
      });
      return new Map(
        rows.map((row) => [row.id, portionsOrNull(row.plannedPortions)]),
      );
    },
    distributionSubject,
    latestRegistrationVersion(db: Db, registrationRequestId: string) {
      return db.blockchainProof.findFirst({
        where: { registrationRequestId },
        select: {
          id: true,
          version: true,
          dataHash: true,
          eventType: true,
          snapshot: true,
        },
        orderBy: { version: "desc" },
      });
    },
    /**
     * Proofs behind the `seal` of detail views, newest version first. Distribution proofs carry
     * their snapshot so the service can tell which allocations each one covers.
     */
    async sealProofs(
      db: Db,
      query: SealQuery,
    ): Promise<{
      records: SealProofRow[];
      distributions: SealDistributionRow[];
    }> {
      const unique = (ids?: string[]) => [...new Set(ids ?? [])];
      const deliveryIds = unique(query.deliveryIds);
      const cookingBatchIds = unique(query.cookingBatchIds);
      const sampleIds = unique(query.sampleIds);
      const or: Prisma.BlockchainProofWhereInput[] = [];
      if (deliveryIds.length)
        or.push({
          entityType: { in: ["DELIVERY_DECLARATION", "DELIVERY_INSPECTION"] },
          deliveryId: { in: deliveryIds },
        });
      if (cookingBatchIds.length)
        or.push({
          entityType: "COOKING_BATCH",
          cookingBatchId: { in: cookingBatchIds },
        });
      if (sampleIds.length)
        or.push({
          entityType: "RETAINED_SAMPLE",
          retainedFoodSampleId: { in: sampleIds },
        });
      const days = [
        ...new Map(
          (query.distributions ?? []).map((d) => [
            `${d.schoolId}:${d.date}`,
            d,
          ]),
        ).values(),
      ];
      const [records, distributions] = await Promise.all([
        or.length
          ? db.blockchainProof.findMany({
              where: { OR: or },
              select: sealSelect,
              orderBy: { version: "desc" },
            })
          : Promise.resolve([]),
        days.length
          ? db.blockchainProof.findMany({
              where: {
                entityType: "MEAL_DISTRIBUTION",
                OR: days.map((d) => ({
                  schoolId: d.schoolId,
                  subjectDate: new Date(`${d.date}T00:00:00.000Z`),
                })),
              },
              select: { ...sealSelect, snapshot: true },
              orderBy: { version: "desc" },
            })
          : Promise.resolve([]),
      ]);
      return { records, distributions };
    },
    /** Latest inspection hash of each delivery. */
    latestDeliveryHashes(db: Db, deliveryIds: string[]) {
      return hashesBy(
        db,
        {
          entityType: "DELIVERY_INSPECTION",
          deliveryId: { in: [...new Set(deliveryIds)] },
        },
        (row) => row.deliveryId,
      );
    },
    /** Latest completion hash of each cooking batch. */
    cookingBatchHashes(db: Db, cookingBatchIds: string[]) {
      return hashesBy(
        db,
        {
          entityType: "COOKING_BATCH",
          cookingBatchId: { in: [...new Set(cookingBatchIds)] },
        },
        (row) => row.cookingBatchId,
      );
    },
    async latestCookingBatchHash(db: Db, cookingBatchId: string) {
      const row = await db.blockchainProof.findFirst({
        where: { entityType: "COOKING_BATCH", cookingBatchId },
        select: { id: true, dataHash: true },
        orderBy: { version: "desc" },
      });
      return row ? { hash: row.dataHash, proofId: row.id } : null;
    },
    async declarationHash(db: Db, deliveryId: string) {
      const row = await db.blockchainProof.findFirst({
        where: { entityType: "DELIVERY_DECLARATION", deliveryId },
        select: { id: true, dataHash: true },
        orderBy: { version: "desc" },
      });
      return row ? { hash: row.dataHash, proofId: row.id } : null;
    },
    /** Any version of the record whose hash matches; for proofs anchored before proof ids. */
    async findByDataHash(
      db: Db,
      kind: ProofKind,
      dataHash: string,
    ): Promise<VersionRow | null> {
      const row = await db.blockchainProof.findFirst({
        where: { entityType: ENTITY_TYPES[kind], dataHash },
        select: proofSelect,
      });
      return row ? toVersion(row) : null;
    },
    hasDeliveryVersion(db: Db, deliveryId: string) {
      return db.blockchainProof
        .count({ where: { entityType: "DELIVERY_INSPECTION", deliveryId } })
        .then((count) => count > 0);
    },
    /** Bản khai báo mới nhất của chuyến (specs/weekly-delivery-day-edit: khai báo lại nối tiếp bản này). */
    latestDeclarationVersion(db: Db, deliveryId: string) {
      return db.blockchainProof.findFirst({
        where: { entityType: "DELIVERY_DECLARATION", deliveryId },
        select: { id: true, version: true },
        orderBy: { version: "desc" },
      });
    },
    hasDeclarationVersion(db: Db, deliveryId: string) {
      return db.blockchainProof
        .count({ where: { entityType: "DELIVERY_DECLARATION", deliveryId } })
        .then((count) => count > 0);
    },
    hasCookingBatchVersion(db: Db, cookingBatchId: string) {
      return db.blockchainProof
        .count({ where: { entityType: "COOKING_BATCH", cookingBatchId } })
        .then((count) => count > 0);
    },
    /** Newest proof of a school-day; each confirmed meal adds one version. */
    latestDistributionVersion(db: Db, schoolId: string, date: string) {
      return db.blockchainProof.findFirst({
        where: {
          entityType: "MEAL_DISTRIBUTION",
          schoolId,
          subjectDate: new Date(`${date}T00:00:00.000Z`),
        },
        select: {
          id: true,
          version: true,
          dataHash: true,
          snapshot: true,
          policyId: true,
        },
        orderBy: { version: "desc" },
      });
    },
    /** Newest proof of a correctable record, which a correction builds on. */
    latestCorrectableVersion(
      db: Db,
      kind:
        | "deliveries"
        | "delivery-declarations"
        | "retained-samples"
        | "meal-distributions"
        | "cooking-batches",
      recordId: string,
    ) {
      if (kind === "meal-distributions") {
        const [schoolId, date] = recordId.split(":");
        if (!schoolId || !date) return Promise.resolve(null);
        return db.blockchainProof.findFirst({
          where: {
            entityType: "MEAL_DISTRIBUTION",
            schoolId,
            subjectDate: new Date(`${date}T00:00:00.000Z`),
          },
          select: {
            id: true,
            version: true,
            transactionStatus: true,
            dataHash: true,
            policyId: true,
          },
          orderBy: { version: "desc" },
        });
      }
      return db.blockchainProof.findFirst({
        where:
          kind === "deliveries"
            ? { entityType: "DELIVERY_INSPECTION", deliveryId: recordId }
            : kind === "delivery-declarations"
              ? { entityType: "DELIVERY_DECLARATION", deliveryId: recordId }
              : kind === "retained-samples"
                ? {
                    entityType: "RETAINED_SAMPLE",
                    retainedFoodSampleId: recordId,
                    eventType: "STORED",
                  }
                : { entityType: "COOKING_BATCH", cookingBatchId: recordId },
        select: {
          id: true,
          version: true,
          transactionStatus: true,
          dataHash: true,
          policyId: true,
        },
        orderBy: { version: "desc" },
      });
    },
    findSampleVersion(
      db: Db,
      retainedFoodSampleId: string,
      eventType: "STORED" | "DISPOSED",
    ) {
      return db.blockchainProof.findFirst({
        where: {
          entityType: "RETAINED_SAMPLE",
          retainedFoodSampleId,
          eventType,
        },
        select: { id: true, version: true, dataHash: true },
        orderBy: { version: "desc" },
      });
    },
    async createVersion(db: Db, subject: ProofSubject, data: NewVersion) {
      const { previousVersionId, ...rest } = data;
      return (
        await db.blockchainProof.create({
          data: {
            ...rest,
            ...subjectData(subject),
            entityType: ENTITY_TYPES[subject.kind],
            previousProofId: previousVersionId,
          },
          select: { id: true },
        })
      ).id;
    },
    /** Confirmed proofs of one network, oldest first, for the seal backfill (FR-010). */
    async listConfirmedForSeal(
      db: Db,
      networkName: string,
    ): Promise<{ id: string; snapshot: Prisma.JsonValue; dataHash: string }[]> {
      return db.blockchainProof.findMany({
        where: { transactionStatus: "CONFIRMED", networkName },
        orderBy: { createdAt: "asc" },
        select: { id: true, snapshot: true, dataHash: true },
      });
    },
    async findVersion(
      db: Db,
      kind: ProofKind,
      id: string,
      scope: ProofScope,
    ): Promise<VersionRow | null> {
      const where = scopeWhere(kind, scope);
      if (!where) return null;
      const row = await db.blockchainProof.findFirst({
        where: { id, entityType: ENTITY_TYPES[kind], ...where },
        select: proofSelect,
      });
      return row ? toVersion(row) : null;
    },
    /** For meal distributions `recordId` is any allocation of that school-day. */
    async listVersions(
      db: Db,
      kind: ProofKind,
      recordId: string,
      scope: ProofScope,
    ): Promise<VersionRow[]> {
      const where = scopeWhere(kind, scope);
      if (!where) return [];
      let link: Prisma.BlockchainProofWhereInput;
      switch (kind) {
        case "registrations":
          link = { registrationRequestId: recordId };
          break;
        case "deliveries":
        case "delivery-declarations":
          link = { deliveryId: recordId };
          break;
        case "cooking-batches":
          link = { cookingBatchId: recordId };
          break;
        case "retained-samples":
          link = { retainedFoodSampleId: recordId };
          break;
        case "meal-distributions": {
          const subject = await distributionSubject(db, recordId);
          if (!subject) return [];
          link = {
            schoolId: subject.schoolId,
            subjectDate: new Date(`${subject.date}T00:00:00.000Z`),
          };
          break;
        }
      }
      const rows = await db.blockchainProof.findMany({
        where: { AND: [{ entityType: ENTITY_TYPES[kind] }, link, where] },
        select: proofSelect,
        orderBy,
      });
      return rows.map(toVersion);
    },
    /**
     * Business records behind one served meal: its distribution day, the cooking
     * batches it came from, their samples, and the deliveries of their lots.
     */
    /** Steps of one class meal (kept for the per-allocation chain API). */
    async chainSubjects(
      db: Db,
      mealAllocationId: string,
      schoolId: string | null,
    ) {
      return mealSubjects(db, {
        id: mealAllocationId,
        ...(schoolId ? { DailyMealPortion: { Class: { schoolId } } } : {}),
      });
    },
    /** Steps of one grade's meal on a day: every class of the grade together. */
    async gradeChainSubjects(
      db: Db,
      query: {
        schoolId: string | null;
        gradeId: string | null;
        date: string;
        mealType: string;
      },
    ) {
      return mealSubjects(db, {
        DailyMealPortion: {
          mealDate: new Date(`${query.date}T00:00:00.000Z`),
          ...mealCodeWhere(query.mealType),
          Class: {
            gradeId: query.gradeId,
            ...(query.schoolId ? { schoolId: query.schoolId } : {}),
          },
        },
      });
    },
    findMealName,
    /** An active school by its public code, as the public school pages find it. */
    async findPublicSchool(db: Db, code: string) {
      return db.school.findFirst({
        where: {
          code: { equals: code.trim(), mode: "insensitive" },
          status: "ACTIVE",
        },
        select: { id: true, name: true },
      });
    },
    /** Grade meals of one day that can be traced, by school, grade and meal. */
    async listGradeMeals(
      db: Db,
      query: { date: string; schoolId: string | null },
    ): Promise<ChainGradeMealSummary[]> {
      const rows = await db.mealAllocation.findMany({
        where: {
          DailyMealPortion: {
            mealDate: new Date(`${query.date}T00:00:00.000Z`),
            ...(query.schoolId
              ? { Class: { schoolId: query.schoolId } }
              : undefined),
          },
        },
        select: {
          status: true,
          distributedAt: true,
          DailyMealPortion: {
            select: {
              ...mealCodeSelect,
              totalPortions: true,
              Class: {
                select: {
                  schoolId: true,
                  gradeId: true,
                  grade: { select: { name: true } },
                  School: { select: { name: true } },
                },
              },
            },
          },
        },
      });
      const groups = new Map<
        string,
        Omit<ChainGradeMealSummary, "mealName" | "status" | "distributedAt"> & {
          statuses: string[];
          times: Date[];
        }
      >();
      const codesBySchool = new Map<string, Set<string>>();
      for (const row of rows) {
        const portion = row.DailyMealPortion;
        const klass = portion.Class;
        const mealCode = mealCodeOf(portion);
        const codes = codesBySchool.get(klass.schoolId) ?? new Set<string>();
        codes.add(mealCode);
        codesBySchool.set(klass.schoolId, codes);
        const key = `${klass.gradeId ?? "none"}:${mealCode}`;
        const id = `${klass.schoolId}|${key}`;
        const group = groups.get(id) ?? {
          key,
          schoolId: klass.schoolId,
          schoolName: klass.School.name,
          gradeId: klass.gradeId,
          gradeName: klass.grade?.name ?? null,
          mealType: mealCode,
          classCount: 0,
          portions: 0,
          statuses: [],
          times: [],
        };
        group.classCount += 1;
        group.portions += portion.totalPortions;
        group.statuses.push(row.status);
        if (row.distributedAt) group.times.push(row.distributedAt);
        groups.set(id, group);
      }
      const names = await findSchoolMealNames(db, codesBySchool);
      return [...groups.values()]
        .map(({ statuses, times, ...group }) => ({
          ...group,
          mealName:
            names.get(mealNameKey(group.schoolId, group.mealType)) ?? null,
          status: mealStatus(statuses),
          distributedAt: iso(earliest(times)),
        }))
        .sort(
          (a, b) =>
            a.schoolName.localeCompare(b.schoolName, "vi") ||
            Number(a.gradeId === null) - Number(b.gradeId === null) ||
            (a.gradeName ?? "").localeCompare(b.gradeName ?? "", "vi", {
              numeric: true,
            }) ||
            a.mealType.localeCompare(b.mealType),
        );
    },
    async listChain(
      db: Db,
      subjects: {
        schoolId: string;
        date: string;
        cookingBatchIds: string[];
        sampleIds: string[];
        deliveryIds: string[];
      },
    ): Promise<VersionRow[]> {
      const rows = await db.blockchainProof.findMany({
        where: {
          OR: [
            {
              entityType: "MEAL_DISTRIBUTION",
              schoolId: subjects.schoolId,
              subjectDate: new Date(`${subjects.date}T00:00:00.000Z`),
            },
            { cookingBatchId: { in: subjects.cookingBatchIds } },
            { retainedFoodSampleId: { in: subjects.sampleIds } },
            { deliveryId: { in: subjects.deliveryIds } },
          ],
        },
        select: proofSelect,
        orderBy: [{ createdAt: "asc" }, { version: "asc" }],
      });
      return rows.map(toVersion);
    },
    /** Transaction hash first, then the on-chain record id; null when out of scope or unknown. */
    async findByHash(
      db: Db,
      hash: string,
      scope: ProofScope,
    ): Promise<{
      row: VersionRow;
      matchedBy: "TRANSACTION_HASH" | "RECORD_ID";
      cookingSchoolId: string | null;
    } | null> {
      const visible = visibleWhere(scope);
      const select = {
        ...proofSelect,
        CookingBatch: { select: { schoolId: true } },
      } as const;
      const byTransaction = await db.blockchainProof.findFirst({
        where: { AND: [{ transactionHash: hash }, visible] },
        select,
      });
      const match =
        byTransaction ??
        (await db.blockchainProof.findFirst({
          where: { AND: [{ recordId: hash }, visible] },
          select,
        }));
      if (!match) return null;
      const { CookingBatch, ...row } = match;
      return {
        row: toVersion(row),
        matchedBy: byTransaction ? "TRANSACTION_HASH" : "RECORD_ID",
        cookingSchoolId: CookingBatch?.schoolId ?? null,
      };
    },
    /** Display names for the ids a snapshot mentions; a missing row just has no name. */
    async lookupNames(db: Db, ids: NameIds): Promise<Names> {
      const names = emptyNames();
      const list = (key: NameKey) => [...ids[key]];
      const [
        suppliers,
        schools,
        ingredients,
        dishes,
        classes,
        users,
        lots,
        batches,
        meals,
      ] = await Promise.all([
        ids.suppliers.size
          ? db.supplier.findMany({
              where: { id: { in: list("suppliers") } },
              select: { id: true, name: true },
            })
          : [],
        ids.schools.size
          ? db.school.findMany({
              where: { id: { in: list("schools") } },
              select: { id: true, name: true },
            })
          : [],
        ids.ingredients.size
          ? db.ingredient.findMany({
              where: { id: { in: list("ingredients") } },
              select: { id: true, name: true },
            })
          : [],
        ids.dishes.size
          ? db.dish.findMany({
              where: { id: { in: list("dishes") } },
              select: { id: true, name: true },
            })
          : [],
        ids.classes.size
          ? db.class.findMany({
              where: { id: { in: list("classes") } },
              select: { id: true, name: true },
            })
          : [],
        ids.users.size
          ? db.user.findMany({
              where: { id: { in: list("users") } },
              select: { id: true, fullName: true },
            })
          : [],
        ids.lots.size
          ? db.ingredientLot.findMany({
              where: { id: { in: list("lots") } },
              select: {
                id: true,
                lotCode: true,
                DeliveryItem: {
                  select: { Ingredient: { select: { name: true } } },
                },
              },
            })
          : [],
        ids.batches.size
          ? db.cookingBatch.findMany({
              where: { id: { in: list("batches") } },
              select: { id: true, batchCode: true },
            })
          : [],
        findSchoolMealNames(db, ids.meals),
      ]);
      for (const row of suppliers) names.suppliers.set(row.id, row.name);
      for (const row of schools) names.schools.set(row.id, row.name);
      for (const row of ingredients) names.ingredients.set(row.id, row.name);
      for (const row of dishes) names.dishes.set(row.id, row.name);
      for (const row of classes) names.classes.set(row.id, row.name);
      for (const row of users) names.users.set(row.id, row.fullName);
      for (const row of lots)
        names.lots.set(
          row.id,
          `${row.DeliveryItem.Ingredient.name} (lô ${row.lotCode})`,
        );
      for (const row of batches) names.batches.set(row.id, row.batchCode);
      names.meals = meals;
      return names;
    },
    /**
     * Where the given lots were used: dishes of cooking batches, and the shared seasoning of
     * a meal. The ids come from a proof the caller may already see, so no scope filter is added.
     */
    async lotUsage(db: Db, lotIds: string[]): Promise<LotUsage[]> {
      if (!lotIds.length) return [];
      const [batchLots, seasoningLots] = await Promise.all([
        db.cookingBatchLot.findMany({
          where: { ingredientLotId: { in: lotIds } },
          select: {
            ingredientLotId: true,
            CookingBatchDish: { select: { Dish: { select: { name: true } } } },
            CookingBatch: {
              select: {
                batchCode: true,
                schoolId: true,
                ...mealCodeSelect,
                MenuDay: { select: { menuDate: true } },
              },
            },
          },
          take: 500,
        }),
        db.menuMealSeasoningLot.findMany({
          where: { ingredientLotId: { in: lotIds } },
          select: {
            ingredientLotId: true,
            ...mealCodeSelect,
            seasoning: {
              select: {
                menuDay: {
                  select: {
                    menuDate: true,
                    WeeklyMenu: { select: { schoolId: true } },
                  },
                },
              },
            },
          },
          take: 500,
        }),
      ]);
      return [
        ...batchLots.map((row) => ({
          ingredientLotId: row.ingredientLotId,
          schoolId: row.CookingBatch.schoolId,
          dish: row.CookingBatchDish.Dish.name,
          batchCode: row.CookingBatch.batchCode,
          mealType: mealCodeOf(row.CookingBatch),
          date: day(row.CookingBatch.MenuDay.menuDate),
        })),
        ...seasoningLots.map((row) => ({
          ingredientLotId: row.ingredientLotId,
          schoolId: row.seasoning.menuDay.WeeklyMenu.schoolId,
          dish: null,
          batchCode: null,
          mealType: mealCodeOf(row),
          date: day(row.seasoning.menuDay.menuDate),
        })),
      ].sort((a, b) => a.date.localeCompare(b.date));
    },
    /** Neighbours of a proof inside the scope: pointed-at hashes, the same record, batch samples. */
    async relatedProofs(
      db: Db,
      refs: RelatedRefs,
      selfId: string,
      scope: ProofScope,
    ): Promise<VersionRow[]> {
      const links: Prisma.BlockchainProofWhereInput[] = [];
      if (refs.hashes.length) links.push({ dataHash: { in: refs.hashes } });
      if (refs.deliveryId) links.push({ deliveryId: refs.deliveryId });
      if (refs.cookingBatchId)
        links.push({ cookingBatchId: refs.cookingBatchId });
      if (refs.sampleId) links.push({ retainedFoodSampleId: refs.sampleId });
      if (refs.schoolDay)
        links.push({
          entityType: "MEAL_DISTRIBUTION",
          schoolId: refs.schoolDay.schoolId,
          subjectDate: new Date(`${refs.schoolDay.date}T00:00:00.000Z`),
        });
      if (refs.samplesOfBatchId)
        links.push({
          entityType: "RETAINED_SAMPLE",
          RetainedFoodSample: { cookingBatchId: refs.samplesOfBatchId },
        });
      if (!links.length) return [];
      const rows = await db.blockchainProof.findMany({
        where: {
          AND: [{ id: { not: selfId } }, visibleWhere(scope), { OR: links }],
        },
        select: proofSelect,
        orderBy: [{ createdAt: "asc" }, { version: "asc" }],
        take: 60,
      });
      return rows.map(toVersion);
    },
    /* --- Investigation trace (specs/reverse-trace-graph): fixed queries per tier. --- */

    /** Candidates for one business code, newest first; the board picks one. */
    async searchTraceEntries(
      db: Db,
      schoolId: string | null,
      type: "delivery" | "lot" | "cooking-batch",
      q: string,
    ): Promise<TraceSearchRow[]> {
      const take = 21;
      if (type === "delivery") {
        const rows = await db.delivery.findMany({
          where: {
            deliveryNo: { contains: q, mode: "insensitive" },
            ...(schoolId ? { schoolId } : {}),
          },
          select: {
            id: true,
            deliveryNo: true,
            status: true,
            receivedAt: true,
            createdAt: true,
            Supplier: { select: { name: true } },
          },
          orderBy: { createdAt: "desc" },
          take,
        });
        return rows.map((row) => ({
          nodeType: "delivery" as const,
          id: row.id,
          code: row.deliveryNo,
          name: row.Supplier.name,
          date: row.receivedAt ?? row.createdAt,
        }));
      }
      if (type === "cooking-batch") {
        const rows = await db.cookingBatch.findMany({
          where: {
            batchCode: { contains: q, mode: "insensitive" },
            ...(schoolId ? { schoolId } : {}),
          },
          select: {
            id: true,
            batchCode: true,
            serviceDate: true,
            dishes: { select: { Dish: { select: { name: true } } } },
          },
          orderBy: { serviceDate: "desc" },
          take,
        });
        return rows.map((row) => ({
          nodeType: "cooking-batch" as const,
          id: row.id,
          code: row.batchCode,
          name: row.dishes.map((dish) => dish.Dish.name).join(", "),
          date: row.serviceDate,
        }));
      }
      const rows = await db.ingredientLot.findMany({
        where: {
          lotCode: { contains: q, mode: "insensitive" },
          ...(schoolId ? { DeliveryItem: { Delivery: { schoolId } } } : {}),
        },
        select: {
          id: true,
          lotCode: true,
          createdAt: true,
          DeliveryItem: {
            select: {
              Ingredient: { select: { name: true } },
              Delivery: {
                select: {
                  deliveryNo: true,
                  receivedAt: true,
                  Supplier: { select: { name: true } },
                },
              },
            },
          },
        },
        orderBy: { createdAt: "desc" },
        take,
      });
      return rows.map((row) => ({
        nodeType: "lot" as const,
        id: row.id,
        code: row.lotCode,
        name: `${row.DeliveryItem.Ingredient.name} · ${row.DeliveryItem.Delivery.Supplier.name}`,
        date: row.DeliveryItem.Delivery.receivedAt ?? row.createdAt,
      }));
    },
    async traceDeliveries(
      db: Db,
      ids: string[],
      schoolId: string | null,
    ): Promise<TraceDeliveryRow[]> {
      if (!ids.length) return [];
      const rows = await db.delivery.findMany({
        where: { id: { in: ids }, ...(schoolId ? { schoolId } : {}) },
        select: {
          id: true,
          deliveryNo: true,
          status: true,
          receivedAt: true,
          supplierId: true,
          Supplier: { select: { name: true } },
        },
      });
      return rows.map((row) => ({
        id: row.id,
        deliveryNo: row.deliveryNo,
        status: row.status,
        receivedAt: row.receivedAt,
        supplierId: row.supplierId,
        supplierName: row.Supplier.name,
      }));
    },
    /** Lots of the given deliveries, or the given lots themselves; capped per tier. */
    async traceLots(
      db: Db,
      by: { deliveryIds: string[] } | { lotIds: string[] },
      schoolId: string | null,
    ): Promise<{ rows: TraceLotRow[]; total: number }> {
      const ids = "deliveryIds" in by ? by.deliveryIds : by.lotIds;
      if (!ids.length) return { rows: [], total: 0 };
      const where: Prisma.IngredientLotWhereInput =
        "deliveryIds" in by
          ? {
              DeliveryItem: {
                deliveryId: { in: by.deliveryIds },
                ...(schoolId ? { Delivery: { schoolId } } : {}),
              },
            }
          : {
              id: { in: by.lotIds },
              ...(schoolId ? { DeliveryItem: { Delivery: { schoolId } } } : {}),
            };
      const [rows, total] = await Promise.all([
        db.ingredientLot.findMany({
          where,
          select: {
            id: true,
            lotCode: true,
            DeliveryItem: {
              select: {
                deliveryId: true,
                Ingredient: { select: { name: true } },
              },
            },
          },
          orderBy: { createdAt: "asc" },
          take: TRACE_TIER_CAP,
        }),
        db.ingredientLot.count({ where }),
      ]);
      return {
        rows: rows.map((row) => ({
          id: row.id,
          lotCode: row.lotCode,
          ingredientName: row.DeliveryItem.Ingredient.name,
          deliveryId: row.DeliveryItem.deliveryId,
        })),
        total,
      };
    },
    /** (batch, dish, lot) usage links, from either side. */
    async traceBatchLinks(
      db: Db,
      by: { lotIds: string[] } | { batchIds: string[] },
    ): Promise<{ rows: TraceBatchLink[]; total: number }> {
      const ids = "lotIds" in by ? by.lotIds : by.batchIds;
      if (!ids.length) return { rows: [], total: 0 };
      const where: Prisma.CookingBatchLotWhereInput =
        "lotIds" in by
          ? { ingredientLotId: { in: by.lotIds } }
          : { cookingBatchId: { in: by.batchIds } };
      const [rows, total] = await Promise.all([
        db.cookingBatchLot.findMany({
          where,
          select: {
            cookingBatchId: true,
            dishId: true,
            ingredientLotId: true,
          },
          take: TRACE_TIER_CAP,
        }),
        db.cookingBatchLot.count({ where }),
      ]);
      return { rows, total };
    },
    async traceBatches(
      db: Db,
      ids: string[],
      schoolId: string | null,
    ): Promise<TraceBatchRow[]> {
      if (!ids.length) return [];
      const rows = await db.cookingBatch.findMany({
        where: { id: { in: ids }, ...(schoolId ? { schoolId } : {}) },
        select: {
          id: true,
          batchCode: true,
          status: true,
          completedAt: true,
          serviceDate: true,
          schoolMeal: mealNameSelect,
          dishes: {
            select: { dishId: true, Dish: { select: { name: true } } },
          },
        },
        orderBy: { serviceDate: "asc" },
      });
      return rows.map((row) => ({
        id: row.id,
        batchCode: row.batchCode,
        status: row.status,
        completedAt: row.completedAt,
        serviceDate: row.serviceDate,
        mealType: row.schoolMeal.code,
        mealName: row.schoolMeal.name,
        dishes: row.dishes.map((dish) => ({
          dishId: dish.dishId,
          name: dish.Dish.name,
        })),
      }));
    },
    async traceSamples(db: Db, batchIds: string[]): Promise<TraceSampleRow[]> {
      if (!batchIds.length) return [];
      const rows = await db.retainedFoodSample.findMany({
        where: { cookingBatchId: { in: batchIds } },
        select: {
          id: true,
          cookingBatchId: true,
          dishId: true,
          status: true,
          sampledAt: true,
          disposedAt: true,
          CookingBatchDish: { select: { Dish: { select: { name: true } } } },
        },
        orderBy: { sampledAt: "asc" },
        take: TRACE_TIER_CAP,
      });
      return rows.map((row) => ({
        id: row.id,
        cookingBatchId: row.cookingBatchId,
        dishId: row.dishId,
        dishName: row.CookingBatchDish.Dish.name,
        status: row.status,
        sampledAt: row.sampledAt,
        disposedAt: row.disposedAt,
      }));
    },
    /** One retained sample by id, school-checked through its batch. */
    async traceSampleRoot(
      db: Db,
      id: string,
      schoolId: string | null,
    ): Promise<{ id: string; cookingBatchId: string; dishId: string } | null> {
      return db.retainedFoodSample.findFirst({
        where: {
          id,
          ...(schoolId ? { CookingBatch: { schoolId } } : {}),
        },
        select: { id: true, cookingBatchId: true, dishId: true },
      });
    },
    /** Class allocations fed by the given batches or allocations; capped per tier. */
    async traceAllocations(
      db: Db,
      by: { batchIds: string[] } | { allocationIds: string[] },
      schoolId: string | null,
    ): Promise<{ rows: TraceAllocationRow[]; total: number }> {
      const ids = "batchIds" in by ? by.batchIds : by.allocationIds;
      if (!ids.length) return { rows: [], total: 0 };
      const where: Prisma.MealAllocationBatchWhereInput = {
        ...("batchIds" in by
          ? { cookingBatchId: { in: by.batchIds } }
          : { mealAllocationId: { in: by.allocationIds } }),
        ...(schoolId
          ? { MealAllocation: { DailyMealPortion: { Class: { schoolId } } } }
          : {}),
      };
      const [rows, total] = await Promise.all([
        db.mealAllocationBatch.findMany({
          where,
          select: {
            mealAllocationId: true,
            cookingBatchId: true,
            dishId: true,
            allocatedPortions: true,
            CookingBatchDish: { select: { Dish: { select: { name: true } } } },
            MealAllocation: {
              select: {
                status: true,
                distributedAt: true,
                DailyMealPortion: {
                  select: {
                    mealDate: true,
                    schoolMeal: mealNameSelect,
                    Class: {
                      select: { id: true, name: true, schoolId: true },
                    },
                  },
                },
              },
            },
          },
          take: TRACE_TIER_CAP,
        }),
        db.mealAllocationBatch.count({ where }),
      ]);
      return {
        rows: rows.map((row) => ({
          mealAllocationId: row.mealAllocationId,
          cookingBatchId: row.cookingBatchId,
          dishId: row.dishId,
          dishName: row.CookingBatchDish.Dish.name,
          allocatedPortions: Number(row.allocatedPortions),
          status: row.MealAllocation.status,
          distributedAt: row.MealAllocation.distributedAt,
          classId: row.MealAllocation.DailyMealPortion.Class.id,
          className: row.MealAllocation.DailyMealPortion.Class.name,
          mealDate: row.MealAllocation.DailyMealPortion.mealDate,
          mealType: row.MealAllocation.DailyMealPortion.schoolMeal.code,
          mealName: row.MealAllocation.DailyMealPortion.schoolMeal.name,
          schoolId: row.MealAllocation.DailyMealPortion.Class.schoolId,
        })),
        total,
      };
    },
    /**
     * Allocation keys that actually consumed the given lots (`meal_allocation_materials`):
     * the exact ground for "which classes received this lot".
     */
    async traceAllocationKeysByLots(
      db: Db,
      lotIds: string[],
    ): Promise<
      { mealAllocationId: string; cookingBatchId: string; dishId: string }[]
    > {
      if (!lotIds.length) return [];
      return db.mealAllocationMaterial.findMany({
        where: { ingredientLotId: { in: lotIds } },
        select: {
          mealAllocationId: true,
          cookingBatchId: true,
          dishId: true,
        },
        take: TRACE_TIER_CAP,
      });
    },
    /** Shared-seasoning use of the lots: whole-school meals, no batch in between. */
    async traceSeasonings(
      db: Db,
      lotIds: string[],
    ): Promise<TraceSeasoningRow[]> {
      if (!lotIds.length) return [];
      const rows = await db.menuMealSeasoningLot.findMany({
        where: { ingredientLotId: { in: lotIds } },
        select: {
          ingredientLotId: true,
          schoolMeal: mealNameSelect,
          seasoning: {
            select: {
              menuDay: {
                select: {
                  menuDate: true,
                  WeeklyMenu: { select: { schoolId: true } },
                },
              },
            },
          },
        },
        take: TRACE_TIER_CAP,
      });
      return rows.map((row) => ({
        ingredientLotId: row.ingredientLotId,
        date: row.seasoning.menuDay.menuDate,
        mealType: row.schoolMeal.code,
        mealName: row.schoolMeal.name,
        schoolId: row.seasoning.menuDay.WeeklyMenu.schoolId,
      }));
    },
    /** Every proof of the records inside one traversal, oldest version first. */
    async traceProofs(
      db: Db,
      subjects: {
        deliveryIds: string[];
        cookingBatchIds: string[];
        sampleIds: string[];
        schoolDays: { schoolId: string; date: string }[];
      },
    ): Promise<VersionRow[]> {
      const links: Prisma.BlockchainProofWhereInput[] = [];
      if (subjects.deliveryIds.length)
        links.push({ deliveryId: { in: subjects.deliveryIds } });
      if (subjects.cookingBatchIds.length)
        links.push({ cookingBatchId: { in: subjects.cookingBatchIds } });
      if (subjects.sampleIds.length)
        links.push({ retainedFoodSampleId: { in: subjects.sampleIds } });
      for (const dayRef of subjects.schoolDays)
        links.push({
          entityType: "MEAL_DISTRIBUTION",
          schoolId: dayRef.schoolId,
          subjectDate: new Date(`${dayRef.date}T00:00:00.000Z`),
        });
      if (!links.length) return [];
      const rows = await db.blockchainProof.findMany({
        where: { OR: links },
        select: proofSelect,
        orderBy: [{ createdAt: "asc" }, { version: "asc" }],
        take: TRACE_TIER_CAP,
      });
      return rows.map(toVersion);
    },

    /** Record the sent transaction before waiting, so a timeout keeps its hash. */
    async markSubmitted(
      db: Db,
      _kind: ProofKind,
      id: string,
      data: { transactionHash: string; contractAddress: string },
    ) {
      const result = await db.blockchainProof.updateMany({
        where: { id, transactionStatus: { in: ["PREPARED", "FAILED"] } },
        data: {
          ...data,
          transactionStatus: "SUBMITTED",
          updatedAt: new Date(),
        },
      });
      return result.count === 1;
    },
    /** Only open versions move, so a confirmed proof is never overwritten. */
    async markConfirmed(
      db: Db,
      _kind: ProofKind,
      id: string,
      data: {
        transactionHash: string | null;
        blockNumber: bigint | null;
        contractAddress: string;
        recordedAt: Date;
        lastError: string | null;
      },
    ) {
      const result = await db.blockchainProof.updateMany({
        where: {
          id,
          transactionStatus: { in: ["PREPARED", "SUBMITTED", "FAILED"] },
        },
        data: { ...data, transactionStatus: "CONFIRMED" },
      });
      return result.count === 1;
    },
    async markFailed(db: Db, _kind: ProofKind, id: string, lastError: string) {
      const result = await db.blockchainProof.updateMany({
        where: {
          id,
          transactionStatus: { in: ["PREPARED", "SUBMITTED", "FAILED"] },
        },
        data: {
          transactionStatus: "FAILED",
          lastError,
          attemptCount: { increment: 1 },
          updatedAt: new Date(),
        },
      });
      return result.count === 1;
    },
    /**
     * Holds a proof whose source is not confirmed yet: stays PREPARED, no attempt counted,
     * `updated_at` bumped so `listDueAnchors` sends it to the back of the queue.
     */
    async markWaiting(db: Db, _kind: ProofKind, id: string, lastError: string) {
      const result = await db.blockchainProof.updateMany({
        where: { id, transactionStatus: { in: ["PREPARED", "FAILED"] } },
        data: {
          transactionStatus: "PREPARED",
          lastError,
          updatedAt: new Date(),
        },
      });
      return result.count === 1;
    },
    /** A manual resend puts a failed proof back in line for the anchor worker. */
    async requeue(db: Db, id: string) {
      const result = await db.blockchainProof.updateMany({
        where: { id, transactionStatus: "FAILED" },
        data: { transactionStatus: "PREPARED", updatedAt: new Date() },
      });
      return result.count === 1;
    },
    /**
     * Candidates for the anchor worker, oldest first: every PREPARED proof, FAILED ones
     * under the attempt cap that waited at least `failedBefore`, and SUBMITTED ones stuck
     * since `submittedBefore`. The service applies the exact backoff.
     */
    async listDueAnchors(
      db: Db,
      query: {
        maxAttempts: number;
        failedBefore: Date;
        submittedBefore: Date;
        take: number;
      },
    ) {
      const rows = await db.blockchainProof.findMany({
        where: {
          OR: [
            { transactionStatus: "PREPARED" },
            {
              transactionStatus: "FAILED",
              attemptCount: { lt: query.maxAttempts },
              updatedAt: { lte: query.failedBefore },
            },
            {
              transactionStatus: "SUBMITTED",
              updatedAt: { lte: query.submittedBefore },
            },
          ],
        },
        select: {
          id: true,
          entityType: true,
          transactionStatus: true,
          attemptCount: true,
          updatedAt: true,
        },
        // By `updatedAt`, not `createdAt`: a proof held waiting for its source is bumped on
        // every check, so it cycles to the back instead of pinning the 200-row window.
        orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
        take: query.take,
      });
      return rows.map(({ entityType, ...row }) => ({
        ...row,
        kind: KINDS[entityType],
      }));
    },
    async setVerification(
      db: Db,
      _kind: ProofKind,
      id: string,
      data: {
        verificationStatus: "VERIFIED" | "MISMATCH" | "FAILED";
        verificationResult: string;
        verifiedAt: Date;
      },
    ) {
      await db.blockchainProof.updateMany({ where: { id }, data });
    },
  };
}

export type BlockchainProofRepository = ReturnType<
  typeof createBlockchainProofRepository
>;
