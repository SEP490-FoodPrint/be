import assert from "node:assert/strict";
import { test } from "node:test";
import { Prisma } from "../src/generated/prisma/client";
import {
  planRoundDish,
  sharedSignature,
  weightedRecipe,
} from "../src/modules/supply-round/round-dish-planning";
import { buildCookingCompletedPayload } from "../src/modules/blockchain-proof/blockchain-proof.payload";
import { buildMaterialPlan } from "../src/modules/meal-allocation/material-allocation.service";
import {
  roundSampleRepository,
  supplyRoundRepository,
} from "../src/modules/supply-round/supply-round.repository";
import { splitPortionsMatrix } from "../src/utils/portion-split";

/**
 * cooking-batch-shared-planning (PR 2): lô lập theo (bữa, món), một lô phục vụ mọi thực đơn khối có món.
 */
const D = (value: number | string | Prisma.Decimal) =>
  new Prisma.Decimal(value);
const schoolId = "10000000-0000-4000-8000-000000000001";
const deliveryDate = new Date("2026-12-15T00:00:00.000Z");
const schoolMealId = "school-lunch";
const round = { id: "round-1", schoolId, deliveryDate, batchNo: 1 };

type Menu = {
  id: string;
  gradeId: string;
  perPortion: number;
  seasonings?: string[];
  isSchoolWide?: boolean;
};

