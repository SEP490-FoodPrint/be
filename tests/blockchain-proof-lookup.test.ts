import assert from "node:assert/strict";
import { test } from "node:test";
import type { Prisma } from "../src/generated/prisma/client";
import {
  collectNameIds,
  emptyNames,
  lotIdsOf,
  mealNameKey,
  relatedRefs,
  relatedTitle,
  summarize,
  verdictOf,
  type Names,
} from "../src/modules/blockchain-proof/blockchain-proof.lookup";
import { createBlockchainProofRepository } from "../src/modules/blockchain-proof/blockchain-proof.repository";

const named = (entries: Partial<Record<keyof Names, [string, string][]>>) => {
  const names = emptyNames();
  for (const [key, rows] of Object.entries(entries))
    for (const [id, name] of rows) names[key as keyof Names].set(id, name);
  return names;
};

const delivery = {
  type: "DELIVERY_INSPECTED",
  deliveryId: "d1",
  deliveryNo: "DL-7",
  supplierId: "s1",
  schoolId: "sc1",
  outcome: "RECEIVED",
  vehiclePlate: "51A-123.45",
  arrivedAt: "2026-12-01T01:00:00.000Z",
  receivedAt: "2026-12-01T01:20:00.000Z",
  receivedByUserId: "u1",
  declarationHash: "0xAAA",
  approvals: [
    {
      roleCode: "SCHOOL_KITCHEN_STAFF",
      userId: "u1",
      decision: "APPROVE",
      reason: null,
    },
    {
      roleCode: "SCHOOL_NUTRITION_OFFICER",
      userId: "u2",
      decision: "REJECT",
      reason: "Rau dập",
    },
  ],
  items: [
    {
      ingredientId: "i1",
      actualQuantity: "12.500",
      unit: "kg",
      lots: [
        {
          lotCode: "L-01",
          receivedQuantity: "12.500",
          unit: "kg",
          expiryDate: "2026-12-05",
        },
      ],
    },
  ],
};

void test("collectNameIds gathers every id a snapshot needs, by table", () => {
  const ids = collectNameIds({
    ...delivery,
    lots: [{ ingredientLotId: "lot1", dishId: "dish1" }],
    batches: [{ cookingBatchId: "b1", dishId: "dish2" }],
    allocations: [{ classId: "c1" }],
  });
  assert.deepEqual([...ids.suppliers], ["s1"]);
  assert.deepEqual([...ids.schools], ["sc1"]);
  assert.deepEqual([...ids.ingredients], ["i1"]);
  assert.deepEqual([...ids.users].sort(), ["u1", "u2"]);
  assert.deepEqual([...ids.lots], ["lot1"]);
  assert.deepEqual([...ids.dishes].sort(), ["dish1", "dish2"]);
  assert.deepEqual([...ids.batches], ["b1"]);
  assert.deepEqual([...ids.classes], ["c1"]);
});

void test("an inspection summary shows names, outcome, lots and every approval", () => {
  const summary = summarize(
    delivery,
    named({
      suppliers: [["s1", "Công ty Rau Sạch"]],
      schools: [["sc1", "Trường Tiểu học A"]],
      ingredients: [["i1", "Rau muống"]],
      users: [
        ["u1", "Nguyễn Văn A"],
        ["u2", "Trần Thị B"],
      ],
    }),
  );
  assert.equal(summary.title, "Kiểm nhận đơn giao hàng DL-7");
  assert.equal(summary.subtitle, "Công ty Rau Sạch → Trường Tiểu học A");
  const facts = Object.fromEntries(summary.facts.map((f) => [f.label, f]));
  assert.equal(facts["Kết quả"].value, "Đã nhận hàng");
  assert.equal(facts["Người nhận"].value, "Nguyễn Văn A");
  assert.equal(facts["Nhận lúc"].format, "datetime");
  const [items, approvals] = summary.sections;
  assert.equal(items.rows[0].primary, "Rau muống");
  assert.equal(items.rows[0].secondary, "12.5 kg");
  assert.deepEqual(items.rows[0].children, [
    { primary: "Lô L-01", secondary: "12.5 kg · HSD 05/12/2026" },
  ]);
  assert.deepEqual(
    approvals.rows.map((r) => r.primary.split(":")[1].trim()),
    ["Đồng ý", "Từ chối"],
  );
  assert.equal(approvals.rows[1].secondary, "Rau dập");
});

