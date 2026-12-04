import assert from "node:assert/strict";
import { parseMealTime } from "../src/utils/school-meal-code";
import { test } from "node:test";
import { Prisma, type CookingMode } from "../src/generated/prisma/client";
import {
  createKitchenLifecycle,
  groupDishPlans,
  type DishPlans,
} from "../src/modules/kitchen/kitchen.service";
import { kitchenRepository } from "../src/modules/kitchen/kitchen.repository";
import { validateKitchenPlan } from "../src/modules/kitchen/kitchen.validation";
import { testStaff } from "./helpers/authorization";
import { createRetainedSampleService } from "../src/modules/retained-sample/retained-sample.service";
import type { SampleRow } from "../src/modules/retained-sample/retained-sample.repository";

const makePlan = (count: number, lot: string, amount = count) => ({
  plannedPortions: count,
  lots: [{ ingredientLotId: lot, quantityUsed: String(amount), unit: "g" }],
});

void test("separate mode keeps one dish per child and does not split unrelated dishes", () => {
  const input: DishPlans[] = [
    { dishId: "chicken", plans: [makePlan(60, "c1"), makePlan(40, "c2")] },
    ...["beef", "rice", "soup"].map((dishId) => ({
      dishId,
      plans: [makePlan(100, dishId)],
    })),
  ];
  const children = groupDishPlans(input, "SEPARATE_BY_LOT");
  assert.deepEqual(
    children.map((c) => c.plannedPortions),
    [60, 40, 100, 100, 100],
  );
  assert.deepEqual(
    children.map((c) => c.dishes[0].dishId),
    ["chicken", "chicken", "beef", "rice", "soup"],
  );
  assert.ok(children.every((c) => c.dishes.length === 1));
  assert.equal(input[1].plans[0].lots[0].quantityUsed, "100");
});

void test("different ingredient lots and allergy demand conserve every dish and lot", () => {
  const input: DishPlans[] = [
    { dishId: "chicken", plans: [makePlan(60, "c1"), makePlan(40, "c2")] },
    { dishId: "rice", plans: [makePlan(30, "r1"), makePlan(70, "r2")] },
    { dishId: "alternative", plans: [makePlan(10, "a1")] },
  ];
  const children = groupDishPlans(input, "SEPARATE_BY_LOT");
  assert.deepEqual(
    children.map((c) => c.plannedPortions),
    [60, 40, 30, 70, 10],
  );
  assert.ok(children.every((c) => c.dishes.length === 1));
  for (const dish of input) {
    const actual = children.flatMap((c) =>
      c.dishes.filter((d) => d.dishId === dish.dishId),
    );
    assert.equal(
      actual.reduce((n, d) => n + d.plannedPortions, 0),
      dish.plans.reduce((n, plan) => n + plan.plannedPortions, 0),
    );
    for (const plan of dish.plans) {
      const used = actual
        .flatMap((d) => d.lots)
        .filter((l) => l.ingredientLotId === plan.lots[0].ingredientLotId)
        .reduce((n, l) => n.add(l.quantityUsed), new Prisma.Decimal(0));
      assert.equal(
        used.toString(),
        new Prisma.Decimal(plan.lots[0].quantityUsed).toString(),
      );
    }
  }
});

void test("combine mode makes one child per dish even with unequal demand", () => {
  const children = groupDishPlans(
    [
      {
        dishId: "regular",
        plans: [
          {
            plannedPortions: 90,
            lots: [makePlan(50, "c1").lots[0], makePlan(40, "c2").lots[0]],
          },
        ],
      },
      { dishId: "alternative", plans: [makePlan(10, "alt")] },
    ],
    "COMBINE_LOTS",
  );
  assert.equal(children.length, 2);
  assert.deepEqual(
    children.map((c) => c.dishes[0].plannedPortions),
    [90, 10],
  );
  assert.equal(children[0].dishes[0].lots.length, 2);
});

void test("planning rejects duplicate dishes, invalid portions and invalid combine plans", () => {
  assert.throws(() =>
    groupDishPlans(
      [
        { dishId: "a", plans: [makePlan(1, "l")] },
        { dishId: "a", plans: [makePlan(1, "l")] },
      ],
      "SEPARATE_BY_LOT",
    ),
  );
  assert.throws(() =>
    groupDishPlans(
      [{ dishId: "a", plans: [makePlan(0, "l")] }],
      "SEPARATE_BY_LOT",
    ),
  );
  assert.throws(() =>
    groupDishPlans(
      [{ dishId: "a", plans: [makePlan(1, "l1"), makePlan(1, "l2")] }],
      "COMBINE_LOTS",
    ),
  );
});