/** Fake giao dịch đủ cho đường lập lô Đợt 1 của một món đồ tươi (bánh mì), không gia vị, không đồ kho. */
function planningFixture(input: {
  menus: Menu[];
  gradePortions: Record<string, number>;
  lots: {
    id: string;
    quantity: number;
    facility: string;
    incoming?: boolean;
    secondIngredient?: boolean;
  }[];
  mode?: "SEPARATE_BY_LOT" | "COMBINE_LOTS";
  countStandard?: boolean;
  configuredMeal?: { code: string; servingStart: Date | null };
  /** Đợt 2: lô Đợt 1 sẵn có (nấu chung) để gộp phần cùng nguồn. */
  round1Batches?: { id: string; lotId: string; facility: string }[];
}) {
  const dishId = "dish-banh-mi";
  const entryId = "entry-banh-mi";
  const entryIdForLot = (lot: (typeof input.lots)[number]) =>
    lot.secondIngredient ? "entry-filling" : entryId;
  const breadEntry = {
    schoolId,
    handlingType: "DIRECT_USE",
    wasteRate: D(0),
    Ingredient: { name: "Bánh mì sandwich" },
  };
  const dish = {
    name: "Bánh mì kẹp thịt",
    standardQuantity: D(input.countStandard ? 2 : 12),
    standardUnit: input.countStandard ? "hộp" : "g",
    dishIngredientEntries: [
      {
        ingredientEntryId: entryId,
        ingredientRole: "MAIN",
        requiredQuantity: D(1),
        unit: "cái",
        IngredientEntry: breadEntry,
      },
      ...(input.lots.some((lot) => lot.secondIngredient)
        ? [
            {
              ingredientEntryId: "entry-filling",
              ingredientRole: "MAIN",
              requiredQuantity: D(1),
              unit: "cái",
              IngredientEntry: {
                ...breadEntry,
                Ingredient: { name: "Nhân bánh" },
              },
            },
          ]
        : []),
    ],
  };
  const occurrences = input.menus.map((menu) => ({
    dishId,
    menuDayId: menu.id,
    mealType: "LUNCH" as const,
    schoolMeal: input.configuredMeal ?? { code: "LUNCH" },
    Dish: dish,
  }));
  const planMenu = (menu: Menu) => ({
    WeeklyMenu: {
      isSchoolWide: menu.isSchoolWide ?? false,
      grades: menu.isSchoolWide ? [] : [{ gradeId: menu.gradeId }],
    },
    menuDate: deliveryDate,
    approvalStatus: "APPROVED",
    mealSeasonings: (menu.seasonings ?? []).map((id) => ({
      ingredientEntryId: id,
    })),
    menuDayDishes: [
      {
        dishId,
        Dish: { schoolId, status: "ACTIVE", name: dish.name },
        ingredients: dish.dishIngredientEntries.map((line) => ({
          ingredientId:
            line.ingredientEntryId === entryId
              ? "ingredient-banh-mi"
              : "ingredient-filling",
          quantityPerPortion: D(menu.perPortion),
          unit: "cái",
          ingredient: {
            name: line.IngredientEntry.Ingredient.name,
            ingredientEntries: [
              {
                id: line.ingredientEntryId,
                handlingType: "DIRECT_USE",
                wasteRate: D(0),
              },
            ],
          },
        })),
      },
    ],
  });
  const groups: { id: string; data: Record<string, unknown> }[] = [];
  const batches: {
    id: string;
    data: Record<string, unknown> & {
      plannedPortions: Prisma.Decimal | number;
      dishes: { create: Record<string, unknown> & { dishId: string } };
    };
    lots: {
      dishId: string;
      ingredientLotId: string;
      quantityUsed: Prisma.Decimal;
      sampleQuantity: Prisma.Decimal;
      unit: string;
    }[];
  }[] = [];
  const links: {
    cookingBatchId: string;
    dishId: string;
    menuDayId: string;
    schoolMealId: string;
    plannedPortions: Prisma.Decimal;
  }[] = [];
  const leftovers: { schoolMealId: string }[] = [];
  const batchView = (id: string) => {
    const batch = batches.find((row) => row.id === id)!;
    return {
      ...batch.data,
      schoolMeal: { code: input.configuredMeal?.code ?? "LUNCH" },
      id,
      status: batch.data.status,
      batchCode: batch.data.batchCode,
      MenuDay: { menuDate: deliveryDate },
      dishes: [
        {
          ...batch.data.dishes.create,
          Dish: {
            name: dish.name,
            dishIngredientEntries: dish.dishIngredientEntries,
          },
        },
      ],
      cookingBatchLots: batch.lots.map((lot) => ({
        ...lot,
        IngredientLot: {
          status: input.lots.find((row) => row.id === lot.ingredientLotId)
            ?.incoming
            ? "BLOCKED"
            : "AVAILABLE",
          DeliveryItem: {
            ingredientEntryId: entryIdForLot(
              input.lots.find(({ id }) => id === lot.ingredientLotId)!,
            ),
            SupplyRequestItem: null,
          },
        },
      })),
    };
  };
  const tx = {
    $queryRaw: (query: TemplateStringsArray | Prisma.Sql) => {
      const sql = "sql" in query ? query.sql : query[0];
      if (sql.includes("foodprint.measurement_unit_aliases"))
        return Promise.resolve([
          input.countStandard
            ? { alias: "hộp", group: "COUNT" }
            : { alias: "g", group: "MASS" },
        ]);
      return Promise.resolve([]);
    },
    school: {
      findFirst: () =>
        Promise.resolve({
          id: schoolId,
          cookingMode: input.mode ?? "SEPARATE_BY_LOT",
          schoolMeals: [
            {
              id: schoolMealId,
              code: "LUNCH",
              servingStart: new Date("1970-01-01T11:00:00Z"),
            },
            ...(input.configuredMeal
              ? [{ id: "school-extra", ...input.configuredMeal }]
              : []),
          ],
        }),
    },
    supplyBatch1GradePortion: {
      findMany: () =>
        Promise.resolve(
          Object.entries(input.gradePortions).map(([gradeId, portions]) => ({
            gradeId,
            portions,
          })),
        ),
    },
    menuDayDish: { findMany: () => Promise.resolve(occurrences) },
    menuDay: {
      findFirst: ({ where }: { where: { id: string } }) => {
        const menu = input.menus.find((row) => row.id === where.id);
        return Promise.resolve(menu ? planMenu(menu) : null);
      },
    },
    schoolSamplePolicy: { findUnique: () => Promise.resolve(null) },
    cookingBatch: {
      // Đợt 2: lô Đợt 1 của nhóm thực đơn (round1BatchesForMealDish); Đợt 1: chưa có lô trong bữa.
      findMany: ({ where }: { where: { BatchGroup?: unknown } }) =>
        Promise.resolve(
          where.BatchGroup
            ? (input.round1Batches ?? []).map((batch) => ({
                id: batch.id,
                dishId,
                status: "ROUND1_APPROVED",
                cookingBatchLots: [
                  {
                    ingredientLotId: batch.lotId,
                    IngredientLot: {
                      sourceFacilityId: batch.facility,
                      DeliveryItem: { ingredientEntryId: entryId },
                    },
                  },
                ],
              }))
            : [],
        ),
      create: ({ data }: { data: (typeof batches)[number]["data"] }) => {
        const id = `batch-${batches.length + 1}`;
        batches.push({
          id,
          data: {
            ...data,
            dishes: {
              create: {
                ...data.dishes.create,
                schoolMealId: data.schoolMealId,
              },
            },
          },
          lots: [],
        });
        return Promise.resolve({
          id,
          menuDayId: data.menuDayId,
          plannedPortions: data.plannedPortions,
          dishes: [
            {
              dishId: data.dishes.create.dishId,
              plannedPortions: data.dishes.create.plannedPortions,
            },
          ],
        });
      },
      findUniqueOrThrow: ({ where }: { where: { id: string } }) =>
        Promise.resolve(batchView(where.id)),
    },
    cookingBatchGroup: {
      create: ({ data }: { data: Record<string, unknown> }) => {
        const group = { id: `group-${groups.length + 1}`, data };
        groups.push(group);
        return Promise.resolve({ id: group.id, batchCode: data.batchCode });
      },
    },
    cookingBatchMenuDish: {
      createMany: ({ data }: { data: typeof links }) => {
        links.push(
          ...data.map((row) => ({
            ...row,
            plannedPortions: D(row.plannedPortions as never),
          })),
        );
        return Promise.resolve({ count: data.length });
      },
    },
    cookingBatchLot: {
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
      }) => {
        for (const row of data)
          batches
            .find((batch) => batch.id === row.cookingBatchId)!
            .lots.push({
              dishId: row.dishId,
              ingredientLotId: row.ingredientLotId,
              quantityUsed: D(row.quantityUsed),
              sampleQuantity: D(0),
              unit: row.unit,
            });
        return Promise.resolve({ count: data.length });
      },
      update: ({
        where,
        data,
      }: {
        where: {
          cookingBatchId_dishId_ingredientLotId: {
            cookingBatchId: string;
            ingredientLotId: string;
          };
        };
        data: {
          quantityUsed?: { decrement: Prisma.Decimal };
          sampleQuantity?: { increment: Prisma.Decimal };
        };
      }) => {
        const key = where.cookingBatchId_dishId_ingredientLotId;
        const lot = batches
          .find((batch) => batch.id === key.cookingBatchId)!
          .lots.find((row) => row.ingredientLotId === key.ingredientLotId)!;
        if (data.quantityUsed)
          lot.quantityUsed = lot.quantityUsed.sub(data.quantityUsed.decrement);
        if (data.sampleQuantity)
          lot.sampleQuantity = lot.sampleQuantity.add(
            data.sampleQuantity.increment,
          );
        return Promise.resolve(lot);
      },
    },
    dailyAllergyPortion: { findFirst: () => Promise.resolve(null) },
    supplierRestriction: { findMany: () => Promise.resolve([]) },
    ingredientEntry: {
      findMany: () =>
        Promise.resolve(
          dish.dishIngredientEntries.map((line) => ({
            id: line.ingredientEntryId,
            handlingType: "DIRECT_USE",
          })),
        ),
    },
    ingredientLot: {
      findMany: () =>
        Promise.resolve(
          input.lots.map((lot) => ({
            id: lot.id,
            unit: "cái",
            status: lot.incoming ? "BLOCKED" : "AVAILABLE",
            availableQuantity: D(lot.incoming ? 0 : lot.quantity),
            receivedQuantity: D(lot.quantity),
            sampleTopUpQuantity: D(0),
            sourceFacilityId: lot.facility,
            DeliveryItem: {
              ingredientEntryId: entryIdForLot(lot),
              sourceFacilityId: lot.facility,
              SupplyRequestItem: null,
              Delivery: { status: lot.incoming ? "PREPARING" : "RECEIVED" },
            },
          })),
        ),
    },
    menuMealSeasoning: { findMany: () => Promise.resolve([]) },
    menuMealSeasoningLot: { findMany: () => Promise.resolve([]) },
    supplyRoundLeftover: {
      createMany: ({ data }: { data: typeof leftovers }) => {
        leftovers.push(...data);
        return Promise.resolve({ count: data.length });
      },
    },
    cookingBatchRoundPart: {
      create: ({ data }: { data: Record<string, unknown> }) => {
        parts.push({ ...data, lots: [] });
        return Promise.resolve({ id: `part-${parts.length}` });
      },
    },
    cookingBatchRoundPartLot: {
      createMany: ({ data }: { data: unknown[] }) => {
        parts[parts.length - 1].lots.push(...data);
        return Promise.resolve({ count: data.length });
      },
    },
  };
  const parts: (Record<string, unknown> & { lots: unknown[] })[] = [];
  const plan = (
    phase: "ROUND1" | "ROUND2_SEPARATE" = "ROUND1",
    key: typeof round = round,
  ) =>
    planRoundDish(
      tx as unknown as Prisma.TransactionClient,
      key,
      occurrences as never,
      "actor",
      phase,
    );
  return { plan, batches, links, groups, parts, dishId, leftovers };
}

