import assert from "node:assert/strict";
import test from "node:test";
import {
  applyBatch1Excess,
  applyCarryOver,
  batch1ExcessByEntry,
  applyCountRounding,
  computeFreshDemand,
  groupSplitKey,
  isCountUnit,
  loadForecastDemand,
  loadFreshDemand,
  unitFactor,
  type CalcInput,
} from "../src/modules/supply-order/fresh-demand.service";
import { HttpError } from "../src/utils/http-error";
import { summarizeAttendance } from "../src/utils/meal-attendance-day";

const G1 = "g1";
const G2 = "g2";
const line = (
  id: string,
  name: string,
  qty: number,
  extra: Partial<
    CalcInput["recipes"] extends Map<string, (infer L)[]> ? L : never
  > = {},
) => ({
  ingredientEntryId: id,
  ingredientId: `ing-${id}`,
  name,
  handlingType: "DIRECT_USE",
  active: true,
  requiredQuantity: qty,
  unit: "g",
  orderUnit: "kg",
  supplierId: "s1",
  supplierName: "NCC",
  ...extra,
});
const dishes = [
  { dishId: "ga", dishName: "Gà xào nấm", mealType: "LUNCH" as const },
  { dishId: "canh", dishName: "Canh nấm", mealType: "AFTERNOON" as const },
];
const recipes = (): CalcInput["recipes"] =>
  new Map([
    [`ga:${G1}`, [line("chicken", "Thịt gà", 50), line("mushroom", "Nấm", 20)]],
    [`ga:${G2}`, [line("chicken", "Thịt gà", 70), line("mushroom", "Nấm", 30)]],
    [`canh:${G1}`, [line("mushroom", "Nấm", 10)]],
    [`canh:${G2}`, [line("mushroom", "Nấm", 15)]],
  ]);
const schoolMeals = [
  { code: "LUNCH", name: "Bữa trưa", sortOrder: 1 },
  { code: "AFTERNOON", name: "Bữa xế", sortOrder: 2 },
];

const base = (over: Partial<CalcInput> = {}): CalcInput => ({
  batchNo: 1,
  schoolMeals,
  grades: [
    { id: G1, name: "Khối 1" },
    { id: G2, name: "Khối 2" },
  ],
  planned: new Map([
    [G1, 101],
    [G2, 81],
  ]),
  savedBatch1: null,
  actual: null,
  menus: [
    { id: "m", title: "Toàn trường", isSchoolWide: true, gradeIds: [], dishes },
  ],
  recipes: recipes(),
  ...over,
});
const qty = (r: ReturnType<typeof computeFreshDemand>, id: string) =>
  r.items.find((i) => i.ingredientEntryId === id)?.quantity;

const forecastDate = "2026-12-21";
const menuFor = (gradeId: string) => ({
  ...base().menus[0],
  id: gradeId,
  isSchoolWide: false,
  gradeIds: [gradeId],
});

function forecastTx(
  menus: CalcInput["menus"] = base().menus,
  saved: { gradeId: string; portions: number }[] = [],
) {
  const time = (hour: string) => new Date(`1970-01-01T${hour}:00:00Z`);
  const breakfast = {
    code: "MEAL_3",
    name: "Bữa sáng",
    sortOrder: 0,
    servingStart: time("08"),
  };
  const allMeals = [
    breakfast,
    { ...schoolMeals[0], servingStart: time("11") },
    { ...schoolMeals[1], servingStart: time("14") },
  ];
  const allRecipes = recipes();
  allRecipes
    .get(`ga:${G1}`)!
    .push(line("salt", "Muối", 2, { handlingType: "DRY_STOCK" }));
  for (const g of [G1, G2])
    allRecipes.set(`breakfast:${g}`, [line("bread", "Bánh", 100)]);

  return {
    class: {
      findMany: () => [
        { id: "c1", gradeId: G1, name: "1A", registeredMealPortions: 101 },
        { id: "c2", gradeId: G2, name: "2A", registeredMealPortions: 81 },
      ],
    },
    schoolGrade: {
      findMany: () => [...base().grades, { id: "g3", name: "Khối 3" }],
    },
    weeklyMenu: {
      findMany: () =>
        menus.map((menu) => ({
          ...menu,
          grades: menu.gradeIds.map((gradeId) => ({ gradeId })),
          menuDays: [
            {
              id: `day-${menu.id}`,
              menuDayDishes: [
                ...menu.dishes,
                {
                  dishId: "breakfast",
                  dishName: "Bánh",
                  mealType: breakfast.code,
                },
              ].map(({ dishId, dishName, mealType }) => ({
                dishId,
                Dish: { name: dishName },
                schoolMeal: { code: mealType },
              })),
            },
          ],
        })),
    },
    schoolMeal: { findMany: () => allMeals },
    schoolProcessWindow: {
      findMany: () => [
        { process: "DELIVERY_RECEIPT_BATCH_1", timeOfDay: time("07") },
        { process: "DELIVERY_RECEIPT_BATCH_2", timeOfDay: time("10") },
      ],
    },
    dailyMealPortion: { findMany: () => [] },
    supplyBatch1GradePortion: { findMany: () => saved },
    supplyBatch1Carryover: { findMany: () => [] },
    dishGradeRecipe: {
      findMany: () =>
        [...allRecipes].map(([key, lines]) => {
          const [dishId, gradeId] = key.split(":");
          return {
            dishId,
            gradeId,
            portionQuantity: 100,
            dish: {
              standardQuantity: 100,
              dishIngredientEntries: lines.map((row) => ({
                ...row,
                IngredientEntry: {
                  handlingType: row.handlingType,
                  status: "ACTIVE",
                  wasteRate: 0,
                  Ingredient: {
                    id: row.ingredientId,
                    name: row.name,
                    defaultUnit: row.orderUnit,
                    supplierId: row.supplierId,
                    Supplier: { name: row.supplierName },
                  },
                },
              })),
            },
          };
        }),
    },
  } as unknown as Parameters<typeof loadForecastDemand>[0];
}