const principal = {
  ...testStaff,
  permissions: [
    "cooking_batch.create",
    "cooking_batch.confirm",
    "cooking_batch.complete",
    "cooking_batch.view",
    "retained_sample.create",
  ],
};
const meal = {
  menuDayId: "00000000-0000-4000-8000-000000000099",
  mealType: "LUNCH" as const,
};

function fixture(
  mode: CookingMode,
  shared = false,
  proofs?: Parameters<typeof createKitchenLifecycle>[1],
  today?: string,
  clock = "10:30",
) {
  type Lot = {
    id: string;
    unit: string;
    lotCode: string;
    availableQuantity: Prisma.Decimal;
    status: string;
    DeliveryItem: {
      SupplyRequestItem: {
        ingredientEntryId: string;
        IngredientEntry: { Ingredient: { name: string } };
      };
    };
  };
  const lots: Lot[] = (
    shared
      ? [["shared", "e", 200]]
      : [
          ["c1", "c", 60],
          ["c2", "c", 40],
          ["beef", "b", 100],
          ["rice", "r", 100],
          ["soup", "s", 100],
        ]
  ).map(([id, entry, amount]) => ({
    id: String(id),
    lotCode: String(id),
    unit: "g",
    availableQuantity: new Prisma.Decimal(amount),
    status: "AVAILABLE",
    DeliveryItem: {
      SupplyRequestItem: {
        ingredientEntryId: String(entry),
        IngredientEntry: { Ingredient: { name: String(entry) } },
      },
    },
  }));
  const dishEntries = shared
    ? [
        ["one", "e"],
        ["two", "e"],
      ]
    : [
        ["chicken", "c"],
        ["beef", "b"],
        ["rice", "r"],
        ["soup", "s"],
      ];
  type Child = {
    id: string;
    batchGroupId: string;
    BatchGroup: { id: string; batchCode: string };
    batchCode: string;
    menuDayId: string;
    serviceDate: Date;
    dishId: string | null;
    mealType: "LUNCH" | null;
    schoolMeal: { code: string };
    schoolMealId: string;
    cookingModeApplied: CookingMode;
    status: string;
    plannedPortions: number;
    note: null;
    confirmedAt: Date | null;
    cookingStartedAt?: Date | null;
    completedAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
    Dish: { name: string } | null;
    MenuDay: { menuDate: Date };
    dishes: {
      dishId: string;
      plannedPortions: number;
      schoolMealId: string;
      Dish: { name: string };
    }[];
    cookingBatchLots: {
      dishId: string;
      ingredientLotId: string;
      quantityUsed: Prisma.Decimal;
      sampleQuantity?: Prisma.Decimal;
      unit: string;
    }[];
  };
  const children: Child[] = [];
  const menuDishRows: unknown[] = [];
  const groups: { id: string; batchCode: string; schoolMealId: string }[] = [];
  const usage: {
    ingredientLotId: string;
    referenceId: string;
    quantity: Prisma.Decimal;
  }[] = [];
  const date = new Date("2026-11-11");
  const schoolMealId = "school-lunch";
  const schoolMeals = [
    {
      id: schoolMealId,
      code: "LUNCH",
      name: "Bữa trưa",
      sortOrder: 1,
      servingStart: parseMealTime("11:00"),
      servingEnd: parseMealTime("12:00"),
    },
  ];
  const tx = {
    $queryRaw: () => Promise.resolve().then(() => []),
    $queryRawUnsafe: () => Promise.resolve().then(() => []),
    user: {
      findUnique: () =>
        Promise.resolve().then(() => ({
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
        })),
    },
    school: {
      findUnique: () => Promise.resolve().then(() => ({ status: "ACTIVE" })),
      findFirst: () =>
        Promise.resolve().then(() => ({
          cookingMode: mode,
          lunchTime: date,
          afternoonMealTime: date,
          schoolMeals,
        })),
    },
    schoolAcademicYear: { findFirst: () => Promise.resolve(null) },
    schoolMeal: {
      findMany: () =>
        Promise.resolve(
          schoolMeals.map((meal) => ({
            ...meal,
            menuDayDishs: meal.code === "LUNCH" ? [{ dishId: "dish" }] : [],
            dailyMealPortions: [
              { totalPortions: 30, MealAllocation: { status: "DISTRIBUTED" } },
            ],
          })),
        ),
    },
    class: {
      findMany: (): Promise<{ id: string; name: string }[]> =>
        Promise.resolve([]),
    },
    menuDay: {
      findFirst: ({
        select,
      }: {
        select?: {
          menuDayDishes?: { where?: { schoolMeal?: { code: string } } };
        };
      }) =>
        Promise.resolve().then(() => ({
          menuDate: date,
          approvalStatus: "APPROVED",
          menuDayDishes: dishEntries.map(([dishId, entry]) => ({
            dishId,
            schoolMealId: schoolMeals.find(
              ({ code }) =>
                code ===
                (select?.menuDayDishes?.where?.schoolMeal?.code ?? "LUNCH"),
            )?.id,
            schoolMeal: {
              code: select?.menuDayDishes?.where?.schoolMeal?.code ?? "LUNCH",
            },
            Dish: {
              schoolId: principal.schoolId,
              status: "ACTIVE",
              name: dishId,
            },
            ingredients: [
              {
                ingredientId: entry,
                quantityPerPortion: new Prisma.Decimal(1),
                unit: "g",
                ingredient: { ingredientEntries: [{ id: entry }] },
              },
            ],
          })),
        })),
      findUniqueOrThrow: () =>
        Promise.resolve().then(() => ({ menuDate: date })),
      update: () => Promise.resolve().then(() => ({ id: "menu-day" })),
    },
    menuDayDish: {
      findMany: () =>
        Promise.resolve().then(() =>
          dishEntries.map(([dishId]) => ({ dishId })),
        ),
    },
    menuDayDishIngredient: { count: () => Promise.resolve().then(() => 1) },
    menuMealPortionGroup: { findMany: () => Promise.resolve().then(() => []) },
    dailyMealPortion: {
      findMany: () =>
        Promise.resolve().then(() => [
          { totalPortions: 100, portionGroups: [], dailyAllergyPortions: [] },
        ]),
    },
    dailyAllergyPortion: {
      findFirst: () => Promise.resolve().then(() => null),
    },
    menuMealSeasoning: { findMany: () => Promise.resolve().then(() => []) },
    menuMealSeasoningLot: { findMany: () => Promise.resolve().then(() => []) },
    cookingBatchGroup: {
      create: ({
        data,
      }: {
        data: { batchCode: string; schoolMealId: string };
      }) =>
        Promise.resolve().then(() => {
          const g = {
            id: `group-${groups.length}`,
            batchCode: data.batchCode,
            schoolMealId: data.schoolMealId,
          };
          groups.push(g);
          return g;
        }),
    },
    cookingBatchMenuDish: {
      createMany: ({ data }: { data: unknown[] }) =>
        Promise.resolve().then(() => {
          menuDishRows.push(...data);
          return { count: data.length };
        }),
      // Lô của fixture phục vụ đúng thực đơn chính (một dòng nối mỗi món).
      findMany: ({
        where,
      }: {
        where: {
          cookingBatchId?: string;
          menuDayId?: string;
          mealType?: string;
        };
      }) =>
        Promise.resolve().then(() =>
          children
            .filter(
              (child) =>
                (!where.cookingBatchId || child.id === where.cookingBatchId) &&
                (!where.menuDayId || child.menuDayId === where.menuDayId) &&
                (!where.mealType || child.mealType === where.mealType) &&
                (Boolean(where.cookingBatchId) ||
                  String(child.status) !== "CANCELLED"),
            )
            .flatMap((child) =>
              child.dishes.map((dish) => ({
                ...dish,
                menuDayId: child.menuDayId,
                mealType: child.mealType,
                schoolMeal: child.schoolMeal,
                CookingBatchDish: { CookingBatch: { status: child.status } },
              })),
            ),
        ),
    },
    cookingBatch: {
      findMany: () => Promise.resolve().then(() => children.slice()),
      create: ({
        data,
      }: {
        data: Omit<Child, "dishes" | "schoolMeal"> & {
          dishes: { create: Child["dishes"] };
        };
      }) =>
        Promise.resolve().then(() => {
          const child: Child = {
            ...data,
            schoolMeal: {
              code: schoolMeals.find((meal) => meal.id === data.schoolMealId)!
                .code,
            },
            id: `child-${children.length}`,
            status: data.status,
            note: null,
            confirmedAt: data.confirmedAt,
            cookingStartedAt: data.cookingStartedAt ?? null,
            completedAt: null,
            createdAt: date,
            updatedAt: date,
            BatchGroup: groups.find((g) => g.id === data.batchGroupId)!,
            Dish: null,
            MenuDay: { menuDate: date },
            dishes: data.dishes.create.map((d) => ({
              ...d,
              schoolMealId: data.schoolMealId,
              Dish: { name: d.dishId },
            })),
            cookingBatchLots: [],
          };
          children.push(child);
          return child;
        }),
      findUniqueOrThrow: ({ where }: { where: { id: string } }) =>
        Promise.resolve().then(() => children.find((c) => c.id === where.id)!),
      findFirst: ({ where }: { where: { id: string } }) =>
        Promise.resolve().then(
          () => children.find((c) => c.id === where.id) ?? null,
        ),
      update: ({
        where,
        data,
      }: {
        where: { id: string };
        data: Partial<Child>;
      }) =>
        Promise.resolve().then(() =>
          Object.assign(
            children.find((c) => c.id === where.id)!,
            data,
          ),
        ),
    },
    cookingBatchDish: {
      findMany: () =>
        Promise.resolve().then(() =>
          children.flatMap((c) =>
            c.dishes.map((d) => ({ ...d, CookingBatch: { status: c.status } })),
          ),
        ),
    },
    cookingBatchLot: {
      findMany: ({ where }: { where: { ingredientLotId: { in: string[] } } }) =>
        Promise.resolve().then(() =>
          children
            .filter((c) => c.status !== "COMPLETED")
            .flatMap((c) => c.cookingBatchLots)
            .filter((l) =>
              where.ingredientLotId.in.includes(l.ingredientLotId),
            ),
        ),
      createMany: ({
        data,
      }: {
        data: {
          cookingBatchId: string;
          dishId: string;
          ingredientLotId: string;
          quantityUsed: string;
          unit: string;
        }[];
      }) =>
        Promise.resolve().then(() => {
          for (const l of data)
            children
              .find((c) => c.id === l.cookingBatchId)!
              .cookingBatchLots.push({
                ...l,
                quantityUsed: new Prisma.Decimal(l.quantityUsed),
              });
          return { count: data.length };
        }),
    },
    ingredientLot: {
      findMany: ({ where }: { where: { id?: { in: string[] } } }) =>
        Promise.resolve().then(() =>
          lots.filter((l) => !where.id || where.id.in.includes(l.id)),
        ),
      updateMany: ({
        where,
        data,
      }: {
        where: { id: string };
        data: {
          availableQuantity: { decrement: Prisma.Decimal };
          status: string;
        };
      }) =>
        Promise.resolve().then(() => {
          const l = lots.find((l) => l.id === where.id)!;
          l.availableQuantity = l.availableQuantity.sub(
            data.availableQuantity.decrement,
          );
          l.status = data.status;
          return { count: 1 };
        }),
    },
    inventoryTransaction: {
      count: ({ where }: { where: { referenceId: string } }) =>
        Promise.resolve().then(
          () => usage.filter((u) => u.referenceId === where.referenceId).length,
        ),
      create: ({ data }: { data: (typeof usage)[number] }) =>
        Promise.resolve().then(() => {
          usage.push(data);
          return data;
        }),
    },
  };
  const db = {
    $transaction: <T>(operation: (client: typeof tx) => Promise<T>) =>
      Promise.resolve().then(() => operation(tx)),
  };
  return {
    service: createKitchenLifecycle(
      () => Promise.resolve().then(() => db as never),
      proofs ?? {
        prepareCookingCompleted: () => Promise.resolve(null),
        scheduleAnchor: () => {},
      },
      // Cố định "hôm nay" đúng ngày thực đơn của fixture (chỉ nấu bữa hôm nay).
      () => today ?? date.toISOString().slice(0, 10),
      () => new Date(`2026-11-11T${clock}:00+07:00`),
    ),
    db,
    tx,
    children,
    menuDishRows,
    groups,
    schoolMeals,
    lots,
    usage,
  };
}

