import assert from "node:assert/strict";
import type { ProofPolicyGate } from "../src/modules/school-blockchain-policy/school-blockchain-policy.service";
import { test } from "node:test";
import { id as keccakId } from "ethers";
import { Prisma, type PrismaClient } from "../src/generated/prisma/client";
import {
  buildCookingCompletedPayload,
  buildDeliveryInspectedPayload,
  buildMealDistributedPayload,
  buildSampleDisposedPayload,
  buildSampleStoredPayload,
  changedFields,
  day,
  decimal,
  hashPayload,
  integer,
  type DeliveryInspectedInput,
  type MealDistributedInput,
} from "../src/modules/blockchain-proof/blockchain-proof.payload";
import {
  ANCHOR_MAX_ATTEMPTS,
  NONCE_CONFLICT_MESSAGE,
  anchorError,
  createBlockchainProofService,
  linkChecks,
  explorerUrl,
  publicProofDetail,
  publicView,
  proofRecordId,
  retryDelayMs,
  safeError,
  type ProofChain,
} from "../src/modules/blockchain-proof/blockchain-proof.service";
import {
  emptyNames,
  mealNameKey,
  type LotUsage,
  type NameIds,
} from "../src/modules/blockchain-proof/blockchain-proof.lookup";
import {
  createBlockchainProofRepository,
  mealStatus,
  type VersionRow,
} from "../src/modules/blockchain-proof/blockchain-proof.repository";
import {
  validateGradeChainQuery,
  validatePublicGradeChainQuery,
} from "../src/modules/blockchain-proof/blockchain-proof.validation";
import { createRetainedSampleService } from "../src/modules/retained-sample/retained-sample.service";
import {
  SEALED_CODE,
  SEALED_MESSAGE,
} from "../src/modules/blockchain-proof/sealed-record";
import {
  SNAPSHOT_TAMPERED_REASON,
  publicVerification,
} from "../src/modules/blockchain-proof/blockchain-proof.verification";
import { testStaff } from "./helpers/authorization";

/** Cổng chính sách BC-08 cho test: trường luôn ghi bằng chứng, chưa đổi chính sách lần nào. */
const alwaysRecord = {
  decide: () => Promise.resolve({ record: true, policyId: null }),
  stateAt: () => Promise.resolve("UNKNOWN" as const),
};

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";
const hashOf = (char: string) => `0x${char.repeat(64)}`;
const at = new Date("2026-11-15T01:02:03.000Z");
const DELIVERY_VECTOR =
  "0xc36c09fe9cbb4c23bf441044347a46a7cdbe488385dd11e63eec39f325ee3e1d";

const delivery = (): DeliveryInspectedInput => ({
  id: A,
  deliveryNo: "DL-1",
  schoolId: B,
  supplierId: C,
  supplyRequestId: null,
  creationMode: null,
  status: "RECEIVED",
  expectedArrivalAt: null,
  arrivedAt: at,
  receivedAt: at,
  receivedByUserId: B,
  vehiclePlate: "29A-12345",
  declarationHash: null,
  approvals: [
    {
      roleCode: "SCHOOL_NUTRITION_OFFICER",
      userId: B,
      decision: "APPROVE",
      reason: null,
      photoHash: "f".repeat(64),
      decidedAt: at,
    },
    {
      roleCode: "PARENTS_COMMITTEE",
      userId: C,
      decision: "APPROVE",
      reason: "Đạt",
      photoHash: null,
      decidedAt: at,
    },
  ],
  items: [
    {
      id: B,
      ingredientId: C,
      supplyRequestItemId: null,
      requestedQuantity: null,
      requestedUnit: null,
      actualQuantity: new Prisma.Decimal("6.1"),
      unit: "kg",
      lots: [
        {
          id: C,
          lotCode: "L2",
          manufactureDate: new Date("2026-11-01T00:00:00Z"),
          expiryDate: null,
          receivedQuantity: new Prisma.Decimal("3"),
          unit: "kg",
          sourceFacilityId: null,
        },
        {
          id: A,
          lotCode: "L1",
          manufactureDate: null,
          expiryDate: new Date("2026-12-01T00:00:00Z"),
          receivedQuantity: new Prisma.Decimal("3.1"),
          unit: "kg",
          sourceFacilityId: B,
        },
      ],
    },
  ],
});

void test("payload helpers emit primitives that the shared canonical hash can encode", () => {
  assert.equal(day(new Date("2026-11-01T00:00:00Z")), "2026-11-01");
  assert.equal(decimal(new Prisma.Decimal("6.1")), "6.100");
  assert.equal(decimal(null), null);
  assert.throws(() => integer(1.5), /Dữ liệu xác thực không hợp lệ/);
  assert.throws(() => integer(Number.NaN), /Dữ liệu xác thực không hợp lệ/);
  assert.equal(integer(null), null);
});

void test("delivery payload sorts arrays, formats Decimal and @db.Date, and has a fixed hash", () => {
  const payload = buildDeliveryInspectedPayload(delivery());
  assert.deepEqual(
    (payload.approvals as { roleCode: string }[]).map((a) => a.roleCode),
    ["PARENTS_COMMITTEE", "SCHOOL_NUTRITION_OFFICER"],
  );
  const lots = (payload.items as { lots: { id: string }[] }[])[0].lots;
  assert.deepEqual(
    lots.map((lot) => lot.id),
    [A, C],
  );
  assert.equal(
    (payload.items as { actualQuantity: string }[])[0].actualQuantity,
    "6.100",
  );
  assert.equal(
    (lots[1] as unknown as { manufactureDate: string }).manufactureDate,
    "2026-11-01",
  );
  assert.equal(payload.v, 2);
  assert.equal(payload.declarationHash, null);
  assert.equal(payload.type, "DELIVERY_INSPECTED");
  assert.match(hashPayload(payload), /^0x[0-9a-f]{64}$/);
  assert.equal(hashPayload(payload), DELIVERY_VECTOR);

  const reordered = delivery();
  reordered.approvals.reverse();
  reordered.items[0].lots.reverse();
  assert.equal(
    hashPayload(buildDeliveryInspectedPayload(reordered)),
    DELIVERY_VECTOR,
  );
  const shuffledKeys = Object.fromEntries(Object.entries(payload).reverse());
  assert.equal(hashPayload(shuffledKeys), DELIVERY_VECTOR);

  const changed = delivery();
  changed.vehiclePlate = "29A-99999";
  const changedPayload = buildDeliveryInspectedPayload(changed);
  assert.notEqual(hashPayload(changedPayload), DELIVERY_VECTOR);
  assert.deepEqual(changedFields(payload, changedPayload), ["vehiclePlate"]);
});

void test("cooking, stored and disposed payloads keep their reference hashes and sort lots", () => {
  const cooking = buildCookingCompletedPayload({
    id: A,
    batchCode: "B-1",
    batchGroupId: B,
    menuDayId: C,
    schoolMeal: { code: "LUNCH" },
    cookingModeApplied: "COMBINE_LOTS",
    plannedPortions: 120,
    completedAt: at,
    completedByUserId: B,
    dishes: [
      { dishId: C, plannedPortions: 60 },
      { dishId: B, plannedPortions: 60 },
    ],
    lots: [
      {
        ingredientLotId: C,
        dishId: B,
        quantityUsed: new Prisma.Decimal(2),
        unit: "kg",
        deliveryInspectionHash: hashOf("a"),
      },
      {
        ingredientLotId: A,
        dishId: C,
        quantityUsed: new Prisma.Decimal("0.5"),
        unit: "kg",
        deliveryInspectionHash: null,
      },
    ],
  });
  assert.deepEqual(
    (cooking.lots as { ingredientLotId: string }[]).map(
      (lot) => lot.ingredientLotId,
    ),
    [A, C],
  );
  assert.equal(cooking.cookingMode, "COMBINE_LOTS");
  assert.equal(
    (cooking.lots as { deliveryInspectionHash: string }[])[1]
      .deliveryInspectionHash,
    hashOf("a"),
  );
  const stored = buildSampleStoredPayload({
    id: A,
    cookingBatchId: B,
    dishId: C,
    sampledAt: at,
    recordedByUserId: B,
    quantity: null,
    unit: null,
    storageUnitId: null,
    storageLocation: null,
    photoHash: null,
    cookingCompletedHash: hashOf("b"),
  });
  assert.equal(stored.quantity, null);
  assert.equal(stored.cookingCompletedHash, hashOf("b"));
  const disposed = buildSampleDisposedPayload({
    id: A,
    disposedAt: at,
    disposalNote: "Hết hạn lưu",
    disposedByUserId: C,
    previousHash: hashOf("c"),
  });
  assert.equal(disposed.type, "SAMPLE_DISPOSED");
  assert.equal(disposed.previousHash, hashOf("c"));
});

void test("record id, explorer link and stored errors follow the spec", () => {
  assert.equal(proofRecordId(A), keccakId(`foodprint:blockchain_proofs:${A}`));
  assert.notEqual(proofRecordId(A), proofRecordId(B));
  assert.equal(explorerUrl("localhost", hashOf("a")), null);
  assert.equal(
    explorerUrl("sepolia", hashOf("a")),
    `https://sepolia.etherscan.io/tx/${hashOf("a")}`,
  );
  assert.equal(
    safeError(new Error("connect https://rpc.example/v3/secret-key failed")),
    "connect [url] failed",
  );
  assert.equal(safeError({ shortMessage: "nonce too low" }), "nonce too low");
  assert.equal(safeError(42), "Lỗi không xác định");
});

type Stored = VersionRow & { snapshot: Prisma.JsonValue };

const SEAL_KEY = Buffer.alloc(32, 7);
const SEAL_CONFIG = {
  vaultDeploymentPath: "vault.json",
  keyId: "k1",
  key: SEAL_KEY,
  keys: new Map([["k1", SEAL_KEY]]),
};

