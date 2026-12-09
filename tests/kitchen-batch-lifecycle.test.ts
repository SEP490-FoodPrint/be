import assert from "node:assert/strict";
import { test } from "node:test";
import { Prisma, type PrismaClient } from "../src/generated/prisma/client";
import { createKitchenLifecycle } from "../src/modules/kitchen/kitchen.service";
import { parseMealTime } from "../src/utils/school-meal-code";
import { testStaff } from "./helpers/authorization";

const uuid = (suffix: number) =>
  "00000000-0000-4000-8000-" + String(suffix).padStart(12, "0");
const staffId = uuid(1);
const schoolId = uuid(3);
const foreignSchoolId = uuid(4);
const menuDayId = uuid(99);
const batchId = uuid(101);
const foreignBatchId = uuid(102);
const otherBatchId = uuid(103);
const dishId = uuid(201);
const otherDishId = uuid(202);
const mainLotId = uuid(301);
const seasoningLotId = uuid(302);
const seasoningId = uuid(401);
const date = new Date("2026-11-11T00:00:00Z");
const previousTimestamp = new Date("2026-11-11T04:00:00Z");

type Action = "confirm" | "complete";
type BatchStatus = "UNCONFIRMED" | "CONFIRMED" | "COMPLETED";
type MealType = "LUNCH" | "AFTERNOON";

interface Scenario {
  state?: BatchStatus;
  mealType?: MealType;
  schoolMeal?: { code: string };
  clock?: string;
  noLunchCutoff?: boolean;
  portions?: number;
  mainStock?: string;
  seasoningStock?: string;
  noBatchLots?: boolean;
  incompleteSibling?: boolean;
  priorUsage?: boolean;
  stockUpdateMiss?: boolean;
  proofFailure?: boolean;
  /** Mẻ CONFIRMED tự động theo đợt giao, bếp chưa bấm "Nấu". */
  notStarted?: boolean;
}

type Usage = {
  ingredientLotId: string;
  referenceId: string;
  referenceType: "COOKING_BATCH" | "MENU_MEAL_SEASONING";
  quantity: Prisma.Decimal;
};