void test("unfinalized class lookup uses the menu school and grade, academic year, date and meal", async () => {
  const date = new Date("2026-11-11T00:00:00Z");
  let classQuery: Record<string, unknown> | undefined;
  const tx = {
    schoolAcademicYear: {
      findFirst: () => Promise.resolve({ academicYear: "2026-2027" }),
    },
    class: {
      findMany: (query: Record<string, unknown>) => {
        classQuery = query;
        return Promise.resolve([{ id: "c", name: "2A" }]);
      },
    },
  };
  const missing = await kitchenRepository.unfinalizedClasses(
    tx as never,
    meal,
    principal.schoolId!,
    date,
  );
  assert.equal(missing[0].name, "2A");
  const where = classQuery!.where as { AND: unknown[] };
  assert.deepEqual(where.AND[1], {
    OR: [{ academicYear: "2026-2027" }, { academicYear: null }],
  });
  assert.deepEqual(where.AND[2], {
    status: "ACTIVE",
    dailyMealPortions: {
      none: {
        mealDate: date,
        schoolMeal: { code: "LUNCH" },
        status: "FINALIZED",
      },
    },
  });
  assert.match(JSON.stringify(where.AND[0]), new RegExp(principal.schoolId!));
  assert.match(JSON.stringify(where.AND[0]), new RegExp(meal.menuDayId));
});