const sum = (values: Prisma.Decimal[]) =>
  values.reduce((total, value) => total.add(value), D(0));

void test("a count-based round plan stores the standard unit and cuts a fractional sample line", async () => {
  const fixture = planningFixture({
    menus: [{ id: "menu", gradeId: "grade", perPortion: 1 }],
    gradePortions: { grade: 10 },
    lots: [{ id: "lot", quantity: 12, facility: "facility" }],
    countStandard: true,
  });
  await fixture.plan();
  assert.equal(fixture.batches.length, 1);
  const [batch] = fixture.batches;
  const snapshot = batch.data.dishes.create;
  assert.equal(snapshot.sampleUnit, "hộp");
  assert.deepEqual(snapshot.sampleRatio, D("0.5"));
  assert.deepEqual(snapshot.sampleQuantity, D(1));
  assert.equal(batch.lots[0].sampleQuantity.toString(), "0.5");
});

void test("T21-5: mẻ và mẫu của bữa c/d chỉ tính suất của thực đơn có món", async () => {
  const k1 = { id: "menu-1", gradeId: "g1", perPortion: 1 };
  const k2 = { id: "menu-2", gradeId: "g2", perPortion: 1 };
  const plan = async (
    code: string,
    menus: Menu[],
    expected: [string, number][],
  ) => {
    const fixture = planningFixture({
      menus,
      gradePortions: { g1: 30, g2: 20 },
      lots: [{ id: "lot", quantity: 80, facility: "facility" }],
      mode: "COMBINE_LOTS",
      configuredMeal: { code, servingStart: new Date("1970-01-01T11:00:00Z") },
    });
    await fixture.plan();
    assert.deepEqual(
      fixture.links.map((row) => [row.menuDayId, Number(row.plannedPortions)]),
      expected,
    );
  };
  for (const code of ["LUNCH", "AFTERNOON"])
    await plan(
      code,
      [k1, k2],
      [
        [k1.id, 30],
        [k2.id, 20],
      ],
    );
  await plan("MEAL_3", [k1], [[k1.id, 30]]);
  await plan("MEAL_4", [k2], [[k2.id, 20]]);
  await plan("MEAL_3", [{ ...k1, isSchoolWide: true }], [[k1.id, 50]]);
});