void test("Dự trù Đợt 1 với thực đơn toàn trường khớp đơn thật", async () => {
  const tx = forecastTx();
  const forecast = await loadForecastDemand(tx, "school", forecastDate, 1);
  const order = await loadFreshDemand(tx, "school", forecastDate, 1);
  assert.deepEqual(forecast, { ...order, status: "OK" });
  assert.equal(qty(order, "bread"), 18.2);
  assert.equal(qty(order, "salt"), undefined);
  assert.equal(
    order.items.find((i) => i.ingredientEntryId === "chicken")?.supplierId,
    "s1",
  );
});

void test("Dự trù Đợt 2 dùng đủ sĩ số khi chưa điểm danh, bỏ bữa A", async () => {
  const result = await loadForecastDemand(
    forecastTx(),
    "school",
    forecastDate,
    2,
  );
  assert.equal(result.status, "OK");
  assert.deepEqual(
    result.grades.map((g) => [
      g.actualPortions,
      g.batch1Portions,
      g.batchPortions,
    ]),
    [
      [101, 50, 51],
      [81, 40, 41],
    ],
  );
  assert.equal(qty(result, "bread"), undefined);
  assert.ok(
    result.items.every((i) => i.details.every((d) => d.mealType !== "MEAL_3")),
  );
  assert.equal(qty(result, "chicken"), 5.42);
  assert.equal(
    result.items.find((i) => i.ingredientEntryId === "chicken")?.orderQuantity,
    5.72,
  );
});

void test("Dự trù Đợt 2 ưu tiên mốc đã lưu và dùng mốc tính cho khối còn thiếu", async () => {
  const tx = forecastTx(undefined, [{ gradeId: G1, portions: 61 }]);
  const result = await loadForecastDemand(tx, "school", forecastDate, 2);
  assert.equal(result.status, "OK");
  assert.deepEqual(
    result.grades.map((g) => g.batchPortions),
    [40, 41],
  );
  assert.equal(qty(result, "chicken"), 4.87);
});

void test("Dự trù trả NO_MENU khi chưa có thực đơn đã duyệt", async () => {
  assert.deepEqual(
    await loadForecastDemand(forecastTx([]), "school", forecastDate, 1),
    {
      status: "NO_MENU",
    },
  );
});

void test("Dự trù chỉ có số khi đủ 2 khối đăng ký ăn", async () => {
  const menus = [menuFor(G1)];
  const tx = forecastTx(menus);
  assert.deepEqual(await loadForecastDemand(tx, "school", forecastDate, 1), {
    status: "PARTIAL_MENU",
    approvedGrades: 1,
    totalGrades: 2,
  });
  menus.push(menuFor(G2));
  assert.equal(
    (await loadForecastDemand(tx, "school", forecastDate, 1)).status,
    "OK",
  );
});

void test("Dự trù trả DATA_INCOMPLETE khi thực đơn chồng nhau", async (t) => {
  const warning = t.mock.method(console, "warn", () => {});
  const tx = forecastTx([...base().menus, menuFor(G1)]);
  assert.deepEqual(await loadForecastDemand(tx, "school", forecastDate, 1), {
    status: "DATA_INCOMPLETE",
  });
  assert.equal(warning.mock.callCount(), 1);
});

void test("Đợt 1 chia floor theo từng khối và cộng cả bữa chính + bữa xế", () => {
  const r = computeFreshDemand(base());
  assert.deepEqual(
    r.grades.map((g) => g.batchPortions),
    [50, 40],
  );
  assert.equal(qty(r, "chicken"), 5.3);
  assert.equal(qty(r, "mushroom"), 3.3);
});

void test("Lượng đặt tính từ định lượng chưa làm tròn, chỉ làm tròn ở tổng", () => {
  // Mốc chuẩn 30 g có 10 g gà: khối 1 (10 g) = 10/3 g/suất, khối 2 (20 g) = 20/3 g/suất.
  const r = computeFreshDemand(
    base({
      // Đợt 1 = nửa số suất dự kiến: 500 và 200 suất.
      planned: new Map([
        [G1, 1000],
        [G2, 400],
      ]),
      menus: [
        {
          id: "m",
          title: "Toàn trường",
          isSchoolWide: true,
          gradeIds: [],
          dishes: [dishes[0]],
        },
      ],
      recipes: new Map([
        [`ga:${G1}`, [line("chicken", "Thịt gà", 10 / 3)]],
        [`ga:${G2}`, [line("chicken", "Thịt gà", 20 / 3)]],
      ]),
    }),
  );
  const item = r.items.find((i) => i.ingredientEntryId === "chicken")!;
  assert.equal(item.quantity, 3);
  assert.equal(item.orderQuantity, 3);
  assert.deepEqual(
    item.details.map((d) => d.quantityPerPortion),
    [3.333, 6.667],
  );
});