void test("preview and create wait for all eligible classes without reserving stock", async () => {
  const f = fixture("COMBINE_LOTS");
  f.tx.class.findMany = () => Promise.resolve([{ id: "class-2", name: "2A" }]);
  await assert.rejects(
    f.service.preview(validateKitchenPlan(meal), principal),
    { statusCode: 409 },
  );
  await assert.rejects(f.service.plan(validateKitchenPlan(meal), principal), {
    statusCode: 409,
  });
  assert.equal(f.groups.length, 0);
  assert.equal(f.children.length, 0);
  assert.equal(f.usage.length, 0);
});

void test("meal API creates one child per dish and lot, and retry never reserves twice", async () => {
  const f = fixture("SEPARATE_BY_LOT");
  const result = await f.service.plan(validateKitchenPlan(meal), principal);
  assert.equal(result.groups.length, 1);
  assert.equal(result.batches.length, 5);
  // Mã thống nhất FP-XX-xxxxx cho nhóm lô và lô nấu.
  assert.equal(f.groups[0].batchCode, "FP-BG-00001");
  assert.equal(f.groups[0].schoolMealId, f.schoolMeals[0].id);
  for (const child of f.children) {
    assert.equal(child.schoolMealId, f.schoolMeals[0].id);
    for (const dish of child.dishes)
      assert.equal(dish.schoolMealId, f.schoolMeals[0].id);
  }
  assert.deepEqual(
    f.children.map((child) => child.batchCode),
    ["FP-CB-00001", "FP-CB-00002", "FP-CB-00003", "FP-CB-00004", "FP-CB-00005"],
  );
  assert.deepEqual(
    result.batches.map((b) => b.dishes.length),
    [1, 1, 1, 1, 1],
  );
  assert.deepEqual(
    result.batches.map((b) => b.plannedPortions),
    [60, 40, 100, 100, 100],
  );
  assert.equal(
    result.batches.every((b) => b.batchGroupId === result.groups[0].id),
    true,
  );
  // Bảng nối lô ↔ thực đơn: mỗi món của lô phục vụ đúng thực đơn của lô, cùng suất.
  assert.deepEqual(
    f.menuDishRows,
    f.children.flatMap((child) =>
      child.dishes.map((dish) => ({
        cookingBatchId: child.id,
        dishId: dish.dishId,
        menuDayId: meal.menuDayId,
        mealType: meal.mealType,
        schoolMealId: f.schoolMeals[0].id,
        plannedPortions: dish.plannedPortions,
      })),
    ),
  );
  const retried = await f.service.plan(validateKitchenPlan(meal), principal);
  assert.equal(retried.created, false);
  assert.equal(f.groups.length, 1);
  assert.equal(f.children.length, 5);
  await f.service.confirm(f.children[0].id, principal);
  await f.service.complete(f.children[0].id, principal);
  await f.service.complete(f.children[0].id, principal);
  assert.equal(f.usage.length, 1, "retry must not consume stock twice");
  assert.equal(
    f.lots.find((l) => l.id === "rice")!.availableQuantity.toString(),
    "100",
  );
  assert.equal(f.children[1].status, "CONFIRMED");
});