void test("TC1/TC2: hai thực đơn khối cùng món, 2 lô → 2 lô nấu chung, mỗi lô lấy mẫu 9 cái", async () => {
  const fixture = planningFixture({
    menus: [
      { id: "menu-b", gradeId: "grade-45", perPortion: 1 },
      { id: "menu-a", gradeId: "grade-13", perPortion: 1 },
    ],
    gradePortions: { "grade-13": 60, "grade-45": 40 },
    lots: [
      { id: "lot-1", quantity: 60, facility: "facility-1" },
      { id: "lot-2", quantity: 58, facility: "facility-2" },
    ],
  });
  await fixture.plan();

  assert.equal(
    fixture.batches.length,
    2,
    "2 lô nguyên liệu → 2 lô nấu (không nhân theo khối)",
  );
  assert.equal(fixture.groups.length, 1);
  // Thực đơn chính = id nhỏ nhất.
  for (const batch of fixture.batches)
    assert.equal(batch.data.menuDayId, "menu-a");
  for (const batch of fixture.batches) {
    // Bánh mì 1 cái/mốc 12 g, mẫu 100 g → ⌈8,33⌉ = 9 cái mỗi lô.
    assert.equal(
      sum(batch.lots.map((lot) => lot.sampleQuantity)).toString(),
      "9",
    );
    const own = fixture.links.filter(
      (link) => link.cookingBatchId === batch.id,
    );
    assert.deepEqual(own.map((link) => link.menuDayId).sort(), [
      "menu-a",
      "menu-b",
    ]);
    assert.equal(
      sum(own.map((link) => link.plannedPortions)).toString(),
      D(batch.data.plannedPortions).toString(),
      "suất các dòng nối cộng đúng suất lô",
    );
  }
  const menuTotal = (menuDayId: string) =>
    sum(
      fixture.links
        .filter((link) => link.menuDayId === menuDayId)
        .map((link) => link.plannedPortions),
    ).toString();
  assert.equal(menuTotal("menu-a"), "60");
  assert.equal(menuTotal("menu-b"), "40");
  const used = sum(
    fixture.batches.flatMap((batch) =>
      batch.lots.map((lot) => lot.quantityUsed),
    ),
  );
  assert.equal(
    used.toString(),
    "100",
    "tổng lượng = nhu cầu khối 1–3 + khối 4–5",
  );
  // Snapshot định mức có đủ khối của mọi thực đơn.
  const snapshot = fixture.batches[0].data.dishes.create
    .allocationRecipeSnapshot as { profiles: { gradeId: string }[] };
  assert.deepEqual(snapshot.profiles.map((profile) => profile.gradeId).sort(), [
    "grade-13",
    "grade-45",
  ]);
});

void test("TC3: món chỉ ở một thực đơn → một dòng nối như cũ", async () => {
  const fixture = planningFixture({
    menus: [{ id: "menu-a", gradeId: "grade-13", perPortion: 1 }],
    gradePortions: { "grade-13": 60, "grade-45": 40 },
    lots: [{ id: "lot-1", quantity: 80, facility: "facility-1" }],
  });
  await fixture.plan();
  assert.equal(fixture.batches.length, 1);
  assert.deepEqual(
    fixture.links.map((link) => [
      link.menuDayId,
      link.plannedPortions.toString(),
    ]),
    [["menu-a", "60"]],
  );
});

void test("TC4: khác tập gia vị dùng chung → lập lô riêng (phòng hờ)", () => {
  assert.equal(
    sharedSignature(new Set(["salt"]), [
      { ingredientEntryId: "salt" },
      { ingredientEntryId: "bread" },
    ]),
    "salt",
  );
  assert.equal(
    sharedSignature(new Set(), [{ ingredientEntryId: "bread" }]),
    "",
  );
  assert.notEqual(
    sharedSignature(new Set(["salt"]), [{ ingredientEntryId: "salt" }]),
    sharedSignature(new Set(["fish-sauce"]), [{ ingredientEntryId: "salt" }]),
  );
});