function fixture(action: Action, options: Scenario = {}) {
  const permission = "cooking_batch." + action;
  const principal = {
    ...testStaff,
    id: staffId,
    schoolId,
    permissions: [permission],
  };
  const mealType = options.mealType ?? "LUNCH";
  const originalStatus =
    options.state ?? (action === "confirm" ? "UNCONFIRMED" : "CONFIRMED");
  const mainAllocation = {
    dishId,
    ingredientLotId: mainLotId,
    quantityUsed: new Prisma.Decimal(2000),
    sampleQuantity: new Prisma.Decimal(action === "complete" ? 200 : 0),
    unit: "g",
  };
  const batch = {
    id: batchId,
    schoolId,
    batchCode: "FP-CB-00001",
    batchGroupId: uuid(501),
    BatchGroup: { id: uuid(501), batchCode: "FP-BG-00001" },
    menuDayId,
    serviceDate: date,
    mealType,
    schoolMeal: options.schoolMeal ?? { code: mealType },
    dishId,
    cookingModeApplied: "COMBINE_LOTS",
    status: originalStatus,
    plannedPortions: 30,
    note: null as string | null,
    confirmedAt: originalStatus === "UNCONFIRMED" ? null : previousTimestamp,
    confirmedByUserId: originalStatus === "UNCONFIRMED" ? null : uuid(2),
    cookingStartedAt:
      originalStatus === "UNCONFIRMED" || options.notStarted
        ? null
        : previousTimestamp,
    cookingStartedByUserId:
      originalStatus === "UNCONFIRMED" || options.notStarted ? null : uuid(2),
    completedAt: originalStatus === "COMPLETED" ? previousTimestamp : null,
    completedByUserId: originalStatus === "COMPLETED" ? uuid(2) : null,
    createdAt: date,
    updatedAt: date,
    MenuDay: { menuDate: date },
    Dish: { name: "Chicken" },
    dishes: [{ dishId, plannedPortions: 30, Dish: { name: "Chicken" } }],
    cookingBatchLots: options.noBatchLots ? [] : [mainAllocation],
  };
  const foreignBatch = {
    ...batch,
    id: foreignBatchId,
    schoolId: foreignSchoolId,
  };
  const sibling = {
    ...batch,
    id: otherBatchId,
    status: "CONFIRMED" as const,
    dishId: otherDishId,
    dishes: [
      { dishId: otherDishId, plannedPortions: 30, Dish: { name: "Rice" } },
    ],
    cookingBatchLots: [],
  };
  const menuBatches = options.incompleteSibling ? [batch, sibling] : [batch];
  const mainLot = {
    id: mainLotId,
    unit: "kg",
    availableQuantity: new Prisma.Decimal(options.mainStock ?? "5"),
    status: "AVAILABLE",
  };
  const seasoningLot = {
    id: seasoningLotId,
    unit: "kg",
    availableQuantity: new Prisma.Decimal(options.seasoningStock ?? "0.5"),
    status: "AVAILABLE",
  };
  const lots = [mainLot, seasoningLot];
  const seasoning = {
    id: seasoningId,
    menuDayId,
    mealType,
    ingredientLotId: seasoningLotId,
    plannedPortions: 30,
    quantityUsed: new Prisma.Decimal(action === "confirm" ? 50 : 100),
    sampleQuantity: new Prisma.Decimal(0),
    unit: "g",
    usedAt: null as Date | null,
  };
  const seasonings =
    action === "confirm" || options.seasoningStock !== undefined
      ? [seasoning]
      : [];
  const usage: Usage[] = options.priorUsage
    ? [
        {
          ingredientLotId: mainLotId,
          referenceId: batchId,
          referenceType: "COOKING_BATCH",
          quantity: new Prisma.Decimal("2.2"),
        },
      ]
    : [];
  const events: string[] = [];
  const mealDishes = menuBatches.flatMap((row) => row.dishes);
  const schoolLookups: string[] = [];
  let batchUpdates = 0;

  const snapshot = () => ({
    status: batch.status,
    note: batch.note,
    confirmedAt: batch.confirmedAt,
    confirmedBy: batch.confirmedByUserId,
    completedAt: batch.completedAt,
    completedBy: batch.completedByUserId,
    main: mainLot.availableQuantity.toString(),
    mainStatus: mainLot.status,
    seasoning: seasoningLot.availableQuantity.toString(),
    seasoningUsedAt: seasoning.usedAt,
    usage: usage.map((row) => ({ ...row, quantity: row.quantity.toString() })),
  });

  const tx = {
    $queryRaw: () => Promise.resolve([]),
    $queryRawUnsafe: () => Promise.resolve([]),
    user: {
      findUnique: () =>
        Promise.resolve({
          ...principal,
          status: "ACTIVE",
          Role: {
            code: principal.role,
            type: principal.orgType,
            rolePermissions: principal.permissions.map((code) => ({
              permission: { code, isActive: true },
            })),
          },
          permissionDenials: [],
        }),
    },
    school: {
      findUnique: ({ where }: { where: { id: string } }) => {
        schoolLookups.push(where.id);
        return Promise.resolve({ status: "ACTIVE" });
      },
    },
    schoolMeal: {
      findMany: ({ where }: { where: { schoolId: string } }) => {
        assert.equal(where.schoolId, schoolId);
        const lunch = {
          code: "LUNCH",
          name: "Bữa trưa",
          sortOrder: 1,
          servingStart: parseMealTime("11:00"),
          servingEnd: options.noLunchCutoff ? null : parseMealTime("12:00"),
          menuDayDishs: [{ dishId }],
          dailyMealPortions: [
            { totalPortions: 30, MealAllocation: { status: "DISTRIBUTED" } },
          ],
        };
        return Promise.resolve([
          lunch,
          {
            ...lunch,
            code: "AFTERNOON",
            name: "Bữa xế",
            sortOrder: 2,
            servingStart: parseMealTime("14:00"),
            servingEnd: parseMealTime("15:00"),
            menuDayDishs: [],
          },
          {
            ...lunch,
            code: "MEAL_3",
            name: "Bữa bổ sung",
            sortOrder: 3,
            servingStart: parseMealTime("16:00"),
            servingEnd: parseMealTime("17:00"),
          },
        ]);
      },
    },
    cookingBatch: {
      findFirst: ({ where }: { where: { id: string; schoolId: string } }) =>
        Promise.resolve(
          [...menuBatches, foreignBatch].find(
            (row) => row.id === where.id && row.schoolId === where.schoolId,
          ) ?? null,
        ),
      update: ({
        where,
        data,
      }: {
        where: { id: string };
        data: Partial<typeof batch>;
      }) => {
        assert.equal(where.id, batchId);
        batchUpdates++;
        events.push("batch update");
        return Promise.resolve(Object.assign(batch, data));
      },
    },
    menuDay: { findUniqueOrThrow: () => Promise.resolve({ menuDate: date }) },
    menuDayDishIngredient: { count: () => Promise.resolve(1) },
    menuDayDish: { findMany: () => Promise.resolve(mealDishes) },
    menuMealPortionGroup: { findMany: () => Promise.resolve([]) },
    dailyMealPortion: {
      findMany: () =>
        Promise.resolve([
          {
            totalPortions: options.portions ?? 30,
            portionGroups: [],
            dailyAllergyPortions: [],
          },
        ]),
    },
    dish: { findUnique: () => Promise.resolve({ name: "Chicken" }) },
    cookingBatchDish: {
      findMany: ({ where }: { where: { cookingBatchId?: string } }) =>
        Promise.resolve(
          menuBatches
            .filter(
              (row) => !where.cookingBatchId || row.id === where.cookingBatchId,
            )
            .flatMap((row) =>
              row.dishes.map((dish) => ({
                ...dish,
                CookingBatch: { status: row.status },
              })),
            ),
        ),
    },
    // Bảng nối lô ↔ thực đơn: mỗi lô của fixture phục vụ đúng thực đơn chính.
    cookingBatchMenuDish: {
      findMany: ({
        where,
      }: {
        where: {
          cookingBatchId?: string;
          menuDayId?: string;
          mealType?: string;
        };
      }) =>
        Promise.resolve(
          menuBatches
            .filter(
              (row) =>
                (!where.cookingBatchId || row.id === where.cookingBatchId) &&
                (!where.menuDayId || row.menuDayId === where.menuDayId) &&
                (!where.mealType || row.mealType === where.mealType) &&
                (Boolean(where.cookingBatchId) ||
                  String(row.status) !== "CANCELLED"),
            )
            .flatMap((row) =>
              row.dishes.map((dish) => ({
                ...dish,
                menuDayId: row.menuDayId,
                mealType: row.mealType,
                schoolMeal: row.schoolMeal,
                CookingBatchDish: { CookingBatch: { status: row.status } },
              })),
            ),
        ),
    },
    cookingBatchLot: {
      findMany: ({
        where,
      }: {
        where: {
          ingredientLotId: { in: string[] };
          CookingBatch: { status: { in: string[] } };
        };
      }) =>
        Promise.resolve(
          menuBatches
            .filter((row) => where.CookingBatch.status.in.includes(row.status))
            .flatMap((row) => row.cookingBatchLots)
            .filter((allocation) =>
              where.ingredientLotId.in.includes(allocation.ingredientLotId),
            ),
        ),
    },
    menuMealSeasoningLot: {
      findMany: ({
        where,
      }: {
        where: {
          ingredientLotId?: { in: string[] };
          menuDayId?: string;
          mealType?: string;
          usedAt?: null;
          OR?: {
            menuDayId?: string;
            schoolMeal?: { code: string };
            OR?: { schoolMeal?: { code: string } }[];
          }[];
        };
      }) =>
        Promise.resolve(
          seasonings.filter(
            (row) =>
              (where.usedAt === undefined || row.usedAt === where.usedAt) &&
              (!where.ingredientLotId ||
                where.ingredientLotId.in.includes(row.ingredientLotId)) &&
              (!where.menuDayId || row.menuDayId === where.menuDayId) &&
              (!where.mealType || row.mealType === where.mealType) &&
              (!where.OR ||
                where.OR.some(
                  (meal) =>
                    (!meal.menuDayId || meal.menuDayId === row.menuDayId) &&
                    (meal.schoolMeal?.code ?? meal.OR?.[0].schoolMeal?.code) ===
                      row.mealType,
                )),
          ),
        ),
      update: ({
        where,
        data,
      }: {
        where: { id: string };
        data: { usedAt: Date };
      }) => {
        assert.equal(where.id, seasoning.id);
        seasoning.usedAt = data.usedAt;
        return Promise.resolve(seasoning);
      },
    },
    ingredientLot: {
      findMany: ({
        where,
      }: {
        where: { id: { in: string[] }; status?: string };
      }) =>
        Promise.resolve(
          lots.filter(
            (lot) =>
              where.id.in.includes(lot.id) &&
              (!where.status || where.status === lot.status),
          ),
        ),
      findUniqueOrThrow: ({ where }: { where: { id: string } }) =>
        Promise.resolve(lots.find((lot) => lot.id === where.id)!),
      updateMany: ({
        where,
        data,
      }: {
        where: {
          id: string;
          status: string;
          availableQuantity: { gte: Prisma.Decimal };
        };
        data: {
          availableQuantity: { decrement: Prisma.Decimal };
          status: string;
        };
      }) => {
        const lot = lots.find((item) => item.id === where.id);
        events.push("stock update " + where.id);
        if (
          options.stockUpdateMiss ||
          !lot ||
          lot.status !== where.status ||
          lot.availableQuantity.lt(where.availableQuantity.gte)
        )
          return Promise.resolve({ count: 0 });
        lot.availableQuantity = lot.availableQuantity.sub(
          data.availableQuantity.decrement,
        );
        lot.status = data.status;
        return Promise.resolve({ count: 1 });
      },
    },
    inventoryTransaction: {
      count: ({
        where,
      }: {
        where: {
          referenceId: string | { in: string[] };
          referenceType: Usage["referenceType"];
        };
      }) =>
        Promise.resolve(
          usage.filter(
            (row) =>
              row.referenceType === where.referenceType &&
              (typeof where.referenceId === "string"
                ? row.referenceId === where.referenceId
                : where.referenceId.in.includes(row.referenceId)),
          ).length,
        ),
      create: ({ data }: { data: Usage }) => {
        usage.push(data);
        events.push("usage created");
        return Promise.resolve(data);
      },
    },
  };
  const db = {
    $transaction: async <T>(operation: (client: typeof tx) => Promise<T>) => {
      const originalBatch = { ...batch };
      const originalLots = lots.map((lot) => ({ ...lot }));
      const originalSeasoning = { ...seasoning };
      const originalUsageLength = usage.length;
      try {
        const result = await operation(tx);
        events.push("commit");
        return result;
      } catch (error) {
        Object.assign(batch, originalBatch);
        lots.forEach((lot, index) => Object.assign(lot, originalLots[index]));
        Object.assign(seasoning, originalSeasoning);
        usage.length = originalUsageLength;
        events.push("rollback");
        throw error;
      }
    },
  } as unknown as PrismaClient;

  const service = createKitchenLifecycle(
    () => Promise.resolve(db),
    {
      prepareCookingCompleted: (_tx, id, actorId) => {
        assert.equal(id, batchId);
        assert.equal(actorId, staffId);
        events.push("proof prepared");
        if (options.proofFailure)
          return Promise.reject(new Error("Injected proof write failure"));
        return Promise.resolve({ kind: "cooking-batches", id });
      },
      scheduleAnchor: (ref) => {
        if (ref) {
          assert.deepEqual(ref, { kind: "cooking-batches", id: batchId });
          events.push("anchor scheduled");
        }
      },
    },
    () => "2026-11-11",
    () => new Date("2026-11-11T" + (options.clock ?? "11:30:00") + "+07:00"),
  );

  return {
    service,
    principal,
    batch,
    mainLot,
    seasoning,
    seasoningLot,
    usage,
    events,
    schoolLookups,
    snapshot,
    batchUpdates: () => batchUpdates,
  };
}