void test("two single-dish children sharing one lot each post their own stock usage", async () => {
  const f = fixture("COMBINE_LOTS", true);
  const result = await f.service.plan(validateKitchenPlan(meal), principal);
  assert.equal(result.batches.length, 2);
  assert.ok(result.batches.every((batch) => batch.dishes.length === 1));
  await f.service.confirm(f.children[0].id, principal);
  const completed = await f.service.complete(f.children[0].id, principal);
  assert.equal(completed.inventoryDeducted, true);
  await f.service.complete(f.children[1].id, principal);
  assert.equal(f.usage.length, 2);
  assert.equal(f.usage[0].quantity.toString(), "100");
  assert.equal(f.lots[0].availableQuantity.toString(), "0");
  assert.equal(f.lots[0].status, "DEPLETED");
});

void test("completion consumes both cooking and sample quantities exactly once", async () => {
  const f = fixture("COMBINE_LOTS", true);
  f.lots[0].availableQuantity = new Prisma.Decimal(225);
  await f.service.plan(validateKitchenPlan(meal), principal);
  const batch = f.children[0];
  batch.cookingBatchLots[0].sampleQuantity = new Prisma.Decimal(25);
  await f.service.confirm(batch.id, principal);
  await f.service.complete(batch.id, principal);
  await f.service.complete(batch.id, principal);
  assert.equal(f.usage.length, 1);
  assert.equal(f.usage[0].quantity.toString(), "125");
  assert.equal(f.lots[0].availableQuantity.toString(), "100");
});

