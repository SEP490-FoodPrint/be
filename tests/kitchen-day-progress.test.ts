import assert from "node:assert/strict";
import { test } from "node:test";
import { summarizeDayProgress } from "../src/modules/kitchen/kitchen.service";
import type { KitchenDayProgressRow } from "../src/modules/kitchen/kitchen.repository";

const schoolMeals = [
  { code: "LUNCH", sortOrder: 1 },
  { code: "AFTERNOON", sortOrder: 2 },
];

const batch = (status: string, sampled = false) => ({
  CookingBatch: { status },
  retainedFoodSamples: sampled ? [{ id: "s" }] : [],
});
const dish = (
  mealType: string,
  name: string,
  batches: ReturnType<typeof batch>[],
) => ({
  mealType,
  dishId: name,
  Dish: { name },
  schoolMeal: { code: mealType },
  cookingBatchMenuDishes: batches.map((CookingBatchDish) => ({
    CookingBatchDish,
  })),
});
const menu = (
  id: string,
  grades: { id: string; name: string }[],
  dishes: ReturnType<typeof dish>[],
) =>
  ({
    id: `day-${id}`,
    WeeklyMenu: {
      id,
      isSchoolWide: !grades.length,
      grades: grades.map((grade) => ({ grade })),
    },
    menuDayDishes: dishes,
  }) as unknown as KitchenDayProgressRow;

void test("tiến độ chế biến trong ngày gom theo khối và bữa", () => {
  const result = summarizeDayProgress(
    [
      menu(
        "m1",
        [{ id: "g1", name: "Khối 1–3" }],
        [
          dish("LUNCH", "Cơm", [batch("COMPLETED", true)]),
          dish("LUNCH", "Canh", [batch("COMPLETED", true), batch("COMPLETED")]),
          dish("AFTERNOON", "Sữa chua", [batch("COMPLETED", true)]),
        ],
      ),
      menu(
        "m2",
        [{ id: "g2", name: "Khối 4–5" }],
        [
          dish("LUNCH", "Cơm", []),
          dish("LUNCH", "Thịt kho", []),
          dish("AFTERNOON", "Cháo", [batch("CONFIRMED")]),
          dish("AFTERNOON", "Bánh", []),
        ],
      ),
    ],
    "2026-11-23",
    schoolMeals,
  );
  assert.equal(result.date, "2026-11-23");
  const [first, second] = result.menus;
  assert.deepEqual(first.grades, [{ id: "g1", name: "Khối 1–3" }]);
  // Một lô của "Canh" chưa lưu mẫu: bữa trưa nấu xong nhưng chưa lưu đủ mẫu
  assert.deepEqual(
    first.meals.map((meal) => [meal.mealType, meal.status, meal.pendingDishes]),
    [
      [
        "LUNCH",
        "COOKED_NO_SAMPLE",
        [{ name: "Canh", status: "COOKED_NO_SAMPLE" }],
      ],
      ["AFTERNOON", "DONE", []],
    ],
  );
  assert.deepEqual(
    second.meals.map((meal) => [
      meal.mealType,
      meal.status,
      meal.notStarted,
      meal.cooking,
    ]),
    [
      ["LUNCH", "NOT_STARTED", 2, 0],
      ["AFTERNOON", "IN_PROGRESS", 1, 1],
    ],
  );
});

void test("bữa không có món thì không trả về; thực đơn toàn trường không có khối", () => {
  const result = summarizeDayProgress(
    [menu("m", [], [dish("LUNCH", "Cơm", [batch("UNCONFIRMED")])])],
    "2026-11-23",
    schoolMeals,
  );
  assert.equal(result.menus[0].isSchoolWide, true);
  assert.deepEqual(
    result.menus[0].meals.map((meal) => [meal.mealType, meal.status]),
    [["LUNCH", "IN_PROGRESS"]],
  );
});

