import assert from "node:assert/strict";
import { test } from "node:test";
import {
  dishPortionsOf,
  type MealGroupSplit,
} from "../src/modules/kitchen/dish-portion-split";

// Bữa trưa: nhóm thường có Cơm, Đậu phộng; nhóm riêng (dị ứng đậu phộng) có Cơm, Thịt kho tàu.
const split: MealGroupSplit = {
  defaultDishIds: new Set(["com", "dau-phong"]),
  special: [{ id: "g-peanut", dishIds: new Set(["com", "thit-kho-tau"]) }],
  planned: new Map([["g-peanut", 2]]),
  actual: new Map([["g-peanut", 3]]),
};

void test("món chung của hai nhóm tính đủ suất bữa", () => {
  assert.equal(dishPortionsOf(split, "com", 326, split.planned), 326);
});

void test("món của nhóm thường bỏ phần suất riêng không ăn món đó", () => {
  assert.equal(dishPortionsOf(split, "dau-phong", 326, split.planned), 324);
  assert.equal(dishPortionsOf(split, "dau-phong", 326, split.actual), 323);
});

void test("món riêng dị ứng chỉ tính suất nhóm riêng, không nhân cả khối", () => {
  assert.equal(dishPortionsOf(split, "thit-kho-tau", 199, split.planned), 2);
  assert.equal(dishPortionsOf(split, "thit-kho-tau", 1, split.planned), 1);
});

void test("Đợt 2 = suất món theo số chốt − suất món Đợt 1", () => {
  const round2 = (dishId: string) =>
    Math.max(
      0,
      dishPortionsOf(split, dishId, 324, split.actual) -
        dishPortionsOf(split, dishId, 163, split.planned),
    );
  assert.equal(round2("thit-kho-tau"), 1);
  assert.equal(round2("dau-phong"), 160);
});

void test("bữa không có nhóm riêng hoặc món không gắn nhóm giữ nguyên suất", () => {
  assert.equal(dishPortionsOf(null, "com", 50, null), 50);
  assert.equal(dishPortionsOf(split, "mon-cu", 50, split.planned), 50);
  assert.equal(dishPortionsOf(split, "dau-phong", 0, split.planned), 0);
});