void test("Thực đơn tách khối cho kết quả giống thực đơn toàn trường", () => {
  const r = computeFreshDemand(
    base({
      menus: [
        { id: "a", title: "K1", isSchoolWide: false, gradeIds: [G1], dishes },
        { id: "b", title: "K2", isSchoolWide: false, gradeIds: [G2], dishes },
      ],
    }),
  );
  assert.equal(qty(r, "chicken"), 5.3);
  assert.equal(qty(r, "mushroom"), 3.3);
});

void test("T21-5: cả hai đợt chỉ tính nguyên liệu bữa tùy chọn cho khối có món", () => {
  const c = { dishId: "dish-c", dishName: "Món c", mealType: "MEAL_3" };
  const d = { dishId: "dish-d", dishName: "Món d", mealType: "MEAL_4" };
  const optionalRecipes = recipes();
  // Có định mức ở cả hai khối, nhưng chỉ khối có món mới phát sinh nhu cầu.
  for (const gradeId of [G1, G2]) {
    optionalRecipes.set(`${c.dishId}:${gradeId}`, [
      line("c", "Nguyên liệu c", 100),
    ]);
    optionalRecipes.set(`${d.dishId}:${gradeId}`, [
      line("d", "Nguyên liệu d", 100),
    ]);
  }
  for (const batchNo of [1, 2] as const) {
    const input = base({
      batchNo,
      schoolMeals: [
        ...schoolMeals,
        { code: c.mealType, name: "Bữa c", sortOrder: 3 },
        { code: d.mealType, name: "Bữa d", sortOrder: 4 },
      ],
      recipes: optionalRecipes,
      savedBatch1: new Map([
        [G1, 50],
        [G2, 40],
      ]),
      actualByMeal: new Map(
        [...dishes, c, d].map(({ mealType }) => [
          mealType,
          new Map([
            [G1, 95],
            [G2, 75],
          ]),
        ]),
      ),
      menus: [
        {
          id: "m1",
          title: "Khối 1",
          isSchoolWide: false,
          gradeIds: [G1],
          dishes: [...dishes, c],
        },
        {
          id: "m2",
          title: "Khối 2",
          isSchoolWide: false,
          gradeIds: [G2],
          dishes: [...dishes, d],
        },
      ],
    });
    const split = computeFreshDemand(input);
    assert.equal(qty(split, "c"), batchNo === 1 ? 5 : 4.5);
    assert.equal(qty(split, "d"), batchNo === 1 ? 4 : 3.5);
    if (batchNo === 2) {
      assert.deepEqual(
        split.grades.map((grade) =>
          grade.meals?.map(({ mealType }) => mealType),
        ),
        [
          ["LUNCH", "AFTERNOON", c.mealType],
          ["LUNCH", "AFTERNOON", d.mealType],
        ],
      );
    }
    const wholeSchool = computeFreshDemand({
      ...input,
      menus: [
        {
          id: "m",
          title: "Toàn trường",
          isSchoolWide: true,
          gradeIds: [],
          dishes: [...dishes, c],
        },
      ],
    });
    assert.equal(qty(wholeSchool, "c"), batchNo === 1 ? 9 : 8);
    assert.equal(qty(wholeSchool, "d"), undefined);
  }
});

void test("Đợt 2 trừ theo mốc Đợt 1 đã lưu, không làm tròn", () => {
  const r = computeFreshDemand(
    base({
      batchNo: 2,
      planned: new Map([
        [G1, 120],
        [G2, 90],
      ]),
      savedBatch1: new Map([
        [G1, 50],
        [G2, 40],
      ]),
      actual: new Map([
        [G1, 98],
        [G2, 79],
      ]),
    }),
  );
  assert.deepEqual(
    r.grades.map((g) => g.batchPortions),
    [48, 39],
  );
  assert.equal(qty(r, "chicken"), 5.13);
  assert.equal(qty(r, "mushroom"), 3.195);
});

void test("Đợt 2 bằng 0 khi thực tế thấp hơn mốc Đợt 1", () => {
  const r = computeFreshDemand(
    base({
      batchNo: 2,
      savedBatch1: new Map([
        [G1, 50],
        [G2, 40],
      ]),
      actual: new Map([
        [G1, 30],
        [G2, 41],
      ]),
    }),
  );
  assert.deepEqual(
    r.grades.map((g) => g.batchPortions),
    [0, 1],
  );
});

void test("Báo lỗi khi thiếu công thức theo khối", () => {
  const rec = recipes();
  rec.delete(`canh:${G2}`);
  assert.throws(
    () => computeFreshDemand(base({ recipes: rec })),
    (e: unknown) =>
      e instanceof HttpError && /Canh nấm — Khối 2/.test(e.message),
  );
});

void test("Báo lỗi khi Đợt 2 chưa có mốc Đợt 1", () => {
  assert.throws(
    () => computeFreshDemand(base({ batchNo: 2, actual: new Map([[G1, 1]]) })),
    /chưa có mốc suất Đợt 1/,
  );
});

void test("Báo lỗi khi thực đơn chồng nhau cùng khối cùng buổi", () => {
  assert.throws(
    () =>
      computeFreshDemand(
        base({
          menus: [
            {
              id: "m",
              title: "Toàn trường",
              isSchoolWide: true,
              gradeIds: [],
              dishes,
            },
            {
              id: "a",
              title: "K1",
              isSchoolWide: false,
              gradeIds: [G1],
              dishes,
            },
          ],
        }),
      ),
    /chồng nhau/,
  );
});

