import assert from "node:assert/strict";
import { test } from "node:test";
import { allergyDishDemand } from "../src/modules/meal-allocation/allergy-dish-demand";

type Args = Parameters<typeof allergyDishDemand>;

const SOUP = "dish-soup";
const fish = { ingredientId: "fish", ingredient: { name: "Cá" } };
const shrimp = { id: "shrimp", name: "Tôm" };

// Mẻ Canh chua dùng chung, gắn thực đơn khối 1–3 (thực đơn đại diện); một lô có tôm.
function sharedBatch(mealType: "LUNCH" | "AFTERNOON" = "LUNCH") {
  return {
    menuDayId: "menu-grade-1-3",
    mealType,
    schoolMeal: { code: mealType },
    dishes: [{ dishId: SOUP }],
    cookingBatchLots: [
      {
        dishId: SOUP,
        IngredientLot: {
          DeliveryItem: {
            ingredientId: shrimp.id,
            Ingredient: { name: shrimp.name },
          },
        },
      },
    ],
  };
}

// Thực đơn khối 4–5: công thức Canh chua chỉ ghi cá.
const menuGrade45 = {
  id: "menu-grade-4-5",
  mealSeasonings: [],
  menuDayDishes: [
    {
      dishId: SOUP,
      mealType: "LUNCH",
      schoolMeal: { code: "LUNCH" },
      ingredients: [fish],
      Dish: { name: "Canh chua" },
    },
  ],
};

// Lớp 4B: 30 suất, 2 em dị ứng tôm.
const class4B = {
  mealType: "LUNCH",
  schoolMeal: { code: "LUNCH" },
  totalPortions: 30,
  Class: { name: "4B" },
  dailyAllergyPortions: [
    {
      portionCount: 2,
      groupNo: 1,
      IngredientEntry: {
        ingredientId: shrimp.id,
        Ingredient: { name: shrimp.name },
      },
    },
  ],
};

const run = (batches: unknown[]) =>
  allergyDishDemand(
    { batches } as unknown as Args[0],
    menuGrade45 as unknown as Args[1],
    class4B as unknown as Args[2],
    SOUP,
  );

void test("a class of another grade checks allergens against the lots of a shared batch", () => {
  assert.deepEqual(run([sharedBatch()]), {
    required: 28,
    allergens: ["Tôm"],
  });
});

void test("a shared batch of another meal is not used for the allergy check", () => {
  assert.deepEqual(run([sharedBatch("AFTERNOON")]), {
    required: 30,
    allergens: [],
  });
});