void test("TC5: định lượng khác nhau giữa khối → lượng lô = Σ suất × định lượng từng khối", async () => {
  const lines = weightedRecipe([
    {
      portions: 60,
      recipe: [
        {
          ingredientEntryId: "meat",
          ingredientName: "Thịt",
          unit: "g",
          quantityPerPortion: D(40),
        },
      ],
    },
    {
      portions: 40,
      recipe: [
        {
          ingredientEntryId: "meat",
          ingredientName: "Thịt",
          unit: "kg",
          quantityPerPortion: D("0.05"),
        },
      ],
    },
  ]);
  assert.equal(lines.length, 1);
  // (60 × 40 g + 40 × 50 g) / 100 = 44 g/suất → 100 suất = 4 400 g.
  assert.equal(lines[0].unit, "g");
  assert.equal(lines[0].quantityPerPortion.toString(), "44");

  const fixture = planningFixture({
    menus: [
      { id: "menu-a", gradeId: "grade-13", perPortion: 1 },
      { id: "menu-b", gradeId: "grade-45", perPortion: 2 },
    ],
    gradePortions: { "grade-13": 30, "grade-45": 20 },
    lots: [{ id: "lot-1", quantity: 79, facility: "facility-1" }],
  });
  await fixture.plan();
  assert.equal(fixture.batches.length, 1);
  assert.equal(
    sum(fixture.batches[0].lots.map((lot) => lot.quantityUsed)).toString(),
    "70",
    "30 × 1 + 20 × 2",
  );
  assert.equal(
    sum(fixture.links.map((link) => link.plannedPortions)).toString(),
    "50",
  );
});

void test("splitPortionsMatrix: tổng theo lô và theo thực đơn đều khớp sau làm tròn", () => {
  const matrix = splitPortionsMatrix(
    [D("33.33"), D("33.33"), D("33.34")],
    [60, 40],
  );
  matrix.forEach((row, index) =>
    assert.equal(sum(row).toString(), ["33.33", "33.33", "33.34"][index]),
  );
  assert.equal(sum(matrix.map((row) => row[0])).toString(), "60");
  assert.equal(sum(matrix.map((row) => row[1])).toString(), "40");
  for (const row of matrix)
    for (const value of row) assert.ok(value.decimalPlaces() <= 2);
  assert.deepEqual(
    splitPortionsMatrix([D(10)], [0, 0]).map((row) => row.map(String)),
    [["10", "0"]],
  );
});

void test("payload COOKING_COMPLETED: lô một thực đơn giữ v1, lô nấu chung v2 kèm thực đơn", () => {
  const base = {
    id: "batch",
    batchCode: "FP-CB-00001",
    batchGroupId: "group",
    menuDayId: "menu-a",
    mealType: "LUNCH",
    schoolMeal: { code: "LUNCH" },
    cookingModeApplied: "SEPARATE_BY_LOT",
    plannedPortions: 100,
    completedAt: new Date("2026-12-15T04:00:00.000Z"),
    completedByUserId: "user",
    lots: [],
  };
  const single = buildCookingCompletedPayload({
    ...base,
    dishes: [
      {
        dishId: "dish",
        plannedPortions: 100,
        menuDishes: [{ menuDayId: "menu-a", plannedPortions: 100 }],
      },
    ],
  });
  const legacy = buildCookingCompletedPayload({
    ...base,
    dishes: [{ dishId: "dish", plannedPortions: 100 }],
  });
  assert.deepEqual(
    single,
    legacy,
    "lô một thực đơn: payload không đổi so với PR 1",
  );
  assert.equal(single.v, 1);
  const shared = buildCookingCompletedPayload({
    ...base,
    dishes: [
      {
        dishId: "dish",
        plannedPortions: 100,
        menuDishes: [
          { menuDayId: "menu-b", plannedPortions: 40 },
          { menuDayId: "menu-a", plannedPortions: 60 },
        ],
      },
    ],
  });
  assert.equal(shared.v, 2);
  assert.deepEqual(
    (shared as unknown as { menus: { menuDayId: string }[] }).menus.map(
      (row) => row.menuDayId,
    ),
    ["menu-a", "menu-b"],
  );
});