function proofHarness(
  options: {
    enabled?: boolean;
    /** null: không có hợp đồng để đọc (chưa deploy). */
    contract?: string | null;
    /** Cổng chính sách BC-08; mặc định luôn ghi. */
    policy?: ProofPolicyGate;
    onChain?: Map<string, string>;
    failRead?: boolean;
    failAnchor?: boolean;
    /** Broadcast the transaction, then time out before it is mined. */
    timeoutAfterSend?: boolean;
    /** Snapshot vault on (specs/blockchain-sealed-snapshot). */
    seal?: { failSeal?: boolean };
  } = {},
) {
  const sealed = new Map<string, string>();
  const versions: Stored[] = [];
  type TxState =
    | {
        state: "mined";
        blockNumber: number;
        toContract: boolean;
        event: { recordId: string; dataHash: string } | null;
      }
    | { state: "pending" };
  const txStates = new Map<string, TxState>();
  const anchored: string[] = [];
  const onChain = options.onChain ?? new Map<string, string>();
  const deliveryRow = {
    ...delivery(),
    deliveryApprovals: delivery().approvals.map((a) => ({
      ...a,
      Role: { code: a.roleCode },
    })),
    deliveryItems: delivery().items.map((item) => ({
      ...item,
      SupplyRequestItem: null,
      ingredientLots: item.lots,
    })),
  };
  const sampleRow = {
    id: C,
    cookingBatchId: B,
    dishId: A,
    sampledAt: at,
    recordedByUserId: B,
    quantity: new Prisma.Decimal("0.1"),
    unit: "kg",
    storageUnitId: null,
    storageLocation: "Tủ 1 – Ngăn 1",
    photoHash: null,
    disposedAt: at,
    disposalNote: "Hết hạn",
  };
  const batchRow = {
    id: B,
    batchCode: "B-1",
    batchGroupId: A,
    menuDayId: C,
    schoolMeal: { code: "LUNCH" },
    cookingModeApplied: "COMBINE_LOTS",
    plannedPortions: 10,
    completedAt: at,
    completedByUserId: B,
    dishes: [{ dishId: A, Dish: { name: "Thịt rim" }, plannedPortions: 10 }],
    cookingBatchLots: [
      {
        ingredientLotId: C,
        dishId: A,
        quantityUsed: new Prisma.Decimal(1),
        unit: "kg",
        IngredientLot: { DeliveryItem: { deliveryId: A } },
      },
    ],
  };
  const distribution: MealDistributedInput["allocations"] = [
    {
      id: A,
      dailyMealPortionId: C,
      distributedAt: at,
      distributedByUserId: B,
      DailyMealPortion: {
        classId: A,
        schoolMeal: { code: "LUNCH" },
        totalPortions: 8,
      },
      mealAllocationBatches: [
        { cookingBatchId: B, dishId: A, allocatedPortions: 8 },
      ],
    },
  ];
  const saved: string[] = [];
  const chainSubjects = {
    schoolId: C,
    date: "2026-11-15",
    cookingBatchIds: [B],
    sampleIds: [],
    deliveryIds: [A],
    lotDeliveries: new Map([[C, A]]),
    batchLots: new Map([[B, new Set([C])]]),
    meal: {
      gradeId: A,
      gradeName: "Khối 3",
      mealType: "LUNCH",
      mealName: null,
      portions: 8,
      status: "DISTRIBUTED",
      distributedAt: null,
      classes: [
        {
          id: A,
          className: "3A",
          portions: 8,
          status: "DISTRIBUTED",
          distributedAt: null,
        },
      ],
    },
    steps: {
      deliveries: [
        {
          id: A,
          deliveryNo: "DL-1",
          supplierName: "NCC A",
          status: "RECEIVED",
          vehiclePlate: "51C-123.45",
          expectedArrivalAt: null,
          receivedAt: null,
        },
      ],
      cookingBatches: [
        {
          id: B,
          batchCode: "B-1",
          status: "COMPLETED",
          dishes: ["Canh"],
          plannedPortions: 10,
          allocatedPortions: 8,
          completedAt: null,
        },
      ],
      retainedSamples: [],
      distribution: { recordId: `${C}:2026-11-15`, date: "2026-11-15" },
    },
  };
  let nextId = 0;
  const events: Record<string, VersionRow["eventType"]> = {
    INSPECTED: "DELIVERY_INSPECTED",
    DECLARED: "DELIVERY_DECLARED",
    COMPLETED: "COOKING_COMPLETED",
    STORED: "SAMPLE_STORED",
    DISPOSED: "SAMPLE_DISPOSED",
    DISTRIBUTED: "MEAL_DISTRIBUTED",
  };
  const createVersion = (
    _db: unknown,
    subject: Record<string, string> & { kind: VersionRow["kind"] },
    data: Stored & { eventType: string },
  ) => {
    const { kind, ...link } = subject;
    const id =
      data.id ??
      `00000000-0000-4000-8000-${String(++nextId).padStart(12, "0")}`;
    const subjectOf =
      kind === "meal-distributions"
        ? { subject: { schoolId: link.schoolId, date: link.date } }
        : {};
    {
      versions.push({
        ...data,
        id,
        kind,
        recordId:
          kind === "meal-distributions"
            ? `${link.schoolId}:${link.date}`
            : Object.values(link)[0],
        ...subjectOf,
        eventType: events[data.eventType],
        transactionHash: null,
        blockNumber: null,
        transactionStatus: "PREPARED",
        attemptCount: 0,
        lastError: null,
        recordedAt: null,
        verificationStatus: "NOT_VERIFIED",
        verificationResult: null,
        verifiedAt: null,
        createdAt: at,
      });
      return Promise.resolve(id);
    }
  };
  const usage: LotUsage[] = [];
  const mealNames = new Map<string, string>();
  const find = (id: string) => versions.find((v) => v.id === id) ?? null;
  /** Trace queries are school-scoped in the query itself; null means SYSTEM. */
  const inTraceScope = (schoolId: string | null) =>
    schoolId === null || schoolId === testStaff.schoolId;
  const repository = {
    readDelivery: () => Promise.resolve(deliveryRow),
    readCookingBatch: () => Promise.resolve(batchRow),
    readSample: () => Promise.resolve(sampleRow),
    latestDeliveryHashes: () =>
      Promise.resolve(
        new Map(
          versions
            .filter((v) => v.kind === "deliveries")
            .map((v) => [v.recordId, { hash: v.dataHash, proofId: v.id }]),
        ),
      ),
    latestCookingBatchHash: () => {
      const row = versions.find((v) => v.kind === "cooking-batches");
      return Promise.resolve(
        row ? { hash: row.dataHash, proofId: row.id } : null,
      );
    },
    declarationHash: (_db: unknown, id: string) => {
      const row = versions.find(
        (v) => v.kind === "delivery-declarations" && v.recordId === id,
      );
      return Promise.resolve(
        row ? { hash: row.dataHash, proofId: row.id } : null,
      );
    },
    findByDataHash: (_db: unknown, kind: string, dataHash: string) =>
      Promise.resolve(
        versions.find((v) => v.kind === kind && v.dataHash === dataHash) ??
          null,
      ),
    latestDeclarationVersion: (_db: unknown, id: string) => {
      const rows = versions.filter(
        (v) => v.kind === "delivery-declarations" && v.recordId === id,
      );
      const row = rows.at(-1);
      return Promise.resolve(row ? { id: row.id, version: rows.length } : null);
    },
    hasDeclarationVersion: (_db: unknown, id: string) =>
      Promise.resolve(
        versions.some(
          (v) => v.kind === "delivery-declarations" && v.recordId === id,
        ),
      ),
    latestDistributionVersion: (_db: unknown, school: string, date: string) =>
      Promise.resolve(
        versions
          .filter(
            (v) =>
              v.kind === "meal-distributions" &&
              v.recordId === `${school}:${date}`,
          )
          .sort((a, b) => b.version - a.version)[0] ?? null,
      ),
    readDistribution: () => Promise.resolve(distribution),
    cookingBatchHashes: () =>
      Promise.resolve(
        new Map(
          versions
            .filter((v) => v.kind === "cooking-batches")
            .map((v) => [v.recordId, { hash: v.dataHash, proofId: v.id }]),
        ),
      ),
    plannedPortions: () => Promise.resolve(new Map([[B, 10]])),
    hasDeliveryVersion: (_db: unknown, id: string) =>
      Promise.resolve(
        versions.some((v) => v.kind === "deliveries" && v.recordId === id),
      ),
    hasCookingBatchVersion: (_db: unknown, id: string) =>
      Promise.resolve(
        versions.some((v) => v.kind === "cooking-batches" && v.recordId === id),
      ),
    findSampleVersion: (_db: unknown, id: string, event: string) =>
      Promise.resolve(
        versions.find(
          (v) =>
            v.kind === "retained-samples" &&
            v.recordId === id &&
            v.eventType === `SAMPLE_${event}`,
        ) ?? null,
      ),
    createVersion,
    findVersion: (
      _db: unknown,
      _kind: string,
      id: string,
      scope: { schoolId?: string } | null,
    ) => Promise.resolve(scope?.schoolId === "foreign" ? null : find(id)),
    listVersions: (_db: unknown, kind: string, recordId: string) =>
      Promise.resolve(
        versions.filter((v) => v.kind === kind && v.recordId === recordId),
      ),
    findByHash: (_db: unknown, hash: string) => {
      const byTransaction = versions.find((v) => v.transactionHash === hash);
      if (byTransaction)
        return Promise.resolve({
          row: byTransaction,
          matchedBy: "TRANSACTION_HASH" as const,
          cookingSchoolId: byTransaction.kind === "cooking-batches" ? B : null,
        });
      const byRecord = versions.find((v) => proofRecordId(v.id) === hash);
      return Promise.resolve(
        byRecord
          ? {
              row: byRecord,
              matchedBy: "RECORD_ID" as const,
              cookingSchoolId: byRecord.kind === "cooking-batches" ? B : null,
            }
          : null,
      );
    },
    lookupNames: (_db: unknown, ids: NameIds) => {
      const names = emptyNames();
      for (const [schoolId, codes] of ids.meals) {
        for (const code of codes) {
          const key = mealNameKey(schoolId, code);
          const name = mealNames.get(key);
          if (name) names.meals.set(key, name);
        }
      }
      return Promise.resolve(names);
    },
    lotUsage: () => Promise.resolve(usage),
    relatedProofs: (_db: unknown, _refs: unknown, selfId: string) =>
      Promise.resolve(versions.filter((v) => v.id !== selfId)),
    markSubmitted: (
      _db: unknown,
      _kind: string,
      id: string,
      data: Partial<Stored>,
    ) => {
      Object.assign(find(id)!, data, { transactionStatus: "SUBMITTED" });
      return Promise.resolve(true);
    },
    markConfirmed: (
      _db: unknown,
      _kind: string,
      id: string,
      data: Partial<Stored>,
    ) => {
      Object.assign(find(id)!, data, { transactionStatus: "CONFIRMED" });
      return Promise.resolve(true);
    },
    markFailed: (
      _db: unknown,
      _kind: string,
      id: string,
      lastError: string,
    ) => {
      const row = find(id)!;
      Object.assign(row, {
        transactionStatus: "FAILED",
        lastError,
        attemptCount: row.attemptCount + 1,
      });
      return Promise.resolve(true);
    },
    markWaiting: (
      _db: unknown,
      _kind: string,
      id: string,
      lastError: string,
    ) => {
      const row = find(id)!;
      Object.assign(row, { transactionStatus: "PREPARED", lastError });
      return Promise.resolve(true);
    },
    requeue: (_db: unknown, id: string) => {
      const row = find(id);
      if (row?.transactionStatus !== "FAILED") return Promise.resolve(false);
      row.transactionStatus = "PREPARED";
      return Promise.resolve(true);
    },
    setVerification: (
      _db: unknown,
      _kind: string,
      id: string,
      data: object,
    ) => {
      saved.push(id);
      Object.assign(find(id)!, data);
      return Promise.resolve();
    },
    findPublicSchool: (_db: unknown, code: string) =>
      Promise.resolve(
        code.toLowerCase() === "th-demo" ? { id: C, name: "TH Demo" } : null,
      ),
    // Investigation trace (specs/reverse-trace-graph): one delivery A of
    // supplier C with lots C and A, batch B cooking lot C for dish A, sample C,
    // one allocation A feeding class "3A" with 8 portions on 2026-11-15.
    searchTraceEntries: (
      _db: unknown,
      schoolId: string | null,
      type: string,
      q: string,
    ) =>
      Promise.resolve(
        type === "delivery" &&
          inTraceScope(schoolId) &&
          "DL-1".includes(q.toUpperCase())
          ? [
              {
                nodeType: "delivery",
                id: A,
                code: "DL-1",
                name: "NCC A",
                date: at,
              },
            ]
          : [],
      ),
    traceDeliveries: (_db: unknown, ids: string[], schoolId: string | null) =>
      Promise.resolve(
        ids.includes(A) && inTraceScope(schoolId)
          ? [
              {
                id: A,
                deliveryNo: "DL-1",
                status: "RECEIVED",
                receivedAt: at,
                supplierId: C,
                supplierName: "NCC A",
              },
            ]
          : [],
      ),
    traceLots: (
      _db: unknown,
      by: { deliveryIds?: string[]; lotIds?: string[] },
      schoolId: string | null,
    ) => {
      const world = [
        { id: C, lotCode: "L2", ingredientName: "Thịt gà", deliveryId: A },
        { id: A, lotCode: "L1", ingredientName: "Thịt gà", deliveryId: A },
      ];
      const rows = !inTraceScope(schoolId)
        ? []
        : world.filter((lot) =>
            by.deliveryIds
              ? by.deliveryIds.includes(lot.deliveryId)
              : (by.lotIds ?? []).includes(lot.id),
          );
      return Promise.resolve({ rows, total: rows.length });
    },
    traceBatchLinks: (
      _db: unknown,
      by: { lotIds?: string[]; batchIds?: string[] },
    ) => {
      const world = [{ cookingBatchId: B, dishId: A, ingredientLotId: C }];
      const rows = world.filter((link) =>
        by.lotIds
          ? by.lotIds.includes(link.ingredientLotId)
          : (by.batchIds ?? []).includes(link.cookingBatchId),
      );
      return Promise.resolve({ rows, total: rows.length });
    },
    traceBatches: (_db: unknown, ids: string[], schoolId: string | null) =>
      Promise.resolve(
        ids.includes(B) && inTraceScope(schoolId)
          ? [
              {
                id: B,
                batchCode: "B-1",
                status: "COMPLETED",
                completedAt: at,
                serviceDate: new Date("2026-11-15T00:00:00.000Z"),
                mealType: "LUNCH",
                mealName: "Bữa trưa",
                dishes: [{ dishId: A, name: "Gà kho" }],
              },
            ]
          : [],
      ),
    traceSamples: (_db: unknown, batchIds: string[]) =>
      Promise.resolve(
        batchIds.includes(B)
          ? [
              {
                id: C,
                cookingBatchId: B,
                dishId: A,
                dishName: "Gà kho",
                status: "STORED",
                sampledAt: at,
                disposedAt: null,
              },
            ]
          : [],
      ),
    traceSampleRoot: (_db: unknown, id: string, schoolId: string | null) =>
      Promise.resolve(
        id === C && inTraceScope(schoolId)
          ? { id: C, cookingBatchId: B, dishId: A }
          : null,
      ),
    traceAllocations: (
      _db: unknown,
      by: { batchIds?: string[]; allocationIds?: string[] },
      schoolId: string | null,
    ) => {
      const row = {
        mealAllocationId: A,
        cookingBatchId: B,
        dishId: A,
        dishName: "Gà kho",
        allocatedPortions: 8,
        status: "DISTRIBUTED",
        distributedAt: at,
        classId: A,
        className: "3A",
        mealDate: new Date("2026-11-15T00:00:00.000Z"),
        mealType: "LUNCH",
        mealName: "Bữa trưa",
        schoolId: C,
      };
      const rows =
        inTraceScope(schoolId) &&
        (by.batchIds
          ? by.batchIds.includes(B)
          : (by.allocationIds ?? []).includes(A))
          ? [row]
          : [];
      return Promise.resolve({ rows, total: rows.length });
    },
    traceAllocationKeysByLots: (_db: unknown, lotIds: string[]) =>
      Promise.resolve(
        lotIds.includes(C)
          ? [{ mealAllocationId: A, cookingBatchId: B, dishId: A }]
          : [],
      ),
    traceSeasonings: () => Promise.resolve([]),
    traceProofs: (
      _db: unknown,
      subjects: {
        deliveryIds: string[];
        cookingBatchIds: string[];
        sampleIds: string[];
        schoolDays: { schoolId: string; date: string }[];
      },
    ) =>
      Promise.resolve(
        versions.filter(
          (v) =>
            ((v.kind === "deliveries" || v.kind === "delivery-declarations") &&
              subjects.deliveryIds.includes(v.recordId)) ||
            (v.kind === "cooking-batches" &&
              subjects.cookingBatchIds.includes(v.recordId)) ||
            (v.kind === "retained-samples" &&
              subjects.sampleIds.includes(v.recordId)) ||
            (v.kind === "meal-distributions" &&
              subjects.schoolDays.some(
                (dayRef) => v.recordId === `${dayRef.schoolId}:${dayRef.date}`,
              )),
        ),
      ),
    chainSubjects: (_db: unknown, id: string, school: string | null) =>
      Promise.resolve(id === A && school === C ? chainSubjects : null),
    gradeChainSubjects: (
      _db: unknown,
      query: { schoolId: string | null; gradeId: string | null },
    ) =>
      Promise.resolve(
        query.schoolId === C && query.gradeId === A ? chainSubjects : null,
      ),
    listChain: () => Promise.resolve(versions),
    listConfirmedForSeal: () =>
      Promise.resolve(
        versions.filter((v) => v.transactionStatus === "CONFIRMED"),
      ),
  };
  const chain: ProofChain = {
    contractAddress: () =>
      options.contract === undefined ? "0xRegistry" : options.contract,
    read: (recordId) =>
      options.failRead
        ? Promise.reject(new Error("RPC down at https://rpc.example/key"))
        : Promise.resolve({
            onChainHash: onChain.get(recordId) ?? null,
            contractAddress: "0xRegistry",
          }),
    anchor: async (recordId, dataHash, onSubmitted) => {
      if (options.failAnchor) throw new Error("execution reverted: NotWriter");
      anchored.push(recordId);
      const txHash = hashOf(String(anchored.length));
      await onSubmitted(txHash, "0xRegistry");
      if (options.timeoutAfterSend) {
        txStates.set(txHash, { state: "pending" });
        throw new Error("wait for transaction timeout");
      }
      onChain.set(recordId, dataHash);
      txStates.set(txHash, {
        state: "mined",
        blockNumber: 7,
        toContract: true,
        event: { recordId, dataHash },
      });
      return { txHash, blockNumber: 7, contractAddress: "0xRegistry" };
    },
    lookup: (txHash) =>
      Promise.resolve(txStates.get(txHash) ?? { state: "missing" }),
    ...(options.seal
      ? {
          seal: (recordId: string, blob: string) => {
            if (options.seal?.failSeal)
              return Promise.reject(new Error("RPC down"));
            if (sealed.has(recordId))
              return Promise.resolve("ALREADY" as const);
            sealed.set(recordId, blob);
            return Promise.resolve("SEALED" as const);
          },
          readSealed: (recordId: string) =>
            Promise.resolve(sealed.get(recordId) ?? null),
        }
      : {}),
  };
  const service = createBlockchainProofService({
    sealConfig: () => (options.seal ? SEAL_CONFIG : null),
    policy: options.policy ?? alwaysRecord,
    connect: () => Promise.resolve({} as never),
    repository: repository as never,
    chain,
    enabled: () => options.enabled ?? true,
    network: () => "sepolia",
    now: () => at,
    warn: () => undefined,
  });
  return {
    service,
    versions,
    saved,
    sealed,
    anchored,
    onChain,
    txStates,
    sampleRow,
    usage,
    mealNames,
    deliveryRow,
    distribution,
    batchRow,
  };
}

// Board principal: `lookup` and the investigation trace need `traceability.investigate`
// (specs/reverse-trace-graph), which only SCHOOL_MANAGEMENT_BOARD holds.
const verifier = {
  ...testStaff,
  role: "SCHOOL_MANAGEMENT_BOARD",
  permissions: [
    "traceability.view",
    "traceability.verify",
    "traceability.investigate",
  ],
};
const tx = {} as never;

void test("disabled blockchain never touches the version repository", async () => {
  const h = proofHarness({ enabled: false });
  assert.equal(await h.service.prepareDeliveryInspected(tx, A, B), null);
  assert.equal(await h.service.prepareCookingCompleted(tx, B, B), null);
  assert.equal(await h.service.prepareSampleStored(tx, C, B), null);
  assert.equal(await h.service.prepareSampleDisposed(tx, C, B), null);
  assert.equal(h.versions.length, 0);
  // BC-08 (D3): tắt ghi không chặn kiểm chứng; chỉ thiếu hợp đồng để đọc mới chặn.
  await assert.rejects(
    () => h.service.verify({ kind: "deliveries", versionId: A }, verifier),
    { statusCode: 404 },
  );
  const noContract = proofHarness({ contract: null });
  await assert.rejects(
    () =>
      noContract.service.verify({ kind: "deliveries", versionId: A }, verifier),
    {
      statusCode: 409,
      message: "Chưa cấu hình hợp đồng blockchain để kiểm chứng",
    },
  );
});

void test("BC-08: trường tắt blockchain thì không tạo bằng chứng mới; trường bật thì ghi lần đổi đã áp dụng", async () => {
  const policyId = "00000000-0000-4000-8000-0000000000f0";
  const subjects: string[] = [];
  const offGate = proofHarness({
    policy: {
      decide: (_tx, subject) => {
        subjects.push(subject.kind);
        return Promise.resolve({ record: false, policyId });
      },
      stateAt: () => Promise.resolve("OFF" as const),
    },
  });
  assert.equal(await offGate.service.prepareDeliveryInspected(tx, A, B), null);
  assert.equal(await offGate.service.prepareDeliveryDeclared(tx, A, B), null);
  assert.equal(await offGate.service.prepareCookingCompleted(tx, B, B), null);
  assert.equal(await offGate.service.prepareSampleStored(tx, C, B), null);
  assert.equal(offGate.versions.length, 0);
  assert.deepEqual(subjects, [
    "delivery",
    "delivery",
    "cooking-batch",
    "sample",
  ]);

  const onGate = proofHarness({
    policy: {
      decide: () => Promise.resolve({ record: true, policyId }),
      stateAt: () => Promise.resolve("ON" as const),
    },
  });
  await onGate.service.prepareDeliveryInspected(tx, A, B);
  assert.equal(
    (onGate.versions[0] as unknown as { policyId: string | null }).policyId,
    policyId,
  );
});

void test("prepare chains delivery → cooking → stored → disposed hashes and is idempotent", async () => {
  const h = proofHarness();
  const inspected = await h.service.prepareDeliveryInspected(tx, A, B);
  assert.equal(inspected?.kind, "deliveries");
  assert.equal(await h.service.prepareDeliveryInspected(tx, A, B), null);
  const deliveryVersion = h.versions[0];
  assert.equal(deliveryVersion.version, 1);
  assert.equal(deliveryVersion.networkName, "sepolia");
  assert.equal(deliveryVersion.contractAddress, "0xRegistry");
  assert.equal(
    deliveryVersion.dataHash,
    hashPayload(deliveryVersion.snapshot as never),
  );

  await h.service.prepareCookingCompleted(tx, B, B);
  assert.equal(await h.service.prepareCookingCompleted(tx, B, B), null);
  const cooking = h.versions[1].snapshot as {
    lots: { deliveryInspectionHash: string }[];
  };
  assert.equal(
    cooking.lots[0].deliveryInspectionHash,
    deliveryVersion.dataHash,
  );

  await h.service.prepareSampleStored(tx, C, B);
  assert.equal(await h.service.prepareSampleStored(tx, C, B), null);
  const stored = h.versions[2];
  assert.equal(
    (stored.snapshot as { cookingCompletedHash: string }).cookingCompletedHash,
    h.versions[1].dataHash,
  );

  await h.service.prepareSampleDisposed(tx, C, A);
  assert.equal(await h.service.prepareSampleDisposed(tx, C, A), null);
  const disposed = h.versions[3];
  assert.equal(disposed.version, 2);
  assert.equal(disposed.previousVersionId, stored.id);
  assert.equal(disposed.changeReason, "Tiêu huỷ mẫu");
  assert.equal(disposed.createdByUserId, A);
  assert.equal(
    (disposed.snapshot as { previousHash: string }).previousHash,
    stored.dataHash,
  );
  assert.equal(
    (disposed.snapshot as { disposedByUserId: string }).disposedByUserId,
    A,
  );
});