const forbidden = {
  statusCode: 403,
  message: "Bạn không có quyền thực hiện thao tác này",
};
const foreign = {
  statusCode: 404,
  message: "Không tìm thấy mẻ chế biến trong trường",
};
const conflict = (message: string) => ({ statusCode: 409, message });
const lunchClosed = conflict(
  "Đã qua giờ hoàn thành phân bổ Bữa trưa (12:00). Không tạo/bắt đầu mẻ mới",
);
const changedPortions = conflict(
  "Chicken: số suất đã thay đổi (30 → 31). Kiểm tra lại mẻ.",
);
const insufficientStock = conflict("Không đủ đồ lưu kho cho các mẻ.");
const insufficientSeasoning = conflict("Không đủ gia vị trong kho.");

interface Rejection {
  targetId?: string;
  permissionMissing?: boolean;
  error: { statusCode: number; message: string };
}

interface ConfirmCase {
  name: string;
  options?: Scenario;
  reject?: Rejection;
}

const confirmCases: ConfirmCase[] = [
  { name: "confirms a lunch batch without consuming stock" },
  {
    name: "accepts the first afternoon minute at 12:01",
    options: { mealType: "AFTERNOON", clock: "12:01:00" },
  },
  {
    name: "accepts lunch exactly at serving_end",
    options: { clock: "12:00:00" },
  },
  {
    name: "rejects lunch after the cutoff",
    options: { clock: "12:15:00" },
    reject: { error: lunchClosed },
  },
  {
    name: "rejects an afternoon batch before its time window",
    options: { mealType: "AFTERNOON", clock: "11:45:00" },
    reject: {
      error: conflict("Bữa xế mở sau 12:00 (giờ hoàn thành phân bổ Bữa trưa)"),
    },
  },
  {
    name: "blocks an afternoon batch when the previous meal has no serving_end",
    options: { mealType: "AFTERNOON", noLunchCutoff: true },
    reject: {
      error: conflict(
        "BGH cần cấu hình giờ bắt đầu chế biến và giờ hoàn thành phân bổ của Bữa trưa trước",
      ),
    },
  },
  {
    name: "rejects an actor without confirmation permission",
    reject: { permissionMissing: true, error: forbidden },
  },
  {
    name: "rejects a batch belonging to a different school",
    reject: { targetId: foreignBatchId, error: foreign },
  },
  {
    name: "rejects changed finalized portions",
    options: { portions: 31 },
    reject: { error: changedPortions },
  },
  {
    name: "rejects insufficient reserved main ingredient stock",
    options: { mainStock: "1.999" },
    reject: { error: insufficientStock },
  },
  {
    name: "rejects a shared seasoning shortage",
    options: { seasoningStock: "0.049" },
    reject: { error: insufficientSeasoning },
  },
  {
    name: "returns an already confirmed batch without a second update",
    options: { state: "CONFIRMED", clock: "12:15:00" },
  },
  {
    name: "rejects an unconfirmed batch with no reserved ingredient lot",
    options: { noBatchLots: true },
    reject: {
      error: conflict("Mẻ chưa có số suất hoặc nguyên liệu. Kiểm tra lại mẻ."),
    },
  },
];