void test("TC8: phân bổ lô nấu chung giới hạn theo suất dòng nối của từng khối", () => {
  const lines = [{ ingredientId: "beef", quantityPerPortion: "60", unit: "g" }];
  const menu = (id: string, gradeId: string) => ({
    id,
    WeeklyMenu: { isSchoolWide: false, grades: [{ gradeId }] },
    menuDayDishes: [
      {
        dishId: "dish",
        mealType: "LUNCH",
        schoolMeal: { code: "LUNCH" },
        Dish: { name: "Bò" },
      },
    ],
    portionGroups: [],
  });
  const demand = (id: string, gradeId: string, totalPortions: number) => ({
    id,
    mealType: "LUNCH",
    schoolMeal: { code: "LUNCH" },
    totalPortions,
    status: "FINALIZED",
    Class: { id: "class-" + id, name: id, gradeId, grade: { name: gradeId } },
    dailyAllergyPortions: [],
    portionGroups: [],
    MealAllocation: null,
  });
  const data = {
    day: {
      menus: [menu("menu-a", "grade-13"), menu("menu-b", "grade-45")],
      // Khối 1–3 báo 65 suất, khối 4–5 chỉ 35; lô lập 60/40.
      demands: [demand("1A", "grade-13", 65), demand("4A", "grade-45", 35)],
      batches: [],
    },
    batches: [
      {
        id: "shared",
        menuDayId: "menu-a",
        batchNumber: 1,
        status: "COMPLETED",
        dishes: [
          {
            dishId: "dish",
            allocationRecipeSnapshot: {
              version: 1,
              profiles: [
                { gradeId: "grade-13", lines },
                { gradeId: "grade-45", lines },
              ],
              fallback: lines,
            },
            menuDishes: [
              { menuDayId: "menu-a", plannedPortions: D(60) },
              { menuDayId: "menu-b", plannedPortions: D(40) },
            ],
            retainedFoodSamples: [{ id: "sample" }],
          },
        ],
        cookingBatchLots: [
          {
            dishId: "dish",
            ingredientLotId: "lot",
            quantityUsed: D(6000),
            unit: "g",
            IngredientLot: {
              DeliveryItem: {
                IngredientEntry: { ingredientId: "beef" },
                SupplyRequestItem: null,
              },
            },
          },
        ],
      },
    ],
    allocations: [],
  };
  const input = { mealType: "LUNCH" as const, priorityClassIds: [] };
  // Tổng lô đủ 100 suất nhưng khối 1–3 chỉ được 60: chặn, không lấy phần của khối 4–5.
  assert.throws(
    () => buildMaterialPlan(data as never, "2026-12-15", input),
    /không đáp ứng đủ nhu cầu/,
  );
  data.day.demands[0].totalPortions = 58;
  data.day.demands[1].totalPortions = 40;
  const plan = buildMaterialPlan(data as never, "2026-12-15", input);
  const allocated = (demandId: string) =>
    plan.totals.find((row) => row.demandId === demandId)?.allocatedPortions;
  assert.equal(allocated("1A"), "58.00");
  assert.equal(allocated("4A"), "40.00");
  // Lớp khối 1–3 chỉ dùng phần nguyên liệu của thực đơn khối 1–3 (60 suất × 60 g).
  const massOf = (demandId: string) =>
    plan.entries
      .filter((entry) => entry.demandId === demandId)
      .flatMap((entry) => entry.materials)
      .reduce((total, row) => total.add(row.quantity), D(0));
  assert.ok(massOf("1A").lte(3600));
  assert.ok(massOf("4A").lte(2400));
});

void test("TC6: Đợt 2 nấu riêng: lô cùng nguồn gộp vào lô chung Đợt 1, lô mới phục vụ cả hai khối, mẫu bổ sung một lần", async (t) => {
  const repo = supplyRoundRepository as unknown as Record<string, unknown>;
  const samples = roundSampleRepository as unknown as Record<string, unknown>;
  const saved = {
    actual: repo.actualMealGradePortions,
    findByKey: repo.findByKey,
    round1Supply: samples.round1Supply,
    activeLeftovers: samples.activeLeftovers,
  };
  t.after(() => {
    repo.actualMealGradePortions = saved.actual;
    repo.findByKey = saved.findByKey;
    samples.round1Supply = saved.round1Supply;
    samples.activeLeftovers = saved.activeLeftovers;
  });
  // Sĩ số thực tế 66/44, Đợt 1 đã lập 60/40 → Đợt 2: khối 1–3 thêm 6, khối 4–5 thêm 4.
  repo.actualMealGradePortions = () =>
    Promise.resolve(
      new Map([
        [
          "LUNCH",
          new Map([
            ["grade-13", 66],
            ["grade-45", 44],
          ]),
        ],
      ]),
    );
  repo.findByKey = () => Promise.resolve({ id: "round-1" });
  samples.round1Supply = () => Promise.resolve([]);
  let leftoverQuery: unknown;
  samples.activeLeftovers = (_tx: unknown, _id: string, meal: unknown) => {
    leftoverQuery = meal;
    return Promise.resolve([]);
  };
  const fixture = planningFixture({
    menus: [
      { id: "menu-a", gradeId: "grade-13", perPortion: 1 },
      { id: "menu-b", gradeId: "grade-45", perPortion: 1 },
    ],
    gradePortions: { "grade-13": 60, "grade-45": 40 },
    lots: [
      { id: "lot-3", quantity: 15, facility: "facility-1", incoming: true },
      { id: "lot-4", quantity: 13, facility: "facility-2", incoming: true },
    ],
    round1Batches: [
      { id: "r1-shared", lotId: "lot-1", facility: "facility-1" },
    ],
  });
  await fixture.plan("ROUND2_SEPARATE", {
    ...round,
    id: "round-2",
    batchNo: 2,
  });

  assert.deepEqual(leftoverQuery, {
    menuDayIds: ["menu-a", "menu-b"],
    mealType: "LUNCH",
  });
  // Lô cùng nguồn facility-1 gộp vào lô chung Đợt 1 (một phần gộp, không theo khối).
  assert.equal(fixture.parts.length, 1);
  assert.equal(fixture.parts[0].cookingBatchId, "r1-shared");
  // Lô nguồn mới facility-2: một lô mới phục vụ cả hai khối.
  assert.equal(fixture.batches.length, 1);
  const [batch] = fixture.batches;
  assert.deepEqual(fixture.links.map((link) => link.menuDayId).sort(), [
    "menu-a",
    "menu-b",
  ]);
  assert.equal(
    sum(fixture.links.map((link) => link.plannedPortions)).toString(),
    D(batch.data.plannedPortions).toString(),
  );
  assert.equal(
    D(fixture.parts[0].plannedPortions as never)
      .add(batch.data.plannedPortions)
      .toString(),
    "10",
    "Đợt 2 lập đúng 6 + 4 suất",
  );
  // Mẫu bổ sung (NCC lấy thêm) 9 cái một lần trên lô đang về, không nhân theo khối.
  assert.equal(batch.data.sampleStrategy, "TOP_UP");
  assert.equal(
    sum(batch.lots.map((lot) => lot.sampleQuantity)).toString(),
    "9",
  );
});