void test("disposal of a sample stored before anchoring was enabled creates no version", async () => {
  const h = proofHarness();
  assert.equal(await h.service.prepareSampleDisposed(tx, C, A), null);
  assert.equal(h.versions.length, 0);
});

void test("anchorVersion confirms once, reuses a matching on-chain hash and fails safely", async () => {
  const h = proofHarness();
  const ref = (await h.service.prepareDeliveryInspected(tx, A, B))!;
  const confirmed = await h.service.anchorVersion(ref);
  assert.equal(confirmed?.transactionStatus, "CONFIRMED");
  assert.equal(confirmed?.blockNumber, 7n);
  assert.equal(confirmed?.recordedAt, at);
  assert.equal(h.anchored.length, 1);
  await h.service.anchorVersion(ref);
  assert.equal(h.anchored.length, 1, "confirmed versions are never resent");

  // Crash after the chain write: the hash is found on chain and not sent again.
  const crashed = proofHarness();
  const lost = (await crashed.service.prepareDeliveryInspected(tx, A, B))!;
  crashed.onChain.set(proofRecordId(lost.id), crashed.versions[0].dataHash);
  const recovered = await crashed.service.anchorVersion(lost);
  assert.equal(recovered?.transactionStatus, "CONFIRMED");
  assert.equal(recovered?.transactionHash, null);
  assert.equal(crashed.anchored.length, 0);

  const mismatch = proofHarness();
  const other = (await mismatch.service.prepareDeliveryInspected(tx, A, B))!;
  mismatch.onChain.set(proofRecordId(other.id), hashOf("d"));
  assert.equal(
    (await mismatch.service.anchorVersion(other))?.transactionStatus,
    "FAILED",
  );

  const rpc = proofHarness({ failRead: true });
  const down = (await rpc.service.prepareDeliveryInspected(tx, A, B))!;
  const failed = await rpc.service.anchorVersion(down);
  assert.equal(failed?.transactionStatus, "FAILED");
  assert.equal(failed?.attemptCount, 1);
  assert.doesNotMatch(failed?.lastError ?? "", /rpc\.example/);
});

void test("a receipt timeout keeps the sent tx hash and is reconciled without resending", async () => {
  const h = proofHarness({ timeoutAfterSend: true });
  const ref = (await h.service.prepareDeliveryInspected(tx, A, B))!;
  const timedOut = await h.service.anchorVersion(ref);
  assert.equal(timedOut?.transactionStatus, "FAILED");
  assert.equal(timedOut?.lastError, "wait for transaction timeout");
  const sent = timedOut?.transactionHash;
  assert.ok(sent, "the broadcast hash is stored before waiting");

  // Still pending: a retry must not broadcast a second transaction.
  const waiting = await h.service.anchorVersion(ref);
  assert.equal(h.anchored.length, 1);
  assert.equal(waiting?.transactionStatus, "FAILED");
  assert.match(waiting?.lastError ?? "", /đang chờ xác nhận/);

  // Mined later: the retry confirms with the original tx and block.
  h.onChain.set(proofRecordId(ref.id), h.versions[0].dataHash);
  h.txStates.set(sent, {
    state: "mined",
    blockNumber: 9,
    toContract: true,
    event: {
      recordId: proofRecordId(ref.id),
      dataHash: h.versions[0].dataHash,
    },
  });
  const confirmed = await h.service.anchorVersion(ref);
  assert.equal(h.anchored.length, 1);
  assert.equal(confirmed?.transactionStatus, "CONFIRMED");
  assert.equal(confirmed?.transactionHash, sent);
  assert.equal(confirmed?.blockNumber, 9n);
  assert.equal(confirmed?.lastError, null);
});

void test("scheduleAnchor only wakes the dispatcher and never sends", async () => {
  const h = proofHarness();
  const first = (await h.service.prepareDeliveryInspected(tx, A, B))!;
  let wakes = 0;
  const unsubscribe = h.service.onAnchorScheduled(() => {
    wakes++;
  });
  h.service.onAnchorScheduled(() => {
    throw new Error("listener down");
  });
  h.service.scheduleAnchor(first);
  h.service.scheduleAnchor(null);
  await Promise.resolve();
  assert.equal(wakes, 1);
  assert.equal(h.anchored.length, 0);
  assert.equal(h.versions[0].transactionStatus, "PREPARED");
  unsubscribe();
  h.service.scheduleAnchor(first);
  assert.equal(wakes, 1);
});

void test("anchor API queues a failed version, answers at once and refuses confirmed ones", async () => {
  const h = proofHarness({ failAnchor: true });
  const ref = (await h.service.prepareDeliveryInspected(tx, A, B))!;
  await h.service.anchorVersion(ref);
  assert.equal(h.versions[0].transactionStatus, "FAILED");
  const params = { kind: "deliveries" as const, versionId: ref.id };
  let wakes = 0;
  h.service.onAnchorScheduled(() => {
    wakes++;
  });

  const queued = await h.service.anchor(params, verifier);
  assert.equal(queued.transactionStatus, "PREPARED");
  assert.match(queued.lastError ?? "", /NotWriter/);
  assert.equal(wakes, 1);
  assert.equal(h.anchored.length, 0);
  // Already waiting: answered as is, nothing changes.
  assert.equal(
    (await h.service.anchor(params, verifier)).transactionStatus,
    "PREPARED",
  );

  const healthy = proofHarness();
  const sent = (await healthy.service.prepareDeliveryInspected(tx, A, B))!;
  await healthy.service.anchorVersion(sent);
  await assert.rejects(
    () =>
      healthy.service.anchor(
        { kind: "deliveries", versionId: sent.id },
        verifier,
      ),
    { statusCode: 409 },
  );
  await assert.rejects(
    () =>
      h.service.anchor(params, {
        ...verifier,
        permissions: ["traceability.view"],
      }),
    { statusCode: 403 },
  );
});

void test("automatic resends wait 1, 2, 4, 8, 16 then 30 minutes and stop at the cap", () => {
  assert.deepEqual(
    [1, 2, 3, 4, 5, 6, 7].map((n) => retryDelayMs(n) / 60_000),
    [1, 2, 4, 8, 16, 30, 30],
  );
  assert.equal(retryDelayMs(0), 60_000);
  assert.equal(ANCHOR_MAX_ATTEMPTS, 6);
});

void test("dueAnchors picks prepared, backed-off failed and stuck submitted proofs", async () => {
  const minute = 60_000;
  const now = new Date("2026-12-14T08:00:00.000Z");
  const ago = (minutes: number) => new Date(now.getTime() - minutes * minute);
  const row = (
    id: string,
    transactionStatus: string,
    attemptCount: number,
    updatedAt: Date,
  ) => ({ id, kind: "deliveries", transactionStatus, attemptCount, updatedAt });
  const rows = [
    row("prepared", "PREPARED", 0, now),
    row("failed-1-early", "FAILED", 1, ago(0.5)),
    row("failed-1-due", "FAILED", 1, ago(1)),
    row("failed-3-early", "FAILED", 3, ago(3)),
    row("failed-3-due", "FAILED", 3, ago(4)),
    row("failed-5-due", "FAILED", 5, ago(16)),
    row("failed-6", "FAILED", 6, ago(600)),
    row("submitted-fresh", "SUBMITTED", 0, ago(2)),
    row("submitted-stuck", "SUBMITTED", 0, ago(4)),
  ];
  let query: Record<string, unknown> | undefined;
  // Mirrors the repository's coarse filter; the service applies the exact backoff.
  const repository = {
    listDueAnchors: (_db: unknown, q: Record<string, unknown>) => {
      query = q;
      const failedBefore = (q.failedBefore as Date).getTime();
      const submittedBefore = (q.submittedBefore as Date).getTime();
      return Promise.resolve(
        rows.filter(
          (r) =>
            r.transactionStatus === "PREPARED" ||
            (r.transactionStatus === "FAILED" &&
              r.attemptCount < (q.maxAttempts as number) &&
              r.updatedAt.getTime() <= failedBefore) ||
            (r.transactionStatus === "SUBMITTED" &&
              r.updatedAt.getTime() <= submittedBefore),
        ),
      );
    },
  };
  const service = createBlockchainProofService({
    policy: alwaysRecord,
    connect: () => Promise.resolve({} as never),
    repository: repository as never,
    enabled: () => true,
    now: () => now,
  });
  const due = await service.dueAnchors();
  assert.deepEqual(
    due.map((ref) => ref.id),
    [
      "prepared",
      "failed-1-due",
      "failed-3-due",
      "failed-5-due",
      "submitted-stuck",
    ],
  );
  assert.equal(query?.maxAttempts, 6);
  // Default receipt wait (120 s) plus one minute.
  assert.equal(
    (query?.submittedBefore as Date).getTime(),
    now.getTime() - 3 * minute,
  );
  assert.deepEqual(await service.dueAnchors(now, 2).then((r) => r.length), 2);

  const off = createBlockchainProofService({
    policy: alwaysRecord,
    repository: repository as never,
    enabled: () => false,
  });
  assert.deepEqual(await off.dueAnchors(), []);
});

void test("a nonce clash is recorded with its cause; other errors keep their text", () => {
  for (const error of [
    Object.assign(new Error("nonce has already been used"), {
      code: "NONCE_EXPIRED",
    }),
    Object.assign(new Error("replacement fee too low"), {
      code: "REPLACEMENT_UNDERPRICED",
    }),
    new Error(
      'could not coalesce error (error={ "message": "nonce too low" })',
    ),
    { shortMessage: "Nonce too low: next nonce 12, tx nonce 11" },
  ])
    assert.equal(anchorError(error), NONCE_CONFLICT_MESSAGE);
  assert.equal(
    anchorError(new Error("RPC down at https://rpc.example/key")),
    "RPC down at [url]",
  );
});

void test("verify reports VERIFIED, each MISMATCH cause, FAILED and scope errors", async () => {
  const h = proofHarness();
  const ref = (await h.service.prepareDeliveryInspected(tx, A, B))!;
  const params = { kind: "deliveries" as const, versionId: ref.id };
  await assert.rejects(() => h.service.verify(params, verifier), {
    statusCode: 409,
    message: "Bằng chứng chưa được xác nhận trên blockchain",
  });
  await h.service.anchorVersion(ref);

  const ok = await h.service.verify(params, verifier);
  assert.equal(ok.verificationStatus, "VERIFIED");
  assert.equal(ok.verifiedAt, at.toISOString());
  assert.equal(ok.blockNumber, "7");

  h.deliveryRow.vehiclePlate = "30A-00000";
  const edited = await h.service.verify(params, verifier);
  assert.equal(edited.verificationStatus, "MISMATCH");
  assert.equal(
    edited.verificationResult,
    "Dữ liệu hiện tại khác dữ liệu đã neo lên blockchain: vehiclePlate",
  );
  assert.equal(edited.verification?.dataResult, "MISMATCH");
  assert.deepEqual(edited.verification?.changedFields, ["vehiclePlate"]);
  h.deliveryRow.vehiclePlate = delivery().vehiclePlate;

  const recordId = proofRecordId(ref.id);
  h.onChain.delete(recordId);
  const orphan = await h.service.verify(params, verifier);
  assert.equal(
    orphan.verificationResult,
    "Không tìm thấy bằng chứng này trên blockchain",
  );
  assert.equal(orphan.verification?.dataResult, "INVALID_PROOF");
  assert.equal(orphan.verificationStatus, "MISMATCH");

  await assert.rejects(
    () =>
      h.service.verify(params, { ...verifier, orgType: "SUPPLIER" } as never),
    { statusCode: 403 },
  );
});

// specs/verification-differences: a MISMATCH says what changed, from the sealed value to now.
void test("verify of a changed record lists each change with the sealed and current value", async () => {
  const h = proofHarness();
  const ref = (await h.service.prepareDeliveryInspected(tx, A, B))!;
  await h.service.anchorVersion(ref);
  const params = { kind: "deliveries" as const, versionId: ref.id };

  const intact = await h.service.verify(params, verifier);
  assert.equal("differences" in (intact.verification ?? {}), false);

  h.deliveryRow.deliveryItems[0].actualQuantity = new Prisma.Decimal("7");
  const edited = await h.service.verify(params, verifier);
  assert.equal(edited.verification?.dataResult, "MISMATCH");
  assert.deepEqual(edited.verification?.differences, [
    {
      subject: "Mặt hàng",
      field: "actualQuantity",
      label: "Số lượng giao",
      change: "CHANGED",
      before: "6,1 kg",
      after: "7 kg",
    },
  ]);
});

void test("verify does not tell sealed values once the stored snapshot no longer matches the chain", async () => {
  const h = proofHarness();
  const ref = (await h.service.prepareDeliveryInspected(tx, A, B))!;
  await h.service.anchorVersion(ref);
  h.deliveryRow.deliveryItems[0].actualQuantity = new Prisma.Decimal("7");
  // Whoever changed the data also rewrote the copy kept beside the proof.
  const stored = h.versions.find((row) => row.id === ref.id)!;
  stored.snapshot = {
    ...(stored.snapshot as object),
    vehiclePlate: "99Z-99999",
  };

  const result = await h.service.verify(
    { kind: "deliveries", versionId: ref.id },
    verifier,
  );
  assert.equal(result.verification?.dataResult, "MISMATCH");
  assert.equal(result.verification?.differences, null);
});

// SC-002 (specs/sealed-record-lock): the writes still allowed after sealing touch only fields
// outside the hashed payload, so the rebuilt payload keeps the anchored data_hash.
void test("verify returns FAILED when the chain is unreachable", async () => {
  const h = proofHarness();
  const ref = (await h.service.prepareDeliveryInspected(tx, A, B))!;
  await h.service.anchorVersion(ref);
  const down = createBlockchainProofService({
    policy: alwaysRecord,
    connect: () => Promise.resolve({} as never),
    repository: {
      findVersion: () => Promise.resolve(h.versions[0]),
      readDelivery: () => Promise.resolve(h.deliveryRow),
      setVerification: () => Promise.resolve(),
    } as never,
    chain: {
      contractAddress: () => "0xRegistry",
      read: () => Promise.reject(new Error("timeout")),
      anchor: () => Promise.reject(new Error("unused")),
      lookup: () => Promise.reject(new Error("unused")),
    },
    enabled: () => true,
    network: () => "sepolia",
    now: () => at,
  });
  const result = await down.verify(
    { kind: "deliveries", versionId: ref.id },
    verifier,
  );
  assert.equal(result.verificationStatus, "FAILED");
  assert.equal(result.verificationResult, "Không kết nối được blockchain");
});

// specs/blockchain-verification V1: the chain is the only authority. The recomputed
// hash is compared with what the contract holds, never with the copy stored beside
// the proof, so tampering with that copy can no longer accuse intact data.
void test("a tampered stored hash copy is reported without calling the data changed", async () => {
  const h = proofHarness();
  const ref = (await h.service.prepareDeliveryInspected(tx, A, B))!;
  await h.service.anchorVersion(ref);
  const row = h.versions.find((version) => version.id === ref.id)!;
  const anchoredHash = row.dataHash;

  row.dataHash = hashOf("tampered-copy");
  const result = await h.service.verify(
    { kind: "deliveries", versionId: ref.id },
    verifier,
  );

  // The business data never moved, so the record stays VERIFIED…
  assert.equal(result.verificationStatus, "VERIFIED");
  assert.equal(result.verification?.dataResult, "MATCH");
  // …but the wrong copy is said out loud, not hidden.
  assert.equal(result.verification?.storedHashDiverged, true);
  assert.match(result.verificationResult!, /bản sao hash/);
  assert.doesNotMatch(result.verificationResult!, /Dữ liệu hiện tại khác/);
  assert.equal(result.verification?.onChainHash, anchoredHash);
  assert.equal(result.verification?.recomputedHash, anchoredHash);
});

// specs/blockchain-verification V2: reading `getHash` is not enough. A swapped
// transaction hash leaves the contract hash intact, so the stored transaction has
// to be read back and tied to this proof.
void test("verify rejects a proof whose stored transaction went to another contract", async () => {
  const h = proofHarness();
  const ref = (await h.service.prepareDeliveryInspected(tx, A, B))!;
  await h.service.anchorVersion(ref);
  const row = h.versions.find((version) => version.id === ref.id)!;
  h.txStates.set(row.transactionHash!, {
    state: "mined",
    blockNumber: 7,
    toContract: false,
    event: null,
  });

  const result = await h.service.verify(
    { kind: "deliveries", versionId: ref.id },
    verifier,
  );
  assert.equal(result.verification?.dataResult, "INVALID_PROOF");
  assert.equal(result.verification?.transactionCheck, "WRONG_CONTRACT");
  assert.equal(result.verificationStatus, "MISMATCH");
  assert.match(result.verificationResult!, /không gửi tới hợp đồng/);
});

