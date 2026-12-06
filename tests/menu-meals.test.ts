import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applicableMeals,
  assertNoUnselectedMealDishes,
  type MenuSchoolMeal,
} from "../src/utils/menu-meals";
import { assertCompleteMenuWeek } from "../src/utils/menu-week";

const meal = (
  code: string,
  isRequired: boolean,
  sortOrder: number,
): MenuSchoolMeal => ({
  id: code.toLowerCase(),
  code,
  name: code,
  sortOrder,
  isRequired,
  isActive: true,
  deletedAt: null,
});
const a = meal("A", true, 1);
const b = meal("B", true, 2);
const c = meal("C", false, 2);
const d = meal("D", false, 0);
const schoolMeals = [c, b, d, a];
const weekStartDate = new Date("2026-11-09");
const week = (codes: string[]) => ({
  weekStartDate,
  menuDays: Array.from({ length: 5 }, (_, index) => ({
    menuDate: new Date(Date.UTC(2026, 10, 9 + index)),
    menuDayDishes: codes.map((mealType) => ({ mealType })),
  })),
});

void test("applicableMeals sorts by order and code and excludes unselected, hidden and deleted meals", () => {
  const configured = [
    ...schoolMeals,
    { ...meal("HIDDEN", true, 0), isActive: false },
    { ...meal("DELETED", false, 0), deletedAt: weekStartDate },
  ];
  assert.deepEqual(
    applicableMeals(configured, [c.id, "deleted"]).map(({ id }) => id),
    [a.id, b.id, c.id],
  );
  assert.deepEqual(
    applicableMeals(configured, [d.id]).map(({ id }) => id),
    [d.id, a.id, b.id],
  );
});

void test("completeness requires the selected optional meal, skipping holidays", () => {
  const menu = week([a.code, b.code, c.code]);
  assert.doesNotThrow(() =>
    assertCompleteMenuWeek(menu, [], schoolMeals, [c.id]),
  );
  assert.doesNotThrow(() =>
    assertCompleteMenuWeek(week([a.code, b.code, d.code]), [], schoolMeals, [
      d.id,
    ]),
  );
  menu.menuDays[0].menuDayDishes.pop();
  assert.throws(() => assertCompleteMenuWeek(menu, [], schoolMeals, [c.id]), {
    statusCode: 422,
    message: /Thực đơn còn 1 ngày thiếu bữa: .*C/,
  });
  assert.doesNotThrow(() =>
    assertCompleteMenuWeek(
      menu,
      [
        {
          startDate: weekStartDate,
          endDate: new Date("2026-11-13"),
          holidays: [{ date: "2026-11-09" }],
        },
      ],
      schoolMeals,
      [c.id],
    ),
  );
});

void test("unselected optional meals may have neither dishes nor seasonings", () => {
  for (const row of [
    { dishes: [{}], seasonings: [] },
    { dishes: [], seasonings: [{}] },
  ]) {
    const days = [{ meals: [{ ...row, mealType: c.code }] }];
    assert.throws(
      () => assertNoUnselectedMealDishes(days, schoolMeals, [d.id]),
      {
        statusCode: 422,
        message: "Bữa C chưa được chọn cho thực đơn này.",
      },
    );
    assert.doesNotThrow(() =>
      assertNoUnselectedMealDishes(days, schoolMeals, [c.id]),
    );
  }
});
