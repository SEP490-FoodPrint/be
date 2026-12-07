import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assembleTraceTree,
  traceImpactOf,
  traceRootLabel,
  type TraceRows,
} from "../src/modules/blockchain-proof/blockchain-proof.trace";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";
const D = "44444444-4444-4444-8444-444444444444";
const at = new Date("2026-11-15T01:02:03.000Z");
const dayOf = new Date("2026-11-15T00:00:00.000Z");

function rows(): TraceRows {
  return {
    deliveries: [
      {
        id: A,
        deliveryNo: "DL-2",
        status: "RECEIVED",
        receivedAt: at,
        supplierId: C,
        supplierName: "NCC A",
      },
      {
        id: B,
        deliveryNo: "DL-1",
        status: "RECEIVED",
        receivedAt: at,
        supplierId: C,
        supplierName: "NCC A",
      },
    ],
    lots: [
      { id: C, lotCode: "L1", ingredientName: "Thịt gà", deliveryId: A },
      { id: D, lotCode: "L2", ingredientName: "Rau cải", deliveryId: B },
    ],
    batchLinks: [
      { cookingBatchId: B, dishId: A, ingredientLotId: C },
      { cookingBatchId: B, dishId: A, ingredientLotId: D },
    ],
    batches: [
      {
        id: B,
        batchCode: "B-1",
        status: "COMPLETED",
        completedAt: at,
        serviceDate: dayOf,
        mealType: "LUNCH",
        mealName: "Bữa trưa",
        dishes: [
          { dishId: A, name: "Gà kho" },
          { dishId: D, name: "Canh cải" },
        ],
      },
    ],
    samples: [
      {
        id: C,
        cookingBatchId: B,
        dishId: A,
        dishName: "Gà kho",
        status: "STORED",
        sampledAt: at,
        disposedAt: null,
      },
    ],
    allocations: [
      {
        mealAllocationId: A,
        cookingBatchId: B,
        dishId: A,
        dishName: "Gà kho",
        allocatedPortions: 8,
        status: "DISTRIBUTED",
        distributedAt: at,
        classId: A,
        className: "3A",
        mealDate: dayOf,
        mealType: "LUNCH",
        mealName: "Bữa trưa",
        schoolId: C,
      },
      {
        mealAllocationId: B,
        cookingBatchId: B,
        dishId: D,
        dishName: "Canh cải",
        allocatedPortions: 30,
        status: "DISTRIBUTED",
        distributedAt: at,
        classId: B,
        className: "3B",
        mealDate: dayOf,
        mealType: "LUNCH",
        mealName: "Bữa trưa",
        schoolId: C,
      },
      {
        mealAllocationId: A,
        cookingBatchId: B,
        dishId: A,
        dishName: "Gà kho",
        allocatedPortions: 24,
        status: "DISTRIBUTED",
        distributedAt: at,
        classId: B,
        className: "3B",
        mealDate: dayOf,
        mealType: "LUNCH",
        mealName: "Bữa trưa",
        schoolId: C,
      },
    ],
    seasonings: [
      {
        ingredientLotId: D,
        date: dayOf,
        mealType: "LUNCH",
        mealName: "Bữa trưa",
        schoolId: C,
      },
      {
        ingredientLotId: D,
        date: dayOf,
        mealType: "LUNCH",
        mealName: "Bữa trưa",
        schoolId: C,
      },
    ],
    truncated: [],
  };
}

void test("the tree groups deliveries under suppliers and classes under batches", () => {
  const tree = assembleTraceTree(rows());
  assert.equal(tree.upstream.suppliers.length, 1);
  // Deliveries sort by slip number, lots stay under their own delivery.
  assert.deepEqual(
    tree.upstream.suppliers[0].deliveries.map((d) => d.deliveryNo),
    ["DL-1", "DL-2"],
  );
  assert.deepEqual(
    tree.upstream.suppliers[0].deliveries.map((d) =>
      d.lots.map((lot) => lot.lotCode),
    ),
    [["L2"], ["L1"]],
  );
  const batch = tree.downstream.batches[0];
  assert.deepEqual(batch.dishes, ["Gà kho", "Canh cải"]);
  assert.deepEqual(new Set(batch.lotIds), new Set([C, D]));
  assert.equal(batch.samples.length, 1);
  assert.deepEqual(
    batch.classes.map((c) => `${c.className}:${c.dishName}:${c.portions}`),
    ["3A:Gà kho:8", "3B:Canh cải:30", "3B:Gà kho:24"],
  );
  // The duplicated seasoning rows collapse to one (date, meal).
  assert.deepEqual(tree.downstream.seasoningMeals, [
    { date: "2026-11-15", mealType: "LUNCH", mealName: "Bữa trưa" },
  ]);
});

void test("the impact counts stay distinct and portions never sum across dishes", () => {
  const impact = traceImpactOf(rows());
  assert.equal(impact.suppliers, 1);
  assert.equal(impact.deliveries, 2);
  assert.equal(impact.lots, 2);
  assert.equal(impact.batches, 1);
  assert.equal(impact.dishes, 2);
  assert.equal(impact.samples, 1);
  // Lớp 3B nhận hai món nhưng chỉ đếm một lớp; hai dòng của cùng một lượt
  // phân bổ chỉ đếm một lượt.
  assert.equal(impact.classes, 2);
  assert.equal(impact.allocations, 2);
  // Suất hiện theo từng món, không cộng các món với nhau.
  assert.deepEqual(impact.portionsByDish, [
    { dish: "Canh cải", portions: 30 },
    { dish: "Gà kho", portions: 32 },
  ]);
  assert.deepEqual(impact.meals, [
    { date: "2026-11-15", mealType: "LUNCH", mealName: "Bữa trưa" },
  ]);
  assert.deepEqual(impact.seasoningMeals, [
    { date: "2026-11-15", mealType: "LUNCH", mealName: "Bữa trưa" },
  ]);
  assert.equal(impact.truncated, false);
  // Một tầng bị cắt là cả phạm vi phải nói rõ "chưa đầy đủ".
  const cut = { ...rows(), truncated: [{ layer: "lots", total: 900 }] };
  assert.equal(traceImpactOf(cut).truncated, true);
});

void test("root labels come from the loaded rows and never invent codes", () => {
  const data = rows();
  assert.equal(traceRootLabel("delivery", A, data), "Phiếu giao DL-2 · NCC A");
  assert.equal(traceRootLabel("lot", D, data), "Lô L2 · Rau cải");
  assert.equal(traceRootLabel("cooking-batch", B, data), "Mẻ nấu B-1");
  assert.equal(traceRootLabel("sample", C, data), "Mẫu lưu Gà kho · B-1");
  assert.equal(
    traceRootLabel("allocation", B, data),
    "Suất ăn 3B · 2026-11-15",
  );
  assert.equal(traceRootLabel("lot", A, data), "Lô nguyên liệu");
});
