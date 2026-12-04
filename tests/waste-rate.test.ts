import assert from "node:assert/strict";
import test from "node:test";
import { grossFromNet, netFromGross } from "../src/utils/waste-rate";
import {
  computeFreshDemand,
  type CalcInput,
} from "../src/modules/supply-order/fresh-demand.service";
import { planCookingBatches } from "../src/modules/kitchen/kitchen.service";
import {
  ingredientWasteRateBodySchema,
  validateIngredientWasteRateBody,
} from "../src/modules/ingredient-entry/ingredient-entry.validation";
import { Prisma } from "../src/generated/prisma/client";
import { sampleLines } from "../src/modules/kitchen/sample-planner";
import { roundDishRecipeLines } from "../src/modules/supply-round/round-dish-planning";
import {
  buildStockAlertSource,
  computeStockAlerts,
} from "../src/modules/warehouse/warehouse.stock-alerts";

void test("TASK-09: quy đổi thành phẩm ↔ lượng sống theo tỷ lệ hao hụt", () => {
  assert.equal(grossFromNet("100", "0.2").toString(), "125");
  assert.equal(netFromGross("125", "0.2").toString(), "100");
  assert.equal(grossFromNet("12.5", 0).toString(), "12.5");
  assert.equal(netFromGross("12.5", null).toString(), "12.5");
  assert.throws(() => grossFromNet("1", "1"), RangeError);
  assert.throws(() => grossFromNet("1", "-0.1"), RangeError);
});

void test("TASK-09: validate tỷ lệ 0 <= r < 1, tối đa 2 chữ số thập phân theo %", () => {
  assert.equal(
    ingredientWasteRateBodySchema.parse({ wasteRate: 0.2 }).wasteRate,
    "0.2000",
  );
  assert.equal(
    ingredientWasteRateBodySchema.parse({ wasteRate: 0.1225 }).wasteRate,
    "0.1225",
  );
  for (const wasteRate of [1, -0.01, 0.12345, "0.2", Number.NaN])
    assert.equal(
      ingredientWasteRateBodySchema.safeParse({ wasteRate }).success,
      false,
      String(wasteRate),
    );
  assert.equal(
    ingredientWasteRateBodySchema.safeParse({ wasteRate: 0.2, extra: 1 })
      .success,
    false,
  );
});

const line = (
  id: string,
  qty: number,
  wasteRate?: number,
): CalcInput["recipes"] extends Map<string, (infer L)[]> ? L : never => ({
  ingredientEntryId: id,
  ingredientId: `ing-${id}`,
  name: id,
  handlingType: "DIRECT_USE",
  active: true,
  requiredQuantity: qty,
  wasteRate,
  unit: "g",
  orderUnit: "kg",
  supplierId: "s1",
  supplierName: "NCC",
});

function freshDemandCase(
  batchNo: 1 | 2,
  portions: number,
  orderUnit: string,
  wasteRate: number,
) {
  return computeFreshDemand({
    batchNo,
    grades: [{ id: "grade", name: "Grade" }],
    planned: new Map([["grade", 80]]),
    savedBatch1: new Map([["grade", batchNo === 1 ? portions : 40]]),
    actual: new Map([["grade", 40 + portions]]),
    menus: [
      {
        id: "menu",
        title: null,
        isSchoolWide: true,
        gradeIds: [],
        dishes: [{ dishId: "dish", dishName: "Chicken", mealType: "LUNCH" }],
      },
    ],
    recipes: new Map([
      ["dish:grade", [{ ...line("chicken", 100, wasteRate), orderUnit }]],
    ]),
  }).items[0];
}

for (const [id, orderUnit, wasteRate, perPortion, total] of [
  ["TCB-1", "g", 0.2, 125, 5000],
  ["TCB-2", "kg", 0.2, 0.125, 5],
  ["TCB-3", "g", 0, 100, 4000],
] as const) {
  void test(`${id}: fresh demand in ${orderUnit} at rate ${wasteRate}`, () => {
    for (const batchNo of [1, 2] as const) {
      assert.equal(
        freshDemandCase(batchNo, 1, orderUnit, wasteRate).quantity,
        perPortion,
      );
      const item = freshDemandCase(batchNo, 40, orderUnit, wasteRate);
      assert.equal(item.unit, orderUnit);
      assert.equal(item.quantity, total);
      assert.equal(item.orderQuantity, total);
    }
  });
}

