import assert from "node:assert/strict";
import { test } from "node:test";
import { mealWindowError } from "../src/modules/kitchen/meal-window";
import { compareMealServingOrder } from "../src/utils/meal-timeline";
import { parseMealTime } from "../src/utils/school-meal-code";

const date = new Date("2032-01-05");
const vn = (clock: string) => new Date(`2032-01-05T${clock}+07:00`);

const lunch = {
  code: "LUNCH",
  name: "Bữa A",
  sortOrder: 1,
  servingStart: parseMealTime("11:00"),
  servingEnd: parseMealTime("11:30"),
  hasMenuDishes: true,
  distributed: false,
};
const afternoon = {
  ...lunch,
  code: "AFTERNOON",
  name: "Bữa B",
  sortOrder: 2,
  servingStart: parseMealTime("14:00"),
  servingEnd: parseMealTime("14:30"),
};
const extra = {
  ...afternoon,
  code: "MEAL_3",
  name: "Bữa C",
  sortOrder: 3,
  servingStart: parseMealTime("16:00"),
  servingEnd: parseMealTime("16:30"),
};
const servedLunch = { ...lunch, distributed: true };

void test("D9: sau khi đánh lại thứ tự, bữa liền trước là bữa phát sớm hơn gần nhất", () => {
  const meals = [
    { ...extra, sortOrder: 1 },
    { ...afternoon, sortOrder: 3 },
    { ...servedLunch, sortOrder: 2 },
  ]
    .sort(compareMealServingOrder)
    .map((meal, index) => ({ ...meal, sortOrder: index + 1 }));
  assert.deepEqual(
    meals.map(({ code }) => code),
    [lunch.code, afternoon.code, extra.code],
  );
  assert.equal(
    mealWindowError(meals, extra.code, date, vn("15:00:00")),
    "Cần xác nhận giao Bữa B trước",
  );
});

void test("TC3/TC8: bữa trưa mở đến hết mốc kết thúc, bữa xế chờ xác nhận giao và qua mốc", () => {
  const meals = [lunch, afternoon, extra];
  for (const clock of ["06:00:00", "11:29:00", "11:30:00"]) {
    assert.equal(mealWindowError(meals, lunch.code, date, vn(clock)), null);
  }
  assert.equal(
    mealWindowError(meals, afternoon.code, date, vn("12:00:00")),
    "Cần xác nhận giao Bữa A trước",
  );
  const servedMeals = [servedLunch, afternoon, extra];
  assert.equal(
    mealWindowError(servedMeals, afternoon.code, date, vn("11:30:00")),
    "Bữa B mở sau 11:30 (giờ hoàn thành phân bổ Bữa A)",
  );
  assert.equal(
    mealWindowError(servedMeals, afternoon.code, date, vn("11:30:01")),
    null,
  );
});

void test("TC3: bữa C chờ bữa B, bỏ qua bữa không có món", () => {
  assert.equal(
    mealWindowError(
      [extra, lunch, afternoon],
      extra.code,
      date,
      vn("15:00:00"),
    ),
    "Cần xác nhận giao Bữa B trước",
  );
  assert.equal(
    mealWindowError(
      [lunch, { ...afternoon, distributed: true }, extra],
      extra.code,
      date,
      vn("15:00:00"),
    ),
    null,
  );
  assert.equal(
    mealWindowError(
      [lunch, { ...afternoon, hasMenuDishes: false }, extra],
      extra.code,
      date,
      vn("15:00:00"),
    ),
    "Cần xác nhận giao Bữa A trước",
  );
  assert.equal(
    mealWindowError(
      [servedLunch, { ...afternoon, hasMenuDishes: false }, extra],
      extra.code,
      date,
      vn("15:00:00"),
    ),
    null,
  );
});

void test("TC4: mỗi bữa chặn tạo mẻ sau serving_end của chính bữa đó", () => {
  const meals = [lunch, afternoon, extra];
  assert.equal(
    mealWindowError(meals, lunch.code, date, vn("11:30:01")),
    "Đã qua giờ hoàn thành phân bổ Bữa A (11:30). Không tạo/bắt đầu mẻ mới",
  );
  assert.equal(
    mealWindowError(meals, afternoon.code, date, vn("14:31:00")),
    "Đã qua giờ hoàn thành phân bổ Bữa B (14:30). Không tạo/bắt đầu mẻ mới",
  );
  assert.equal(
    mealWindowError(meals, extra.code, date, vn("16:31:00")),
    "Đã qua giờ hoàn thành phân bổ Bữa C (16:30). Không tạo/bắt đầu mẻ mới",
  );
});

void test("TC5: bữa thiếu một trong hai giờ cần BGH cấu hình; không giả định giờ kết thúc bữa trước", () => {
  for (const meal of [
    { ...extra, servingStart: null },
    { ...extra, servingEnd: null },
  ]) {
    assert.equal(
      mealWindowError(
        [lunch, afternoon, meal],
        meal.code,
        date,
        vn("23:59:00"),
      ),
      "BGH cần cấu hình giờ bắt đầu chế biến và giờ hoàn thành phân bổ của Bữa C trước",
    );
  }
  assert.equal(
    mealWindowError(
      [{ ...servedLunch, servingEnd: null }, afternoon],
      afternoon.code,
      date,
      vn("12:00:00"),
    ),
    "BGH cần cấu hình giờ bắt đầu chế biến và giờ hoàn thành phân bổ của Bữa A trước",
  );
});
