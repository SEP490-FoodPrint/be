import assert from "node:assert/strict";
import test from "node:test";
import { Prisma } from "../src/generated/prisma/client";
import {
  balanceHundredths,
  planMaterialAllocation,
  verifyStoredMaterialAllocations,
  type MaterialDemand,
} from "../src/modules/meal-allocation/material-allocation";
void test("hundredth balancing preserves totals and deterministic ties", () => {
  assert.deepEqual(
    balanceHundredths(["16.666666666667", "33.333333333333"], 50),
    ["16.67", "33.33"],
  );
  assert.deepEqual(
    balanceHundredths(
      ["16.666666666666", "16.666666666667", "16.666666666667"],
      50,
    ),
    ["16.66", "16.67", "16.67"],
  );
  assert.deepEqual(balanceHundredths(["16.665", "33.335"], 50), [
    "16.67",
    "33.33",
  ]);
  assert.throws(() => balanceHundredths(["16.66", "33.33"], 50));
});
function demand(
  id: string,
  quantity: string,
  batches: string[],
): MaterialDemand {
  return {
    id,
    className: id,
    gradeId: id,
    gradeName: id,
    dishId: "beef",
    mealType: "LUNCH",
    portions: 50,
    recipes: batches.map((batchId) => ({
      batchId,
      lines: [
        { ingredientId: "beef", quantityPerPortion: quantity, unit: "g" },
      ],
    })),
  };
}
void test("three batches cover two grades with different ingredient standards", () => {
  const plan = planMaterialAllocation(
    [
      demand("g1", "60", ["b1", "b2", "b3"]),
      demand("g2", "80", ["b1", "b2", "b3"]),
    ],
    [2000, 3000, 2000].map((quantity, i) => ({
      batchId: "b" + (i + 1),
      dishId: "beef",
      ingredientLotId: "l" + i,
      ingredientId: "beef",
      quantity: String(quantity),
      unit: "g",
    })),
  );
  for (const id of ["g1", "g2"])
    assert.equal(
      plan.entries
        .filter((e) => e.demandId === id)
        .reduce((s, e) => s + Math.round(Number(e.allocatedPortions) * 100), 0),
      5000,
    );
  assert.equal(
    plan.entries
      .flatMap((e) => e.materials)
      .reduce((s, m) => s + Number(m.quantity), 0),
    7000,
  );
  assert(plan.remaining.every((s) => Number(s.quantity) >= 0));
});
void test("mass cannot substitute for a missing ingredient", () => {
  const d = demand("g1", "60", ["b1"]);
  d.recipes[0].lines.push({
    ingredientId: "mushroom",
    quantityPerPortion: "20",
    unit: "g",
  });
  assert.throws(() =>
    planMaterialAllocation(
      [d],
      [
        {
          batchId: "b1",
          dishId: "beef",
          ingredientLotId: "l1",
          ingredientId: "beef",
          quantity: "10000",
          unit: "g",
        },
      ],
    ),
  );
});
void test("kilograms normalize and fractional contributions retain exact source quantities", () => {
  const plan = planMaterialAllocation(
    [demand("g1", "60", ["b1", "b2"])],
    [1, 2].map((quantity, i) => ({
      batchId: "b" + (i + 1),
      dishId: "beef",
      ingredientLotId: "l" + i,
      ingredientId: "beef",
      quantity: String(quantity),
      unit: "kg",
    })),
  );
  assert.deepEqual(
    plan.entries.map((e) => e.allocatedPortions),
    ["16.67", "33.33"],
  );
  assert.deepEqual(
    plan.entries.map((e) => e.materials[0].quantity),
    ["1000.000000000", "2000.000000000"],
  );
});

void test("zero rounded contribution retains positive source quantities", () => {
  assert.deepEqual(balanceHundredths(["0.004", "49.996"], 50), [
    "0.00",
    "50.00",
  ]);
});

