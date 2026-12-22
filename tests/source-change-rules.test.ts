import assert from "node:assert/strict";
import test from "node:test";
import { Prisma } from "../src/generated/prisma/client";
import { assertNoSourceSplit } from "../src/modules/record-correction/record-correction.service";
import { assertRedeliveryMatches } from "../src/modules/supplier-order/supplier-order.service";
import {
  MERGE_COOKING_STARTED_MESSAGE,
  mergeSameSourceBatches,
} from "../src/modules/supply-round/batch-source-merge";

const D = (value: number | string) => new Prisma.Decimal(value);

// specs/supply-round-qa-fixes FR-G006: đổi nguồn không được tách một nguồn thành nhiều nguồn.
void test("điều chỉnh khai báo: đổi cơ sở được, tách một nguồn thành nhiều nguồn thì chặn", () => {
  const items = [
    {
      id: "i1",
      ingredientEntryId: "pork",
      sourceFacilityId: "X",
      Ingredient: { name: "Thịt" },
    },
    {
      id: "i2",
      ingredientEntryId: "pork",
      sourceFacilityId: "X",
      Ingredient: { name: "Thịt" },
    },
    {
      id: "i3",
      ingredientEntryId: "pork",
      sourceFacilityId: "Y",
      Ingredient: { name: "Thịt" },
    },
  ];
  // Đổi cả nguồn X sang Z: được. Gộp Y về X: được.
  assertNoSourceSplit(items, [
    { deliveryItemId: "i1", sourceFacilityId: "Z" },
    { deliveryItemId: "i2", sourceFacilityId: "Z" },
  ]);
  assertNoSourceSplit(items, [{ deliveryItemId: "i3", sourceFacilityId: "X" }]);
  // Chỉ đổi một dòng của nguồn X: tách nguồn -> chặn.
  assert.throws(
    () =>
      assertNoSourceSplit(items, [
        { deliveryItemId: "i1", sourceFacilityId: "Z" },
      ]),
    { statusCode: 409, message: /Không tách một nguồn cung/ },
  );
});

// FR-G007: giao lại cùng tổng lượng, không tách nguồn, giữ số nguồn thì giữ lượng từng nguồn.
void test("giao lại: cùng lượng, được đổi cơ sở hoặc gộp nguồn, không được tách hay đổi lượng", () => {
  const original = [
    { supplyRequestItemId: "r1", sourceFacilityId: "X", quantity: D(6) },
    { supplyRequestItemId: "r1", sourceFacilityId: "Y", quantity: D(4) },
  ];
  const name = () => "Thịt";
  const source = (sourceFacilityId: string, actualQuantity: number) => ({
    supplyRequestItemId: "r1",
    sourceFacilityId,
    actualQuantity,
  });
  // Đổi tên cơ sở, giữ lượng từng nguồn: được.
  assertRedeliveryMatches(original, [source("A", 4), source("B", 6)], name);
  // Gộp về một nguồn, cùng tổng: được.
  assertRedeliveryMatches(original, [source("A", 10)], name);
  // Khác tổng lượng.
  assert.throws(
    () => assertRedeliveryMatches(original, [source("A", 9)], name),
    {
      message: /cùng lượng/,
    },
  );
  // Giữ 2 nguồn nhưng đổi lượng từng nguồn.
  assert.throws(
    () =>
      assertRedeliveryMatches(original, [source("A", 5), source("B", 5)], name),
    { message: /giữ lượng của từng nguồn/ },
  );
  // Tách thành 3 nguồn.
  assert.throws(
    () =>
      assertRedeliveryMatches(
        original,
        [source("A", 4), source("B", 3), source("C", 3)],
        name,
      ),
    { message: /không được tách/ },
  );
});