void test("TC19-21 | tiến độ bếp xếp theo cấu hình, kể cả bữa xóa mềm", () => {
  const extra = {
    ...dish("LUNCH", "Bánh", []),
    schoolMeal: { code: "MEAL_3" },
  };
  const rows = [
    menu(
      "m",
      [],
      [extra, dish("AFTERNOON", "Sữa", []), dish("LUNCH", "Cơm", [])],
    ),
  ];
  for (const [sortOrder, expected] of [
    [3, ["LUNCH", "AFTERNOON", "MEAL_3"]],
    [0, ["MEAL_3", "LUNCH", "AFTERNOON"]],
  ] as const) {
    const deletedMeal = { code: "MEAL_3", sortOrder, deletedAt: new Date() };
    const result = summarizeDayProgress(rows, "2026-11-23", [
      ...schoolMeals,
      deletedMeal,
    ]);
    assert.deepEqual(
      result.menus[0].meals.map(({ mealType }) => mealType),
      expected,
    );
  }
  // Mã thiếu cấu hình đứng sau các mã có thứ tự.
  const result = summarizeDayProgress(rows, "2026-11-23", schoolMeals);
  assert.deepEqual(
    result.menus[0].meals.map(({ mealType }) => mealType),
    ["LUNCH", "AFTERNOON", "MEAL_3"],
  );
});

void test("T21-5: tiến độ bếp chỉ có việc ở các bữa thực đơn đã chọn", () => {
  const grades = [
    { id: "g1", name: "Khối 1" },
    { id: "g2", name: "Khối 2" },
  ];
  const a = "LUNCH",
    b = "AFTERNOON",
    c = "MEAL_3",
    d = "MEAL_4";
  const catalog = [
    ...schoolMeals,
    { code: c, sortOrder: 3 },
    { code: d, sortOrder: 4 },
  ];
  const dishes = (extra: string) =>
    [a, b, extra].map((code) => dish(code, code, []));
  const project = (rows: KitchenDayProgressRow[]) =>
    summarizeDayProgress(rows, "2026-11-23", catalog).menus;
  const split = project([
    menu("m1", [grades[0]], dishes(c)),
    menu("m2", [grades[1]], dishes(d)),
  ]);
  assert.deepEqual(
    split.map((row) => row.meals.map((meal) => meal.mealType)),
    [
      [a, b, c],
      [a, b, d],
    ],
  );
  assert.ok(
    split.every((row) => row.meals.every((meal) => meal.notStarted === 1)),
  );
  const [wholeSchool] = project([menu("m", [], dishes(c))]);
  assert.equal(wholeSchool.isSchoolWide, true);
  assert.deepEqual(
    wholeSchool.meals.map((meal) => meal.mealType),
    [a, b, c],
  );
});

void test("món chỉ của suất riêng mà khối chốt 0 suất, không có lô: không tính tiến độ khối đó", () => {
  const special = (
    counts: number[],
    batches: ReturnType<typeof batch>[] = [],
  ) => ({
    ...dish("LUNCH", "Thịt kho tàu", batches),
    portionGroups: [
      {
        portionGroup: {
          isDefault: false,
          dailyPortions: counts.map((portionCount) => ({ portionCount })),
        },
      },
    ],
  });
  const normal = (name: string) => ({
    ...dish("LUNCH", name, [batch("COMPLETED", true)]),
    portionGroups: [
      {
        portionGroup: {
          isDefault: true,
          dailyPortions: [{ portionCount: 30 }],
        },
      },
    ],
  });
  const result = summarizeDayProgress(
    [
      menu("m1", [{ id: "g1", name: "Khối 4–5" }], [
        normal("Nui"),
        special([0, 0, 0]),
      ] as never),
      menu("m2", [{ id: "g2", name: "Khối 1–3" }], [
        normal("Nui"),
        special([1, 0]),
      ] as never),
      menu("m3", [{ id: "g3", name: "Khối 6" }], [
        normal("Nui"),
        special([]),
      ] as never),
    ],
    "2026-12-21",
    schoolMeals,
  );
  const [noAllergy, withAllergy, notYet] = result.menus.map(
    (menu) => menu.meals[0],
  );
  // Khối không có em dị ứng: món riêng không tính, bữa đã xong.
  assert.equal(noAllergy.dishCount, 1);
  assert.equal(noAllergy.status, "DONE");
  assert.deepEqual(noAllergy.pendingDishes, []);
  // Khối có em dị ứng: món riêng chưa có lô Đợt 2 vẫn là chưa nấu.
  assert.equal(withAllergy.dishCount, 2);
  assert.deepEqual(withAllergy.pendingDishes, [
    { name: "Thịt kho tàu", status: "NOT_STARTED" },
  ]);
  // Chưa điểm danh: vẫn tính như cũ.
  assert.equal(notYet.dishCount, 2);
});