void test("missing names fall back to a short id instead of failing", () => {
  const summary = summarize(
    {
      type: "SAMPLE_STORED",
      dishId: "12345678-aaaa",
      quantity: "0.1",
      unit: "kg",
    },
    emptyNames(),
  );
  assert.equal(summary.subtitle, "12345678");
  assert.equal(
    summary.facts.find((f) => f.label === "Lượng mẫu")?.value,
    "0.1 kg",
  );
});

void test("cooking, sample and distribution summaries read as plain facts", () => {
  const cooking = summarize(
    {
      type: "COOKING_COMPLETED",
      batchCode: "B-9",
      mealType: "LUNCH",
      plannedPortions: 120,
      dishes: [{ dishId: "d1", plannedPortions: 120 }],
      lots: [
        {
          ingredientLotId: "lot1",
          dishId: "d1",
          quantityUsed: "3.000",
          unit: "kg",
        },
      ],
    },
    named({
      dishes: [["d1", "Canh bí"]],
      lots: [["lot1", "Bí đỏ (lô L-2)"]],
      meals: [[mealNameKey("sc1", "LUNCH"), "Bữa trưa"]],
    }),
    null,
    "sc1",
  );
  assert.equal(cooking.title, "Mẻ nấu B-9");
  assert.equal(cooking.subtitle, "Bữa trưa");
  assert.equal(cooking.sections.length, 1);
  assert.equal(cooking.sections[0].rows[0].primary, "Canh bí");
  assert.equal(cooking.sections[0].rows[0].secondary, "120 suất");
  assert.deepEqual(cooking.sections[0].rows[0].children, [
    { primary: "Bí đỏ (lô L-2)", secondary: "3 kg" },
  ]);

  const disposed = summarize(
    { type: "SAMPLE_DISPOSED", disposalNote: "Hết 24 giờ" },
    emptyNames(),
  );
  assert.equal(disposed.title, "Huỷ mẫu thực phẩm");
  assert.equal(disposed.facts[0].value, "Hết 24 giờ");

  const day = summarize(
    {
      type: "MEAL_DISTRIBUTED",
      schoolId: "sc1",
      date: "2026-12-01",
      totalPortions: 60,
      allocations: [{ classId: "c1", mealType: "AFTERNOON", portions: 30 }],
      batches: [{ cookingBatchId: "b1", dishId: "d1", portions: 30 }],
    },
    named({
      schools: [["sc1", "Trường A"]],
      classes: [["c1", "Lớp 1A"]],
      batches: [["b1", "B-9"]],
      dishes: [["d1", "Canh bí"]],
      meals: [[mealNameKey("sc1", "AFTERNOON"), "Bữa xế"]],
    }),
  );
  assert.equal(day.title, "Phát suất ăn 01/12/2026");
  assert.equal(day.sections[0].rows[0].primary, "Lớp 1A");
  assert.equal(day.sections[0].rows[0].secondary, "Bữa xế · 30 suất");
  assert.equal(day.sections[1].rows[0].primary, "Mẻ B-9 — Canh bí");
});