void test("cross-dish stock shortage fails before persisting a parent or child", async () => {
  const f = fixture("COMBINE_LOTS", true);
  f.lots[0].availableQuantity = new Prisma.Decimal(150);
  await assert.rejects(f.service.plan(validateKitchenPlan(meal), principal));
  assert.equal(f.groups.length, 0);
  assert.equal(f.children.length, 0);
  assert.equal(f.usage.length, 0);
});

void test("school policy cannot be overridden in the planning request and unauthorized users never connect", async () => {
  assert.throws(() =>
    validateKitchenPlan({ ...meal, cookingModeApplied: "COMBINE_LOTS" }),
  );
  let connected = false;
  const service = createKitchenLifecycle(() =>
    Promise.resolve().then(() => {
      connected = true;
      throw new Error("must not connect");
    }),
  );
  await assert.rejects(
    service.getGroup("another-school-group", { ...principal, permissions: [] }),
  );
  assert.equal(connected, false);
});

void test("single-dish samples are idempotent and historical multi-dish samples remain supported", async () => {
  const f = fixture("COMBINE_LOTS", true);
  await f.service.plan(validateKitchenPlan(meal), principal);
  const child = f.children[0];
  await f.service.confirm(child.id, principal);
  await f.service.complete(child.id, principal);
  const saved: SampleRow[] = [];
  const storageUnit = {
    id: "unit-1",
    name: "Tủ 1",
    status: "ACTIVE",
    capacity: 40,
    compartmentCount: 3,
    currentUsage: 0,
  };
  Object.assign(f.tx, {
    schoolMeal: {
      findUnique: () => Promise.resolve(f.schoolMeals[0]),
    },
    mealAllocationDraft: {
      findUnique: () => Promise.resolve({ state: "DRAFT" }),
    },
    measurementUnitAlias: {
      findUnique: () =>
        Promise.resolve({
          unit: {
            id: "gram-unit",
            symbol: "g",
            group: "MASS",
            status: "ACTIVE",
          },
        }),
    },
    retainedFoodSample: {
      findUnique: ({
        where,
      }: {
        where: {
          cookingBatchId_dishId: { cookingBatchId: string; dishId: string };
        };
      }) =>
        Promise.resolve().then(() => {
          const key = where.cookingBatchId_dishId;
          return (
            saved.find(
              (s) =>
                s.cookingBatchId === key.cookingBatchId &&
                s.dishId === key.dishId,
            ) ?? null
          );
        }),
      create: ({
        data,
      }: {
        data: {
          cookingBatchId: string;
          dishId: string;
          recordedByUserId: string;
          quantity: string;
          unit: string;
          storageUnitId: string;
          storageLocation: string;
          sampledAt: Date;
        };
      }) =>
        Promise.resolve().then(() => {
          const dish = child.dishes.find((d) => d.dishId === data.dishId)!;
          const sample: SampleRow = {
            ...data,
            storageUnit: { name: storageUnit.name },
            id: `sample-${saved.length}`,
            photoPublicId: null,
            photoHash: null,
            quantity: new Prisma.Decimal(data.quantity),
            status: "STORED",
            disposedAt: null,
            disposalNote: null,
            createdAt: new Date(),
            updatedAt: new Date(),
            CookingBatch: {
              batchCode: child.batchCode,
              BatchGroup: child.BatchGroup,
              mealType: child.mealType,
              schoolMeal: { ...child.schoolMeal, name: "Bữa trưa" },
              plannedPortions:
                child.plannedPortions === null
                  ? null
                  : new Prisma.Decimal(child.plannedPortions),
            },
            CookingBatchDish: {
              plannedPortions:
                dish.plannedPortions === null
                  ? null
                  : new Prisma.Decimal(dish.plannedPortions),
              Dish: dish.Dish,
            },
          };
          saved.push(sample);
          return sample;
        }),
      count: () =>
        Promise.resolve(
          saved.filter(
            (s) => s.storageUnitId === storageUnit.id && s.status === "STORED",
          ).length,
        ),
      findFirst: ({
        where,
      }: {
        where: { OR: [{ storageLocation: { endsWith: string } }] };
      }) =>
        Promise.resolve(
          saved.find(
            (s) =>
              s.status === "STORED" &&
              s.storageLocation?.endsWith(where.OR[0].storageLocation.endsWith),
          ) ?? null,
        ),
    },
    sampleStorageUnit: { findFirst: () => Promise.resolve({ ...storageUnit }) },
  });
  const service = createRetainedSampleService(
    undefined,
    () => Promise.resolve().then(() => f.db as never),
    {
      prepareSampleStored: () => Promise.resolve(null),
      prepareSampleDisposed: () => Promise.resolve(null),
      scheduleAnchor: () => {},
    },
  );
  const input = {
    quantity: "150",
    unit: "g",
    storageUnitId: storageUnit.id,
    storageLocation: "Ngăn 2",
    sampledAt: new Date(),
  };
  // Tủ bảo trì hoặc đã đầy thì không ghi mẫu.
  storageUnit.status = "MAINTENANCE";
  await assert.rejects(service.create(child.id, input, principal), {
    statusCode: 409,
    message: "Tủ Tủ 1 đang bảo trì, hãy chọn tủ khác",
  });
  storageUnit.status = "ACTIVE";
  storageUnit.capacity = 0;
  await assert.rejects(service.create(child.id, input, principal), {
    statusCode: 409,
    message: "Tủ Tủ 1 đã đầy (0/0 mẫu), hãy chọn tủ khác",
  });
  storageUnit.capacity = 40;
  assert.equal(saved.length, 0);
  const single = await service.create(child.id, input, principal);
  assert.equal(single.created, true);
  assert.equal(single.storageUnitId, storageUnit.id);
  assert.equal(single.storageLocation, "Tủ 1 – Ngăn 2");
  assert.equal(single.dishId, child.dishes[0].dishId);
  const repeat = await service.create(child.id, input, principal);
  assert.equal(repeat.created, false);
  storageUnit.name = "Tủ đổi tên";
  assert.equal(
    (await service.create(child.id, input, principal)).created,
    false,
  );
  await assert.rejects(
    service.create(child.id, { ...input, dishId: "foreign-dish" }, principal),
  );
  // A historical multi-dish child still requires selecting the remaining dish.
  child.dishes.push(...f.children[1].dishes);
  await assert.rejects(service.create(child.id, input, principal));
  await assert.rejects(
    service.create(
      child.id,
      { ...input, dishId: child.dishes[1].dishId, storageLocation: "Ngăn 4" },
      principal,
    ),
    { statusCode: 422, message: "Tủ Tủ đổi tên không có Ngăn 4" },
  );
  await assert.rejects(
    service.create(
      child.id,
      { ...input, dishId: child.dishes[1].dishId },
      principal,
    ),
    {
      statusCode: 409,
      message: "Ngăn 2 của tủ Tủ đổi tên đã có mẫu lưu, hãy chọn ngăn khác",
    },
  );
  saved[0].status = "DISPOSED";
  const second = await service.create(
    child.id,
    { ...input, dishId: child.dishes[1].dishId },
    principal,
  );
  assert.equal(second.created, true);
  assert.equal(saved.length, 2);
});