void test("verify rejects a proof whose stored transaction confirmed another record", async () => {
  const h = proofHarness();
  const ref = (await h.service.prepareDeliveryInspected(tx, A, B))!;
  await h.service.anchorVersion(ref);
  const row = h.versions.find((version) => version.id === ref.id)!;
  h.txStates.set(row.transactionHash!, {
    state: "mined",
    blockNumber: 7,
    toContract: true,
    event: { recordId: proofRecordId(B), dataHash: row.dataHash },
  });

  const result = await h.service.verify(
    { kind: "deliveries", versionId: ref.id },
    verifier,
  );
  assert.equal(result.verification?.dataResult, "INVALID_PROOF");
  assert.equal(result.verification?.transactionCheck, "WRONG_RECORD");
  assert.match(result.verificationResult!, /không ghi đúng bằng chứng này/);
});

// specs/blockchain-verification V3: an unreachable RPC proves nothing either way,
// and must never be stored or read as an integrity violation.
void test("an unreachable chain is UNVERIFIABLE, not a mismatch", async () => {
  const h = proofHarness({ failRead: true });
  const ref = (await h.service.prepareDeliveryInspected(tx, A, B))!;
  const row = h.versions.find((version) => version.id === ref.id)!;
  Object.assign(row, {
    transactionStatus: "CONFIRMED",
    transactionHash: hashOf("tx"),
    contractAddress: "0xRegistry",
  });

  const result = await h.service.verify(
    { kind: "deliveries", versionId: ref.id },
    verifier,
  );
  assert.equal(result.verification?.dataResult, "UNVERIFIABLE");
  assert.equal(result.verificationStatus, "FAILED");
  assert.equal(result.verification?.onChainHash, null);
});

// A node the chain view could not check has to say which of the two it is:
// nothing anchored yet, or a check that failed.
void test("a chain pass labels proofs that were never anchored instead of leaving them silent", async () => {
  const h = proofHarness();
  await h.service.prepareDeliveryInspected(tx, A, B);
  // The chain view is scoped by the principal, and the harness only answers for school C.
  const chain = await h.service.chain(
    { mealAllocationId: A },
    { verify: true },
    { ...verifier, schoolId: C },
  );
  const pending = chain.nodes.filter(
    (node) => node.transactionStatus !== "CONFIRMED",
  );
  assert.ok(pending.length > 0);
  for (const node of pending) {
    assert.equal(node.verification?.dataResult, "PENDING");
    // Not a verification pass, so it must not read as verified anywhere.
    assert.equal(node.verification?.live, false);
  }
});

void test("verify hides versions outside the school scope", async () => {
  const service = createBlockchainProofService({
    policy: alwaysRecord,
    connect: () => Promise.resolve({} as never),
    repository: {
      findVersion: (_db: unknown, _k: string, _id: string, scope: unknown) => {
        assert.deepEqual(scope, { schoolId: verifier.schoolId });
        return Promise.resolve(null);
      },
    } as never,
    enabled: () => true,
    // Verification needs a readable contract; without one the 409 comes first and
    // the test would depend on the machine's own blockchain settings.
    chain: { contractAddress: () => "0xRegistry" } as never,
  });
  await assert.rejects(
    () => service.verify({ kind: "deliveries", versionId: A }, verifier),
    { statusCode: 404, message: "Không tìm thấy bằng chứng blockchain" },
  );
});

function sampleTx(existing: boolean, disposed: boolean) {
  const principal = {
    ...testStaff,
    role: "SCHOOL_KITCHEN_STAFF",
    permissions: ["retained_sample.create", "retained_sample.dispose"],
  };
  const sample = {
    id: C,
    cookingBatchId: B,
    dishId: A,
    recordedByUserId: B,
    sampledAt: new Date(Date.now() - 48 * 3600000),
    quantity: new Prisma.Decimal("100"),
    unit: "g",
    storageLocation: "Tủ 1 – Ngăn 1",
    photoPublicId: null,
    photoHash: null,
    storageUnitId: C,
    storageUnit: { name: "Tủ 1" },
    status: disposed ? "DISPOSED" : "STORED",
    disposedAt: disposed ? new Date(Date.now() - 3600000) : null,
    disposalNote: disposed ? "Hết hạn" : null,
    createdAt: at,
    updatedAt: at,
    CookingBatch: {
      batchCode: "B-1",
      schoolMeal: { code: "LUNCH", name: "Bữa trưa" },
      BatchGroup: { id: A, batchCode: "G-1" },
    },
    CookingBatchDish: { plannedPortions: 10, Dish: { name: "Cơm" } },
  };
  const client = {
    $queryRaw: () => Promise.resolve([]),
    user: {
      findUnique: () =>
        Promise.resolve({
          ...principal,
          status: "ACTIVE",
          Role: {
            code: principal.role,
            type: "SCHOOL",
            rolePermissions: principal.permissions.map((code) => ({
              permission: { code, isActive: true },
            })),
          },
          permissionDenials: [],
        }),
    },
    school: { findUnique: () => Promise.resolve({ status: "ACTIVE" }) },
    measurementUnitAlias: {
      findUnique: () =>
        Promise.resolve({
          unit: { id: A, symbol: "g", group: "MASS", status: "ACTIVE" },
        }),
    },
    cookingBatch: {
      findFirst: () =>
        Promise.resolve({
          id: B,
          status: "COMPLETED",
          completedAt: new Date(Date.now() - 72 * 3600000),
          dishes: [{ dishId: A }],
        }),
    },
    retainedFoodSample: {
      findUnique: () => Promise.resolve(existing ? sample : null),
      findFirst: ({ where }: { where: { storageUnitId?: string } }) =>
        Promise.resolve(where.storageUnitId ? null : sample),
      create: () => Promise.resolve(sample),
      update: () => Promise.resolve({ ...sample, status: "DISPOSED" }),
      count: () => Promise.resolve(0),
    },
    sampleStorageUnit: {
      findFirst: () =>
        Promise.resolve({
          id: C,
          name: "Tủ 1",
          status: "ACTIVE",
          capacity: 40,
          compartmentCount: 3,
          currentUsage: 0,
        }),
    },
    foodSafetyIncident: { findFirst: () => Promise.resolve(null) },
  };
  const db = {
    $transaction: <T>(operation: (c: typeof client) => Promise<T>) =>
      operation(client),
  };
  const calls: string[] = [];
  const scheduled: unknown[] = [];
  const service = createRetainedSampleService(
    undefined,
    () => Promise.resolve(db as never),
    {
      prepareSampleStored: (_tx, id, actorId) => {
        calls.push(`stored:${id}:${actorId}`);
        return Promise.resolve({ kind: "retained-samples", id: "v1" });
      },
      prepareSampleDisposed: (_tx, id, actorId) => {
        calls.push(`disposed:${id}:${actorId}`);
        return Promise.resolve({ kind: "retained-samples", id: "v2" });
      },
      scheduleAnchor: (ref) => {
        scheduled.push(ref);
      },
    },
  );
  return { service, principal, sample, calls, scheduled };
}

void test("sample create and dispose prepare a version once and schedule it after commit", async () => {
  const fresh = sampleTx(false, false);
  const input = {
    quantity: "100",
    unit: "g",
    storageUnitId: C,
    storageLocation: "Ngăn 1",
    sampledAt: new Date(Date.now() - 3600000),
  };
  const created = await fresh.service.create(B, input, fresh.principal);
  assert.equal(created.created, true);
  assert.deepEqual(fresh.calls, [`stored:${C}:${fresh.principal.id}`]);
  assert.deepEqual(fresh.scheduled, [{ kind: "retained-samples", id: "v1" }]);

  const replay = sampleTx(true, false);
  await replay.service.create(
    B,
    { ...input, sampledAt: replay.sample.sampledAt },
    replay.principal,
  );
  assert.deepEqual(replay.calls, []);
  assert.deepEqual(replay.scheduled, [null]);

  const dispose = sampleTx(false, false);
  const disposal = {
    disposedAt: new Date(Date.now() - 60000),
    disposalNote: "Hết hạn",
  };
  await dispose.service.dispose(C, disposal, dispose.principal);
  assert.deepEqual(dispose.calls, [`disposed:${C}:${dispose.principal.id}`]);
  assert.deepEqual(dispose.scheduled, [{ kind: "retained-samples", id: "v2" }]);

  const again = sampleTx(false, true);
  await again.service.dispose(
    C,
    {
      disposedAt: again.sample.disposedAt!,
      disposalNote: again.sample.disposalNote!,
    },
    again.principal,
  );
  assert.deepEqual(again.calls, []);
});

void test("a stored sample is sealed: different data is rejected, a second disposal too", async () => {
  const stored = sampleTx(true, false);
  await assert.rejects(
    () =>
      stored.service.create(
        B,
        {
          quantity: "200",
          unit: "g",
          storageUnitId: C,
          storageLocation: "Ngăn 1",
          sampledAt: stored.sample.sampledAt,
        },
        stored.principal,
      ),
    { statusCode: 409, message: SEALED_MESSAGE, code: SEALED_CODE },
  );
  assert.deepEqual(stored.calls, []);

  const disposed = sampleTx(false, true);
  await assert.rejects(
    () =>
      disposed.service.dispose(
        C,
        { disposedAt: new Date(Date.now() - 1000), disposalNote: "Khác" },
        disposed.principal,
      ),
    { statusCode: 409, message: "Mẫu đã tiêu hủy." },
  );
  assert.deepEqual(disposed.calls, []);
});

// specs/weekly-delivery-day-edit FR-005: NCC đổi nguồn/biển số sau khi đã khai báo thì khai báo lại.
void test("redeclaration chains a new declaration version to the previous one", async () => {
  const h = proofHarness();
  assert.equal(await h.service.prepareDeliveryRedeclared(tx, A, C), null);
  const first = await h.service.prepareDeliveryDeclared(tx, A, C);
  const second = await h.service.prepareDeliveryRedeclared(tx, A, C);
  assert.equal(second?.kind, "delivery-declarations");
  const [v1, v2] = h.versions;
  assert.equal(v1.id, first?.id);
  assert.equal(v2.id, second?.id);
  assert.equal((v2 as unknown as { version: number }).version, 2);
  assert.equal(
    (v2 as unknown as { previousVersionId: string }).previousVersionId,
    v1.id,
  );
  assert.equal((v2.snapshot as { type: string }).type, "DELIVERY_DECLARED");
  const disabled = proofHarness({ enabled: false });
  assert.equal(
    await disabled.service.prepareDeliveryRedeclared(tx, A, C),
    null,
  );
});

void test("dispatch declaration is anchored once and linked from the inspection", async () => {
  const h = proofHarness();
  const declared = await h.service.prepareDeliveryDeclared(tx, A, C);
  assert.equal(declared?.kind, "delivery-declarations");
  assert.equal(await h.service.prepareDeliveryDeclared(tx, A, C), null);
  const declaration = h.versions[0];
  const payload = declaration.snapshot as {
    type: string;
    declaredByUserId: string;
    declaredAt: string;
    vehiclePlate: string;
    items: { quantity: string; lots: { quantity: string }[] }[];
  };
  assert.equal(payload.type, "DELIVERY_DECLARED");
  assert.equal(payload.declaredByUserId, C);
  assert.equal(payload.declaredAt, at.toISOString());
  assert.equal(payload.vehiclePlate, "29A-12345");
  assert.equal(payload.items[0].quantity, "6.100");
  assert.equal(declaration.payloadVersion, 1);

  await h.service.prepareDeliveryInspected(tx, A, B);
  const inspection = h.versions[1];
  assert.equal(inspection.payloadVersion, 3);
  assert.equal(
    (inspection.snapshot as { declarationHash: string }).declarationHash,
    declaration.dataHash,
  );
  // v3 pins the hash to the proof row it came from (specs/blockchain-hash-include).
  assert.equal(
    (inspection.snapshot as { declarationProofId: string }).declarationProofId,
    declaration.id,
  );

  // Both verify; the inspection also reports the business cross-check.
  await h.service.anchorVersion(declared);
  const declarationCheck = await h.service.verify(
    { kind: "delivery-declarations", versionId: declared.id },
    verifier,
  );
  assert.equal(declarationCheck.verificationStatus, "VERIFIED");
  await h.service.anchorVersion({ kind: "deliveries", id: inspection.id });
  const inspectionCheck = await h.service.verify(
    { kind: "deliveries", versionId: inspection.id },
    verifier,
  );
  assert.equal(inspectionCheck.verificationStatus, "VERIFIED");
  assert.match(
    inspectionCheck.verificationResult ?? "",
    /Khớp khai báo giao hàng của NCC/,
  );

  // Changing the vehicle plate breaks the declaration, whose hash it fixed.
  h.deliveryRow.vehiclePlate = "30A-00000";
  const edited = await h.service.verify(
    { kind: "delivery-declarations", versionId: declared.id },
    verifier,
  );
  assert.equal(edited.verificationStatus, "MISMATCH");
  assert.match(edited.verificationResult ?? "", /vehiclePlate/);
});

void test("meal distribution is one proof per school-day, linked to its cooking batches", async () => {
  const h = proofHarness();
  await h.service.prepareCookingCompleted(tx, B, B);
  const cookingHash = h.versions[0].dataHash;
  const ref = await h.service.prepareMealDistributed(tx, C, "2026-11-15", B);
  assert.equal(ref?.kind, "meal-distributions");
  assert.equal(
    await h.service.prepareMealDistributed(tx, C, "2026-11-15", B),
    null,
  );
  const proof = h.versions[1];
  assert.equal(proof.recordId, `${C}:2026-11-15`);
  const payload = proof.snapshot as {
    type: string;
    totalPortions: number;
    distributedAt: string;
    batches: { cookingBatchId: string; cookingCompletedHash: string }[];
  };
  assert.equal(payload.type, "MEAL_DISTRIBUTED");
  assert.equal(payload.totalPortions, 8);
  assert.equal(payload.distributedAt, at.toISOString());
  assert.equal(payload.batches[0].cookingCompletedHash, cookingHash);

  // The cooking source is only PREPARED: the distribution waits instead of anchoring (G3).
  await h.service.anchorVersion(ref);
  assert.equal(h.versions[1].transactionStatus, "PREPARED");
  assert.match(h.versions[1].lastError ?? "", /Chờ bằng chứng nguồn/);
  await h.service.anchorVersion({
    kind: "cooking-batches",
    id: h.versions[0].id,
  });
  await h.service.anchorVersion(ref);
  const ok = await h.service.verify(
    { kind: "meal-distributions", versionId: ref.id },
    verifier,
  );
  assert.equal(ok.verificationStatus, "VERIFIED");
  assert.equal(
    ok.verificationResult,
    "Dữ liệu khớp với bản ghi trên blockchain",
  );

  // Serving more portions than the batch planned is reported, not hidden.
  const busy = proofHarness();
  busy.distribution[0].mealAllocationBatches[0].allocatedPortions = 12;
  const busyRef = await busy.service.prepareMealDistributed(
    tx,
    C,
    "2026-11-15",
    B,
  );
  await busy.service.anchorVersion(busyRef!);
  const over = await busy.service.verify(
    { kind: "meal-distributions", versionId: busyRef!.id },
    verifier,
  );
  assert.equal(over.verificationStatus, "VERIFIED");
  assert.match(over.verificationResult ?? "", /vượt số suất của mẻ: .*12\/10/);

  const disabled = proofHarness({ enabled: false });
  assert.equal(
    await disabled.service.prepareMealDistributed(tx, C, "2026-11-15", B),
    null,
  );
  assert.equal(await disabled.service.prepareDeliveryDeclared(tx, A, C), null);
});

void test("TC19-7: a backfilled school meal preserves the cooking and distribution payload bytes", () => {
  const batch = {
    id: B,
    batchCode: "B-1",
    batchGroupId: A,
    menuDayId: C,
    schoolMeal: { code: "LUNCH" },
    cookingModeApplied: "COMBINE_LOTS",
    plannedPortions: 10,
    completedAt: at,
    completedByUserId: B,
    dishes: [{ dishId: A, plannedPortions: 10 }],
    lots: [],
  };
  const schoolMeal = { code: "LUNCH", name: "Bữa trưa mới" };
  const legacyCooking = buildCookingCompletedPayload(batch);
  const backfilledCooking = buildCookingCompletedPayload({
    ...batch,
    schoolMeal,
  });
  assert.equal(
    JSON.stringify(backfilledCooking),
    JSON.stringify(legacyCooking),
  );
  assert.equal(hashPayload(backfilledCooking), hashPayload(legacyCooking));
  assert.equal(
    buildCookingCompletedPayload({
      ...batch,
      schoolMeal: { code: "MEAL_3" },
    }).mealType,
    "MEAL_3",
  );

  const [allocation] = proofHarness().distribution;
  const distribution = {
    schoolId: C,
    date: "2026-11-15",
    allocations: [allocation],
    cookingCompletedHash: () => hashPayload(legacyCooking),
  };
  const legacyDistribution = buildMealDistributedPayload(distribution);
  const backfilledDistribution = buildMealDistributedPayload({
    ...distribution,
    allocations: [
      {
        ...allocation,
        DailyMealPortion: { ...allocation.DailyMealPortion, schoolMeal },
      },
    ],
  });
  assert.equal(
    JSON.stringify(backfilledDistribution),
    JSON.stringify(legacyDistribution),
  );
  assert.equal(
    hashPayload(backfilledDistribution),
    hashPayload(legacyDistribution),
  );
});