for (const [index, scenario] of confirmCases.entries()) {
  const code = String(index + 1).padStart(2, "0");
  void test(
    "confirmCookingBatch UTCID" + code + " " + scenario.name,
    async () => {
      const f = fixture("confirm", scenario.options);
      const before = f.snapshot();
      const actor = scenario.reject?.permissionMissing
        ? { ...f.principal, permissions: [] }
        : f.principal;
      const call = f.service.confirm(
        scenario.reject?.targetId ?? batchId,
        actor,
      );
      if (scenario.reject) {
        await assert.rejects(call, scenario.reject.error);
        assert.deepEqual(f.snapshot(), before);
        assert.equal(f.batchUpdates(), 0);
        assert.equal(
          f.events.some((event) => event.startsWith("stock update")),
          false,
        );
        if (scenario.reject.permissionMissing)
          assert.equal(f.schoolLookups.length, 0);
        return;
      }
      const result = await call;
      assert.equal(result.status, "CONFIRMED");
      if (scenario.options?.state === "CONFIRMED") {
        assert.equal(result.confirmedAt, previousTimestamp.toISOString());
        assert.deepEqual(f.snapshot(), before);
        assert.equal(f.batchUpdates(), 0);
        return;
      }
      assert.equal(f.batch.confirmedByUserId, staffId);
      assert.ok(f.batch.confirmedAt instanceof Date);
      assert.equal(result.confirmedAt, f.batch.confirmedAt.toISOString());
      assert.deepEqual(f.snapshot(), {
        ...before,
        status: "CONFIRMED",
        confirmedBy: staffId,
        confirmedAt: f.batch.confirmedAt,
      });
      assert.deepEqual(f.events, ["batch update", "commit"]);
    },
  );
}