void test("Bỏ qua nguyên liệu lưu kho và quy đổi đơn vị", () => {
  const rec = recipes();
  rec
    .get(`ga:${G1}`)!
    .push(line("salt", "Muối", 2, { handlingType: "DRY_STOCK" }));
  const r = computeFreshDemand(base({ recipes: rec }));
  assert.equal(qty(r, "salt"), undefined);
  assert.equal(unitFactor("ml", "lít"), 0.001);
  assert.equal(unitFactor("kg", "kg"), 1);
  assert.equal(unitFactor("quả", "kg"), null);
});

void test("Đợt 2 dùng mốc bù khi Đợt 1 tạo trước khi có bảng mốc", () => {
  const r = computeFreshDemand(
    base({
      batchNo: 2,
      legacyBatch1: true,
      actual: new Map([
        [G1, 98],
        [G2, 79],
      ]),
    }),
  );
  assert.deepEqual(
    r.grades.map((g) => g.batchPortions),
    [48, 39],
  );
});

const item = (r: ReturnType<typeof computeFreshDemand>, id: string) =>
  r.items.find((i) => i.ingredientEntryId === id)!;

void test("Đợt 1 làm tròn xuống, phần lẻ để dành cho Đợt 2", () => {
  const r = computeFreshDemand(base());
  assert.equal(item(r, "chicken").orderQuantity, 5);
  assert.equal(item(r, "chicken").carryOverQuantity, 0.3);
  assert.equal(item(r, "mushroom").orderQuantity, 3);
  assert.equal(item(r, "mushroom").carryOverQuantity, 0.3);
});

// specs/batch1-min-unit-allergy-plan FR-001: mẻ Đợt 1 phải có lô của mọi nguyên liệu tươi.
void test("Đợt 1 dưới 1 đơn vị: đặt tối thiểu 1 đơn vị, phần dư Đợt 2 trừ lại", () => {
  const rec = recipes();
  rec.get(`ga:${G1}`)!.push(line("onion", "Hành", 4));
  const r = computeFreshDemand(base({ recipes: rec }));
  // 50 suất × 4 g = 0,2 kg → đặt 1 kg, dư 0,8 kg, không còn phần lẻ chuyển Đợt 2.
  assert.equal(item(r, "onion").orderQuantity, 1);
  assert.equal(item(r, "onion").carryOverQuantity, 0);
  assert.equal(item(r, "onion").batch1ExcessQuantity, 0.8);
  // Nguyên liệu đủ 1 đơn vị trở lên vẫn làm tròn xuống như cũ.
  assert.equal(item(r, "chicken").orderQuantity, 5);
  assert.equal(item(r, "chicken").batch1ExcessQuantity, undefined);

  // Đợt 2 trừ phần dư khi Đợt 1 đã đặt thật 1 kg; đơn cũ đặt 0 thì không trừ.
  const second = base({
    batchNo: 2,
    recipes: rec,
    savedBatch1: new Map([
      [G1, 50],
      [G2, 40],
    ]),
    actual: new Map([
      [G1, 98],
      [G2, 79],
    ]),
  });
  const items = computeFreshDemand(second).items;
  const onion2 = items.find((i) => i.ingredientEntryId === "onion")!;
  const applied = applyBatch1Excess(
    items,
    batch1ExcessByEntry(second, new Map([["onion", 1]])),
  ).find((i) => i.ingredientEntryId === "onion")!;
  // Nhu cầu Hành Đợt 2 (0,192 kg) nhỏ hơn phần dư 0,8 kg: Đợt 2 không đặt thêm, không âm.
  assert.equal(onion2.orderQuantity, 0.192);
  assert.equal(applied.orderQuantity, 0);
  assert.equal(applied.batch1ExcessQuantity, 0.192);
  // Thịt gà không có phần dư: giữ nguyên.
  const chicken2 = items.find((i) => i.ingredientEntryId === "chicken")!;
  assert.equal(
    applyBatch1Excess(items, new Map([["onion", 0.8]])).find(
      (i) => i.ingredientEntryId === "chicken",
    )!.orderQuantity,
    chicken2.orderQuantity,
  );
  const legacy = applyBatch1Excess(
    items,
    batch1ExcessByEntry(second, new Map([["onion", 0]])),
  ).find((i) => i.ingredientEntryId === "onion")!;
  assert.equal(legacy.orderQuantity, onion2.orderQuantity);
});

void test("Đợt 2 cộng phần lẻ Đợt 1 vào lượng đặt", () => {
  const r = computeFreshDemand(
    base({
      batchNo: 2,
      savedBatch1: new Map([
        [G1, 50],
        [G2, 40],
      ]),
      actual: new Map([
        [G1, 98],
        [G2, 79],
      ]),
    }),
  );
  const carry = (id: string, name: string, quantity: number) => ({
    ingredientEntryId: id,
    ingredientId: `ing-${id}`,
    name,
    unit: "kg",
    supplierId: "s1",
    supplierName: "NCC",
    quantity,
  });
  const items = applyCarryOver(r.items, [
    carry("chicken", "Thịt gà", 0.3),
    carry("onion", "Hành", 0.2),
  ]);
  const chicken = items.find((i) => i.ingredientEntryId === "chicken")!;
  assert.equal(chicken.quantity, 5.13);
  assert.equal(chicken.carryOverQuantity, 0.3);
  assert.equal(chicken.orderQuantity, 5.43);
  const onion = items.find((i) => i.ingredientEntryId === "onion")!;
  assert.equal(onion.quantity, 0);
  assert.equal(onion.orderQuantity, 0.2);
});