void test("TCC-7: each confirmed meal seals a new version of the school-day distribution", async () => {
  const h = proofHarness();
  const D = "44444444-4444-4444-8444-444444444444";
  const date = "2026-11-15";
  // Lunch confirmed → version 1 with lunch only.
  const lunch = await h.service.prepareMealDistributed(tx, C, date, B);
  assert.ok(lunch);
  // Confirming nothing new adds no version.
  assert.equal(await h.service.prepareMealDistributed(tx, C, date, B), null);

  // Afternoon meal confirmed → version 2 covering both meals, linked to v1.
  h.distribution.push({
    id: D,
    dailyMealPortionId: D,
    distributedAt: at,
    distributedByUserId: B,
    DailyMealPortion: {
      classId: A,
      schoolMeal: { code: "AFTERNOON" },
      totalPortions: 5,
    },
    mealAllocationBatches: [
      { cookingBatchId: B, dishId: A, allocatedPortions: 5 },
    ],
  });
  const afternoon = await h.service.prepareMealDistributed(tx, C, date, B);
  assert.ok(afternoon);
  assert.equal(await h.service.prepareMealDistributed(tx, C, date, B), null);

  const proofs = h.versions.filter((v) => v.kind === "meal-distributions");
  assert.equal(proofs.length, 2);
  const [v1, v2] = proofs;
  assert.equal(v1.version, 1);
  assert.equal(v1.previousVersionId, null);
  assert.equal(v2.version, 2);
  assert.equal(v2.previousVersionId, v1.id);
  const meals = (version: (typeof proofs)[number]) =>
    (
      version.snapshot as { allocations: { mealType: string }[] }
    ).allocations.map((a) => a.mealType);
  assert.deepEqual(meals(v1), ["LUNCH"]);
  assert.deepEqual(meals(v2).sort(), ["AFTERNOON", "LUNCH"]);
  assert.equal((v2.snapshot as { totalPortions: number }).totalPortions, 13);

  // TC19-8: a third meal has a relation and no legacy enum value.
  const E = "55555555-5555-4555-8555-555555555555";
  h.distribution.push({
    id: E,
    dailyMealPortionId: E,
    distributedAt: at,
    distributedByUserId: B,
    DailyMealPortion: {
      classId: A,
      schoolMeal: { code: "MEAL_3" },
      totalPortions: 4,
    },
    mealAllocationBatches: [
      { cookingBatchId: B, dishId: A, allocatedPortions: 4 },
    ],
  });
  const third = await h.service.prepareMealDistributed(tx, C, date, B);
  assert.ok(third);
  assert.equal(await h.service.prepareMealDistributed(tx, C, date, B), null);
  const v3 = h.versions.find((v) => v.id === third.id)!;
  assert.equal(v3.version, 3);
  assert.equal(v3.previousVersionId, v2.id);
  assert.equal(v3.payloadVersion, v2.payloadVersion);
  assert.deepEqual(meals(v3).sort(), ["AFTERNOON", "LUNCH", "MEAL_3"]);

  // The older version still verifies after the later meal was added.
  await h.service.anchorVersion(lunch);
  await h.service.anchorVersion(afternoon);
  await h.service.anchorVersion(third);
  for (const ref of [lunch, afternoon, third]) {
    const check = await h.service.verify(
      { kind: "meal-distributions", versionId: ref.id },
      verifier,
    );
    assert.equal(check.verificationStatus, "VERIFIED", ref.id);
  }
});

void test("TC19-8 / TC19-42: grade meals preserve codes and resolve display names", async () => {
  const repository = createBlockchainProofRepository();
  const base = {
    id: A,
    status: "DISTRIBUTED",
    distributedAt: at,
    mealAllocationBatches: [],
  };
  const portion = {
    mealDate: at,
    totalPortions: 8,
    Class: {
      schoolId: C,
      name: "3A",
      gradeId: B,
      grade: { name: "Khối 3" },
      School: { name: "Trường A" },
    },
  };
  const third = {
    ...base,
    DailyMealPortion: {
      ...portion,
      schoolMeal: { code: "MEAL_3" },
    },
  };
  const catalog = [
    { schoolId: C, code: "MEAL_3", name: "Bữa phụ sáng", deletedAt: null },
    { schoolId: C, code: "LUNCH", name: "Bữa trưa cũ", deletedAt: at },
    { schoolId: A, code: "MEAL_3", name: "Bữa khác trường", deletedAt: null },
  ];
  const mealQueries: Prisma.SchoolMealFindManyArgs[] = [];
  const queries: Prisma.MealAllocationFindManyArgs[] = [];
  const db = {
    mealAllocation: {
      findMany: (query: Prisma.MealAllocationFindManyArgs) => {
        queries.push(query);
        return Promise.resolve(
          queries.length === 1
            ? [
                third,
                {
                  ...base,
                  DailyMealPortion: {
                    ...portion,
                    schoolMeal: { code: "LUNCH" },
                  },
                },
              ]
            : [
                {
                  ...third,
                  DailyMealPortion: {
                    ...portion,
                    schoolMeal: (
                      query.where?.DailyMealPortion as {
                        schoolMeal: { code: string };
                      }
                    ).schoolMeal,
                  },
                },
              ],
        );
      },
    },
    schoolMeal: {
      findMany: (query: Prisma.SchoolMealFindManyArgs) => {
        mealQueries.push(query);
        assert.equal(query.where?.deletedAt, undefined);
        return Promise.resolve(
          catalog.filter((row) =>
            query.where?.OR?.some(
              (filter) =>
                filter.schoolId === row.schoolId &&
                (filter.code as { in: string[] }).in.includes(row.code),
            ),
          ),
        );
      },
    },
    blockchainProof: { findMany: () => Promise.resolve([]) },
  } as unknown as PrismaClient;
  const service = createBlockchainProofService({
    policy: alwaysRecord,
    connect: () => Promise.resolve(db),
    repository,
    enabled: () => false,
  });
  const principal = { ...verifier, schoolId: C };
  const date = "2026-11-15";
  const groups = await service.gradeMeals({ date }, principal);
  assert.equal(mealQueries.length, 1);
  assert.deepEqual(
    groups.map(({ key, mealType, mealName }) => [key, mealType, mealName]),
    [
      [`${B}:LUNCH`, "LUNCH", "Bữa trưa cũ"],
      [`${B}:MEAL_3`, "MEAL_3", "Bữa phụ sáng"],
    ],
  );
  const gradeChain = (mealType: string) =>
    service.gradeChain(
      { gradeId: B },
      { date, mealType, verify: false },
      principal,
    );
  const thirdChain = await gradeChain("MEAL_3");
  assert.equal(thirdChain.meal.mealType, "MEAL_3");
  assert.equal(thirdChain.meal.mealName, "Bữa phụ sáng");
  const scope = {
    mealDate: new Date(`${date}T00:00:00.000Z`),
    Class: { gradeId: B, schoolId: C },
  };
  assert.deepEqual(queries[1].where?.DailyMealPortion, {
    ...scope,
    schoolMeal: { code: "MEAL_3" },
  });
  for (const [mealType, mealName] of [
    ["LUNCH", "Bữa trưa cũ"],
    ["AFTERNOON", null],
  ] as const) {
    const chain = await gradeChain(mealType);
    assert.equal(chain.meal.mealName, mealName);
    assert.deepEqual(queries.at(-1)?.where?.DailyMealPortion, {
      ...scope,
      schoolMeal: { code: mealType },
    });
  }
});

void test("TC19-9: both grade chain queries validate school meal codes", () => {
  const date = "2026-11-15";
  for (const validate of [
    validateGradeChainQuery,
    validatePublicGradeChainQuery,
  ]) {
    for (const mealType of ["MEAL_3", "LUNCH", "A".repeat(40)])
      assert.equal(validate({ date, mealType }).mealType, mealType);
    for (const mealType of ["meal_3", "", "A".repeat(41)]) {
      assert.throws(() => validate({ date, mealType }), {
        statusCode: 400,
        fields: [{ field: "mealType", message: "Mã bữa ăn không hợp lệ" }],
      });
    }
  }
});

void test("chain links match, break on a tampered reference and skip unanchored ones", async () => {
  const h = proofHarness();
  await h.service.prepareDeliveryDeclared(tx, A, C);
  await h.service.prepareDeliveryInspected(tx, A, B);
  await h.service.prepareCookingCompleted(tx, B, B);
  await h.service.prepareSampleStored(tx, C, B);
  await h.service.prepareMealDistributed(tx, C, "2026-11-15", B);
  const lots = new Map([[C, A]]);
  const statuses = () =>
    [...linkChecks(h.versions, lots).values()].flat().map((l) => l.status);
  assert.deepEqual(statuses(), ["MATCH", "MATCH", "MATCH", "MATCH"]);

  const cooking = h.versions[2].snapshot as {
    lots: { deliveryInspectionHash: string | null }[];
  };
  cooking.lots[0].deliveryInspectionHash = hashOf("f");
  assert.deepEqual(statuses(), ["MATCH", "MISMATCH", "MATCH", "MATCH"]);
  cooking.lots[0].deliveryInspectionHash = null;
  assert.deepEqual(statuses(), ["MATCH", "NOT_LINKED", "MATCH", "MATCH"]);
});

void test("links pin the referenced source version and report its state", async () => {
  const h = proofHarness();
  await h.service.prepareDeliveryDeclared(tx, A, C);
  await h.service.prepareDeliveryInspected(tx, A, B);
  await h.service.prepareCookingCompleted(tx, B, B);
  const lots = new Map([[C, A]]);
  const links = () => [...linkChecks(h.versions, lots).values()].flat();

  // An unanchored source reads MATCH but its state says PENDING, never "on-chain".
  assert.deepEqual(
    links().map((l) => [l.status, l.sourceState]),
    [
      ["MATCH", "PENDING"],
      ["MATCH", "PENDING"],
    ],
  );
  await h.service.anchorVersion({
    kind: "delivery-declarations",
    id: h.versions[0].id,
  });
  const declaration = links()[0];
  assert.equal(declaration.field, "declarationHash");
  assert.equal(declaration.status, "MATCH");
  assert.equal(declaration.sourceState, "CONFIRMED");
  assert.equal(declaration.result, "MATCH");
  assert.equal(declaration.sourceKind, "delivery-declarations");
  assert.equal(declaration.sourceProofId, h.versions[0].id);
  assert.equal(declaration.sourceVersion, 1);
  assert.equal(declaration.supersededBy, null);
  // No pass has read the chain yet, so nothing may claim it was checked.
  assert.equal(declaration.live, false);
  assert.equal(declaration.sourceOnChainHash, null);

  // AC14: a newer source version must not break a link anchored to an older one.
  // Simulate a corrected inspection: a second version of the same delivery.
  const inspection = h.versions[1];
  h.versions.push({
    ...inspection,
    id: hashOf("9"),
    version: 2,
    dataHash: hashOf("8"),
    snapshot: { ...(inspection.snapshot as object), outcome: "REJECTED" },
  });
  const cookingLink = links().find((l) =>
    l.field.endsWith("deliveryInspectionHash"),
  );
  assert.deepEqual(cookingLink?.status, "MATCH");
  // The old `status` only says the pinned hash matches the stored copy. `result` adds
  // what that is worth: this source has not reached the chain yet, so the link is not
  // proved — it is merely consistent with the database.
  assert.equal(cookingLink?.result, "SOURCE_PENDING");
  // The correction is reported beside the link, and does not break it.
  assert.deepEqual(cookingLink?.supersededBy, {
    proofId: hashOf("9"),
    version: 2,
  });

  // A pinned reference whose row is gone from the chain reads MISSING.
  const cooking = h.versions[2].snapshot as {
    lots: { inspectionProofId: string }[];
  };
  cooking.lots[0].inspectionProofId = hashOf("7");
  assert.deepEqual(
    links()
      .filter((l) => l.field.endsWith("deliveryInspectionHash"))
      .map((l) => [l.status, l.sourceState, l.result]),
    [["MISMATCH", "MISSING", "SOURCE_MISSING"]],
  );
});

// specs/blockchain-verification: the pinned hash is checked against the source
// proof's hash in the contract. Comparing the stored copies instead would let two
// copies tampered to agree with each other read as a valid link.
void test("a verified chain pass breaks a link whose source hash on chain differs", async () => {
  const h = proofHarness();
  const declaration = (await h.service.prepareDeliveryDeclared(tx, A, C))!;
  const inspection = (await h.service.prepareDeliveryInspected(tx, A, B))!;
  await h.service.anchorVersion(declaration);
  await h.service.anchorVersion(inspection);

  const scoped = { ...verifier, schoolId: C };
  const intactPass = await h.service.chain(
    { mealAllocationId: A },
    { verify: true },
    scoped,
  );
  const linkOf = (chain: typeof intactPass) =>
    chain.nodes
      .flatMap((currentNode) => currentNode.links)
      .find((currentLink) => currentLink.field === "declarationHash");
  assert.equal(linkOf(intactPass)?.result, "MATCH");
  assert.equal(linkOf(intactPass)?.live, true);
  assert.equal(linkOf(intactPass)?.sourceOnChainHash, h.versions[0].dataHash);

  // The contract now holds a different hash for the source proof. The stored copies
  // still agree with each other, so only a chain read can catch this.
  h.onChain.set(proofRecordId(declaration.id), hashOf("rewritten"));
  const tampered = await h.service.chain(
    { mealAllocationId: A },
    { verify: true },
    scoped,
  );
  assert.equal(linkOf(tampered)?.result, "MISMATCH");
  assert.equal(tampered.verification.linkIntegrity.broken, 1);
  assert.equal(tampered.verification.chainResult, "INTEGRITY_VIOLATION");
});

void test("a chain pass without verify never claims a link was checked", async () => {
  const h = proofHarness();
  await h.service.prepareDeliveryDeclared(tx, A, C);
  await h.service.prepareDeliveryInspected(tx, A, B);
  const chain = await h.service.chain(
    { mealAllocationId: A },
    { verify: false },
    { ...verifier, schoolId: C },
  );
  for (const currentLink of chain.nodes.flatMap((n) => n.links)) {
    assert.equal(currentLink.live, false);
    assert.equal(currentLink.sourceOnChainHash, null);
  }
  // Nothing was read from the chain, so the chain cannot be called verified.
  assert.equal(chain.verification.chainResult, "UNVERIFIABLE");
});
void test("proofs anchored before source pinning still verify against today's data", async () => {
  const h = proofHarness();
  await h.service.prepareDeliveryInspected(tx, A, B);
  const row = h.versions[0];
  // Strip the row back to the v2 format it would have been anchored with.
  const old = { ...(row.snapshot as Record<string, unknown>) };
  delete old.declarationProofId;
  old.v = 2;
  Object.assign(row, {
    snapshot: old,
    dataHash: hashPayload(old as never),
    payloadVersion: 2,
  });
  await h.service.anchorVersion({ kind: "deliveries", id: row.id });
  const checked = await h.service.verify(
    { kind: "deliveries", versionId: row.id },
    verifier,
  );
  assert.equal(checked.verificationStatus, "VERIFIED");

  // The same holds for a v1 sample-disposal proof.
  await h.service.prepareCookingCompleted(tx, B, B);
  await h.service.anchorVersion({
    kind: "cooking-batches",
    id: h.versions[1].id,
  });
  await h.service.prepareSampleStored(tx, C, B);
  await h.service.anchorVersion({
    kind: "retained-samples",
    id: h.versions[2].id,
  });
  await h.service.prepareSampleDisposed(tx, C, A);
  const disposed = h.versions[3];
  const oldDisposed = { ...(disposed.snapshot as Record<string, unknown>) };
  delete oldDisposed.previousProofId;
  oldDisposed.v = 1;
  Object.assign(disposed, {
    snapshot: oldDisposed,
    dataHash: hashPayload(oldDisposed as never),
    payloadVersion: 1,
  });
  await h.service.anchorVersion({ kind: "retained-samples", id: disposed.id });
  const disposedCheck = await h.service.verify(
    { kind: "retained-samples", versionId: disposed.id },
    verifier,
  );
  assert.equal(disposedCheck.verificationStatus, "VERIFIED");
});