void test("class priority selects earlier batches after link objectives are satisfied", () => {
  const first = demand("priority", "1", ["b1", "b2"]);
  first.portions = 10;
  const second = demand("later", "1", ["b1", "b2"]);
  second.portions = 10;
  const sources = ["b1", "b2"].map((batchId) => ({
    batchId,
    dishId: "beef",
    ingredientLotId: batchId,
    ingredientId: "beef",
    quantity: "10",
    unit: "g",
  }));
  const result = planMaterialAllocation([first, second], sources);
  assert.equal(
    result.entries.find((entry) => entry.demandId === "priority")?.batchId,
    "b1",
  );
  assert.equal(
    result.entries.find((entry) => entry.demandId === "later")?.batchId,
    "b2",
  );
});

function roundedDemand(
  id: string,
  portions: number,
  lines: MaterialDemand["recipes"][number]["lines"],
): MaterialDemand {
  return {
    id,
    className: id,
    gradeId: "grade",
    gradeName: "grade",
    dishId: "dish",
    mealType: "AFTERNOON",
    portions,
    recipes: [{ batchId: "b1", lines }],
  };
}
const lot = (ingredientId: string, quantity: string, unit: string, n = 1) => ({
  batchId: "b1",
  dishId: "dish",
  ingredientLotId: ingredientId + n,
  ingredientId,
  quantity,
  unit,
});

void test("TC8: milk boxes cover each class with fractional portions within each batch's stock", () => {
  const lines = [
    { ingredientId: "milk", quantityPerPortion: "1", unit: "hộp" },
  ];
  const demands = [
    roundedDemand("c1", 3, lines),
    roundedDemand("c2", 4, lines),
  ];
  for (const item of demands) item.recipes.push({ batchId: "b2", lines });
  const sources = [
    lot("milk", "2.5", "hộp"),
    { ...lot("milk", "4.5", "hộp", 2), batchId: "b2" },
  ];
  const plan = planMaterialAllocation(demands, sources);
  for (const item of demands) {
    const allocated = plan.entries
      .filter((entry) => entry.demandId === item.id)
      .reduce(
        (sum, entry) => sum.add(entry.allocatedPortions),
        new Prisma.Decimal(0),
      );
    assert.ok(allocated.eq(item.portions));
  }
  assert.ok(
    plan.entries.some(
      (entry) => !new Prisma.Decimal(entry.allocatedPortions).isInteger(),
    ),
  );
  for (const source of sources) {
    const supplied = plan.entries
      .filter((entry) => entry.batchId === source.batchId)
      .flatMap((entry) => entry.materials)
      .reduce((sum, material) => {
        assert.equal(material.ingredientLotId, source.ingredientLotId);
        assert.equal(material.unit, "hộp");
        return sum.add(material.quantity);
      }, new Prisma.Decimal(0));
    assert.ok(supplied.gt(0) && supplied.lte(source.quantity));
  }
});

void test("lot quantities rounded to the gram still allocate every class", () => {
  // 18/12 bữa xế: thịt lưu 4.798 kg nhưng định lượng 8,333 g × 398 suất cần 3.316,534 g.
  const lines = [
    { ingredientId: "meat", quantityPerPortion: "8.333", unit: "g" },
    { ingredientId: "bread", quantityPerPortion: "1", unit: "cái" },
  ];
  const plan = planMaterialAllocation(
    [roundedDemand("c1", 200, lines), roundedDemand("c2", 198, lines)],
    [
      lot("meat", "1.659", "kg", 1),
      lot("meat", "1.657456", "kg", 2),
      lot("bread", "398", "cái"),
    ],
  );
  for (const [id, portions] of [
    ["c1", 200],
    ["c2", 198],
  ] as const)
    assert.equal(
      plan.entries
        .filter((entry) => entry.demandId === id)
        .reduce((sum, entry) => sum + Number(entry.allocatedPortions), 0),
      portions,
    );
  const meat = plan.entries
    .flatMap((entry) => entry.materials)
    .filter((material) => material.ingredientId === "meat")
    .reduce((sum, material) => sum + Number(material.quantity), 0);
  assert.ok(meat <= 3316.456 + 1e-9);
  assert.ok(3316.534 - meat < 0.1);
  // Lượng cấp mỗi nguyên liệu khớp định lượng × suất lý thuyết (điều kiện kiểm tra khi lưu).
  for (const entry of plan.entries)
    for (const ingredientId of ["meat", "bread"]) {
      const rows = entry.materials.filter(
        (material) => material.ingredientId === ingredientId,
      );
      const total = rows.reduce((sum, row) => sum + Number(row.quantity), 0);
      assert.ok(
        Math.abs(
          total -
            Number(rows[0].quantityPerPortion) *
              Number(entry.theoreticalPortions),
        ) < 1e-6,
      );
    }
});