void test("Đợt 2 tính riêng từng bữa: trưa 58, xế 60 trên mốc Đợt 1 là 50", () => {
  const r = computeFreshDemand(
    base({
      batchNo: 2,
      savedBatch1: new Map([
        [G1, 50],
        [G2, 40],
      ]),
      actualByMeal: new Map([
        [
          "LUNCH",
          new Map([
            [G1, 58],
            [G2, 40],
          ]),
        ],
        [
          "AFTERNOON",
          new Map([
            [G1, 60],
            [G2, 40],
          ]),
        ],
      ]),
    }),
  );
  const k1 = r.grades.find((g) => g.gradeId === G1)!;
  assert.deepEqual(k1.meals, [
    { mealType: "LUNCH", actualPortions: 58, batchPortions: 8 },
    { mealType: "AFTERNOON", actualPortions: 60, batchPortions: 10 },
  ]);
  assert.equal(k1.actualPortions, 60);
  // Gà chỉ ở bữa trưa: 8 suất × 50 g; nấm: trưa 8 × 20 g + xế 10 × 10 g.
  assert.equal(qty(r, "chicken"), 0.4);
  assert.equal(qty(r, "mushroom"), 0.26);
});

void test("Điểm danh theo bữa: lớp phải chốt mọi bữa có thực đơn cho khối", () => {
  const summary = summarizeAttendance(
    [
      {
        name: "1A",
        gradeId: G1,
        dailyMealPortions: [
          {
            schoolMeal: { code: "LUNCH" },
            totalPortions: 30,
          },
          {
            schoolMeal: { code: "AFTERNOON" },
            totalPortions: 31,
          },
        ],
      },
      {
        name: "1B",
        gradeId: G1,
        dailyMealPortions: [
          {
            schoolMeal: { code: "LUNCH" },
            totalPortions: 28,
          },
        ],
      },
      {
        name: "2A",
        gradeId: G2,
        dailyMealPortions: [
          {
            schoolMeal: { code: "LUNCH" },
            totalPortions: 25,
          },
        ],
      },
    ],
    [
      {
        isSchoolWide: false,
        grades: [{ gradeId: G1 }],
        menuDays: [
          {
            menuDayDishes: [
              { schoolMeal: { code: "LUNCH" } },
              { schoolMeal: { code: "AFTERNOON" } },
            ],
          },
        ],
      },
      {
        isSchoolWide: false,
        grades: [{ gradeId: G2 }],
        menuDays: [
          {
            menuDayDishes: [{ schoolMeal: { code: "LUNCH" } }],
          },
        ],
      },
    ],
  );
  assert.deepEqual(summary.pending, ["1B"]);
  assert.equal(summary.actualByMeal.get("LUNCH")!.get(G1), 58);
  assert.equal(summary.actualByMeal.get("AFTERNOON")!.get(G1), 31);
  assert.equal(summary.actualByMeal.get("AFTERNOON")!.has(G2), false);
});

void test("isCountUnit phân biệt đúng đơn vị đếm và mass/volume", () => {
  assert.equal(isCountUnit("quả"), true);
  assert.equal(isCountUnit("cái"), true);
  assert.equal(isCountUnit("gói"), true);
  assert.equal(isCountUnit("kg"), false);
  assert.equal(isCountUnit("g"), false);
  assert.equal(isCountUnit("lít"), false);
  assert.equal(isCountUnit("ml"), false);
});

void test("applyCountRounding chỉ làm tròn trần đơn vị đếm ở Đợt 2", () => {
  const baseItem = {
    ingredientEntryId: "e1",
    ingredientId: "i1",
    name: "Trứng gà",
    unit: "quả",
    supplierId: "s1",
    supplierName: "NCC",
    quantity: 213.5,
    carryOverQuantity: 0,
    sampleCompensationQuantity: 0,
    orderQuantity: 213.5,
    details: [],
  };

  const [b2Count] = applyCountRounding([baseItem], 2);
  assert.equal(b2Count.isCountUnit, true);
  assert.equal(b2Count.orderQuantity, 213.5);
  assert.equal(b2Count.roundedOrderQuantity, 214);

  const [b2FloatEdge] = applyCountRounding(
    [{ ...baseItem, orderQuantity: 214.0000000001 }],
    2,
  );
  assert.equal(b2FloatEdge.roundedOrderQuantity, 214);

  const [b2Mass] = applyCountRounding(
    [{ ...baseItem, unit: "kg", orderQuantity: 12.345 }],
    2,
  );
  assert.equal(b2Mass.isCountUnit, false);
  assert.equal(b2Mass.roundedOrderQuantity, 12.345);

  const [b1Count] = applyCountRounding(
    [{ ...baseItem, orderQuantity: 213 }],
    1,
  );
  assert.equal(b1Count.roundedOrderQuantity, 213);
});

