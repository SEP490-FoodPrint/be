import assert from "node:assert/strict";
import { test } from "node:test";
import { Prisma } from "../src/generated/prisma/client";
import { splitLotWithReserved } from "../src/modules/supply-round/round-dish-planning";
import { roundSampleRepository } from "../src/modules/supply-round/supply-round.repository";

const D = (value: string | number) => new Prisma.Decimal(value);

void test("mẻ nhỏ đã đặt thêm mẫu được giữ trước suất + mẫu, phần còn lại chia cho món khác", () => {
  // Lô thịt 25,050 kg: Thịt kho tàu 2 suất (0,020 kg) + mẫu 0,050 kg; Thịt heo kho nước dừa nhận phần còn lại.
  const left = [D("0.070"), null];
  const shares = splitLotWithReserved(
    D("25.050"),
    [D("0.020"), D("24.980")],
    left,
    "kg",
  );
  assert.deepEqual(shares.map(String), ["0.07", "24.98"]);
  assert.equal(String(left[0]), "0");
});

void test("lô không đủ phần giữ trước thì người giữ trước nhận hết lô, lô sau bù tiếp", () => {
  const left = [D("7"), null];
  const first = splitLotWithReserved(D("4"), [D("2"), D("10")], left, "quả");
  assert.deepEqual(first.map(String), ["4", "0"]);
  const second = splitLotWithReserved(D("10"), [D("2"), D("10")], left, "quả");
  assert.deepEqual(second.map(String), ["3", "7"]);
});

void test("không ai được giữ trước thì chia theo trọng số như cũ", () => {
  const shares = splitLotWithReserved(
    D("10"),
    [D("1"), D("3")],
    [null, null],
    "kg",
  );
  assert.deepEqual(shares.map(String), ["2.5", "7.5"]);
});

void test("lô đã nhận chưa tiêu hao trừ phần NCC lấy thêm cho mẫu bữa sáng; đã tiêu hao thì dùng tồn hiện tại", async () => {
  const lot = (id: string, available: string) => ({
    id,
    unit: "kg",
    status: "AVAILABLE",
    availableQuantity: D(available),
    receivedQuantity: D("66.557"),
    sampleTopUpQuantity: D("0.067"),
    sourceFacilityId: null,
    DeliveryItem: {
      ingredientEntryId: "pork",
      sourceFacilityId: null,
      SupplyRequestItem: null,
      Delivery: { status: "RECEIVED" },
    },
  });
  const tx = {
    ingredientLot: {
      findMany: () => Promise.resolve([lot("a", "66.557"), lot("b", "62.850")]),
    },
  } as never;
  const rows = await roundSampleRepository.roundLots(
    tx,
    {
      schoolId: "s",
      deliveryDate: new Date("2027-01-04"),
      batchNo: 1,
    },
    ["pork"],
  );
  assert.deepEqual(
    rows.map((row) => String(row.quantity)),
    ["66.49", "62.85"],
  );
});
