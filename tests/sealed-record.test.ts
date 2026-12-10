import assert from "node:assert/strict";
import { test } from "node:test";
import { HttpError } from "../src/utils/http-error";
import {
  SEALED_CODE,
  SEALED_MESSAGE,
  assertNotSealed,
  canDisposeSample,
  isCookingBatchSealed,
  isDeclarationSealed,
  isDistributionSealed,
  isInspectionSealed,
  isSampleSealed,
} from "../src/modules/blockchain-proof/sealed-record";
import {
  createBlockchainProofService,
  recordSeal,
  sealView,
  type SealProof,
} from "../src/modules/blockchain-proof/blockchain-proof.service";
import type { SealQuery } from "../src/modules/blockchain-proof/blockchain-proof.repository";
import { Prisma } from "../src/generated/prisma/client";
import { supplyRoundRepository } from "../src/modules/supply-round/supply-round.repository";
import { applyBatchSample } from "../src/modules/supply-round/round-dish-planning";

/** Cổng chính sách BC-08 cho test: trường luôn ghi bằng chứng, chưa đổi chính sách lần nào. */
const alwaysRecord = {
  decide: () => Promise.resolve({ record: true, policyId: null }),
  stateAt: () => Promise.resolve("UNKNOWN" as const),
};

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";
const at = new Date("2026-11-30T01:02:03.000Z");
const later = new Date("2026-11-30T05:00:00.000Z");
const tx = `0x${"a".repeat(64)}`;

void test("declaration is sealed from dispatch on", () => {
  for (const status of ["CREATED", "PREPARING", "CANCELLED"] as const)
    assert.equal(isDeclarationSealed(status), false, status);
  for (const status of [
    "IN_TRANSIT",
    "ARRIVED",
    "PENDING_APPROVAL",
    "APPROVED",
    "REJECTED",
    "RECEIVED",
    "CANCELLED_MEAL",
  ] as const)
    assert.equal(isDeclarationSealed(status), true, status);
});

void test("inspection is sealed once accepted or rejected", () => {
  assert.equal(isInspectionSealed("RECEIVED"), true);
  assert.equal(isInspectionSealed("REJECTED"), true);
  for (const status of [
    "IN_TRANSIT",
    "ARRIVED",
    "PENDING_APPROVAL",
    "APPROVED",
  ] as const)
    assert.equal(isInspectionSealed(status), false, status);
});

void test("cooking batch is sealed only when completed", () => {
  assert.equal(isCookingBatchSealed("COMPLETED"), true);
  for (const status of [
    "UNCONFIRMED",
    "CONFIRMED",
    "PENDING_APPROVAL",
    "ROUND1_APPROVED",
  ] as const)
    assert.equal(isCookingBatchSealed(status), false, status);
});

void test("a stored sample is sealed and can be disposed exactly once", () => {
  assert.equal(isSampleSealed("STORED"), true);
  assert.equal(isSampleSealed("DISPOSED"), true);
  assert.equal(canDisposeSample("STORED"), true);
  assert.equal(canDisposeSample("DISPOSED"), false);
});

void test("distribution is sealed once the class meal is handed out", () => {
  assert.equal(isDistributionSealed("ALLOCATED"), false);
  assert.equal(isDistributionSealed("CANCELLED"), false);
  assert.equal(isDistributionSealed("DISTRIBUTED"), true);
  assert.equal(isDistributionSealed("FINALIZED"), true);
});

void test("assertNotSealed throws a 409 with the shared message and code", () => {
  assert.doesNotThrow(() => assertNotSealed(false));
  assert.throws(
    () => assertNotSealed(true),
    (error: unknown) =>
      error instanceof HttpError &&
      error.statusCode === 409 &&
      error.message === SEALED_MESSAGE &&
      error.code === SEALED_CODE,
  );
});

const proof = (over: Partial<SealProof> = {}): SealProof => ({
  transactionStatus: "CONFIRMED",
  transactionHash: tx,
  networkName: "sepolia",
  createdAt: at,
  ...over,
});

void test("sealView without a proof follows the business status", () => {
  const empty = {
    sealedAt: null,
    transactionStatus: null,
    transactionHash: null,
    explorerUrl: null,
  };
  assert.deepEqual(sealView(false, null), { sealed: false, ...empty });
  // Anchoring off: still locked, just no transaction.
  assert.deepEqual(sealView(true, undefined), { sealed: true, ...empty });
});

void test("sealView with a proof is sealed and links the transaction", () => {
  assert.deepEqual(sealView(true, proof()), {
    sealed: true,
    sealedAt: at.toISOString(),
    transactionStatus: "CONFIRMED",
    transactionHash: tx,
    explorerUrl: `https://sepolia.etherscan.io/tx/${tx}`,
  });
  // A proof exists although the status reads open (cancelled in transit): still sealed.
  assert.equal(sealView(false, proof()).sealed, true);
});

void test("sealView keeps every send state, without a link until there is a hash", () => {
  for (const status of ["PREPARED", "SUBMITTED", "FAILED"] as const) {
    const view = sealView(
      true,
      proof({ transactionStatus: status, transactionHash: null }),
    );
    assert.equal(view.sealed, true);
    assert.equal(view.transactionStatus, status);
    assert.equal(view.explorerUrl, null);
  }
  assert.equal(
    sealView(true, proof({ networkName: "localhost" })).explorerUrl,
    null,
  );
});