void test("US2.2: gộp phần Đợt 2 vào lô chung tăng suất dòng nối theo suất Đợt 2 từng thực đơn", async () => {
  const links = [
    { menuDayId: "menu-a", plannedPortions: D(60) },
    { menuDayId: "menu-b", plannedPortions: D(40) },
  ];
  const increments: Record<string, string> = {};
  const tx = {
    cookingBatch: { updateMany: () => Promise.resolve({ count: 1 }) },
    cookingBatchDish: { update: () => Promise.resolve({}) },
    cookingBatchMenuDish: {
      findMany: () => Promise.resolve(links),
      update: ({
        where,
        data,
      }: {
        where: { cookingBatchId_dishId_menuDayId: { menuDayId: string } };
        data: { plannedPortions: { increment: Prisma.Decimal } };
      }) => {
        increments[where.cookingBatchId_dishId_menuDayId.menuDayId] =
          data.plannedPortions.increment.toString();
        return Promise.resolve({});
      },
    },
    cookingBatchLot: {
      findUnique: () => Promise.resolve(null),
      upsert: () => Promise.resolve({}),
    },
    cookingBatchRoundPart: { update: () => Promise.resolve({}) },
  };
  const part = {
    id: "part",
    cookingBatchId: "r1-shared",
    dishId: "dish",
    supplyRoundId: "round-2",
    plannedPortions: D(10),
    lots: [],
  };
  await supplyRoundRepository.mergePart(
    tx as never,
    part as never,
    new Date(),
    new Map([
      ["menu-a", 6],
      ["menu-b", 4],
    ]),
  );
  assert.deepEqual(increments, { "menu-a": "6", "menu-b": "4" });
  // Thiếu trọng số Đợt 2: chia theo tỉ lệ dòng nối hiện có.
  await supplyRoundRepository.mergePart(tx as never, part as never, new Date());
  assert.deepEqual(increments, { "menu-a": "6", "menu-b": "4" });
});

void test("TC7: nấu chung (COMBINE_LOTS) Đợt 1: một lô cho cả hai khối, chưa lấy mẫu", async () => {
  const fixture = planningFixture({
    mode: "COMBINE_LOTS",
    menus: [
      { id: "menu-a", gradeId: "grade-13", perPortion: 1 },
      { id: "menu-b", gradeId: "grade-45", perPortion: 1 },
    ],
    gradePortions: { "grade-13": 60, "grade-45": 40 },
    lots: [
      { id: "lot-1", quantity: 60, facility: "facility-1" },
      { id: "lot-2", quantity: 40, facility: "facility-2" },
    ],
  });
  await fixture.plan();
  assert.equal(fixture.batches.length, 1);
  assert.equal(fixture.batches[0].data.sampleStrategy, "ROUND2_ORDER");
  assert.deepEqual(
    fixture.links
      .map((link) => [link.menuDayId, link.plannedPortions.toString()])
      .sort(),
    [
      ["menu-a", "60"],
      ["menu-b", "40"],
    ],
  );
});