void test("a v4 cooking proof seals each dish name; a v3 proof re-hashes without it", async () => {
  const h = proofHarness();
  await h.service.prepareCookingCompleted(tx, B, B);
  const sealed = h.versions[0].snapshot as {
    v: number;
    dishes: { dishId: string; name: string }[];
  };
  assert.equal(sealed.v, 4);
  assert.deepEqual(
    sealed.dishes.map((dish) => dish.name),
    ["Thịt rim"],
  );
  await h.service.anchorVersion({
    kind: "cooking-batches",
    id: h.versions[0].id,
  });
  const ref = { kind: "cooking-batches" as const, versionId: h.versions[0].id };
  assert.equal(
    (await h.service.verify(ref, verifier)).verificationStatus,
    "VERIFIED",
  );

  // Renaming the dish row in place (a forged edit; real edits fork a new dish) is caught.
  h.batchRow.dishes[0].Dish.name = "Thịt rim (đã sửa)";
  const renamed = await h.service.verify(ref, verifier);
  assert.equal(renamed.verificationStatus, "MISMATCH");
  assert.match(renamed.verificationResult ?? "", /dishes/);
  assert.deepEqual(
    renamed.verification?.differences?.map((d) => [d.label, d.before, d.after]),
    [["Tên món", "Thịt rim", "Thịt rim (đã sửa)"]],
  );

  // A proof anchored in v3 never sealed the name, so it still re-hashes to its anchored bytes.
  const legacy = proofHarness();
  legacy.batchRow.dishes[0].Dish.name = "Thịt rim";
  await legacy.service.prepareCookingCompleted(tx, B, B);
  const row = legacy.versions[0];
  const old = structuredClone(row.snapshot) as {
    v: number;
    dishes: Record<string, unknown>[];
  };
  old.v = 3;
  for (const dish of old.dishes) delete dish.name;
  Object.assign(row, {
    snapshot: old,
    dataHash: hashPayload(old as never),
    payloadVersion: 3,
  });
  await legacy.service.anchorVersion({ kind: "cooking-batches", id: row.id });
  legacy.batchRow.dishes[0].Dish.name = "Tên khác";
  assert.equal(
    (
      await legacy.service.verify(
        { kind: "cooking-batches", versionId: row.id },
        verifier,
      )
    ).verificationStatus,
    "VERIFIED",
  );
});

void test("anchoring waits for a failed source and fails on a drifted one", async () => {
  // A FAILED source holds its downstream proof without counting an attempt.
  const h = proofHarness();
  await h.service.prepareDeliveryDeclared(tx, A, C);
  await h.service.prepareDeliveryInspected(tx, A, B);
  h.versions[0].transactionStatus = "FAILED";
  await h.service.anchorVersion({ kind: "deliveries", id: h.versions[1].id });
  assert.equal(h.versions[1].transactionStatus, "PREPARED");
  assert.match(h.versions[1].lastError ?? "", /nguồn đang lỗi gửi/);
  assert.equal(h.versions[1].attemptCount, 0);
  assert.equal(h.anchored.length, 0);

  // A confirmed source whose stored hash drifted from the reference: the chain decides.
  const drifted = proofHarness();
  await drifted.service.prepareDeliveryDeclared(tx, A, C);
  const declared = drifted.versions[0];
  await drifted.service.anchorVersion({
    kind: "delivery-declarations",
    id: declared.id,
  });
  await drifted.service.prepareDeliveryInspected(tx, A, B);
  // Only the DB row was edited; the chain still carries the referenced hash → anchor.
  declared.dataHash = hashOf("f");
  await drifted.service.anchorVersion({
    kind: "deliveries",
    id: drifted.versions[1].id,
  });
  assert.equal(drifted.versions[1].transactionStatus, "CONFIRMED");

  // The chain disagrees with the reference as well → the reference cannot be trusted.
  const wrong = proofHarness();
  await wrong.service.prepareDeliveryDeclared(tx, A, C);
  await wrong.service.anchorVersion({
    kind: "delivery-declarations",
    id: wrong.versions[0].id,
  });
  await wrong.service.prepareDeliveryInspected(tx, A, B);
  wrong.versions[0].dataHash = hashOf("f");
  wrong.onChain.set(proofRecordId(wrong.versions[0].id), hashOf("f"));
  await wrong.service.anchorVersion({
    kind: "deliveries",
    id: wrong.versions[1].id,
  });
  assert.equal(wrong.versions[1].transactionStatus, "FAILED");
  assert.match(
    wrong.versions[1].lastError ?? "",
    /Hash nguồn không khớp blockchain/,
  );

  // A deleted source row that is pinned can still be vouched for by the chain itself.
  const deleted = proofHarness();
  await deleted.service.prepareDeliveryDeclared(tx, A, C);
  await deleted.service.anchorVersion({
    kind: "delivery-declarations",
    id: deleted.versions[0].id,
  });
  await deleted.service.prepareDeliveryInspected(tx, A, B);
  const gone = deleted.versions.shift()!;
  assert.equal(deleted.onChain.get(proofRecordId(gone.id)), gone.dataHash);
  await deleted.service.anchorVersion({
    kind: "deliveries",
    id: deleted.versions[0].id,
  });
  assert.equal(deleted.versions[0].transactionStatus, "CONFIRMED");

  // Deleted, pinned, and never on chain: the reference cannot be trusted.
  const missing = proofHarness();
  await missing.service.prepareDeliveryDeclared(tx, A, C);
  missing.versions[0].transactionStatus = "CONFIRMED";
  await missing.service.prepareDeliveryInspected(tx, A, B);
  missing.versions.shift();
  await missing.service.anchorVersion({
    kind: "deliveries",
    id: missing.versions[0].id,
  });
  assert.equal(missing.versions[0].transactionStatus, "FAILED");
  assert.match(missing.versions[0].lastError ?? "", /Thiếu bằng chứng nguồn/);
});

void test("a meal chain ignores other meals' batches in the school-day distribution", async () => {
  const h = proofHarness();
  await h.service.prepareDeliveryDeclared(tx, A, C);
  await h.service.prepareDeliveryInspected(tx, A, B);
  await h.service.prepareCookingCompleted(tx, B, B);
  await h.service.prepareSampleStored(tx, C, B);
  await h.service.prepareMealDistributed(tx, C, "2026-11-15", B);
  const distribution = h.versions[4].snapshot as {
    batches: { cookingBatchId: string; cookingCompletedHash: string }[];
  };
  const own = distribution.batches[0];
  const D = "44444444-4444-4444-8444-444444444444";
  // Another class of the same batch, and an afternoon batch outside this chain.
  distribution.batches.push(
    { ...own },
    { cookingBatchId: D, cookingCompletedHash: hashOf("a") },
  );
  const lots = new Map([[C, A]]);
  const distributionLinks = (scope?: Set<string>) =>
    linkChecks(h.versions, lots, scope).get(h.versions[4].id) ?? [];

  assert.deepEqual(
    distributionLinks(new Set([B])).map((l) => [l.field, l.status]),
    [[`batches.${B}.cookingCompletedHash`, "MATCH"]],
  );
  // Without a scope every batch is still checked, one link per batch.
  assert.deepEqual(
    distributionLinks().map((l) => l.status),
    ["MATCH", "MISMATCH"],
  );
  // A tampered in-scope reference still breaks the chain.
  own.cookingCompletedHash = hashOf("f");
  assert.deepEqual(
    distributionLinks(new Set([B])).map((l) => l.status),
    ["MISMATCH"],
  );
});

void test("suppliers see only their own declarations and no other proof kind", async () => {
  const scopes: unknown[] = [];
  const service = createBlockchainProofService({
    policy: alwaysRecord,
    connect: () => Promise.resolve({} as never),
    repository: {
      listVersions: (_db: unknown, _k: string, _r: string, scope: unknown) => {
        scopes.push(scope);
        return Promise.resolve([]);
      },
    } as never,
    enabled: () => true,
  });
  const supplier = {
    ...testStaff,
    role: "INGREDIENT_SUPPLIER_STAFF",
    orgType: "SUPPLIER" as const,
    schoolId: null,
    supplierId: C,
    permissions: ["delivery.manage"],
  };
  await service.listVersions(
    { kind: "delivery-declarations", recordId: A },
    supplier,
  );
  assert.deepEqual(scopes, [{ supplierId: C }]);
  await assert.rejects(
    () => service.listVersions({ kind: "deliveries", recordId: A }, supplier),
    { statusCode: 403 },
  );
  await assert.rejects(
    () =>
      service.listVersions(
        { kind: "delivery-declarations", recordId: A },
        { ...supplier, permissions: ["delivery.view"] },
      ),
    { statusCode: 403 },
  );
  await service.listVersions(
    { kind: "delivery-declarations", recordId: A },
    verifier,
  );
  assert.deepEqual(scopes.at(-1), { schoolId: verifier.schoolId });
});

void test("chain API lists a meal's proofs in scope and flags a broken link", async () => {
  const h = proofHarness();
  await h.service.prepareDeliveryInspected(tx, A, B);
  await h.service.prepareCookingCompleted(tx, B, B);
  const subjects = {
    schoolId: C,
    date: "2026-11-15",
    cookingBatchIds: [B],
    sampleIds: [],
    deliveryIds: [A],
    lotDeliveries: new Map([[C, A]]),
    batchLots: new Map([[B, new Set([C])]]),
    meal: {
      gradeId: A,
      gradeName: "Khối 3",
      mealType: "LUNCH",
      mealName: null,
      portions: 30,
      status: "DISTRIBUTED",
      distributedAt: null,
      classes: [
        {
          id: A,
          className: "3A",
          portions: 30,
          status: "DISTRIBUTED",
          distributedAt: null,
        },
      ],
    },
    steps: {
      deliveries: [],
      cookingBatches: [],
      retainedSamples: [],
      distribution: { recordId: `${C}:2026-11-15`, date: "2026-11-15" },
    },
  };
  const seen: unknown[] = [];
  const service = createBlockchainProofService({
    policy: alwaysRecord,
    connect: () => Promise.resolve({} as never),
    repository: {
      chainSubjects: (_db: unknown, id: string, school: unknown) => {
        seen.push(school);
        return Promise.resolve(id === A ? subjects : null);
      },
      listChain: () => Promise.resolve(h.versions),
    } as never,
    enabled: () => false,
    // Chưa có hợp đồng để đọc (BC-08: chỉ điều này chặn kiểm chứng, không phải công tắc ghi).
    chain: { contractAddress: () => null } as never,
  });
  const chain = await service.chain(
    { mealAllocationId: A },
    { verify: false },
    verifier,
  );
  assert.deepEqual(seen, [verifier.schoolId]);
  assert.equal(chain.intact, true);
  // Steps and the meal header come back even for steps without a proof.
  assert.equal(chain.meal.classes[0].className, "3A");
  assert.equal(chain.mealAllocationId, A);
  assert.equal(chain.steps.distribution.recordId, `${C}:2026-11-15`);
  assert.deepEqual(
    chain.nodes.map((node) => [node.kind, node.links.map((l) => l.status)]),
    [
      ["deliveries", ["NOT_LINKED"]],
      ["cooking-batches", ["MATCH"]],
    ],
  );
  (
    h.versions[1].snapshot as { lots: { deliveryInspectionHash: string }[] }
  ).lots[0].deliveryInspectionHash = hashOf("f");
  assert.equal(
    (await service.chain({ mealAllocationId: A }, { verify: false }, verifier))
      .intact,
    false,
  );
  await assert.rejects(
    () => service.chain({ mealAllocationId: B }, { verify: false }, verifier),
    { statusCode: 404 },
  );
  // Verifying needs a contract to read and the verify permission.
  await assert.rejects(
    () => service.chain({ mealAllocationId: A }, { verify: true }, verifier),
    { statusCode: 409 },
  );
  await assert.rejects(
    () =>
      service.chain(
        { mealAllocationId: A },
        { verify: true },
        { ...verifier, permissions: ["traceability.view"] },
      ),
    { statusCode: 403 },
  );
});

void test("a chain with no proof at all is not reported as intact", async () => {
  // R2/R11 (BC-01): `nodes.every(...)` on an empty list is vacuously true, which used to
  // make a fully deleted or never-anchored chain report `intact: true`.
  const subjects = {
    schoolId: C,
    date: "2026-11-15",
    cookingBatchIds: [],
    sampleIds: [],
    deliveryIds: [],
    lotDeliveries: new Map(),
    batchLots: new Map<string, Set<string>>(),
    meal: {
      gradeId: A,
      gradeName: "Khối 3",
      mealType: "LUNCH",
      mealName: null,
      portions: 30,
      status: "DISTRIBUTED",
      distributedAt: null,
      classes: [],
    },
    steps: {
      deliveries: [],
      cookingBatches: [],
      retainedSamples: [],
      distribution: { recordId: `${C}:2026-11-15`, date: "2026-11-15" },
    },
  };
  const service = createBlockchainProofService({
    policy: alwaysRecord,
    connect: () => Promise.resolve({} as never),
    repository: {
      chainSubjects: (_db: unknown, id: string) =>
        Promise.resolve(id === A ? subjects : null),
      listChain: () => Promise.resolve([]),
    } as never,
    enabled: () => false,
  });
  const chain = await service.chain(
    { mealAllocationId: A },
    { verify: false },
    verifier,
  );
  assert.deepEqual(chain.nodes, []);
  assert.equal(chain.intact, false);
});

void test("BC-08: sealed steps without a proof say why, from the school's policy of that day", async () => {
  const days: string[] = [];
  const subjects = {
    schoolId: C,
    date: "2026-12-15",
    cookingBatchIds: [B],
    sampleIds: [],
    deliveryIds: [A],
    lotDeliveries: new Map(),
    batchLots: new Map<string, Set<string>>(),
    meal: {
      gradeId: A,
      gradeName: "Khối 3",
      mealType: "LUNCH",
      mealName: null,
      portions: 30,
      status: "DISTRIBUTED",
      distributedAt: null,
      classes: [],
    },
    steps: {
      deliveries: [
        {
          id: A,
          deliveryNo: "PG-1",
          supplierName: "NCC",
          status: "RECEIVED",
          vehiclePlate: null,
          // 23:00 UTC ngày 11/12 là sáng thứ Sáu 12/12 giờ Việt Nam: tuần còn bật.
          expectedArrivalAt: "2026-12-11T23:00:00.000Z",
          receivedAt: "2026-12-12T01:00:00.000Z",
        },
      ],
      cookingBatches: [
        {
          id: B,
          batchCode: "MN-1",
          status: "COMPLETED",
          dishes: ["Cơm"],
          plannedPortions: 30,
          allocatedPortions: 30,
          completedAt: "2026-12-15T04:00:00.000Z",
        },
        {
          id: C,
          batchCode: "MN-2",
          status: "COOKING",
          dishes: ["Canh"],
          plannedPortions: 30,
          allocatedPortions: 30,
          completedAt: null,
        },
      ],
      retainedSamples: [],
      distribution: { recordId: `${C}:2026-12-15`, date: "2026-12-15" },
    },
  };
  const service = createBlockchainProofService({
    policy: {
      decide: () => Promise.resolve({ record: true, policyId: null }),
      stateAt: (_db, school, day) => {
        assert.equal(school, C);
        days.push(day.toISOString().slice(0, 10));
        // Trường tắt từ thứ Hai 14/12.
        return Promise.resolve(day >= new Date("2026-12-14") ? "OFF" : "ON");
      },
    },
    connect: () => Promise.resolve({} as never),
    repository: {
      chainSubjects: () => Promise.resolve(subjects),
      listChain: () => Promise.resolve([]),
    } as never,
  });
  const chain = await service.chain(
    { mealAllocationId: A },
    { verify: false },
    verifier,
  );
  // The batch still cooking is not sealed, so it is not a gap.
  assert.deepEqual(
    chain.verification.coverage.gaps.map((gap) => [gap.kind, gap.reason]),
    [
      ["deliveries", "MISSING"],
      ["cooking-batches", "POLICY_OFF"],
    ],
  );
  assert.deepEqual(days.sort(), ["2026-12-12", "2026-12-15"]);
});