void test("TCB-4: dry stock at 20% uses 10 g per portion for replenishment, cooking and sampling", () => {
  const date = "2026-11-29";
  const entry = {
    id: "rice",
    ingredientId: "rice",
    handlingType: "DRY_STOCK" as const,
    wasteRate: new Prisma.Decimal("0.2"),
    Ingredient: { name: "Rice", defaultUnit: "g" },
  };
  const quantityPerPortion = new Prisma.Decimal(10);
  const dishLine = {
    menuDayId: "menu",
    dishId: "dish",
    mealType: "LUNCH" as const,
    schoolMeal: { code: "LUNCH" },
    ingredientId: entry.ingredientId,
    quantityPerPortion,
    unit: "g",
  };
  const source = buildStockAlertSource(
    {
      entries: [entry],
      schoolMeals: [{ code: "LUNCH", sortOrder: 1 }],
      menuDays: [{ id: "menu", menuDate: new Date(date) }],
      dishLines: [dishLine],
      classes: [
        {
          menuDayId: "menu",
          rows: [{ registeredMealPortions: 40, dailyMealPortions: [] }],
        },
      ],
      seasonings: [],
      groups: [],
      batchLots: [],
      seasoningLots: [],
      lots: [],
      reservations: [],
      pendingItems: [],
    },
    date,
  );
  assert.equal(source.demand[0].quantityPerPortion, "10");
  assert.equal(computeStockAlerts(source, date).items[0].required, "400");
  const [recipe] = roundDishRecipeLines({
    ingredients: [
      {
        ...dishLine,
        schoolMealId: "school-lunch",
        ingredient: { name: entry.Ingredient.name, ingredientEntries: [entry] },
      },
    ],
  });
  assert.equal(recipe.quantityPerPortion.toString(), "10");
  const [sample] = sampleLines(
    [
      {
        ingredientEntryId: entry.id,
        ingredientRole: "MAIN",
        handlingType: entry.handlingType,
        requiredQuantity: quantityPerPortion,
        unit: "g",
        wasteRate: entry.wasteRate,
      },
    ],
    "1",
    "MASS",
  );
  assert.equal(sample.net.toString(), "10");
  assert.equal(sample.gross.toString(), "10");
});

void test("TCB-6: the request validator rejects rates at or above 100% and below 0%", () => {
  for (const wasteRate of [1, 1.01, -0.01])
    assert.throws(() => validateIngredientWasteRateBody({ wasteRate }), {
      statusCode: 400,
    });
});

void test("TASK-09: đặt hàng theo lượng sống, tỷ lệ 0 giữ nguyên kết quả cũ", () => {
  const input = (wasteRate?: number): CalcInput => ({
    batchNo: 2,
    grades: [{ id: "g1", name: "Khối 1" }],
    planned: new Map([["g1", 100]]),
    savedBatch1: new Map([["g1", 0]]),
    actual: new Map([["g1", 100]]),
    menus: [
      {
        id: "m",
        title: "Toàn trường",
        isSchoolWide: true,
        gradeIds: [],
        dishes: [{ dishId: "ga", dishName: "Gà", mealType: "LUNCH" }],
      },
    ],
    recipes: new Map([["ga:g1", [line("chicken", 100, wasteRate)]]]),
  });
  const raw = computeFreshDemand(input(0.2)).items[0];
  assert.equal(raw.quantity, 12.5);
  assert.equal(raw.orderQuantity, 12.5);
  // Chi tiết theo món vẫn giữ định lượng thành phẩm để dinh dưỡng đối chiếu.
  assert.equal(raw.details[0].quantityPerPortion, 100);
  assert.equal(computeFreshDemand(input()).items[0].quantity, 10);
  assert.equal(computeFreshDemand(input(0)).items[0].quantity, 10);
});

void test("TASK-09: bếp lấy lượng sống từ lô, làm tròn lên ở 3 chữ số", () => {
  const plans = planCookingBatches(
    100,
    "COMBINE_LOTS",
    [
      {
        ingredientEntryId: "chicken",
        quantityPerPortion: grossFromNet("100", "0.2").toString(),
        unit: "g",
      },
      {
        ingredientEntryId: "mushroom",
        quantityPerPortion: grossFromNet("30", "0.1").toString(),
        unit: "g",
      },
    ],
    [
      {
        id: "lot-chicken",
        ingredientEntryId: "chicken",
        availableQuantity: "20",
        reservedQuantity: "0",
        unit: "kg",
      },
      {
        id: "lot-mushroom",
        ingredientEntryId: "mushroom",
        availableQuantity: "5",
        reservedQuantity: "0",
        unit: "kg",
      },
    ],
  );
  assert.equal(plans.length, 1);
  const used = Object.fromEntries(
    plans[0].lots.map((lot) => [lot.ingredientLotId, lot.quantityUsed]),
  );
  assert.equal(used["lot-chicken"], "12.500");
  assert.equal(used["lot-mushroom"], "3.334");
  // 12,5 kg sống quy về đúng 10 kg thành phẩm cho phân bổ.
  assert.equal(netFromGross(used["lot-chicken"], "0.2").toString(), "10");
});

void test("TASK-09: lô vừa đủ lượng sống không bị báo thiếu do làm tròn", () => {
  const plans = planCookingBatches(
    100,
    "COMBINE_LOTS",
    [
      {
        ingredientEntryId: "mushroom",
        quantityPerPortion: grossFromNet("30", "0.1").toString(),
        unit: "g",
      },
    ],
    [
      {
        id: "lot-a",
        ingredientEntryId: "mushroom",
        availableQuantity: "3.334",
        reservedQuantity: "0",
        unit: "kg",
      },
    ],
  );
  assert.equal(plans[0].lots[0].quantityUsed, "3.334");
});
