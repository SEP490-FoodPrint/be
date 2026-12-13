import assert from "node:assert/strict";
import test from "node:test";
import { pairSubstituteDishes } from "../src/modules/menu-approval/menu-approval.service";

// specs/approval-substitute-dishes
const order = ["rice", "shrimpSoup", "pork"];

void test("nhóm riêng có món không thuộc bữa thì không ghép", () => {
  const { substitutesOf, nested } = pairSubstituteDishes(order, [
    { isDefault: true, dishIds: ["rice", "shrimpSoup", "pork"] },
    { isDefault: false, dishIds: ["rice", "pumpkinSoup", "pork"] },
  ]);
  // pumpkinSoup không nằm trong order của bữa nên chỉ ghép khi là món của bữa
  assert.equal(nested.size, 0);
  assert.equal(substitutesOf.size, 0);
});

void test("nhóm riêng thay món canh bằng món khác của cùng bữa", () => {
  const meal = ["rice", "shrimpSoup", "pumpkinSoup", "pork"];
  const { substitutesOf, nested } = pairSubstituteDishes(meal, [
    { isDefault: true, dishIds: ["rice", "shrimpSoup", "pork"] },
    { isDefault: false, dishIds: ["rice", "pumpkinSoup", "pork"] },
  ]);
  assert.deepEqual(substitutesOf.get("shrimpSoup"), ["pumpkinSoup"]);
  assert.deepEqual([...nested], ["pumpkinSoup"]);
});

void test("hai nhóm riêng dùng chung món thay thế: ghi một lần", () => {
  const meal = ["rice", "shrimpSoup", "pumpkinSoup"];
  const { substitutesOf } = pairSubstituteDishes(meal, [
    { isDefault: true, dishIds: ["rice", "shrimpSoup"] },
    { isDefault: false, dishIds: ["rice", "pumpkinSoup"] },
    { isDefault: false, dishIds: ["rice", "pumpkinSoup"] },
  ]);
  assert.deepEqual(substitutesOf.get("shrimpSoup"), ["pumpkinSoup"]);
});

void test("nhóm riêng chỉ thêm món (không bỏ món nào) thì không ghép", () => {
  const meal = ["rice", "shrimpSoup", "extra"];
  const { substitutesOf, nested } = pairSubstituteDishes(meal, [
    { isDefault: true, dishIds: ["rice", "shrimpSoup"] },
    { isDefault: false, dishIds: ["rice", "shrimpSoup", "extra"] },
  ]);
  assert.equal(substitutesOf.size, 0);
  assert.equal(nested.size, 0);
});

void test("nhiều món bị thay: ghép theo thứ tự, món thay thừa gắn vào món bị thay cuối", () => {
  const meal = ["a", "b", "x", "y", "z"];
  const { substitutesOf } = pairSubstituteDishes(meal, [
    { isDefault: true, dishIds: ["a", "b"] },
    { isDefault: false, dishIds: ["x", "y", "z"] },
  ]);
  assert.deepEqual(substitutesOf.get("a"), ["x"]);
  assert.deepEqual(substitutesOf.get("b"), ["y", "z"]);
});

void test("không có nhóm thường thì không ghép gì", () => {
  const { substitutesOf, nested } = pairSubstituteDishes(order, [
    { isDefault: false, dishIds: ["rice"] },
  ]);
  assert.equal(substitutesOf.size, 0);
  assert.equal(nested.size, 0);
});