void test("BC-08: a batch using a lot from a week the school had off links to it as 'not recorded by policy'", async () => {
  const lot = "0b0b0b0b-0000-4000-8000-000000000001";
  const subjects = {
    schoolId: C,
    date: "2026-12-15",
    cookingBatchIds: [B],
    sampleIds: [],
    deliveryIds: [A],
    lotDeliveries: new Map([[lot, A]]),
    batchLots: new Map([[B, new Set([lot])]]),
    meal: {
      gradeId: A,
      gradeName: "Khối 3",
      mealType: "LUNCH",
      mealName: null,
      portions: 30,
      status: "DISTRIBUTED",
      distributedAt: null,
      classes: [],
    },
    steps: {
      deliveries: [
        {
          id: A,
          deliveryNo: "PG-1",
          supplierName: "NCC",
          status: "RECEIVED",
          vehiclePlate: null,
          // Thứ Sáu 12/12: tuần trường tắt.
          expectedArrivalAt: "2026-12-11T23:00:00.000Z",
          receivedAt: "2026-12-12T01:00:00.000Z",
        },
      ],
      cookingBatches: [],
      retainedSamples: [],
      distribution: { recordId: `${C}:2026-12-15`, date: "2026-12-15" },
    },
  };
  const batchRow = {
    id: B,
    kind: "cooking-batches",
    recordId: B,
    eventType: "COOKING_COMPLETED",
    version: 1,
    previousVersionId: null,
    dataHash: `0x${"1".repeat(64)}`,
    snapshot: {
      cookingBatchId: B,
      // Phiếu giao không có bằng chứng nên lúc niêm phong mẻ không có gì để ghim.
      lots: [{ ingredientLotId: lot, deliveryInspectionHash: null }],
    },
    hashAlgorithm: "KECCAK-256",
    changeReason: null,
    transactionStatus: "PREPARED",
    transactionHash: null,
    blockNumber: null,
    networkName: "localhost",
    contractAddress: null,
    recordedAt: null,
    lastError: null,
    verificationStatus: "NOT_VERIFIED",
    verificationResult: null,
    verifiedAt: null,
    createdAt: new Date("2026-12-15T05:00:00.000Z"),
  };
  const service = createBlockchainProofService({
    policy: {
      decide: () => Promise.resolve({ record: true, policyId: null }),
      // Tuần 08/12 tắt, từ 14/12 bật lại.
      stateAt: (_db, _school, day) =>
        Promise.resolve(day >= new Date("2026-12-14") ? "ON" : "OFF"),
    },
    connect: () => Promise.resolve({} as never),
    repository: {
      chainSubjects: () => Promise.resolve(subjects),
      listChain: () => Promise.resolve([batchRow]),
    } as never,
  });
  const chain = await service.chain(
    { mealAllocationId: A },
    { verify: false },
    verifier,
  );
  const link = chain.nodes[0].links.find((item) =>
    item.field.endsWith("deliveryInspectionHash"),
  );
  assert.equal(link?.result, "SOURCE_POLICY_OFF");
  assert.match(link?.reason ?? "", /theo chính sách của trường/);
  assert.equal(chain.verification.linkIntegrity.policyOff, 1);
  assert.equal(chain.verification.linkIntegrity.notLinked, 0);
});

void test("grade meals keep a school to its own grades", async () => {
  const queries: unknown[] = [];
  const service = createBlockchainProofService({
    policy: alwaysRecord,
    connect: () => Promise.resolve({} as never),
    repository: {
      listGradeMeals: (_db: unknown, query: unknown) => {
        queries.push(query);
        return Promise.resolve([]);
      },
      gradeChainSubjects: (_db: unknown, query: unknown) => {
        queries.push(query);
        return Promise.resolve(null);
      },
    } as never,
    enabled: () => false,
  });
  // A school cannot widen its scope with another schoolId.
  await service.gradeMeals({ date: "2026-11-16", schoolId: A }, verifier);
  const system = {
    ...verifier,
    orgType: "SYSTEM",
    schoolId: null,
  } as typeof verifier;
  await service.gradeMeals({ date: "2026-11-16", schoolId: A }, system);
  await service.gradeMeals({ date: "2026-11-16" }, system);
  await assert.rejects(
    () =>
      service.gradeChain(
        { gradeId: null },
        { date: "2026-11-16", mealType: "LUNCH", verify: false, schoolId: A },
        verifier,
      ),
    { statusCode: 404 },
  );
  assert.deepEqual(queries, [
    { date: "2026-11-16", schoolId: verifier.schoolId },
    { date: "2026-11-16", schoolId: A },
    { date: "2026-11-16", schoolId: null },
    {
      schoolId: verifier.schoolId,
      gradeId: null,
      date: "2026-11-16",
      mealType: "LUNCH",
    },
  ]);
  // Ungraded classes exist in every school, so the system must pick one.
  await assert.rejects(
    () =>
      service.gradeChain(
        { gradeId: null },
        { date: "2026-11-16", mealType: "LUNCH", verify: false },
        system,
      ),
    { statusCode: 400 },
  );
  await assert.rejects(
    () =>
      service.gradeMeals(
        { date: "2026-11-16" },
        { ...verifier, permissions: [] },
      ),
    { statusCode: 403 },
  );
});

void test("meal status sums up the classes of a grade", () => {
  assert.equal(mealStatus(["FINALIZED", "FINALIZED"]), "FINALIZED");
  assert.equal(mealStatus(["FINALIZED", "DISTRIBUTED"]), "DISTRIBUTED");
  assert.equal(mealStatus(["DISTRIBUTED", "ALLOCATED"]), "PARTIAL");
  assert.equal(mealStatus(["ALLOCATED", "CANCELLED"]), "ALLOCATED");
  assert.equal(mealStatus(["CANCELLED"]), "CANCELLED");
});

void test("public journey hides operational details and never saves a check", async () => {
  const h = proofHarness();
  const ref = await h.service.prepareCookingCompleted(tx, B, B);
  await h.service.anchorVersion(ref!);
  h.versions[0].lastError = "RPC down at https://rpc.example/key";
  const lunch = { date: "2026-11-15", mealType: "LUNCH" as const };

  const chain = await h.service.publicGradeChain(
    { schoolCode: "TH-DEMO", gradeId: A },
    { ...lunch, verify: true },
  );
  assert.equal(chain.nodes[0].verificationStatus, "VERIFIED");
  assert.deepEqual(h.saved, []);
  assert.equal(h.versions[0].verificationStatus, "NOT_VERIFIED");
  assert.equal(chain.nodes[0].lastError, null);
  assert.equal(chain.mealAllocationId, null);
  assert.equal(chain.meal.gradeName, "Khối 3");
  assert.equal(chain.steps.deliveries[0].vehiclePlate, null);
  assert.equal(chain.steps.deliveries[0].deliveryNo, null);
  assert.equal(chain.steps.deliveries[0].supplierName, "NCC A");
  assert.equal(chain.steps.cookingBatches[0].batchCode, null);

  // Staff checks are still saved.
  await h.service.gradeChain(
    { gradeId: A },
    { ...lunch, verify: true },
    { ...verifier, schoolId: C },
  );
  assert.equal(h.saved.length, 1);

  await assert.rejects(
    () =>
      h.service.publicGradeChain(
        { schoolCode: "khac", gradeId: A },
        { ...lunch, verify: false },
      ),
    { statusCode: 404 },
  );
  await assert.rejects(
    () =>
      h.service.publicGradeChain(
        { schoolCode: "TH-DEMO", gradeId: B },
        { ...lunch, verify: false },
      ),
    { statusCode: 404 },
  );
  const disabled = proofHarness({ contract: null });
  await assert.rejects(
    () =>
      disabled.service.publicGradeChain(
        { schoolCode: "TH-DEMO", gradeId: A },
        { ...lunch, verify: true },
      ),
    { statusCode: 409 },
  );
});

void test("lookup finds a proof by transaction hash or record id and matches the chain", async () => {
  const h = proofHarness();
  const ref = (await h.service.prepareDeliveryInspected(tx, A, B))!;
  await h.service.anchorVersion(ref);
  const sent = h.versions[0].transactionHash!;

  const byTransaction = await h.service.lookup({ hash: sent }, verifier);
  assert.equal(byTransaction.matchedBy, "TRANSACTION_HASH");
  assert.equal(byTransaction.verdict, "MATCH");
  assert.deepEqual(
    byTransaction.checks.map((c) => [c.key, c.status]),
    [
      ["snapshot", "PASS"],
      ["chain", "PASS"],
      ["transaction", "PASS"],
    ],
  );
  assert.equal(byTransaction.chainRecordId, proofRecordId(ref.id));
  assert.match(byTransaction.summary.title, /DL-1/);
  assert.equal(byTransaction.proof.transactionHash, sent);
  assert.equal("snapshot" in byTransaction, false);
  assert.doesNotMatch(
    JSON.stringify(byTransaction),
    /createdByUserId|lastError/,
  );

  const byRecord = await h.service.lookup(
    { hash: proofRecordId(ref.id) },
    verifier,
  );
  assert.equal(byRecord.matchedBy, "RECORD_ID");
  assert.equal(byRecord.proof.id, ref.id);
});

// specs/blockchain-verification: the three `checks` of lookup compare copies held
// inside the system. Only the shared core rebuilds the business data and compares it
// with the contract, so only it can see data changed after anchoring.
void test("lookup runs the shared verification core and never writes a result", async () => {
  const h = proofHarness();
  const ref = (await h.service.prepareDeliveryInspected(tx, A, B))!;
  await h.service.anchorVersion(ref);
  const row = h.versions.find((version) => version.id === ref.id)!;

  const clean = await h.service.lookup(
    { hash: row.transactionHash! },
    verifier,
  );
  assert.equal(clean.verification.dataResult, "MATCH");
  assert.equal(clean.verification.live, true);

  // Business data edited after anchoring: the stored copies still agree with each
  // other, so only the rebuild can catch it.
  h.deliveryRow.vehiclePlate = "30A-00000";
  const edited = await h.service.lookup(
    { hash: row.transactionHash! },
    verifier,
  );
  assert.equal(edited.verification.dataResult, "MISMATCH");
  assert.deepEqual(edited.verification.changedFields, ["vehiclePlate"]);
  h.deliveryRow.vehiclePlate = delivery().vehiclePlate;

  // Read-only: looking a proof up must not record a verification.
  assert.deepEqual(h.saved, []);
  assert.equal(row.verificationStatus, "NOT_VERIFIED");
});

void test("lookup does not call an unanchored proof a mismatch", async () => {
  const h = proofHarness();
  const ref = (await h.service.prepareDeliveryInspected(tx, A, B))!;
  const row = h.versions.find((version) => version.id === ref.id)!;
  const result = await h.service.lookup(
    { hash: proofRecordId(row.id) },
    verifier,
  );
  assert.equal(result.verification.dataResult, "PENDING");
  assert.equal(result.verification.live, false);
});
void test("lookup reports each failing layer as a mismatch", async () => {
  const build = async () => {
    const h = proofHarness();
    const ref = (await h.service.prepareDeliveryInspected(tx, A, B))!;
    await h.service.anchorVersion(ref);
    return { h, ref, sent: h.versions[0].transactionHash! };
  };
  const failing = (
    result: Awaited<
      ReturnType<typeof build>
    >["h"]["service"]["lookup"] extends (...args: never[]) => Promise<infer R>
      ? R
      : never,
  ) => result.checks.filter((c) => c.status === "FAIL").map((c) => c.key);

  const edited = await build();
  (edited.h.versions[0].snapshot as { vehiclePlate: string }).vehiclePlate =
    "99X-999";
  const snapshotResult = await edited.h.service.lookup(
    { hash: edited.sent },
    verifier,
  );
  assert.equal(snapshotResult.verdict, "MISMATCH");
  assert.deepEqual(failing(snapshotResult), ["snapshot"]);

  const swapped = await build();
  swapped.h.onChain.set(proofRecordId(swapped.ref.id), hashOf("e"));
  const chainResult = await swapped.h.service.lookup(
    { hash: swapped.sent },
    verifier,
  );
  assert.equal(chainResult.verdict, "MISMATCH");
  assert.deepEqual(failing(chainResult), ["chain"]);

  const absent = await build();
  absent.h.onChain.delete(proofRecordId(absent.ref.id));
  assert.deepEqual(
    failing(await absent.h.service.lookup({ hash: absent.sent }, verifier)),
    ["chain"],
  );

  const moved = await build();
  moved.h.txStates.set(moved.sent, {
    state: "mined",
    blockNumber: 99,
    toContract: true,
    event: {
      recordId: proofRecordId(moved.ref.id),
      dataHash: moved.h.versions[0].dataHash,
    },
  });
  const blockResult = await moved.h.service.lookup(
    { hash: moved.sent },
    verifier,
  );
  assert.equal(blockResult.verdict, "MISMATCH");
  assert.deepEqual(failing(blockResult), ["transaction"]);

  // R4 (BC-01): a transaction mined in the right block but confirming a different
  // record/hash — e.g. the transaction_hash column was swapped to point elsewhere — must
  // not pass just because the block number still matches what was stored.
  const retargeted = await build();
  retargeted.h.txStates.set(retargeted.sent, {
    state: "mined",
    blockNumber: 7,
    toContract: true,
    event: {
      recordId: proofRecordId(retargeted.ref.id),
      dataHash: hashOf("z"),
    },
  });
  const retargetedResult = await retargeted.h.service.lookup(
    { hash: retargeted.sent },
    verifier,
  );
  assert.equal(retargetedResult.verdict, "MISMATCH");
  assert.deepEqual(failing(retargetedResult), ["transaction"]);

  const wrongContract = await build();
  wrongContract.h.txStates.set(wrongContract.sent, {
    state: "mined",
    blockNumber: 7,
    toContract: false,
    event: {
      recordId: proofRecordId(wrongContract.ref.id),
      dataHash: wrongContract.h.versions[0].dataHash,
    },
  });
  const wrongContractResult = await wrongContract.h.service.lookup(
    { hash: wrongContract.sent },
    verifier,
  );
  assert.equal(wrongContractResult.verdict, "MISMATCH");
  assert.deepEqual(failing(wrongContractResult), ["transaction"]);

  const gone = await build();
  gone.h.txStates.delete(gone.sent);
  assert.deepEqual(
    failing(await gone.h.service.lookup({ hash: gone.sent }, verifier)),
    ["transaction"],
  );
});

void test("lookup never calls a missing chain a mismatch, and skips the chain before confirmation", async () => {
  const waiting = proofHarness({ failRead: true });
  const ref = (await waiting.service.prepareDeliveryInspected(tx, A, B))!;
  const recordId = proofRecordId(ref.id);
  const prepared = await waiting.service.lookup({ hash: recordId }, verifier);
  assert.equal(prepared.verdict, "NOT_ON_CHAIN");
  assert.deepEqual(
    prepared.checks.map((c) => c.status),
    ["PASS", "SKIPPED", "SKIPPED"],
  );

  const down = proofHarness({ failRead: true });
  const sentRef = (await down.service.prepareDeliveryInspected(tx, A, B))!;
  Object.assign(down.versions[0], {
    transactionStatus: "CONFIRMED",
    transactionHash: hashOf("a"),
    blockNumber: 7n,
  });
  down.txStates.set(hashOf("a"), {
    state: "mined",
    blockNumber: 7,
    toContract: true,
    event: {
      recordId: proofRecordId(sentRef.id),
      dataHash: down.versions[0].dataHash,
    },
  });
  const offline = await down.service.lookup(
    { hash: proofRecordId(sentRef.id) },
    verifier,
  );
  assert.equal(offline.verdict, "UNCHECKED");
  assert.equal(
    offline.checks.some((c) => c.status === "FAIL"),
    false,
  );

  const other = proofHarness();
  const otherRef = (await other.service.prepareDeliveryInspected(tx, A, B))!;
  await other.service.anchorVersion(otherRef);
  other.versions[0].networkName = "localhost";
  const elsewhere = await other.service.lookup(
    { hash: other.versions[0].transactionHash! },
    verifier,
  );
  assert.equal(elsewhere.verdict, "UNCHECKED");
});

void test("lookup answers 404 for an unknown hash and 403 without traceability access", async () => {
  const h = proofHarness();
  await h.service.prepareDeliveryInspected(tx, A, B);
  await assert.rejects(
    () => h.service.lookup({ hash: hashOf("9") }, verifier),
    { statusCode: 404 },
  );
  await assert.rejects(
    () =>
      h.service.lookup(
        { hash: hashOf("9") },
        { ...verifier, permissions: ["registration.view"] },
      ),
    { statusCode: 403 },
  );
});

void test("lookup links a cooking batch up to its delivery inspection", async () => {
  const h = proofHarness();
  h.mealNames.set(mealNameKey(B, "LUNCH"), "Bữa chính của trường");
  const inspected = (await h.service.prepareDeliveryInspected(tx, A, B))!;
  const cooking = (await h.service.prepareCookingCompleted(tx, B, B))!;
  await h.service.anchorVersion(inspected);
  await h.service.anchorVersion(cooking);
  const batch = h.versions.find((v) => v.kind === "cooking-batches")!;
  const result = await h.service.lookup(
    { hash: batch.transactionHash! },
    verifier,
  );
  assert.equal(result.summary.subtitle, "Bữa chính của trường");
  const upstream = result.related.filter((r) => r.relation === "UPSTREAM");
  assert.deepEqual(
    upstream.map((r) => r.kind),
    ["deliveries"],
  );
  assert.match(upstream[0].title, /DL-1/);
  assert.ok(upstream[0].transactionHash);
});

void test("lookup of a delivery shows which items were used, and where", async () => {
  const h = proofHarness();
  const ref = (await h.service.prepareDeliveryInspected(tx, A, B))!;
  await h.service.anchorVersion(ref);
  const sent = h.versions[0].transactionHash!;

  const unused = await h.service.lookup({ hash: sent }, verifier);
  assert.match(
    unused.summary.overview ?? "",
    /1 mặt hàng · 0 đã dùng · 1 chưa dùng/,
  );
  const items = unused.summary.sections[0].rows;
  assert.deepEqual(
    items.map((row) => row.usedBy),
    [[]],
  );

  h.usage.push({
    ingredientLotId: C,
    schoolId: C,
    dish: "Canh bí",
    batchCode: "B-9",
    mealType: "LUNCH",
    date: "2026-11-18",
  });
  h.mealNames.set(mealNameKey(C, "LUNCH"), "Bữa trưa");
  const used = await h.service.lookup({ hash: sent }, verifier);
  assert.match(
    used.summary.overview ?? "",
    /1 mặt hàng · 1 đã dùng · 0 chưa dùng/,
  );
  assert.deepEqual(used.summary.sections[0].rows[0].usedBy, [
    "Canh bí · mẻ B-9 · Bữa trưa 18/11/2026",
  ]);
});