void test("preview does not persist or consume stock; confirming starts cooking and rejects stale previews", async () => {
  const f = fixture("SEPARATE_BY_LOT");
  const before = f.lots.map((lot) => lot.availableQuantity.toString());
  const preview = await f.service.preview(validateKitchenPlan(meal), principal);
  assert.deepEqual(
    preview.batches.map((b) => b.plannedPortions),
    [60, 40, 100, 100, 100],
  );
  assert.equal(f.groups.length, 0);
  assert.equal(f.children.length, 0);
  assert.equal(f.usage.length, 0);
  assert.deepEqual(
    f.lots.map((lot) => lot.availableQuantity.toString()),
    before,
  );
  await assert.rejects(
    f.service.plan(
      validateKitchenPlan({ ...meal, planVersion: "0".repeat(64) }),
      principal,
    ),
    { statusCode: 409 },
  );
  assert.equal(f.children.length, 0);
  f.lots[0].availableQuantity = new Prisma.Decimal(50);
  f.lots[1].availableQuantity = new Prisma.Decimal(50);
  await assert.rejects(
    f.service.plan(
      validateKitchenPlan({ ...meal, planVersion: preview.planVersion }),
      principal,
    ),
    { statusCode: 409 },
  );
  assert.equal(f.children.length, 0);
  f.lots[0].availableQuantity = new Prisma.Decimal(60);
  f.lots[1].availableQuantity = new Prisma.Decimal(40);
  const created = await f.service.plan(
    validateKitchenPlan({ ...meal, planVersion: preview.planVersion }),
    principal,
  );
  assert.ok(
    created.batches.every((b) => b.status === "CONFIRMED" && b.confirmedAt),
  );
  await f.service.complete(f.children[0].id, principal);
});