void test("a split share a billionth short does not fail the allocation", () => {
  const lines = [{ ingredientId: "egg", quantityPerPortion: "1", unit: "quả" }];
  const plan = planMaterialAllocation(
    [roundedDemand("c1", 202, lines), roundedDemand("c2", 196, lines)],
    [
      lot("egg", "202.049079754", "quả", 1),
      lot("egg", "195.950920245", "quả", 2),
    ],
  );
  assert.equal(
    plan.entries.reduce((sum, e) => sum + Number(e.allocatedPortions), 0),
    398,
  );
});

void test("a real shortage beyond lot rounding is still rejected", () => {
  const lines = [
    { ingredientId: "meat", quantityPerPortion: "8.333", unit: "g" },
  ];
  assert.throws(
    () =>
      planMaterialAllocation(
        [roundedDemand("c1", 398, lines)],
        [lot("meat", "3.3", "kg")],
      ),
    { statusCode: 409 },
  );
  assert.throws(
    () =>
      planMaterialAllocation(
        [
          roundedDemand("c1", 254, [
            { ingredientId: "bread", quantityPerPortion: "1", unit: "cái" },
          ]),
        ],
        [lot("bread", "253", "cái")],
      ),
    { statusCode: 409 },
  );
});

void test("batches of one dish with mismatched ingredients share them across batches", () => {
  // 18/12 bữa xế: mẻ Đợt 1 thiếu bánh mì, mẻ Đợt 2 thiếu thịt; tổng hai mẻ vừa đủ.
  const lines = [
    { ingredientId: "meat", quantityPerPortion: "10", unit: "g" },
    { ingredientId: "bread", quantityPerPortion: "1", unit: "cái" },
  ];
  const twoBatches = (id: string, portions: number): MaterialDemand => ({
    ...roundedDemand(id, portions, lines),
    recipes: [
      { batchId: "b1", lines },
      { batchId: "b2", lines },
    ],
  });
  const source = (
    batchId: string,
    ingredientId: string,
    quantity: string,
    unit: string,
  ) => ({
    batchId,
    dishId: "dish",
    ingredientLotId: batchId + ingredientId,
    ingredientId,
    quantity,
    unit,
  });
  const sources = [
    source("b1", "meat", "1000", "g"),
    source("b1", "bread", "95", "cái"),
    source("b2", "meat", "50", "g"),
    source("b2", "bread", "10", "cái"),
  ];
  const plan = planMaterialAllocation(
    [twoBatches("c1", 60), twoBatches("c2", 45)],
    sources,
  );
  for (const [id, portions] of [
    ["c1", 60],
    ["c2", 45],
  ] as const) {
    const rows = plan.entries.filter((entry) => entry.demandId === id);
    assert.equal(
      rows.reduce((sum, row) => sum + Number(row.allocatedPortions), 0),
      portions,
    );
    const theoretical = rows.reduce(
      (sum, row) => sum + Number(row.theoreticalPortions),
      0,
    );
    for (const [ingredientId, standard] of [
      ["meat", 10],
      ["bread", 1],
    ] as const) {
      const total = rows
        .flatMap((row) => row.materials)
        .filter((m) => m.ingredientId === ingredientId)
        .reduce((sum, m) => sum + Number(m.quantity), 0);
      assert.ok(Math.abs(total - standard * theoretical) < 1e-6);
    }
    // Mỗi dòng chỉ lấy lô của chính mẻ đó.
    for (const row of rows)
      for (const m of row.materials)
        assert.ok(m.ingredientLotId.startsWith(row.batchId));
  }
  for (const s of sources) {
    const used = plan.entries
      .flatMap((entry) => entry.materials)
      .filter((m) => m.ingredientLotId === s.ingredientLotId)
      .reduce((sum, m) => sum + Number(m.quantity), 0);
    assert.ok(used <= Number(s.quantity) + 1e-9);
  }
});

