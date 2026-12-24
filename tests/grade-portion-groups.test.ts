import assert from "node:assert/strict";
import { test } from "node:test";
import { keepGradePortionGroups } from "../src/modules/menu/grade-portion-groups";

const SHRIMP = "entry-shrimp";
const PEANUT = "entry-peanut";
const names = new Map([
  [SHRIMP, "Tôm sú tươi nguyên con"],
  [PEANUT, "Đậu phộng"],
]);
const day = () => ({
  date: "2026-12-21",
  meals: [
    {
      mealType: "LUNCH",
      dishes: [
        { dishId: "soup" },
        { dishId: "noodle" },
        { dishId: "pork" },
        { name: "Món mới" },
      ],
      portionGroups: [
        {
          name: "Suất thường",
          isDefault: true,
          dishIds: ["soup", "noodle"],
          avoidedIngredientEntryIds: [],
        },
        {
          name: "Dị ứng tôm",
          isDefault: false,
          dishIds: ["soup", "pork"],
          avoidedIngredientEntryIds: [SHRIMP],
        },
      ],
    },
    { mealType: "AFTERNOON", dishes: [{ dishId: "milk" }] },
  ],
});

void test("khối không có dị ứng khớp: bỏ nhóm suất riêng và món chỉ thuộc nhóm đó", () => {
  const [result] = keepGradePortionGroups([day()], [], names);
  const lunch = result.meals[0];
  assert.deepEqual(
    lunch.portionGroups?.map((group) => group.name),
    ["Suất thường"],
  );
  // Món thay (pork) bỏ; món cũng có ở suất thường (soup) và món mới theo tên giữ nguyên.
  assert.deepEqual(
    lunch.dishes.map((dish) => dish.dishId ?? dish.name),
    ["soup", "noodle", "Món mới"],
  );
  assert.deepEqual(result.meals[1], day().meals[1]);
});

void test("khối có dị ứng khớp theo mã hoặc theo tên: giữ nguyên nhóm suất riêng", () => {
  const byId = keepGradePortionGroups(
    [day()],
    [{ ingredientEntryId: SHRIMP, name: "Tôm sú tươi nguyên con" }],
    names,
  );
  assert.deepEqual(byId, [day()]);
  // Dị ứng khai "Tôm sú" (mã khác) vẫn khớp tên nguyên liệu cần tránh "Tôm sú tươi nguyên con".
  const byName = keepGradePortionGroups(
    [day()],
    [{ ingredientEntryId: "entry-other-shrimp", name: "Tôm sú" }],
    names,
  );
  assert.equal(byName[0].meals[0].portionGroups?.length, 2);
});

void test("dị ứng không liên quan (đậu phộng) không giữ nhóm tránh tôm", () => {
  const [result] = keepGradePortionGroups(
    [day()],
    [{ ingredientEntryId: PEANUT, name: "Đậu phộng" }],
    names,
  );
  assert.equal(result.meals[0].portionGroups?.length, 1);
  assert.ok(!result.meals[0].dishes.some((dish) => dish.dishId === "pork"));
});