void test("blockchain proof is prepared only on the first completion of a batch", async () => {
  const prepared: string[] = [];
  const scheduled: unknown[] = [];
  const f = fixture("COMBINE_LOTS", false, {
    prepareCookingCompleted: (_tx, batchId) => {
      prepared.push(batchId);
      return Promise.resolve({ kind: "cooking-batches", id: batchId });
    },
    scheduleAnchor: (ref) => {
      scheduled.push(ref);
    },
  });
  await f.service.plan(validateKitchenPlan(meal), principal);
  await f.service.confirm(f.children[0].id, principal);
  await f.service.complete(f.children[0].id, principal);
  await f.service.complete(f.children[0].id, principal);
  assert.deepEqual(prepared, [f.children[0].id]);
  assert.deepEqual(scheduled, [
    { kind: "cooking-batches", id: f.children[0].id },
    null,
  ]);
});

void test("chỉ được nấu bữa của hôm nay; xem trước thì mọi ngày", async () => {
  // Thực đơn của fixture là ngày 11/11/2026.
  for (const [today, reason] of [
    ["2026-11-10", "Chỉ được nấu bữa ăn của hôm nay."],
    ["2026-11-12", "Chỉ được nấu bữa ăn của hôm nay."],
  ] as const) {
    const f = fixture("COMBINE_LOTS", false, undefined, today);
    await assert.rejects(f.service.plan(validateKitchenPlan(meal), principal), {
      statusCode: 422,
      message: reason,
    });
    assert.equal(f.groups.length, 0);
    assert.equal(f.children.length, 0);
    assert.equal(f.usage.length, 0);
    // Xem trước không ghi gì nên vẫn được phép.
    await f.service.preview(validateKitchenPlan(meal), principal);
  }
});

void test("TC19-39 | kitchen lập mẻ cho MEAL_3", async () => {
  const f = fixture("COMBINE_LOTS", false, undefined, undefined, "12:30");
  f.schoolMeals.push({
    id: "school-extra",
    code: "MEAL_3",
    name: "Bữa bổ sung",
    sortOrder: 3,
    servingStart: parseMealTime("13:00"),
    servingEnd: parseMealTime("14:00"),
  });
  const input = validateKitchenPlan({ ...meal, mealType: "MEAL_3" });
  assert.equal(input.mealType, "MEAL_3");
  assert.throws(() => validateKitchenPlan({ ...meal, mealType: "meal_3" }), {
    statusCode: 400,
  });
  await f.service.plan(input, principal);
  assert.equal(f.groups[0].schoolMealId, "school-extra");
  assert.ok(f.children.length > 0);
  assert.ok(
    f.children.every(
      (child) =>
        child.schoolMealId === "school-extra" && child.mealType === null,
    ),
  );
});

void test("TC4: lập mẻ quá giờ trả 409 và xem trước vẫn dùng được", async () => {
  const f = fixture("COMBINE_LOTS", false, undefined, undefined, "12:30");
  const input = validateKitchenPlan(meal);
  await assert.rejects(f.service.plan(input, principal), {
    statusCode: 409,
    message: "Đã qua giờ kết thúc Bữa trưa (12:00). Không tạo/bắt đầu mẻ mới",
  });
  await f.service.preview(input, principal);
  assert.equal(f.groups.length, 0);
  assert.equal(f.children.length, 0);
});

void test("TC5: lập mẻ thiếu serving_start hoặc serving_end trả 409", async () => {
  for (const missing of ["servingStart", "servingEnd"] as const) {
    const f = fixture("COMBINE_LOTS");
    f.schoolMeals[0][missing] = null;
    await assert.rejects(f.service.plan(validateKitchenPlan(meal), principal), {
      statusCode: 409,
      message: "BGH cần cấu hình giờ phát của Bữa trưa trước",
    });
    assert.equal(f.groups.length, 0);
    assert.equal(f.children.length, 0);
  }
});

void test("TC19-20 | lập mẻ trả 409 nếu thiếu bữa cấu hình và món cũ chưa có liên kết", async () => {
  const f = fixture("COMBINE_LOTS");
  f.schoolMeals.length = 0;
  await assert.rejects(f.service.plan(validateKitchenPlan(meal), principal), {
    statusCode: 409,
    message: "Không tìm thấy bữa ăn của trường.",
  });
  assert.equal(f.groups.length, 0);
});