void test("confirm on an official batch only records the cooking start", async () => {
  const f = fixture("confirm", { state: "CONFIRMED", notStarted: true });
  const result = await f.service.confirm(batchId, f.principal);
  assert.equal(result.status, "CONFIRMED");
  assert.equal(result.confirmedAt, previousTimestamp.toISOString());
  assert.equal(f.batch.cookingStartedByUserId, staffId);
  assert.ok(f.batch.cookingStartedAt instanceof Date);
  assert.equal(result.cookingStartedAt, f.batch.cookingStartedAt.toISOString());
  assert.equal(f.batchUpdates(), 1);
  // Bấm lại không ghi đè giờ bắt đầu.
  await f.service.confirm(batchId, f.principal);
  assert.equal(f.batchUpdates(), 1);
});

void test("confirm rejects starting an official lunch batch after the cutoff", async () => {
  const f = fixture("confirm", {
    state: "CONFIRMED",
    notStarted: true,
    clock: "12:15:00",
  });
  await assert.rejects(f.service.confirm(batchId, f.principal), lunchClosed);
  assert.equal(f.batchUpdates(), 0);
  assert.equal(f.batch.cookingStartedAt, null);
});

void test("complete rejects an official batch the kitchen has not started", async () => {
  const f = fixture("complete", { notStarted: true });
  await assert.rejects(
    f.service.complete(batchId, f.principal),
    conflict('Mẻ chưa bắt đầu nấu. Bấm "Nấu" trước khi ghi nhận nấu xong.'),
  );
  assert.equal(f.batchUpdates(), 0);
  assert.equal(f.batch.status, "CONFIRMED");
});