/** Kho dữ liệu giả cho mẻ: hai mẻ cùng món, cùng bữa. */
function fakeTx(options: { secondStarted?: boolean; sameSource: boolean }) {
  const lot = (id: string, facility: string, used: number, sample: number) => ({
    dishId: "dish",
    ingredientLotId: id,
    quantityUsed: D(used),
    sampleQuantity: D(sample),
    unit: "kg",
    IngredientLot: {
      sourceFacilityId: facility,
      DeliveryItem: {
        ingredientEntryId: "pork",
        sourceFacilityId: facility,
        IngredientEntry: { handlingType: "DIRECT_USE" },
      },
    },
  });
  const batches = [
    {
      id: "b1",
      batchNumber: 1,
      batchCode: "FP-CB-1",
      status: "CONFIRMED",
      cookingStartedAt: null as Date | null,
      plannedPortions: D(300),
      cookingModeApplied: "SEPARATE_BY_LOT",
      dishId: "dish",
      cookingBatchLots: [lot("lot-1", "X", 5, 0.15)],
    },
    {
      id: "b2",
      batchNumber: 2,
      batchCode: "FP-CB-2",
      status: "CONFIRMED",
      cookingStartedAt: options.secondStarted ? new Date() : null,
      plannedPortions: D(200),
      cookingModeApplied: "SEPARATE_BY_LOT",
      dishId: "dish",
      cookingBatchLots: [lot("lot-2", options.sameSource ? "X" : "Y", 3, 0.15)],
    },
  ];
  const lots = new Map<
    string,
    { quantityUsed: Prisma.Decimal; sampleQuantity: Prisma.Decimal }
  >();
  for (const b of batches)
    for (const row of b.cookingBatchLots)
      lots.set(`${b.id}|${row.ingredientLotId}`, {
        quantityUsed: row.quantityUsed,
        sampleQuantity: row.sampleQuantity,
      });
  const menu = new Map<string, Prisma.Decimal>([
    ["b1|menu-a", D(300)],
    ["b2|menu-b", D(200)],
  ]);
  const portions = new Map<string, Prisma.Decimal>([
    ["b1", D(300)],
    ["b2", D(200)],
  ]);
  const status = new Map<string, string>();
  const parts: string[] = [];
  const tx = {
    cookingBatch: {
      findMany: (args: { select: Record<string, unknown> }) =>
        Promise.resolve(
          "cookingBatchLots" in args.select
            ? batches
            : [{ dishId: "dish", menuDayId: "day", schoolMealId: "lunch" }],
        ),
      update: ({
        where,
        data,
      }: {
        where: { id: string };
        data: Record<string, unknown>;
      }) => {
        if (data.status) status.set(where.id, data.status as string);
        const inc = (
          data.plannedPortions as { increment?: Prisma.Decimal } | undefined
        )?.increment;
        if (inc) portions.set(where.id, portions.get(where.id)!.add(inc));
        return Promise.resolve({});
      },
    },
    cookingBatchLot: {
      findUnique: ({
        where,
      }: {
        where: {
          cookingBatchId_dishId_ingredientLotId: {
            cookingBatchId: string;
            ingredientLotId: string;
          };
        };
      }) => {
        const k = where.cookingBatchId_dishId_ingredientLotId;
        return Promise.resolve(
          lots.get(`${k.cookingBatchId}|${k.ingredientLotId}`) ?? null,
        );
      },
      update: () => Promise.resolve({}),
      create: ({
        data,
      }: {
        data: {
          cookingBatchId: string;
          ingredientLotId: string;
          quantityUsed: Prisma.Decimal;
          sampleQuantity: Prisma.Decimal;
        };
      }) => {
        lots.set(`${data.cookingBatchId}|${data.ingredientLotId}`, {
          quantityUsed: data.quantityUsed,
          sampleQuantity: data.sampleQuantity,
        });
        return Promise.resolve({});
      },
      deleteMany: ({ where }: { where: { cookingBatchId: string } }) => {
        for (const key of [...lots.keys()])
          if (key.startsWith(`${where.cookingBatchId}|`)) lots.delete(key);
        return Promise.resolve({ count: 1 });
      },
    },
    cookingBatchMenuDish: {
      findMany: ({ where }: { where: { cookingBatchId: string } }) =>
        Promise.resolve(
          [...menu.entries()]
            .filter(([key]) => key.startsWith(`${where.cookingBatchId}|`))
            .map(([key, value]) => ({
              dishId: "dish",
              menuDayId: key.split("|")[1],
              schoolMealId: "lunch",
              plannedPortions: value,
            })),
        ),
      findUnique: () => Promise.resolve(null),
      update: () => Promise.resolve({}),
      create: ({
        data,
      }: {
        data: {
          cookingBatchId: string;
          menuDayId: string;
          plannedPortions: Prisma.Decimal;
        };
      }) => {
        menu.set(
          `${data.cookingBatchId}|${data.menuDayId}`,
          data.plannedPortions,
        );
        return Promise.resolve({});
      },
      deleteMany: ({ where }: { where: { cookingBatchId: string } }) => {
        for (const key of [...menu.keys()])
          if (key.startsWith(`${where.cookingBatchId}|`)) menu.delete(key);
        return Promise.resolve({ count: 1 });
      },
    },
    cookingBatchRoundPart: {
      updateMany: ({ where }: { where: { cookingBatchId: string } }) => {
        parts.push(where.cookingBatchId);
        return Promise.resolve({ count: 0 });
      },
    },
    mealAllocationBatch: {
      findMany: () => Promise.resolve([]),
      findUnique: () => Promise.resolve(null),
      update: () => Promise.resolve({}),
      deleteMany: () => Promise.resolve({ count: 0 }),
    },
    cookingBatchDish: {
      findMany: () =>
        Promise.resolve([{ dishId: "dish", plannedPortions: D(200) }]),
      updateMany: () => Promise.resolve({ count: 1 }),
      deleteMany: () => Promise.resolve({ count: 1 }),
    },
  };
  return { tx: tx as never, lots, menu, portions, status, parts };
}

// FR-G008: đổi nguồn làm hai mẻ cùng nguồn -> gộp; khác nguồn giữ nguyên; mẻ đã nấu -> chặn.
void test("gộp mẻ cùng món, cùng bữa khi hai nguồn thành một; phần mẫu giữ nguyên", async () => {
  const same = fakeTx({ sameSource: true });
  assert.equal(await mergeSameSourceBatches(same.tx, "delivery"), 1);
  assert.equal(same.status.get("b2"), "CANCELLED");
  assert.equal(same.portions.get("b1")?.toString(), "500");
  // Lô của mẻ bị gộp chuyển sang mẻ giữ lại, phần mẫu 0,15 giữ nguyên (không tính lại).
  assert.equal(same.lots.get("b1|lot-2")?.sampleQuantity.toString(), "0.15");
  assert.equal(same.lots.has("b2|lot-2"), false);
  assert.equal(same.menu.get("b1|menu-b")?.toString(), "200");
  assert.deepEqual(same.parts, ["b2"]);

  const different = fakeTx({ sameSource: false });
  assert.equal(await mergeSameSourceBatches(different.tx, "delivery"), 0);
  assert.equal(different.status.size, 0);

  const cooking = fakeTx({ sameSource: true, secondStarted: true });
  await assert.rejects(mergeSameSourceBatches(cooking.tx, "delivery"), {
    statusCode: 409,
    message: MERGE_COOKING_STARTED_MESSAGE,
  });
});
