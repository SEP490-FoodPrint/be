import assert from "node:assert/strict";
import { test } from "node:test";
import { Prisma } from "../src/generated/prisma/client";
import { loadFullBatch1MealIds } from "../src/modules/supply-order/batch1-full-meals";
import { supplyRoundService } from "../src/modules/supply-round/supply-round.service";

// specs/batch1-mid-meal: mẻ bữa sáng (giữa Đợt 1 và Đợt 2) chuyển chính thức ngay khi nhận đủ Đợt 1.

const schoolId = "school";
const date = new Date("2026-12-10T00:00:00.000Z");
const time = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00.000Z`);
const meals = [
  { id: "meal-breakfast", code: "MEAL_1", servingStart: time("07:00") },
  { id: "meal-lunch", code: "LUNCH", servingStart: time("10:45") },
];

function fixture(options: {
  received: boolean;
  milestones?: boolean;
  batchStatus?: string;
  secondMealBatchStatus?: string;
}) {
  const confirmed: string[][] = [];
  const schoolMeals = options.secondMealBatchStatus
    ? [
        ...meals,
        {
          id: "meal-morning-snack",
          code: "MEAL_2",
          servingStart: time("08:00"),
        },
      ]
    : meals;
  const tx = {
    schoolProcessWindow: {
      findMany: () =>
        Promise.resolve(
          options.milestones === false
            ? []
            : [
                {
                  process: "DELIVERY_RECEIPT_BATCH_1",
                  timeOfDay: time("06:00"),
                },
                {
                  process: "DELIVERY_RECEIPT_BATCH_2",
                  timeOfDay: time("09:00"),
                },
              ],
        ),
    },
    schoolMeal: {
      findMany: ({ where }: { where: { code?: { in: string[] } } }) =>
        Promise.resolve(
          schoolMeals.filter(
            (meal) => !where.code || where.code.in.includes(meal.code),
          ),
        ),
    },
    supplyRound: {
      findUnique: () => Promise.resolve({ id: "round1", status: "READY" }),
    },
    // Nấu chung: chốt theo đủ đơn Đợt 1 (nấu riêng chốt sớm theo lô, specs/batch1-meal-sample-topup).
    school: {
      findUnique: () => Promise.resolve({ cookingMode: "COMBINE_LOTS" }),
    },
    supplyRequest: {
      findMany: () =>
        Promise.resolve([
          {
            deliveries: [
              { status: options.received ? "RECEIVED" : "IN_TRANSIT" },
            ],
          },
        ]),
    },
    cookingBatch: {
      findMany: ({ where }: { where: { schoolMealId?: { in: string[] } } }) =>
        Promise.resolve(
          [
            {
              id: "breakfast-batch",
              menuDayId: "menu",
              mealType: null,
              schoolMealId: "meal-breakfast",
              schoolMeal: { code: "MEAL_1" },
              status: options.batchStatus ?? "ROUND1_APPROVED",
              plannedPortions: 10,
              cookingBatchLots: [{ ingredientLotId: "lot" }],
            },
            ...(options.secondMealBatchStatus
              ? [
                  {
                    id: "snack-batch",
                    menuDayId: "menu",
                    schoolMealId: "meal-morning-snack",
                    schoolMeal: { code: "MEAL_2" },
                    status: options.secondMealBatchStatus,
                    plannedPortions: 10,
                    cookingBatchLots: [{ ingredientLotId: "lot" }],
                  },
                ]
              : []),
          ].filter(
            (batch) =>
              !where.schoolMealId ||
              where.schoolMealId.in.includes(batch.schoolMealId),
          ),
        ),
      updateMany: ({ where }: { where: { id: { in: string[] } } }) => {
        confirmed.push(where.id.in);
        return Promise.resolve({ count: where.id.in.length });
      },
    },
    menuDay: { findUniqueOrThrow: () => Promise.resolve({ menuDate: date }) },
    ingredientLot: {
      findMany: () =>
        Promise.resolve([
          {
            id: "lot",
            status: "AVAILABLE",
            unit: "kg",
            availableQuantity: new Prisma.Decimal(5),
          },
        ]),
    },
    cookingBatchLot: {
      findMany: () =>
        Promise.resolve([
          {
            ingredientLotId: "lot",
            unit: "kg",
            quantityUsed: new Prisma.Decimal(4),
            sampleQuantity: new Prisma.Decimal(1),
          },
        ]),
    },
    cookingBatchRoundPartLot: { findMany: () => Promise.resolve([]) },
    menuMealSeasoningLot: { findMany: () => Promise.resolve([]) },
    $queryRawUnsafe: () => Promise.resolve([]),
  } as unknown as Prisma.TransactionClient;
  return {
    tx,
    confirmed,
    run: () => supplyRoundService.confirmFullMeals(tx, schoolId, date, date),
  };
}

void test("Id bữa sáng: chỉ bữa phát giữa mốc nhận Đợt 1 và Đợt 2", async () => {
  assert.deepEqual(
    await loadFullBatch1MealIds(fixture({ received: true }).tx, schoolId),
    ["meal-breakfast"],
  );
  assert.deepEqual(
    await loadFullBatch1MealIds(
      fixture({ received: true, milestones: false }).tx,
      schoolId,
    ),
    [],
  );
});

void test("Nhận đủ Đợt 1: mẻ bữa sáng chính thức ngay, không chờ Đợt 2", async () => {
  const { run, confirmed } = fixture({ received: true });
  await run();
  assert.deepEqual(confirmed, [["breakfast-batch"]]);
});

void test("Còn đơn Đợt 1 chưa nhận: mẻ bữa sáng chưa chính thức", async () => {
  const { run, confirmed } = fixture({ received: false });
  await run();
  assert.deepEqual(confirmed, []);
});

void test("Trường không có bữa sáng hoặc mẻ chưa duyệt: không đổi gì", async () => {
  const noMilestones = fixture({ received: true, milestones: false });
  await noMilestones.run();
  assert.deepEqual(noMilestones.confirmed, []);
  const pending = fixture({ received: true, batchStatus: "PENDING_APPROVAL" });
  await pending.run();
  assert.deepEqual(pending.confirmed, []);
});

void test("Hai bữa A trên cùng thực đơn chốt độc lập theo bữa", async () => {
  const waiting = fixture({
    received: true,
    secondMealBatchStatus: "PENDING_APPROVAL",
  });
  await waiting.run();
  assert.deepEqual(waiting.confirmed, [["breakfast-batch"]]);
  const ready = fixture({
    received: true,
    secondMealBatchStatus: "ROUND1_APPROVED",
  });
  await ready.run();
  assert.deepEqual(ready.confirmed, [["breakfast-batch", "snack-batch"]]);
});