function checkCompletedStock(
  f: ReturnType<typeof fixture>,
  expectedStock = "2.8",
) {
  assert.equal(f.batch.status, "COMPLETED");
  assert.equal(f.batch.completedByUserId, staffId);
  assert.ok(f.batch.completedAt instanceof Date);
  assert.equal(f.mainLot.availableQuantity.toString(), expectedStock);
  assert.deepEqual(
    f.usage
      .filter((row) => row.referenceType === "COOKING_BATCH")
      .map(({ ingredientLotId, quantity, referenceId }) => ({
        ingredientLotId,
        quantity: quantity.toString(),
        referenceId,
      })),
    [{ ingredientLotId: mainLotId, quantity: "2.2", referenceId: batchId }],
  );
  assert.equal(
    f.events.filter((event) => event === "proof prepared").length,
    1,
  );
  assert.deepEqual(f.events.slice(-2), ["commit", "anchor scheduled"]);
}

void test("completeCookingBatch UTCID01 records completion and deducts cooking and sample stock", async () => {
  const f = fixture("complete");
  const result = await f.service.complete(batchId, f.principal, {
    note: "Cooked as planned",
  });
  assert.equal(result.status, "COMPLETED");
  assert.equal(result.note, "Cooked as planned");
  assert.equal(result.inventoryDeducted, true);
  checkCompletedStock(f);
});

void test("completeCookingBatch UTCID02 consumes shared seasonings when the last batch finishes", async () => {
  const f = fixture("complete", { seasoningStock: "0.5" });
  const result = await f.service.complete(batchId, f.principal);
  assert.equal(result.mealSeasoningsConsumed, true);
  assert.equal(f.seasoningLot.availableQuantity.toString(), "0.4");
  assert.ok(f.seasoning.usedAt instanceof Date);
  const sharedUsage = f.usage.filter(
    (row) => row.referenceType === "MENU_MEAL_SEASONING",
  );
  assert.equal(sharedUsage.length, 1);
  assert.equal(sharedUsage[0].quantity.toString(), "0.1");
  assert.equal(sharedUsage[0].referenceId, seasoningId);
  checkCompletedStock(f);
});

void test("completeCookingBatch UTCID03 leaves seasoning reserved while another batch cooks", async () => {
  const f = fixture("complete", {
    seasoningStock: "0.5",
    incompleteSibling: true,
  });
  const result = await f.service.complete(batchId, f.principal);
  assert.equal(result.mealSeasoningsConsumed, false);
  assert.equal(f.seasoningLot.availableQuantity.toString(), "0.5");
  assert.equal(f.seasoning.usedAt, null);
  assert.equal(f.usage.length, 1);
  checkCompletedStock(f);
});

void test("completeCookingBatch UTCID04 returns an already completed batch without another deduction", async () => {
  const f = fixture("complete", {
    state: "COMPLETED",
    priorUsage: true,
    mainStock: "2.8",
  });
  const before = f.snapshot();
  const result = await f.service.complete(batchId, f.principal);
  assert.equal(result.status, "COMPLETED");
  assert.equal(result.completedAt, previousTimestamp.toISOString());
  assert.equal(result.inventoryDeducted, true);
  assert.deepEqual(f.snapshot(), before);
  assert.deepEqual(f.events, ["commit"]);
});

