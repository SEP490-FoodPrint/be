import assert from "node:assert/strict";
import test from "node:test";
import { Prisma } from "../src/generated/prisma/client";
import { createMealAllocationController } from "../src/modules/meal-allocation/meal-allocation.controller";
import { createMealAllocationService } from "../src/modules/meal-allocation/meal-allocation.service";
import { fixture, fixtureDate } from "./helpers/allocation-day-fixture";
import { callHandler, schoolFixture } from "./helpers/unit-handler";

const now = () => new Date(`${fixtureDate}T03:00:00.000Z`);
const mealTypes = ["LUNCH", "AFTERNOON"] as const;

function setup(options: { noLunch?: boolean; lunchIncomplete?: boolean } = {}) {
  const day = fixture();
  const [menu] = day.menus;
  menu.menuDayDishes.push(
    ...menu.menuDayDishes.map((dish) => ({
      ...dish,
      mealType: "AFTERNOON" as const,
    })),
  );
  day.demands = day.demands.slice(0, 2);
  for (const [index, mealType] of mealTypes.entries()) {
    const demand = day.demands[index];
    demand.mealType = mealType;
    if (mealType === "LUNCH" && options.noLunch) {
      demand.totalPortions = 0;
      day.batches = day.batches.filter((batch) => !batch.id.startsWith("b0-"));
      continue;
    }
    const batches = day.batches.filter((batch) =>
      batch.id.startsWith(`b${index}-`),
    );
    for (const batch of batches) {
      batch.mealType = mealType;
      batch.plannedPortions = demand.totalPortions;
      batch.dishes[0].plannedPortions = demand.totalPortions;
    }
    if (mealType === "LUNCH" && options.lunchIncomplete) continue;
    demand.MealAllocation = {
      id: `allocation-${mealType}`,
      status: "ALLOCATED",
      distributedAt: null,
      mealAllocationBatches: batches.map((batch) => ({
        cookingBatchId: batch.id,
        dishId: batch.dishes[0].dishId,
        allocatedPortions: demand.totalPortions,
      })),
    };
  }

  const writes: Prisma.MealAllocationUpdateManyArgs[] = [];
  const db = schoolFixture(["meal_allocation.update", "meal_allocation.view"], {
    menuDay: { findMany: () => Promise.resolve(day.menus) },
    cookingBatch: { findMany: () => Promise.resolve(day.batches) },
    dailyMealPortion: {
      findMany: () =>
        Promise.resolve(
          day.demands.map((demand) => {
            const allocation = demand.MealAllocation;
            return {
              ...demand,
              MealAllocation: allocation && {
                ...allocation,
                mealAllocationBatches: allocation.mealAllocationBatches.map(
                  (row) => ({
                    ...row,
                    allocatedPortions: new Prisma.Decimal(
                      row.allocatedPortions,
                    ),
                  }),
                ),
              },
            };
          }),
        ),
    },
    mealAllocation: {
      updateMany(args: Prisma.MealAllocationUpdateManyArgs) {
        writes.push(args);
        const portionFilter = args.where?.DailyMealPortion;
        const idFilter = args.where?.id;
        const ids = typeof idFilter === "object" ? idFilter.in : undefined;
        let count = 0;
        for (const demand of day.demands) {
          const allocation = demand.MealAllocation;
          if (
            portionFilter &&
            "mealType" in portionFilter &&
            demand.mealType === portionFilter.mealType &&
            allocation?.status === "ALLOCATED" &&
            Array.isArray(ids) &&
            ids.includes(allocation.id)
          ) {
            allocation.status = "DISTRIBUTED";
            allocation.distributedAt = now();
            count++;
          }
        }
        return Promise.resolve({ count });
      },
    },
  });
  const proof = { prepared: 0, anchored: 0 };
  const sealQueries: unknown[] = [];
  const service = createMealAllocationService(
    db.connect,
    now,
    {
      prepareMealDistributed: () => {
        proof.prepared++;
        return Promise.resolve({ kind: "meal-distributions", id: "proof" });
      },
      scheduleAnchor: () => {
        proof.anchored++;
      },
    },
    {
      sealProofs: (query) => {
        sealQueries.push(query);
        const lunch = {
          transactionStatus: "CONFIRMED" as const,
          transactionHash: `0x${"b".repeat(64)}`,
          networkName: "sepolia",
          createdAt: now(),
        };
        return Promise.resolve({
          declarations: new Map(),
          inspections: new Map(),
          cookingBatches: new Map(),
          samples: new Map(),
          allocations: new Map(),
          meals: new Map([["LUNCH", lunch]]),
        });
      },
    },
  );
  return {
    day,
    writes,
    proof,
    sealQueries,
    schoolId: db.principal.schoolId,
    getToday: () => service.getToday(db.principal),
    confirm: (revision: string, mealType: (typeof mealTypes)[number]) =>
      service.confirmDistribution({ revision, mealType }, db.principal),
    callConfirm: (body: unknown) =>
      callHandler(
        createMealAllocationController(service).confirmDistribution,
        body,
        db.principal,
      ),
  };
}