void test("TC19-21 | nhu cầu đồ tươi xếp bữa theo trường, dùng tên bữa khi báo chồng thực đơn", () => {
  const input = base({
    batchNo: 2,
    actual: new Map([
      [G1, 58],
      [G2, 70],
    ]),
    savedBatch1: new Map([
      [G1, 50],
      [G2, 40],
    ]),
  });
  for (const gradeId of [G1, G2])
    input.recipes.set(`extra:${gradeId}`, [line("bread", "Bánh", 50)]);
  const [first] = input.menus;
  first.dishes = [
    ...first.dishes,
    { dishId: "extra", dishName: "Bánh", mealType: "MEAL_3" },
  ];
  const extra = { code: "MEAL_3", name: "Bữa phụ sáng", sortOrder: 3 };
  for (const [sortOrder, expected] of [
    [3, ["LUNCH", "AFTERNOON", "MEAL_3"]],
    [0, ["MEAL_3", "LUNCH", "AFTERNOON"]],
  ] as const) {
    input.schoolMeals = [...schoolMeals, { ...extra, sortOrder }];
    const result = computeFreshDemand(input);
    const grade = result.grades.find(({ gradeId }) => gradeId === G1);
    assert.deepEqual(
      grade?.meals?.map(({ mealType }) => mealType),
      expected,
    );
  }
  const duplicate = {
    ...first,
    id: "duplicate",
    dishes: first.dishes.slice(-1),
  };
  const overlapping = { ...input, menus: [...input.menus, duplicate] };
  assert.throws(() => computeFreshDemand(overlapping), /Bữa phụ sáng/);
  assert.throws(
    () => computeFreshDemand({ ...overlapping, schoolMeals }),
    /\(MEAL_3\)/,
  );
});

// specs/batch1-meal-full-order: bữa giữa Đợt 1 và Đợt 2 (ở đây coi bữa xế là bữa đó).
void test("Đợt 1 đặt đủ suất đã chốt của bữa giữa Đợt 1 và Đợt 2, phần bữa này không làm tròn xuống", () => {
  const r = computeFreshDemand(
    base({
      fullBatch1Meals: new Set(["AFTERNOON"]),
      // Khối 1 chốt 95, khối 2 chưa chốt nên lấy đủ sĩ số 81.
      fullMealPortions: new Map([
        [
          "AFTERNOON",
          new Map([
            [G1, 95],
            [G2, 81],
          ]),
        ],
      ]),
    }),
  );
  // Thịt gà chỉ có bữa trưa: vẫn 50% và làm tròn xuống.
  assert.equal(item(r, "chicken").orderQuantity, 5);
  assert.equal(item(r, "chicken").carryOverQuantity, 0.3);
  // Nấm: trưa 50% = 2.2 kg (đặt 2, lẻ 0.2) + bữa xế đủ 0.95 + 1.215 = 2.165 kg.
  const mushroom = item(r, "mushroom");
  assert.equal(mushroom.quantity, 4.365);
  assert.equal(mushroom.orderQuantity, 4.165);
  assert.equal(mushroom.carryOverQuantity, 0.2);
  assert.deepEqual(
    mushroom.details
      .filter((d) => d.mealType === "AFTERNOON")
      .map((d) => d.portions),
    [95, 81],
  );
});

void test("Đợt 2 không đặt bữa giữa Đợt 1 và Đợt 2 và không tính sĩ số bữa này vào phần thiếu", () => {
  const r = computeFreshDemand(
    base({
      batchNo: 2,
      fullBatch1Meals: new Set(["AFTERNOON"]),
      savedBatch1: new Map([
        [G1, 50],
        [G2, 40],
      ]),
      actualByMeal: new Map([
        [
          "LUNCH",
          new Map([
            [G1, 98],
            [G2, 79],
          ]),
        ],
        [
          "AFTERNOON",
          new Map([
            [G1, 120],
            [G2, 90],
          ]),
        ],
      ]),
    }),
  );
  assert.deepEqual(
    r.grades.map((g) => [g.actualPortions, g.batchPortions]),
    [
      [98, 48],
      [79, 39],
    ],
  );
  assert.deepEqual(
    r.grades[0].meals?.map((m) => [m.mealType, m.batchPortions]),
    [
      ["LUNCH", 48],
      ["AFTERNOON", 0],
    ],
  );
  // Nấm chỉ còn phần bữa trưa: 48 × 20 g + 39 × 30 g = 2.13 kg.
  assert.equal(qty(r, "mushroom"), 2.13);
});