void test("TC19-9: meal names are fetched once by school and code, including soft-deleted meals", async () => {
  const repository = createBlockchainProofRepository();
  const queries: Prisma.SchoolMealFindManyArgs[] = [];
  const db = {
    schoolMeal: {
      findMany: (query: Prisma.SchoolMealFindManyArgs) => {
        queries.push(query);
        return Promise.resolve([
          {
            schoolId: "sc1",
            code: "MEAL_3",
            name: "Bữa sáng",
            deletedAt: new Date(),
          },
          { schoolId: "sc2", code: "MEAL_3", name: "Bữa phụ" },
        ]);
      },
    },
  } as unknown as Prisma.TransactionClient;
  const snapshot = { type: "COOKING_COMPLETED", mealType: "MEAL_3" };
  const usage = [
    {
      ingredientLotId: "lot-rice",
      schoolId: "sc2",
      dish: "Cơm",
      batchCode: "B-1",
      mealType: "MEAL_3",
      date: "2026-11-18",
    },
    {
      ingredientLotId: "lot-salt",
      schoolId: "sc2",
      dish: null,
      batchCode: null,
      mealType: "MEAL_4",
      date: "2026-11-18",
    },
  ];
  const names = await repository.lookupNames(
    db,
    collectNameIds(snapshot, [...usage, usage[0]], "sc1"),
  );
  assert.deepEqual(queries, [
    {
      where: {
        OR: [
          { schoolId: "sc1", code: { in: ["MEAL_3"] } },
          { schoolId: "sc2", code: { in: ["MEAL_3", "MEAL_4"] } },
        ],
      },
      select: { schoolId: true, code: true, name: true },
    },
  ]);
  const cooking = summarize(snapshot, names, null, "sc1");
  assert.equal(cooking.subtitle, "Bữa sáng");
  assert.equal(
    cooking.facts.find((fact) => fact.label === "Bữa ăn")?.value,
    "Bữa sáng",
  );
  const rows = summarize(withLots, names, usage).sections[0].rows;
  assert.deepEqual(rows[0].usedBy, ["Cơm · mẻ B-1 · Bữa phụ 18/11/2026"]);
  assert.deepEqual(rows[1].usedBy, ["Gia vị dùng chung · MEAL_4 18/11/2026"]);
  assert.equal(
    summarize({ ...snapshot, mealType: "LUNCH" }, names, null, "sc1").subtitle,
    "LUNCH",
  );
});

void test("a summary never carries raw ids or the snapshot", () => {
  const text = JSON.stringify(
    summarize(
      delivery,
      named({
        suppliers: [["s1", "NCC"]],
        schools: [["sc1", "Trường"]],
        ingredients: [["i1", "Rau"]],
        users: [
          ["u1", "A"],
          ["u2", "B"],
        ],
      }),
    ),
  );
  for (const id of ["s1", "sc1", "i1", "u1", "u2", "d1", "0xAAA"])
    assert.equal(text.includes(`"${id}"`), false, id);
});

void test("relatedRefs finds the hashes a step points at and its own record", () => {
  assert.deepEqual(relatedRefs(delivery).hashes, ["0xaaa"]);
  assert.equal(relatedRefs(delivery).deliveryId, "d1");

  const cooking = relatedRefs({
    type: "COOKING_COMPLETED",
    batchId: "b1",
    lots: [
      { deliveryInspectionHash: "0xB" },
      { deliveryInspectionHash: "0xb" },
      { deliveryInspectionHash: null },
    ],
  });
  assert.deepEqual(cooking.hashes, ["0xb"]);
  assert.equal(cooking.cookingBatchId, "b1");
  assert.equal(cooking.samplesOfBatchId, "b1");

  const day = relatedRefs({
    type: "MEAL_DISTRIBUTED",
    schoolId: "sc1",
    date: "2026-12-01",
    batches: [{ cookingCompletedHash: "0xC" }],
  });
  assert.deepEqual(day.schoolDay, { schoolId: "sc1", date: "2026-12-01" });
  assert.deepEqual(day.hashes, ["0xc"]);

  const sample = relatedRefs({
    type: "SAMPLE_DISPOSED",
    sampleId: "sm1",
    previousHash: "0xD",
  });
  assert.equal(sample.sampleId, "sm1");
  assert.deepEqual(sample.hashes, ["0xd"]);
});

void test("relatedTitle names the step and its record", () => {
  assert.equal(
    relatedTitle("DELIVERY_INSPECTED", { deliveryNo: "DL-7" }),
    "Kiểm nhận đơn giao hàng DL-7",
  );
  assert.equal(
    relatedTitle("COOKING_COMPLETED", { batchCode: "B-9" }),
    "Mẻ nấu B-9",
  );
  assert.equal(relatedTitle("SAMPLE_STORED", {}), "Lưu mẫu thực phẩm");
});

void test("verdictOf: a failed layer wins, then not-on-chain, then unchecked", () => {
  const check = (status: "PASS" | "FAIL" | "SKIPPED") => ({
    key: "chain" as const,
    status,
    message: "",
  });
  const on = { confirmed: true, unchecked: false };
  assert.equal(verdictOf([check("PASS")], on), "MATCH");
  assert.equal(verdictOf([check("PASS"), check("FAIL")], on), "MISMATCH");
  assert.equal(
    verdictOf([check("FAIL")], { confirmed: false, unchecked: false }),
    "MISMATCH",
  );
  assert.equal(
    verdictOf([check("PASS")], { confirmed: false, unchecked: false }),
    "NOT_ON_CHAIN",
  );
  assert.equal(
    verdictOf([check("SKIPPED")], { confirmed: true, unchecked: true }),
    "UNCHECKED",
  );
});

