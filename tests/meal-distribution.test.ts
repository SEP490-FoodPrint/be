import assert from "node:assert/strict";
import test from "node:test";
import { Prisma } from "../src/generated/prisma/client";
import { createMealAllocationController } from "../src/modules/meal-allocation/meal-allocation.controller";
import { createMealAllocationService } from "../src/modules/meal-allocation/meal-allocation.service";
import { fixture, fixtureDate } from "./helpers/allocation-day-fixture";
import { callHandler, schoolFixture } from "./helpers/unit-handler";

const now = () => new Date(`${fixtureDate}T03:00:00.000Z`);

function setup(
  options: {
    noLunch?: boolean;
    lunchIncomplete?: boolean;
    thirdMealSortOrder?: number;
    noAfternoon?: boolean;
  } = {},
) {
  const day = fixture();
  const schoolMeals = [
    { code: "LUNCH", name: "Bữa trưa", sortOrder: 1 },
    { code: "AFTERNOON", name: "Bữa xế", sortOrder: 2 },
  ];
  const { thirdMealSortOrder } = options;
  if (thirdMealSortOrder !== undefined) {
    schoolMeals.push({
      code: "MEAL_3",
      name: "Bữa tối",
      sortOrder: thirdMealSortOrder,
    });
    day.batches.push(
      ...day.batches
        .filter((batch) => batch.id.startsWith("b0-"))
        .map((batch) => ({
          ...structuredClone(batch),
          id: batch.id.replace(/^b0-/, "b2-"),
        })),
    );
  }
  const [menu] = day.menus;
  const dishes = menu.menuDayDishes;
  menu.menuDayDishes = [];
  day.demands = day.demands.slice(0, schoolMeals.length);
  for (const [index, { code: mealType }] of schoolMeals.entries()) {
    const mealFields = {
      mealType: mealType === "MEAL_3" ? "LUNCH" : mealType,
      schoolMeal: { code: mealType },
    };
    menu.menuDayDishes.push(
      ...dishes.map((dish) => ({ ...dish, ...mealFields })),
    );
    const demand = day.demands[index];
    Object.assign(demand, mealFields);
    if (
      (mealType === "LUNCH" && options.noLunch) ||
      (mealType === "AFTERNOON" && options.noAfternoon)
    ) {
      demand.totalPortions = 0;
      day.batches = day.batches.filter(
        (batch) => !batch.id.startsWith(`b${index}-`),
      );
      continue;
    }
    const batches = day.batches.filter((batch) =>
      batch.id.startsWith(`b${index}-`),
    );
    for (const batch of batches) {
      Object.assign(batch, mealFields);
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
    schoolMeal: {
      findMany: () =>
        Promise.resolve(
          [...schoolMeals].sort((a, b) => a.sortOrder - b.sortOrder),
        ),
    },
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
        type MealFilter = { mealType?: string; schoolMeal?: { code: string } };
        const portionFilter = args.where?.DailyMealPortion as
          (MealFilter & { OR?: MealFilter[] }) | undefined;
        const idFilter = args.where?.id;
        const ids = typeof idFilter === "object" ? idFilter.in : undefined;
        let count = 0;
        for (const demand of day.demands) {
          const allocation = demand.MealAllocation;
          const schoolMealFilter =
            portionFilter?.schoolMeal ?? portionFilter?.OR?.[0]?.schoolMeal;
          if (
            (demand.schoolMeal
              ? demand.schoolMeal.code === schoolMealFilter?.code
              : demand.mealType === portionFilter?.OR?.[1]?.mealType) &&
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
    getToday: (mealType?: string) =>
      service.getToday(db.principal, { mealType }),
    confirm: (revision: string, mealType: string) =>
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
    delivered.mealDistribution.map(
      ({ mealType, mealName, status, distributedAt }) => ({
        mealType,
        mealName,
        status,
        distributedAt,
      }),
    ),
    [
      {
        mealType: "LUNCH",
        mealName: "Bữa trưa",
        status: "DISTRIBUTED",
        distributedAt: now().toISOString(),
      },
      {
        mealType: "AFTERNOON",
        mealName: "Bữa xế",
        status: "READY",
        distributedAt: null,
      },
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
    message: "Cần xác nhận giao Bữa trưa trước.",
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
  for (const [body, message] of [
    [{ revision }, "Giá trị không hợp lệ"],
    [{ revision, mealType: "meal_3" }, "Mã bữa ăn không hợp lệ"],
  ] as const) {
    await assert.rejects(() => ctx.callConfirm(body), {
      statusCode: 400,
      fields: [{ field: "mealType", message }],
    });
  }
  assert.equal(ctx.writes.length, 0);
});

void test("TC19-11 selects the preceding meal with portions and uses its school name", async () => {
  const ctx = setup({ thirdMealSortOrder: 3 });
  const view = await ctx.getToday();
  assert.deepEqual(
    view.mealDistribution.map((meal) => meal.mealType),
    ["LUNCH", "AFTERNOON", "MEAL_3"],
  );
  const afternoon = view.mealDistribution[1];
  assert.equal(afternoon.status, "PENDING");
  assert.equal(afternoon.blockedByMealCode, "LUNCH");
  assert.equal(afternoon.blockedByMealName, "Bữa trưa");
  assert.equal(afternoon.blockedByLunch, true);
  await ctx.confirm(view.revision, "LUNCH");

  const later = await ctx.getToday("MEAL_3");
  assert.deepEqual(later.mealDistribution, [
    {
      mealType: "MEAL_3",
      mealName: "Bữa tối",
      status: "PENDING",
      distributedAt: null,
      blockedByMealCode: "AFTERNOON",
      blockedByMealName: "Bữa xế",
      message: "Cần xác nhận giao Bữa xế trước.",
    },
  ]);
  await assert.rejects(() => ctx.confirm(later.revision, "MEAL_3"), {
    statusCode: 409,
    message: "Cần xác nhận giao Bữa xế trước.",
  });
  await ctx.confirm((await ctx.getToday()).revision, "AFTERNOON");
  const ready = await ctx.getToday("MEAL_3");
  assert.equal(ready.mealDistribution[0].status, "READY");
  const delivered = await ctx.callConfirm({
    revision: ready.revision,
    mealType: "MEAL_3",
  });
  assert.equal(delivered.message, "Đã xác nhận giao Bữa tối");
  assert.equal(ctx.day.demands[2].MealAllocation?.status, "DISTRIBUTED");
  assert.deepEqual(ctx.writes[2].where?.DailyMealPortion, {
    mealDate: new Date(fixtureDate),
    schoolMeal: { code: "MEAL_3" },
    Class: { schoolId: ctx.schoolId },
  });

  const gap = setup({ thirdMealSortOrder: 3, noAfternoon: true });
  const blocked = (await gap.getToday("MEAL_3")).mealDistribution[0];
  assert.equal(blocked.blockedByMealCode, "LUNCH");
  assert.equal(blocked.blockedByLunch, true);
  await gap.confirm((await gap.getToday()).revision, "LUNCH");
  assert.equal(
    (await gap.getToday("MEAL_3")).mealDistribution[0].status,
    "READY",
  );
});

void test("C8: bữa sau vẫn chờ bữa chưa giao gần nhất khi bữa xen giữa đã giao", async () => {
  const ctx = setup({ thirdMealSortOrder: 3 });
  const afternoon = ctx.day.demands[1].MealAllocation!;
  afternoon.status = "DISTRIBUTED";
  const [third] = (await ctx.getToday("MEAL_3")).mealDistribution;
  assert.equal(third.status, "PENDING");
  assert.equal(third.blockedByMealCode, "LUNCH");
});

void test("TC19-12 school sort order can put the third code before lunch", async () => {
  const ctx = setup({ thirdMealSortOrder: 0 });
  const view = await ctx.getToday();
  assert.deepEqual(
    view.mealDistribution.map((meal) => meal.mealType),
    ["MEAL_3", "LUNCH", "AFTERNOON"],
  );
  assert.equal(view.mealDistribution[0].status, "READY");
  assert.equal(view.mealDistribution[0].blockedByMealCode, undefined);
  const lunch = (await ctx.getToday("LUNCH")).mealDistribution[0];
  assert.equal(lunch.status, "PENDING");
  assert.equal(lunch.blockedByMealCode, "MEAL_3");
  assert.equal(lunch.blockedByLunch, undefined);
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
