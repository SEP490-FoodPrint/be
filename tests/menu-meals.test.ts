import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applicableMeals,
  assertNoUnselectedMealDishes,
  type MenuSchoolMeal,
} from "../src/utils/menu-meals";
import { assertCompleteMenuWeek } from "../src/utils/menu-week";

const meal = (code: string, sortOrder: number): MenuSchoolMeal => ({
  id: code.toLowerCase(),
  code,
  name: code,
  sortOrder,
  isActive: true,
  deletedAt: null,
});
const a = meal("A", 1);
const b = meal("B", 2);
const c = meal("C", 2);
const d = meal("D", 0);
const schoolMeals = [c, b, d, a];
const weekStartDate = new Date("2026-11-09");
const week = (codes: string[]) => ({
  weekStartDate,
  menuDays: Array.from({ length: 5 }, (_, index) => ({
    menuDate: new Date(Date.UTC(2026, 10, 9 + index)),
    menuDayDishes: codes.map((mealType) => ({ mealType })),
  })),
});

void test("applicableMeals sorts selected active meals by order and code and excludes unselected, hidden, deleted, or empty", () => {
  const configured = [
    ...schoolMeals,
    { ...meal("HIDDEN", 0), isActive: false },
    { ...meal("DELETED", 0), deletedAt: weekStartDate },
  ];
  assert.deepEqual(
    applicableMeals(configured, [c.id, a.id, b.id, "hidden", "deleted"]).map(
      ({ id }) => id,
    ),
    [a.id, b.id, c.id],
  );
  assert.deepEqual(
    applicableMeals(configured, [a.id, d.id]).map(({ id }) => id),
    [d.id, a.id],
  );
  assert.deepEqual(applicableMeals(configured, []), []);
});

void test("completeness requires selected meals per grade, rejects empty selection, and skips holidays", () => {
  const grade1Selected = [a.id, b.id, c.id];
  const grade2Selected = [a.id, d.id];
  const grade1Menu = week([a.code, b.code, c.code]);
  assert.doesNotThrow(() =>
    assertCompleteMenuWeek(grade1Menu, [], schoolMeals, grade1Selected),
  );
  assert.doesNotThrow(() =>
    assertCompleteMenuWeek(
      week([a.code, d.code]),
      [],
      schoolMeals,
      grade2Selected,
    ),
  );
  grade1Menu.menuDays[0].menuDayDishes.pop();
  assert.throws(
    () => assertCompleteMenuWeek(grade1Menu, [], schoolMeals, grade1Selected),
    {
      statusCode: 422,
      message: /Thực đơn còn 1 ngày thiếu bữa: .*C/,
    },
  );
  assert.throws(() => assertCompleteMenuWeek(grade1Menu, [], schoolMeals, []), {
    statusCode: 422,
    message: "Thực đơn cần chọn ít nhất một bữa.",
  });
  assert.doesNotThrow(() =>
    assertCompleteMenuWeek(
      grade1Menu,
      [
        {
          startDate: weekStartDate,
          endDate: new Date("2026-11-13"),
          holidays: [{ date: "2026-11-09" }],
        },
      ],
      schoolMeals,
      grade1Selected,
    ),
  );
});

void test("unselected meals may have neither dishes nor seasonings regardless of meal", () => {
  const grade2Selected = [a.id, d.id];
  for (const row of [
    { dishes: [{}], seasonings: [] },
    { dishes: [], seasonings: [{}] },
  ]) {
    const days = [{ meals: [{ ...row, mealType: b.code }] }];
    assert.throws(
      () => assertNoUnselectedMealDishes(days, schoolMeals, grade2Selected),
      {
        statusCode: 422,
        message: "Bữa B chưa được chọn cho thực đơn này.",
      },
    );
    assert.doesNotThrow(() =>
      assertNoUnselectedMealDishes(days, schoolMeals, [a.id, b.id, c.id]),
    );
  }
});