const withLots = {
  type: "DELIVERY_INSPECTED",
  deliveryNo: "DL-8",
  items: [
    {
      ingredientId: "i1",
      actualQuantity: "5",
      unit: "kg",
      lots: [
        { id: "lot-rice", lotCode: "L-1", receivedQuantity: "5", unit: "kg" },
      ],
    },
    {
      ingredientId: "i2",
      actualQuantity: "1",
      unit: "kg",
      lots: [
        { id: "lot-salt", lotCode: "L-2", receivedQuantity: "1", unit: "kg" },
      ],
    },
    {
      ingredientId: "i3",
      actualQuantity: "2",
      unit: "l",
      lots: [
        { id: "lot-oil", lotCode: "L-3", receivedQuantity: "2", unit: "l" },
      ],
    },
  ],
};

void test("lotIdsOf lists each lot of a delivery once", () => {
  assert.deepEqual(lotIdsOf(withLots), ["lot-rice", "lot-salt", "lot-oil"]);
  assert.deepEqual(
    lotIdsOf({ type: "COOKING_COMPLETED", lots: [{ ingredientLotId: "x" }] }),
    [],
  );
});

void test("a delivery summary says where each item went, and counts the unused ones", () => {
  const names = named({
    meals: [
      [mealNameKey("sc1", "LUNCH"), "Bữa trưa"],
      [mealNameKey("sc1", "AFTERNOON"), "Bữa xế"],
    ],
  });
  const summary = summarize(withLots, names, [
    {
      ingredientLotId: "lot-rice",
      schoolId: "sc1",
      dish: "Cơm trắng",
      batchCode: "B-1",
      mealType: "LUNCH",
      date: "2026-11-18",
    },
    {
      ingredientLotId: "lot-rice",
      schoolId: "sc1",
      dish: "Cơm trắng",
      batchCode: "B-1",
      mealType: "LUNCH",
      date: "2026-11-18",
    },
    {
      ingredientLotId: "lot-rice",
      schoolId: "sc1",
      dish: "Cơm rau củ",
      batchCode: "B-2",
      mealType: "LUNCH",
      date: "2026-11-18",
    },
    {
      ingredientLotId: "lot-salt",
      schoolId: "sc1",
      dish: null,
      batchCode: null,
      mealType: "AFTERNOON",
      date: "2026-11-19",
    },
  ]);
  assert.equal(summary.overview, "3 mặt hàng · 2 đã dùng · 1 chưa dùng");
  const [rice, salt, oil] = summary.sections[0].rows;
  assert.deepEqual(rice.usedBy, [
    "Cơm trắng · mẻ B-1 · Bữa trưa 18/11/2026",
    "Cơm rau củ · mẻ B-2 · Bữa trưa 18/11/2026",
  ]);
  assert.deepEqual(salt.usedBy, ["Gia vị dùng chung · Bữa xế 19/11/2026"]);
  assert.deepEqual(oil.usedBy, []);
});

void test("without usage data a delivery summary has no usage fields", () => {
  const summary = summarize(withLots, emptyNames());
  assert.equal(summary.overview, null);
  for (const row of summary.sections[0].rows)
    assert.equal("usedBy" in row, false);
  assert.equal(
    summarize({ type: "SAMPLE_DISPOSED" }, emptyNames(), []).overview,
    undefined,
  );
});

void test("usage lists are capped so one lot used everywhere stays readable", () => {
  const many = Array.from({ length: 40 }, (_, index) => ({
    ingredientLotId: "lot-rice",
    schoolId: "sc1",
    dish: `Món ${index}`,
    batchCode: `B-${index}`,
    mealType: "LUNCH",
    date: "2026-11-18",
  }));
  assert.equal(
    summarize(withLots, emptyNames(), many).sections[0].rows[0].usedBy?.length,
    20,
  );
});