const completeRejections: (Rejection & { name: string; options?: Scenario })[] =
  [
    {
      name: "rejects a batch that has not been confirmed",
      options: { state: "UNCONFIRMED" },
      error: conflict("Mẻ chưa chính thức, chưa thể ghi nhận nấu xong."),
    },
    {
      name: "rejects an actor without completion permission",
      permissionMissing: true,
      error: forbidden,
    },
    {
      name: "rejects a batch belonging to another school",
      targetId: foreignBatchId,
      error: foreign,
    },
    {
      name: "rejects changed finalized portions",
      options: { portions: 31 },
      error: changedPortions,
    },
    {
      name: "rejects insufficient stock for cooking and sample quantities",
      options: { mainStock: "2.199" },
      error: insufficientStock,
    },
    {
      name: "rejects an inconsistent prior usage entry",
      options: { priorUsage: true },
      error: conflict("Mẻ cũ có dữ liệu chưa khớp. Liên hệ quản trị."),
    },
    {
      name: "rolls back when the conditional stock update matches no lot",
      options: { stockUpdateMiss: true },
      error: conflict("Tồn kho vừa thay đổi. Vui lòng thử lại."),
    },
  ];

for (const [index, scenario] of completeRejections.entries()) {
  const code = String(index + 5).padStart(2, "0");
  void test(
    "completeCookingBatch UTCID" + code + " " + scenario.name,
    async () => {
      const f = fixture("complete", scenario.options);
      const before = f.snapshot();
      const actor = scenario.permissionMissing
        ? { ...f.principal, permissions: [] }
        : f.principal;
      await assert.rejects(
        f.service.complete(scenario.targetId ?? batchId, actor),
        scenario.error,
      );
      assert.deepEqual(f.snapshot(), before);
      if (scenario.permissionMissing) assert.deepEqual(f.events, []);
      else if (scenario.options?.stockUpdateMiss)
        assert.deepEqual(f.events, ["stock update " + mainLotId, "rollback"]);
      else assert.deepEqual(f.events, ["rollback"]);
    },
  );
}

void test("completeCookingBatch UTCID13 marks a lot depleted when its full balance is used", async () => {
  const f = fixture("complete", { mainStock: "2.2" });
  const result = await f.service.complete(batchId, f.principal);
  assert.equal(result.inventoryDeducted, true);
  assert.equal(f.mainLot.status, "DEPLETED");
  checkCompletedStock(f, "0");
});

void test("TC4: complete records a started lunch batch after serving_end", async () => {
  const f = fixture("complete", { clock: "12:15:00" });
  const result = await f.service.complete(batchId, f.principal);
  assert.equal(result.status, "COMPLETED");
  assert.equal(result.inventoryDeducted, true);
  checkCompletedStock(f);
});

void test("completeCookingBatch UTCID14 rolls back main stock when shared seasoning is short", async () => {
  const f = fixture("complete", { seasoningStock: "0.099" });
  const before = f.snapshot();
  await assert.rejects(
    f.service.complete(batchId, f.principal),
    insufficientSeasoning,
  );
  assert.deepEqual(f.snapshot(), before);
  assert.deepEqual(f.events, [
    "stock update " + mainLotId,
    "usage created",
    "batch update",
    "rollback",
  ]);
});

void test("completeCookingBatch UTCID15 rolls back and returns 503 when proof preparation fails", async (t) => {
  const logError = t.mock.method(console, "error", () => undefined);
  const f = fixture("complete", { proofFailure: true });
  const before = f.snapshot();
  await assert.rejects(f.service.complete(batchId, f.principal), {
    statusCode: 503,
    message: "Không thể xử lý phân quyền. Vui lòng thử lại sau.",
  });
  assert.deepEqual(f.snapshot(), before);
  assert.deepEqual(f.events, [
    "stock update " + mainLotId,
    "usage created",
    "batch update",
    "proof prepared",
    "rollback",
  ]);
  assert.deepEqual(
    logError.mock.calls.map((call) => call.arguments),
    [["Database operation failed"]],
  );
});

void test("TC19-22 | mẻ bữa mới đọc mã cấu hình và mở khi bữa trước đã giao và qua giờ", async () => {
  const f = fixture("confirm", {
    state: "CONFIRMED",
    notStarted: true,
    clock: "12:15:00",
    schoolMeal: { code: "MEAL_3" },
  });
  const result = await f.service.confirm(batchId, f.principal);
  assert.equal(result.mealType, "MEAL_3");
  assert.equal(f.batchUpdates(), 1);
});