void test("TASK-17: lô nấu chung chia nguyên liệu theo suất × định lượng khi khẩu phần khác nhau giữa khối", () => {
  const linesA = [
    { ingredientId: "beef", quantityPerPortion: "40", unit: "g" },
  ];
  const linesB = [
    { ingredientId: "beef", quantityPerPortion: "50", unit: "g" },
  ];
  const menu = (id: string, gradeId: string) => ({
    id,
    WeeklyMenu: { isSchoolWide: false, grades: [{ gradeId }] },
    menuDayDishes: [
      {
        dishId: "dish",
        mealType: "LUNCH",
        schoolMeal: { code: "LUNCH" },
        Dish: { name: "Bò" },
      },
    ],
    portionGroups: [],
  });
  const demand = (id: string, gradeId: string, totalPortions: number) => ({
    id,
    mealType: "LUNCH",
    schoolMeal: { code: "LUNCH" },
    totalPortions,
    status: "FINALIZED",
    Class: { id: "class-" + id, name: id, gradeId, grade: { name: gradeId } },
    dailyAllergyPortions: [],
    portionGroups: [],
    MealAllocation: null,
  });
  const link = (menuDayId: string, portions: number, grams: number) => ({
    menuDayId,
    plannedPortions: D(portions),
    MenuDayDish: {
      ingredients: [
        { ingredientId: "beef", quantityPerPortion: D(grams), unit: "g" },
      ],
    },
  });
  // 4 400 g = K1–3 60 suất × 40 g + K4–5 40 suất × 50 g.
  const data = {
    day: {
      menus: [menu("menu-a", "grade-13"), menu("menu-b", "grade-45")],
      demands: [demand("1A", "grade-13", 60), demand("4A", "grade-45", 40)],
      batches: [],
    },
    batches: [
      {
        id: "shared",
        menuDayId: "menu-a",
        batchNumber: 1,
        status: "COMPLETED",
        dishes: [
          {
            dishId: "dish",
            allocationRecipeSnapshot: {
              version: 1,
              profiles: [
                { gradeId: "grade-13", lines: linesA },
                { gradeId: "grade-45", lines: linesB },
              ],
              fallback: linesA,
            },
            menuDishes: [link("menu-a", 60, 40), link("menu-b", 40, 50)],
            retainedFoodSamples: [{ id: "sample" }],
          },
        ],
        cookingBatchLots: [
          {
            dishId: "dish",
            ingredientLotId: "lot",
            quantityUsed: D(4400),
            unit: "g",
            IngredientLot: {
              DeliveryItem: {
                IngredientEntry: { ingredientId: "beef" },
                SupplyRequestItem: null,
              },
            },
          },
        ],
      },
    ],
    allocations: [],
  };
  const input = { mealType: "LUNCH" as const, priorityClassIds: [] };
  const suggested = buildMaterialPlan(data as never, "2026-12-15", input);
  const allocated = (plan: typeof suggested, demandId: string) =>
    plan.totals.find((row) => row.demandId === demandId)?.allocatedPortions;
  assert.equal(allocated(suggested, "1A"), "60.00");
  assert.equal(allocated(suggested, "4A"), "40.00");
  const edit = (portionsA: string) =>
    buildMaterialPlan(data as never, "2026-12-15", input, {
      rows: [
        {
          demandId: "1A",
          dishId: "dish",
          batchId: "shared",
          allocatedPortions: portionsA,
        },
        {
          demandId: "4A",
          dishId: "dish",
          batchId: "shared",
          allocatedPortions: "40",
        },
      ],
      previous: [],
      complete: false,
    });
  const edited = edit("60");
  assert.equal(allocated(edited, "1A"), "60.00");
  assert.equal(allocated(edited, "4A"), "40.00");
  // Giới hạn theo khối giữ nguyên: K1–3 không lấy phần của K4–5.
  data.day.demands[0].totalPortions = 61;
  assert.throws(
    () => edit("61"),
    /Lô không đủ nguyên liệu cho số suất đã chỉnh/,
  );
});

void test("TC19-20 | phần dư Đợt 1 và các dòng mẻ giữ schoolMealId của bữa", async () => {
  const fixture = planningFixture({
    menus: [{ id: "menu", gradeId: "grade", perPortion: 1 }],
    gradePortions: { grade: 10 },
    lots: [
      { id: "bread", quantity: 30, facility: "facility-1" },
      {
        id: "filling",
        quantity: 20,
        facility: "facility-2",
        secondIngredient: true,
      },
    ],
  });
  await fixture.plan();
  assert.ok(fixture.leftovers.length > 0);
  for (const row of fixture.leftovers) {
    assert.equal("mealType" in row, false);
    assert.equal(row.schoolMealId, schoolMealId);
  }
  assert.equal(fixture.groups[0].data.schoolMealId, schoolMealId);
  assert.equal(fixture.batches[0].data.schoolMealId, schoolMealId);
  assert.equal(
    fixture.batches[0].data.dishes.create.schoolMealId,
    schoolMealId,
  );
  assert.equal(fixture.links[0].schoolMealId, schoolMealId);
});

void test("PR8 | đợt giao kiểm tra giờ phục vụ của đúng bữa", async () => {
  const configuredMeal = { code: "MEAL_3", servingStart: null as Date | null };
  const input = {
    menus: [{ id: "menu", gradeId: "grade", perPortion: 1 }],
    gradePortions: { grade: 10 },
    lots: [{ id: "bread", quantity: 30, facility: "facility" }],
    configuredMeal,
  };
  const unconfigured = planningFixture(input);
  await assert.rejects(unconfigured.plan(), {
    statusCode: 409,
    message: "Chưa có giờ phục vụ. Liên hệ BGH.",
  });
  assert.equal(unconfigured.batches.length, 0);

  configuredMeal.servingStart = new Date("1970-01-01T07:15:00Z");
  const configured = planningFixture(input);
  await configured.plan();
  assert.ok(configured.batches.length > 0);
  assert.ok(
    configured.links.every(
      (row) => row.schoolMealId === "school-extra" && !("mealType" in row),
    ),
  );
});