void test("Hai bữa A đặt đủ ở Đợt 1; Đợt 2 chỉ bù bữa trưa và bữa xế", () => {
  const firstMeals = [
    { code: "MEAL_3", name: "Bữa sáng", sortOrder: -1 },
    { code: "MEAL_4", name: "Bữa phụ sáng", sortOrder: 0 },
  ];
  const demandRecipes = recipes();
  for (const { code, name } of firstMeals)
    for (const grade of [G1, G2])
      demandRecipes.set(`${code}:${grade}`, [line(code, name, 100)]);
  const input = base({
    schoolMeals: [...firstMeals, ...schoolMeals],
    fullBatch1Meals: new Set(firstMeals.map(({ code }) => code)),
    fullMealPortions: new Map([
      [
        "MEAL_3",
        new Map([
          [G1, 90],
          [G2, 75],
        ]),
      ],
      [
        "MEAL_4",
        new Map([
          [G1, 80],
          [G2, 70],
        ]),
      ],
    ]),
    menus: [
      {
        id: "m",
        title: "Toàn trường",
        isSchoolWide: true,
        gradeIds: [],
        dishes: [
          ...firstMeals.map(({ code, name }) => ({
            dishId: code,
            dishName: name,
            mealType: code,
          })),
          ...dishes,
        ],
      },
    ],
    recipes: demandRecipes,
  });
  const first = computeFreshDemand(input);
  assert.equal(item(first, "MEAL_3").orderQuantity, 16.5);
  assert.equal(item(first, "MEAL_4").orderQuantity, 15);
  assert.equal(item(first, "chicken").orderQuantity, 5);
  const second = computeFreshDemand({
    ...input,
    batchNo: 2,
    savedBatch1: new Map([
      [G1, 50],
      [G2, 40],
    ]),
    actualByMeal: new Map([
      ...input.fullMealPortions!,
      [
        "LUNCH",
        new Map([
          [G1, 95],
          [G2, 75],
        ]),
      ],
      [
        "AFTERNOON",
        new Map([
          [G1, 60],
          [G2, 60],
        ]),
      ],
    ]),
  });
  assert.equal(item(second, "MEAL_3").orderQuantity, 0);
  assert.equal(item(second, "MEAL_4").orderQuantity, 0);
  assert.deepEqual(
    second.grades[0].meals?.map(({ mealType, batchPortions }) => [
      mealType,
      batchPortions,
    ]),
    [
      ["MEAL_3", 0],
      ["MEAL_4", 0],
      ["LUNCH", 45],
      ["AFTERNOON", 10],
    ],
  );
});

// specs/weekly-delivery-day-edit FR-C011: mẻ quá nhỏ để cắt mẫu thì Đợt 1 đặt thêm đủ phần mẫu.
void test("Đợt 1 đặt thêm phần mẫu cho món có mẻ không đủ để cắt mẫu", () => {
  const dishSamples = new Map([
    [
      "ga",
      [
        { ingredientEntryId: "chicken", gross: 250, unit: "g" },
        { ingredientEntryId: "mushroom", gross: 50, unit: "g" },
      ],
    ],
    ["canh", [{ ingredientEntryId: "mushroom", gross: 50, unit: "g" }]],
  ]);
  const small = base({
    planned: new Map([
      [G1, 4],
      [G2, 2],
    ]),
    dishSamples,
  });
  const r = computeFreshDemand(small);
  const item = (id: string) => r.items.find((i) => i.ingredientEntryId === id)!;
  // Gà: 2×50 + 1×70 = 170 g ≤ 250 g mẫu -> đặt thêm 0,25 kg. Nấm của gà 70 g > 50 g: cắt được.
  // Nấm của canh: 2×10 + 15 = 35 g ≤ 50 g -> đặt thêm 0,05 kg.
  assert.equal(item("chicken").sampleExtraQuantity, 0.25);
  // Tối thiểu 1 đơn vị đã bao cả phần mẫu: 0,17 + 0,25 ≤ 1 kg → đặt 1 kg.
  assert.equal(item("chicken").orderQuantity, 1);
  assert.equal(item("chicken").batch1ExcessQuantity, 0.58);
  assert.equal(item("mushroom").sampleExtraQuantity, 0.05);
  assert.equal(item("mushroom").orderQuantity, 1);
  assert.equal(item("chicken").quantity, 0.17);

  // Mẻ đủ lớn: không đặt thêm.
  const big = computeFreshDemand(base({ dishSamples }));
  assert.equal(
    big.items.some((i) => (i.sampleExtraQuantity ?? 0) > 0),
    false,
  );
  // Đợt 2 không đặt thêm mẫu.
  const second = computeFreshDemand(
    base({
      batchNo: 2,
      savedBatch1: new Map([
        [G1, 2],
        [G2, 1],
      ]),
      actual: new Map([
        [G1, 4],
        [G2, 2],
      ]),
      dishSamples,
    }),
  );
  assert.equal(
    second.items.some((i) => (i.sampleExtraQuantity ?? 0) > 0),
    false,
  );
});

void test("Đợt 1 đặt thêm mẫu theo đơn vị đếm làm tròn lên nguyên quả", () => {
  const r = computeFreshDemand(
    base({
      planned: new Map([
        [G1, 4],
        [G2, 0],
      ]),
      menus: [
        {
          id: "m",
          title: "Toàn trường",
          isSchoolWide: true,
          gradeIds: [],
          dishes: [dishes[0]],
        },
      ],
      recipes: new Map([
        [
          `ga:${G1}`,
          [line("egg", "Trứng cút", 1, { unit: "quả", orderUnit: "quả" })],
        ],
        [
          `ga:${G2}`,
          [line("egg", "Trứng cút", 1, { unit: "quả", orderUnit: "quả" })],
        ],
      ]),
      dishSamples: new Map([
        ["ga", [{ ingredientEntryId: "egg", gross: 4.2, unit: "quả" }]],
      ]),
    }),
  );
  const egg = r.items.find((i) => i.ingredientEntryId === "egg")!;
  // 2 suất = 2 quả ≤ 4,2 quả mẫu -> thêm 5 quả.
  assert.equal(egg.sampleExtraQuantity, 5);
  assert.equal(egg.orderQuantity, 7);
});