void test("sharing across batches still rejects a real shortage", () => {
  const lines = [
    { ingredientId: "meat", quantityPerPortion: "10", unit: "g" },
    { ingredientId: "bread", quantityPerPortion: "1", unit: "cái" },
  ];
  assert.throws(
    () =>
      planMaterialAllocation(
        [
          {
            ...roundedDemand("c1", 105, lines),
            recipes: [
              { batchId: "b1", lines },
              { batchId: "b2", lines },
            ],
          },
        ],
        [
          lot("meat", "1000", "g"),
          lot("bread", "95", "cái"),
          { ...lot("meat", "40", "g", 2), batchId: "b2" },
          { ...lot("bread", "10", "cái", 2), batchId: "b2" },
        ],
      ),
    { statusCode: 409 },
  );
});

void test("stored allocations are checked per class and dish, not per batch row", () => {
  const D = (value: string | number) => new Prisma.Decimal(value);
  const material = (
    lotId: string,
    ingredientId: string,
    quantity: string,
    standard: string,
    unit: string,
  ) => ({
    ingredientLotId: lotId,
    ingredientId,
    quantity: D(quantity),
    quantityPerPortion: D(standard),
    unit,
  });
  const lotRow = (lotId: string, quantity: number, unit: string) => ({
    dishId: "dish",
    ingredientLotId: lotId,
    quantityUsed: D(quantity),
    unit,
  });
  const day = (breadInB2: string) =>
    ({
      batches: [
        {
          id: "b1",
          cookingBatchLots: [lotRow("m1", 1000, "g"), lotRow("p1", 95, "cái")],
        },
        {
          id: "b2",
          cookingBatchLots: [lotRow("m2", 50, "g"), lotRow("p2", 10, "cái")],
        },
      ],
      demands: [
        {
          MealAllocation: {
            mealAllocationBatches: [
              {
                dishId: "dish",
                cookingBatchId: "b1",
                allocationVersion: 2,
                theoreticalPortions: D("97.5"),
                materials: [
                  material("m1", "meat", "1000", "10", "g"),
                  material("p1", "bread", "95", "1", "cái"),
                ],
              },
              {
                dishId: "dish",
                cookingBatchId: "b2",
                allocationVersion: 2,
                theoreticalPortions: D("7.5"),
                materials: [
                  material("m2", "meat", "50", "10", "g"),
                  material("p2", "bread", breadInB2, "1", "cái"),
                ],
              },
            ],
          },
        },
      ],
    }) as unknown as Parameters<typeof verifyStoredMaterialAllocations>[0];
  // Dòng mẻ 1: thịt 100 suất, bánh 95; dòng mẻ 2: thịt 5, bánh 10. Tổng lớp: 105 suất mỗi nguyên liệu.
  assert.equal(verifyStoredMaterialAllocations(day("10")), true);
  assert.equal(verifyStoredMaterialAllocations(day("9")), false);
});
