import assert from "node:assert/strict";
import test from "node:test";
import {
  computeFreshDemand,
  type CalcInput,
} from "../src/modules/supply-order/fresh-demand.service";
import {
  midMealCodes,
  midMealPortionsFor,
} from "../src/modules/supply-order/mid-meal";
import { summarizeAttendance } from "../src/utils/meal-attendance-day";

// specs/batch1-mid-meal: bữa giữa Đợt 1 và Đợt 2 đặt đủ 100% ở Đợt 1, không có phần Đợt 2.

const G1 = "g1";
const G2 = "g2";
const time = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00.000Z`);
const line = (id: string, name: string, qty: number) => ({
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
});
const schoolMeals = [
  { code: "MEAL_1", name: "Xế sáng", sortOrder: 1 },
  { code: "LUNCH", name: "Bữa trưa", sortOrder: 2 },
  { code: "AFTERNOON", name: "Bữa xế", sortOrder: 3 },
];
const dishes = [
  { dishId: "chao", dishName: "Cháo gà", mealType: "MEAL_1" },
  { dishId: "ga", dishName: "Gà xào nấm", mealType: "LUNCH" },
  { dishId: "canh", dishName: "Canh nấm", mealType: "AFTERNOON" },
];
const recipes = (): CalcInput["recipes"] =>
  new Map([
    [`chao:${G1}`, [line("chicken", "Thịt gà", 40)]],
    [`chao:${G2}`, [line("chicken", "Thịt gà", 40)]],
    [`ga:${G1}`, [line("chicken", "Thịt gà", 50), line("mushroom", "Nấm", 20)]],
    [`ga:${G2}`, [line("chicken", "Thịt gà", 70), line("mushroom", "Nấm", 30)]],
    [`canh:${G1}`, [line("mushroom", "Nấm", 10)]],
    [`canh:${G2}`, [line("mushroom", "Nấm", 15)]],
  ]);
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
const meal = (
  code: string,
  servingStart: string | null,
  cookCutoff: string | null = null,
  extra: { isActive?: boolean; deletedAt?: Date | null } = {},
) => ({
  code,
  servingStart: servingStart ? time(servingStart) : null,
  cookCutoff: cookCutoff ? time(cookCutoff) : null,
  isActive: extra.isActive ?? true,
  deletedAt: extra.deletedAt ?? null,
});

void test("Bữa giữa: hạn nấu (thiếu thì giờ phát) sớm hơn mốc nhận Đợt 2", () => {
  const meals = [
    meal("MEAL_1", "08:30", "08:15"),
    meal("MEAL_2", "09:00"),
    meal("LUNCH", "10:45", "10:30"),
    meal("AFTERNOON", "14:30", "14:00"),
    meal("MEAL_3", "08:00", null, { isActive: false }),
    meal("MEAL_4", "08:00", null, { deletedAt: new Date() }),
    meal("MEAL_5", null),
  ];
  assert.deepEqual([...midMealCodes(meals, time("09:30"))].sort(), [
    "MEAL_1",
    "MEAL_2",
  ]);
  // Đúng bằng mốc nhận Đợt 2 thì không kịp: không phải bữa giữa theo nghĩa "sớm hơn".
  assert.deepEqual([...midMealCodes(meals, time("09:00"))], ["MEAL_1"]);
  // Chưa cấu hình mốc nhận Đợt 2: như cũ, không có bữa giữa.
  assert.equal(midMealCodes(meals, null).size, 0);
});

void test("Suất bữa giữa = 100% kế hoạch, chỉ khối có thực đơn ở bữa đó", () => {
  const result = midMealPortionsFor(
    new Set(["MEAL_1"]),
    new Map([
      [G1, 101],
      [G2, 81],
    ]),
    (gradeId) => new Set(gradeId === G1 ? ["MEAL_1", "LUNCH"] : ["LUNCH"]),
  );
  assert.deepEqual([...result], [["MEAL_1", new Map([[G1, 101]])]]);
});

void test("Đợt 1: bữa giữa đặt 100%, bữa thường vẫn floor 50%", () => {
  const r = computeFreshDemand(base({ midMealCodes: new Set(["MEAL_1"]) }));
  // Cháo 100%: (101 + 81) × 40 g = 7,28 kg; gà trưa 50%: 50 × 50 g + 40 × 70 g = 5,3 kg.
  assert.equal(qty(r, "chicken"), 12.58);
  // Nấm không có ở bữa giữa: trưa 50 × 20 + 40 × 30, xế 50 × 10 + 40 × 15.
  assert.equal(qty(r, "mushroom"), 3.3);
  assert.deepEqual(r.midMeals, [
    {
      mealType: "MEAL_1",
      mealName: "Xế sáng",
      grades: [
        { gradeId: G1, gradeName: "Khối 1", portions: 101 },
        { gradeId: G2, gradeName: "Khối 2", portions: 81 },
      ],
    },
  ]);
  assert.deepEqual(
    r.grades.map((g) => g.batch1Portions),
    [50, 40],
  );
});

void test("Trường không có bữa giữa: kết quả như trước", () => {
  const plain = computeFreshDemand(base());
  const none = computeFreshDemand(base({ midMealCodes: new Set() }));
  assert.deepEqual(none.items, plain.items);
  assert.deepEqual(none.midMeals, []);
  // Không có bữa giữa thì cháo cũng chỉ 50%: 90 × 40 g.
  assert.equal(qty(plain, "chicken"), 8.9);
});

void test("Đợt 1 đã có mốc: dùng đúng mốc bữa giữa đã chốt, không theo giờ hiện tại", () => {
  const r = computeFreshDemand(
    base({
      savedBatch1: new Map([
        [G1, 50],
        [G2, 40],
      ]),
      savedMidMeals: new Map(),
      midMealCodes: new Set(["MEAL_1"]),
    }),
  );
  assert.deepEqual(r.midMeals, []);
  assert.equal(qty(r, "chicken"), 8.9);
});

void test("Đợt 2 bỏ bữa giữa: không suất, không tính vào sĩ số lớn nhất của khối", () => {
  const r = computeFreshDemand(
    base({
      batchNo: 2,
      savedBatch1: new Map([
        [G1, 50],
        [G2, 40],
      ]),
      savedMidMeals: new Map([
        [
          "MEAL_1",
          new Map([
            [G1, 101],
            [G2, 81],
          ]),
        ],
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
            [G1, 55],
            [G2, 40],
          ]),
        ],
      ]),
    }),
  );
  const k1 = r.grades.find((g) => g.gradeId === G1)!;
  assert.deepEqual(
    k1.meals?.map((m) => m.mealType),
    ["LUNCH", "AFTERNOON"],
  );
  assert.equal(k1.actualPortions, 58);
  // Gà chỉ còn phần bữa trưa: 8 suất × 50 g.
  assert.equal(qty(r, "chicken"), 0.4);
});

void test("Điểm danh: lớp chưa chốt bữa giữa không chặn Đợt 2", () => {
  const menus = [
    {
      isSchoolWide: true,
      grades: [],
      menuDays: [
        {
          menuDayDishes: [
            { mealType: null, schoolMeal: { code: "MEAL_1" } },
            { mealType: "LUNCH", schoolMeal: { code: "LUNCH" } },
          ],
        },
      ],
    },
  ];
  const classes = [
    {
      name: "1A",
      gradeId: G1,
      dailyMealPortions: [
        {
          mealType: "LUNCH",
          schoolMeal: { code: "LUNCH" },
          totalPortions: 30,
        },
      ],
    },
  ];
  assert.deepEqual(summarizeAttendance(classes, menus, schoolMeals).pending, [
    "1A",
  ]);
  const skipped = summarizeAttendance(
    classes,
    menus,
    schoolMeals,
    new Set(["MEAL_1"]),
  );
  assert.deepEqual(skipped.pending, []);
  assert.deepEqual([...skipped.actualByMeal.keys()], ["LUNCH"]);
});