const FOREIGN_SCHOOL = "00000000-0000-4000-8000-000000000099";

void test("trace search is board-only and school-scoped in the query", async () => {
  const h = proofHarness();
  const results = await h.service.traceSearch(
    { type: "delivery", q: "dl-1" },
    verifier,
  );
  assert.equal(results.length, 1);
  assert.equal(results[0].nodeType, "delivery");
  assert.equal(results[0].id, A);
  assert.match(results[0].title, /Phiếu giao DL-1/);
  assert.equal(results[0].subtitle, "NCC A");
  // Cán bộ dinh dưỡng (view + verify, không investigate) không còn gọi được.
  await assert.rejects(
    () =>
      h.service.traceSearch(
        { type: "delivery", q: "dl-1" },
        {
          ...verifier,
          permissions: ["traceability.view", "traceability.verify"],
        },
      ),
    { statusCode: 403 },
  );
  // Trường khác không thấy gì: lọc ngay trong câu truy vấn.
  assert.deepEqual(
    await h.service.traceSearch(
      { type: "delivery", q: "dl-1" },
      { ...verifier, schoolId: FOREIGN_SCHOOL },
    ),
    [],
  );
});

void test("trace from a lot climbs to its delivery and descends to classes with the impact scope", async () => {
  const h = proofHarness();
  const inspected = (await h.service.prepareDeliveryInspected(tx, A, B))!;
  const cooked = (await h.service.prepareCookingCompleted(tx, B, B))!;
  await h.service.anchorVersion(inspected);
  await h.service.anchorVersion(cooked);

  const result = await h.service.trace(
    { nodeType: "lot", id: C },
    { verify: false },
    verifier,
  );
  assert.match(result.root.label, /Lô L2/);
  assert.equal(result.upstream.suppliers[0].name, "NCC A");
  assert.equal(result.upstream.suppliers[0].deliveries[0].deliveryNo, "DL-1");
  const batch = result.downstream.batches[0];
  assert.equal(batch.batchCode, "B-1");
  assert.deepEqual(batch.lotIds, [C]);
  assert.equal(batch.samples[0].dishName, "Gà kho");
  assert.deepEqual(
    batch.classes.map((item) => item.className),
    ["3A"],
  );
  assert.deepEqual(result.impact, {
    suppliers: 1,
    deliveries: 1,
    lots: 1,
    batches: 1,
    dishes: 1,
    samples: 1,
    classes: 1,
    allocations: 1,
    portionsByDish: [{ dish: "Gà kho", portions: 8 }],
    meals: [{ date: "2026-11-15", mealType: "LUNCH", mealName: "Bữa trưa" }],
    seasoningMeals: [],
    truncated: false,
  });
  assert.deepEqual(result.proofs.map((proof) => proof.eventType).sort(), [
    "COOKING_COMPLETED",
    "DELIVERY_INSPECTED",
  ]);
  const cookingProof = result.proofs.find(
    (proof) => proof.eventType === "COOKING_COMPLETED",
  )!;
  assert.equal(cookingProof.links[0]?.status, "MATCH");
  assert.equal(result.verification, null);
  assert.deepEqual(result.truncated, []);

  // Không có quyền investigate: 403 dù có view.
  await assert.rejects(
    () =>
      h.service.trace(
        { nodeType: "lot", id: C },
        { verify: false },
        { ...verifier, permissions: ["traceability.view"] },
      ),
    { statusCode: 403 },
  );
  // Ngoài phạm vi trường: 404, cùng câu với "không tồn tại" để không lộ thông tin.
  await assert.rejects(
    () =>
      h.service.trace(
        { nodeType: "lot", id: C },
        { verify: false },
        { ...verifier, schoolId: FOREIGN_SCHOOL },
      ),
    { statusCode: 404 },
  );
});

void test("trace verify re-hashes live business data for every confirmed proof in scope", async () => {
  const h = proofHarness();
  const inspected = (await h.service.prepareDeliveryInspected(tx, A, B))!;
  const cooked = (await h.service.prepareCookingCompleted(tx, B, B))!;
  await h.service.anchorVersion(inspected);
  await h.service.anchorVersion(cooked);

  const result = await h.service.trace(
    { nodeType: "sample", id: C },
    { verify: true },
    verifier,
  );
  assert.match(result.root.label, /Mẫu lưu Gà kho · B-1/);
  assert.equal(result.verification?.verifiedCount, 2);
  assert.equal(result.verification?.truncated, false);
  assert.ok(
    result.proofs.every((proof) => proof.verificationStatus === "VERIFIED"),
  );
  // specs/reverse-trace-chain-verification: một kết luận cho cả phạm vi, vì câu hỏi
  // của một lượt điều tra là "trong phạm vi này có gì bị sửa không".
  const scope = result.verification?.scope;
  assert.equal(scope?.dataIntegrity.match, 2);
  assert.equal(scope?.dataIntegrity.mismatch, 0);
  assert.equal(scope?.coverage.anchored, 2);
  // Mẻ nấu trỏ về biên bản kiểm nhận; liên kết đó được kiểm lại với chain nên
  // không còn ở trạng thái chưa chứng minh.
  assert.equal(scope?.linkIntegrity.broken, 0);
  assert.equal(scope?.chainResult, "PARTIALLY_VERIFIED");
  // `NOT_LINKED` ở đây là thật: fixture không có bằng chứng khai báo giao hàng,
  // nên `declarationHash` là null. Chuỗi chưa chứng minh được hết, không phải lỗi.
  assert.equal(scope?.linkIntegrity.notLinked, 1);
  // Kết quả kiểm được lưu lại như POST /verify, không chỉ trả về.
  assert.equal(h.saved.length, 2);

  // Blockchain tắt: verify bị chặn 409, xem không verify vẫn hoạt động.
  const off = proofHarness({ contract: null });
  await assert.rejects(
    () =>
      off.service.trace(
        { nodeType: "sample", id: C },
        { verify: true },
        verifier,
      ),
    { statusCode: 409 },
  );
  const view = await off.service.trace(
    { nodeType: "sample", id: C },
    { verify: false },
    verifier,
  );
  assert.equal(view.downstream.batches[0].samples.length, 1);
  assert.deepEqual(view.proofs, []);
});

// specs/public-proof-projection: `/api/meal-traceability/grade` has no
// `authenticate`, so whatever the proof chain carries there is public.
void test("a chain without a login carries no internal record or proof id", async () => {
  const h = proofHarness();
  const declaration = (await h.service.prepareDeliveryDeclared(tx, A, C))!;
  const inspection = (await h.service.prepareDeliveryInspected(tx, A, B))!;
  await h.service.anchorVersion(declaration);
  await h.service.anchorVersion(inspection);
  const scoped = { ...verifier, schoolId: C };
  const staff = await h.service.chain(
    { mealAllocationId: A },
    { verify: true },
    scoped,
  );

  // The staff chain names the records a reference points at: that is what the
  // page is for, and these ids are the ones staff endpoints are keyed by.
  const staffLinks = staff.nodes.flatMap((node) => node.links);
  assert.ok(staffLinks.some((link) => link.sourceRecordId !== null));
  assert.ok(staffLinks.some((link) => link.sourceProofId !== null));

  const open = publicProofDetail(staff);
  for (const link of open.nodes.flatMap((node) => node.links)) {
    assert.equal(link.sourceRecordId, null);
    assert.equal(link.sourceProofId, null);
    // What the reference points at is still readable without an id.
    assert.ok(typeof link.field === "string");
  }
  for (const node of open.nodes) {
    assert.equal(node.lastError, null);
    // Column names of what changed are staff detail; the verdict is not.
    if (node.verification)
      assert.deepEqual(node.verification.changedFields, []);
  }
  for (const correction of open.verification.corrections) {
    assert.equal(correction.recordId, null);
  }
  // The verdict itself must survive the projection, or the public page would
  // have nothing to show.
  assert.equal(open.verification.chainResult, staff.verification.chainResult);
  assert.equal(open.nodes.length, staff.nodes.length);
});

void test("slip and batch codes are a separate question from internal ids", async () => {
  const h = proofHarness();
  await h.service.prepareDeliveryDeclared(tx, A, C);
  const staff = await h.service.chain(
    { mealAllocationId: A },
    { verify: false },
    { ...verifier, schoolId: C },
  );

  // The grade and class pages are allowed slip and batch codes; the fully
  // public page is not. Both are denied internal ids.
  const keptCodes = publicProofDetail(staff);
  assert.deepEqual(
    keptCodes.steps.deliveries.map((d) => d.deliveryNo),
    staff.steps.deliveries.map((d) => d.deliveryNo),
  );

  const stripped = publicView(staff);
  for (const delivery of stripped.steps.deliveries) {
    assert.equal(delivery.deliveryNo, null);
    assert.equal(delivery.vehiclePlate, null);
  }
  for (const batch of stripped.steps.cookingBatches) {
    assert.equal(batch.batchCode, null);
  }
  // `publicView` still does everything `publicProofDetail` does.
  for (const link of stripped.nodes.flatMap((node) => node.links)) {
    assert.equal(link.sourceRecordId, null);
  }
});

// specs/blockchain-correction-workflow
void test("correction versions: older versions and the declaration check their own snapshot; an unapproved version is invalid", async () => {
  const h = proofHarness();
  const ref = (await h.service.prepareDeliveryInspected(tx, A, B))!;
  await h.service.anchorVersion(ref);
  const params = { kind: "deliveries" as const, versionId: ref.id };
  const stored = h.versions.find((row) => row.id === ref.id)!;

  // An approved correction moved the business row on: the old version still matches.
  h.deliveryRow.vehiclePlate = "30A-00000";
  stored.superseded = true;
  const old = await h.service.verify(params, verifier);
  assert.equal(old.verificationStatus, "VERIFIED");
  assert.equal(old.verification?.basis, "SNAPSHOT");

  // Without a later version the same edit is a mismatch, as before.
  stored.superseded = false;
  const edited = await h.service.verify(params, verifier);
  assert.equal(edited.verificationStatus, "MISMATCH");
  h.deliveryRow.vehiclePlate = delivery().vehiclePlate;

  // A version above 1 needs an approved correction behind it.
  stored.version = 2;
  stored.correctionStatus = null;
  const orphan = await h.service.verify(params, verifier);
  assert.equal(orphan.verification?.dataResult, "INVALID_PROOF");
  stored.correctionStatus = "APPROVED";
  const approved = await h.service.verify(params, verifier);
  assert.equal(approved.verificationStatus, "VERIFIED");

  // The declaration shares the corrected columns; once the delivery has an approved
  // correction it is checked as declared.
  const declared = (await h.service.prepareDeliveryDeclared(tx, A, B))!;
  await h.service.anchorVersion(declared);
  const declaration = h.versions.find((row) => row.id === declared.id)!;
  const declParams = {
    kind: "delivery-declarations" as const,
    versionId: declared.id,
  };
  h.deliveryRow.vehiclePlate = "30A-00000";
  assert.equal(
    (await h.service.verify(declParams, verifier)).verificationStatus,
    "MISMATCH",
  );
  declaration.deliveryCorrected = true;
  const asDeclared = await h.service.verify(declParams, verifier);
  assert.equal(asDeclared.verificationStatus, "VERIFIED");
  assert.equal(asDeclared.verification?.basis, "SNAPSHOT");
  h.deliveryRow.vehiclePlate = delivery().vehiclePlate;
});

// specs/blockchain-sealed-snapshot
void test("a confirmed proof is sealed encrypted; a sealing failure leaves the proof confirmed", async () => {
  const h = proofHarness({ seal: {} });
  const ref = (await h.service.prepareDeliveryInspected(tx, A, B))!;
  await h.service.anchorVersion(ref);
  const recordId = proofRecordId(ref.id);
  const blob = h.sealed.get(recordId);
  assert.ok(blob);
  // Ciphertext only: the plate in the snapshot never reaches the chain in clear.
  assert.ok(
    !Buffer.from(blob.slice(2), "hex")
      .toString("utf8")
      .includes(String(delivery().vehiclePlate)),
  );

  const failing = proofHarness({ seal: { failSeal: true } });
  const other = (await failing.service.prepareDeliveryInspected(tx, A, B))!;
  await failing.service.anchorVersion(other);
  assert.equal(failing.versions[0].transactionStatus, "CONFIRMED");
  assert.equal(failing.sealed.size, 0);
});

void test("the sealed copy names what changed when the stored snapshot was changed too", async () => {
  const h = proofHarness({ seal: {} });
  const ref = (await h.service.prepareDeliveryInspected(tx, A, B))!;
  const params = { kind: "deliveries" as const, versionId: ref.id };
  await h.service.anchorVersion(ref);
  const original = delivery().vehiclePlate;

  h.deliveryRow.vehiclePlate = "99Z-999.99";
  const row = h.versions.find((v) => v.id === ref.id)!;
  row.snapshot = {
    ...(row.snapshot as Record<string, unknown>),
    vehiclePlate: "88A-111.11",
    approvals: [],
  };

  const edited = await h.service.verify(params, verifier);
  assert.equal(edited.verification?.dataResult, "MISMATCH");
  // The decoy edit to `approvals` in the stored snapshot does not leak into the reason.
  assert.deepEqual(edited.verification?.changedFields, ["vehiclePlate"]);
  assert.equal(edited.verification?.differencesSource, "SEALED");
  const plate = edited.verification?.differences?.find(
    (d) => d.field === "vehiclePlate",
  );
  assert.equal(plate?.after, "99Z-999.99");
  assert.equal(plate?.before, original ?? null);
});

void test("without a trustworthy before, a mismatch names no field and says the stored copy was changed", async () => {
  for (const seal of [undefined, {}]) {
    const h = proofHarness(seal ? { seal } : {});
    const ref = (await h.service.prepareDeliveryInspected(tx, A, B))!;
    await h.service.anchorVersion(ref);
    if (seal) h.sealed.set(proofRecordId(ref.id), "0x01ff"); // unreadable blob
    h.deliveryRow.vehiclePlate = "99Z-999.99";
    const row = h.versions.find((v) => v.id === ref.id)!;
    row.snapshot = {
      ...(row.snapshot as Record<string, unknown>),
      approvals: [],
    };

    const edited = await h.service.verify(
      { kind: "deliveries", versionId: ref.id },
      verifier,
    );
    assert.equal(edited.verification?.dataResult, "MISMATCH");
    assert.deepEqual(edited.verification?.changedFields, []);
    assert.equal(edited.verification?.differences, null);
    assert.equal(edited.verificationResult, SNAPSHOT_TAMPERED_REASON);
    assert.equal(
      publicVerification(edited.verification).reason,
      "Dữ liệu hiện tại khác dữ liệu đã neo lên blockchain",
    );
  }
});

void test("an intact stored snapshot is used without reading the vault; public responses drop the source", async () => {
  const h = proofHarness({ seal: {} });
  const ref = (await h.service.prepareDeliveryInspected(tx, A, B))!;
  await h.service.anchorVersion(ref);
  h.sealed.clear(); // reading the vault would now find nothing
  h.deliveryRow.vehiclePlate = "99Z-999.99";
  const edited = await h.service.verify(
    { kind: "deliveries", versionId: ref.id },
    verifier,
  );
  assert.equal(edited.verification?.differencesSource, "SNAPSHOT");
  assert.ok(edited.verification?.differences?.length);
  assert.equal(
    "differencesSource" in publicVerification(edited.verification),
    false,
  );
});

void test("seal backfill seals only confirmed proofs whose snapshot still matches", async () => {
  const h = proofHarness({ seal: {} });
  const first = (await h.service.prepareDeliveryInspected(tx, A, B))!;
  await h.service.anchorVersion(first);
  h.sealed.clear();
  assert.deepEqual(await h.service.sealBackfill(), {
    SEALED: 1,
    ALREADY: 0,
    DRIFTED: 0,
    FAILED: 0,
  });
  assert.deepEqual(await h.service.sealBackfill(), {
    SEALED: 0,
    ALREADY: 1,
    DRIFTED: 0,
    FAILED: 0,
  });
  h.sealed.clear();
  const row = h.versions.find((v) => v.id === first.id)!;
  row.snapshot = {
    ...(row.snapshot as Record<string, unknown>),
    vehiclePlate: "88A-111.11",
  };
  assert.deepEqual(await h.service.sealBackfill(), {
    SEALED: 0,
    ALREADY: 0,
    DRIFTED: 1,
    FAILED: 0,
  });

  await assert.rejects(() => proofHarness().service.sealBackfill(), {
    message: "Chưa cấu hình kho bản chụp hoặc khoá mã hoá.",
  });
});