// specs/allergy-batch2-only: Đợt 1 không tính dị ứng; dị ứng lấy từ điểm danh và đặt ở Đợt 2.
void test("Đợt 1 bỏ qua dị ứng, Đợt 2 đặt món riêng theo điểm danh, Bữa sáng tính theo điểm danh", () => {
  const lunch = [
    { dishId: "tom", dishName: "Tôm rim", mealType: "LUNCH" },
    { dishId: "thay", dishName: "Thịt rim (thay tôm)", mealType: "LUNCH" },
  ];
  const menus = [
    {
      id: "m",
      title: "K1",
      isSchoolWide: false,
      gradeIds: [G1],
      dishes: lunch,
    },
  ];
  const recipesFor = new Map([
    [`tom:${G1}`, [line("shrimp", "Tôm", 100)]],
    [`thay:${G1}`, [line("pork", "Thịt lợn", 100)]],
  ]);
  // Lớp khai 2 em dị ứng tôm; điểm danh hôm đó có 1 em.
  const split = (actual: number | null) => ({
    defaultDishIds: new Set(["tom"]),
    special: [{ id: "allergy", dishIds: new Set(["thay"]) }],
    planned: new Map([["allergy", 2]]),
    actual: actual === null ? null : new Map([["allergy", actual]]),
  });
  const input = (over: Partial<CalcInput>): CalcInput =>
    base({
      grades: [{ id: G1, name: "Khối 1" }],
      planned: new Map([[G1, 100]]),
      menus,
      recipes: recipesFor,
      groupSplits: new Map([[groupSplitKey("m", G1, "LUNCH"), split(1)]]),
      ...over,
    });

  // Đợt 1 (50 suất): món tôm đủ 50 suất, món thay thế không đặt.
  const first = computeFreshDemand(input({}));
  assert.equal(qty(first, "shrimp"), 5);
  assert.equal(qty(first, "pork") ?? 0, 0);

  // Đợt 2 (thực tế 99 suất, 1 em dị ứng): tôm 98 − 50 = 48 suất, món thay thế 1 suất.
  const second = computeFreshDemand(
    input({
      batchNo: 2,
      savedBatch1: new Map([[G1, 50]]),
      actual: new Map([[G1, 99]]),
    }),
  );
  assert.equal(qty(second, "shrimp"), 4.8);
  assert.equal(qty(second, "pork"), 0.1);

  // Bữa sáng (đặt đủ ở Đợt 1, không có Đợt 2): món thay thế theo số điểm danh (1), không theo số khai (2).
  const breakfast = computeFreshDemand(
    input({
      fullBatch1Meals: new Set(["LUNCH"]),
      fullMealPortions: new Map([["LUNCH", new Map([[G1, 99]])]]),
    }),
  );
  assert.equal(qty(breakfast, "shrimp"), 9.8);
  assert.equal(qty(breakfast, "pork"), 0.1);

  // Nấu chung: món thay thế chỉ có mẻ Đợt 2 (1 suất, 0,1 kg ≤ mẫu 0,15 kg) nên Đợt 2 đặt thêm phần mẫu;
  // món tôm đã có mẻ Đợt 1 thì không (specs/batch1-min-unit-allergy-plan FR-003).
  const dishSamples = new Map([
    ["thay", [{ ingredientEntryId: "pork", gross: 150, unit: "g" }]],
    ["tom", [{ ingredientEntryId: "shrimp", gross: 150, unit: "g" }]],
  ]);
  const combine = computeFreshDemand(
    input({
      batchNo: 2,
      savedBatch1: new Map([[G1, 50]]),
      actual: new Map([[G1, 99]]),
      dishSamples,
      batch2SampleExtras: true,
    }),
  );
  const pork = combine.items.find((i) => i.ingredientEntryId === "pork")!;
  assert.equal(pork.sampleExtraQuantity, 0.15);
  assert.equal(pork.orderQuantity, 0.25);
  const shrimp = combine.items.find((i) => i.ingredientEntryId === "shrimp")!;
  assert.equal(shrimp.sampleExtraQuantity, undefined);
  // Nấu riêng (không bật) thì không đặt thêm: NCC lấy thêm mẫu trên lô.
  const separate = computeFreshDemand(
    input({
      batchNo: 2,
      savedBatch1: new Map([[G1, 50]]),
      actual: new Map([[G1, 99]]),
      dishSamples,
    }),
  );
  assert.equal(qty(separate, "pork"), 0.1);
  assert.equal(
    separate.items.find((i) => i.ingredientEntryId === "pork")!.orderQuantity,
    0.1,
  );
});

// Nấu riêng theo lô: bữa giữa Đợt 1 và Đợt 2 lấy mẫu trên lô (TOP_UP), Đợt 1 không đặt thêm mẫu.
void test("Nấu riêng: Đợt 1 không đặt thêm mẫu cho bữa giữa Đợt 1 và Đợt 2, bữa khác vẫn đặt", () => {
  const dishSamples = new Map([
    ["ga", [{ ingredientEntryId: "chicken", gross: 250, unit: "g" }]],
    ["canh", [{ ingredientEntryId: "mushroom", gross: 50, unit: "g" }]],
  ]);
  const input = base({
    planned: new Map([
      [G1, 4],
      [G2, 2],
    ]),
    dishSamples,
  });
  // Bữa xế (canh) là bữa giữa Đợt 1 và Đợt 2 của trường nấu riêng: không đặt thêm mẫu.
  const r = computeFreshDemand({
    ...input,
    noSampleExtraMeals: new Set(["AFTERNOON"]),
  });
  const item = (id: string) => r.items.find((i) => i.ingredientEntryId === id)!;
  assert.equal(item("chicken").sampleExtraQuantity, 0.25);
  assert.equal(item("mushroom").sampleExtraQuantity, undefined);
});