void test("sealProofs keeps the newest proof per record and maps allocations", async () => {
  let seen: SealQuery | undefined;
  const row = (over: Record<string, unknown>) => ({
    entityType: "COOKING_BATCH",
    deliveryId: null,
    cookingBatchId: null,
    retainedFoodSampleId: null,
    ...proof(),
    ...over,
  });
  const repository = {
    sealProofs: (_db: unknown, query: SealQuery) => {
      seen = query;
      // Newest version first, as the repository orders them.
      return Promise.resolve({
        records: [
          row({ entityType: "DELIVERY_DECLARATION", deliveryId: A }),
          row({
            entityType: "DELIVERY_INSPECTION",
            deliveryId: A,
            transactionStatus: "FAILED",
          }),
          row({ cookingBatchId: B }),
          row({
            entityType: "RETAINED_SAMPLE",
            retainedFoodSampleId: C,
            createdAt: later,
          }),
          row({ entityType: "RETAINED_SAMPLE", retainedFoodSampleId: C }),
        ],
        distributions: [
          {
            ...row({ entityType: "MEAL_DISTRIBUTION", createdAt: later }),
            snapshot: {
              allocations: [{ mealAllocationId: B, mealType: "AFTERNOON" }],
            },
          },
          {
            ...row({ entityType: "MEAL_DISTRIBUTION" }),
            snapshot: {
              allocations: [
                { mealAllocationId: A, mealType: "LUNCH" },
                { mealAllocationId: B, mealType: "AFTERNOON" },
              ],
            },
          },
          { ...row({ entityType: "MEAL_DISTRIBUTION" }), snapshot: null },
        ],
      });
    },
  };
  const service = createBlockchainProofService({
    policy: alwaysRecord,
    connect: () => Promise.resolve({} as never),
    repository: repository as never,
    enabled: () => true,
    network: () => "sepolia",
    warn: () => undefined,
  });
  const query: SealQuery = {
    deliveryIds: [A],
    cookingBatchIds: [B],
    sampleIds: [C],
    distributions: [{ schoolId: A, date: "2026-11-30" }],
  };
  const proofs = await service.sealProofs(query);

  assert.deepEqual(seen, query);
  assert.equal(proofs.declarations.get(A)?.transactionStatus, "CONFIRMED");
  assert.equal(proofs.inspections.get(A)?.transactionStatus, "FAILED");
  assert.ok(proofs.cookingBatches.has(B));
  assert.equal(proofs.samples.get(C)?.createdAt, later);
  assert.equal(proofs.allocations.get(B)?.createdAt, later);
  assert.equal(proofs.allocations.get(A)?.createdAt, at);
  assert.equal(proofs.allocations.size, 2);
  assert.equal(proofs.meals.get("AFTERNOON")?.createdAt, later);
  assert.equal(proofs.meals.get("LUNCH")?.createdAt, at);
});

void test("merging a round-2 part into a completed batch is rejected before any write", async () => {
  const writes: string[] = [];
  const tx = {
    cookingBatch: {
      updateMany: ({ where }: { where: { status: unknown } }) => {
        assert.deepEqual(where.status, { not: "COMPLETED" });
        return Promise.resolve({ count: 0 });
      },
    },
    cookingBatchDish: {
      update: () => {
        writes.push("dish");
        return Promise.resolve({});
      },
    },
    cookingBatchLot: {
      findUnique: () => Promise.resolve(null),
      upsert: () => {
        writes.push("lot");
        return Promise.resolve({});
      },
    },
    cookingBatchRoundPart: {
      update: () => {
        writes.push("part");
        return Promise.resolve({});
      },
    },
  };
  await assert.rejects(
    () =>
      supplyRoundRepository.mergePart(
        tx as never,
        {
          id: C,
          cookingBatchId: A,
          dishId: B,
          plannedPortions: new Prisma.Decimal(5),
          lots: [
            {
              ingredientLotId: C,
              quantityUsed: new Prisma.Decimal(1),
              sampleQuantity: new Prisma.Decimal(0),
              unit: "kg",
            },
          ],
        } as never,
        at,
      ),
    { statusCode: 409, message: SEALED_MESSAGE, code: SEALED_CODE },
  );
  assert.deepEqual(writes, []);
});

void test("cutting a sample from a completed batch is rejected before any write", async () => {
  const tx = {
    cookingBatch: {
      findUniqueOrThrow: () =>
        Promise.resolve({
          status: "COMPLETED",
          batchCode: "FP-CB-00001",
          menuDayId: A,
          mealType: "LUNCH",
          MenuDay: { menuDate: at },
          dishes: [],
          cookingBatchLots: [],
        }),
    },
  };
  await assert.rejects(
    () => applyBatchSample(tx as never, A, B, { fresh: "CUT", stock: "STOCK" }),
    { statusCode: 409, message: SEALED_MESSAGE, code: SEALED_CODE },
  );
});

void test("recordSeal picks the newest proof of the asked step", () => {
  const proofs = [
    { entityType: "DELIVERY_INSPECTION", ...proof({ createdAt: later }) },
    { entityType: "DELIVERY_DECLARATION", ...proof() },
  ];
  assert.equal(
    recordSeal(true, proofs, "DELIVERY_INSPECTION").sealedAt,
    later.toISOString(),
  );
  assert.equal(
    recordSeal(true, proofs, "DELIVERY_DECLARATION").sealedAt,
    at.toISOString(),
  );
  // In-memory rows without the relation read as "no proof yet".
  assert.deepEqual(recordSeal(false, undefined, "COOKING_BATCH"), {
    sealed: false,
    sealedAt: null,
    transactionStatus: null,
    transactionHash: null,
    explorerUrl: null,
  });
});