void test("TCC-1 confirms lunch alone, then allows afternoon", async () => {
  const ctx = setup();
  const view = await ctx.getToday();
  const delivered = await ctx.confirm(view.revision, "LUNCH");
  assert.deepEqual(
    delivered.mealDistribution.map(({ mealType, status, distributedAt }) => ({
      mealType,
      status,
      distributedAt,
    })),
    [
      {
        mealType: "LUNCH",
        status: "DISTRIBUTED",
        distributedAt: now().toISOString(),
      },
      { mealType: "AFTERNOON", status: "READY", distributedAt: null },
    ],
  );
  assert.deepEqual(ctx.writes[0].where?.id, { in: ["allocation-LUNCH"] });
  assert.equal(ctx.writes[0].where?.status, "ALLOCATED");
  assert.equal(ctx.day.demands[1].MealAllocation?.status, "ALLOCATED");
  assert.deepEqual(ctx.proof, { prepared: 1, anchored: 1 });
  await ctx.confirm(delivered.revision, "AFTERNOON");
  assert.equal(ctx.day.demands[1].MealAllocation?.status, "DISTRIBUTED");
});

void test("TCC-2 blocks afternoon while lunch with portions has not been distributed", async () => {
  const ctx = setup();
  const view = await ctx.getToday();
  assert.equal(view.mealDistribution[1].status, "PENDING");
  assert.equal(view.mealDistribution[1].blockedByLunch, true);
  await assert.rejects(() => ctx.confirm(view.revision, "AFTERNOON"), {
    statusCode: 409,
    message: "Cần xác nhận giao bữa trưa trước.",
  });
  assert.equal(ctx.writes.length, 0);
});

void test("lunch can be confirmed while afternoon cooking and allocation are pending", async () => {
  const ctx = setup();
  ctx.day.demands[1].MealAllocation = null;
  for (const batch of ctx.day.batches.filter(
    (row) => row.mealType === "AFTERNOON",
  )) {
    batch.status = "CONFIRMED";
    batch.completedAt = null;
  }
  const view = await ctx.getToday();
  assert.equal(view.mealDistribution[0].status, "READY");
  const delivered = await ctx.confirm(view.revision, "LUNCH");
  assert.equal(delivered.mealDistribution[0].status, "DISTRIBUTED");
  assert.equal(delivered.mealDistribution[1].status, "PENDING");
});

void test("TCC-3 confirms afternoon immediately when lunch has zero portions", async () => {
  const ctx = setup({ noLunch: true });
  const view = await ctx.getToday();
  assert.equal(view.mealDistribution[1].status, "READY");
  const delivered = await ctx.confirm(view.revision, "AFTERNOON");
  assert.equal(delivered.mealDistribution[1].status, "DISTRIBUTED");
  assert.deepEqual(ctx.writes[0].where?.id, { in: ["allocation-AFTERNOON"] });
});

void test("TCC-4 rejects lunch when allocations are incomplete", async () => {
  const ctx = setup({ lunchIncomplete: true });
  const view = await ctx.getToday();
  await assert.rejects(() => ctx.confirm(view.revision, "LUNCH"), {
    statusCode: 409,
    message: "Cần phân bổ đủ suất cho tất cả lớp và bữa trong ngày.",
  });
  assert.equal(ctx.writes.length, 0);
});

void test("TCC-5 rejects a revision that is stale for the meal", async () => {
  const ctx = setup();
  const view = await ctx.getToday();
  ctx.day.demands[0].totalPortions++;
  await assert.rejects(() => ctx.confirm(view.revision, "LUNCH"), {
    statusCode: 409,
    code: "ALLOCATION_STALE",
  });
  assert.equal(ctx.writes.length, 0);
});

void test("TCC-6 returns a previously distributed meal without preparing or scheduling another proof", async () => {
  const ctx = setup();
  const view = await ctx.getToday();
  const delivered = await ctx.confirm(view.revision, "LUNCH");
  const repeated = await ctx.confirm(view.revision, "LUNCH");
  assert.deepEqual(repeated.mealDistribution, delivered.mealDistribution);
  assert.equal(ctx.writes.length, 1);
  assert.deepEqual(ctx.proof, { prepared: 1, anchored: 1 });
});

void test("TCC-8 rejects missing and invalid mealType at the HTTP handler", async () => {
  const ctx = setup();
  const { revision } = await ctx.getToday();
  for (const body of [{ revision }, { revision, mealType: "DINNER" }]) {
    await assert.rejects(() => ctx.callConfirm(body), {
      statusCode: 400,
      fields: [{ field: "mealType", message: "Giá trị không hợp lệ" }],
    });
  }
  assert.equal(ctx.writes.length, 0);
});

void test("a distributed meal reports its seal; meals not yet handed out stay open", async () => {
  const ctx = setup();
  const before = await ctx.getToday();
  assert.deepEqual(ctx.sealQueries, []);
  assert.equal(before.mealDistribution[0].seal, undefined);

  await ctx.confirm(before.revision, "LUNCH");
  const after = await ctx.getToday();
  assert.deepEqual(ctx.sealQueries, [
    { distributions: [{ schoolId: ctx.schoolId, date: fixtureDate }] },
  ]);
  const [lunch, afternoon] = after.mealDistribution;
  assert.equal(lunch.seal?.sealed, true);
  assert.equal(lunch.seal?.transactionStatus, "CONFIRMED");
  assert.equal(
    lunch.seal?.explorerUrl,
    `https://sepolia.etherscan.io/tx/0x${"b".repeat(64)}`,
  );
  assert.equal(afternoon.seal?.sealed, false);
  assert.equal(afternoon.seal?.transactionStatus, null);
});
