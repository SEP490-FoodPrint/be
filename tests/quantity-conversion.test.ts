import assert from "node:assert/strict";
import test from "node:test";
import { Prisma } from "../src/generated/prisma/client";
import { HttpError } from "../src/utils/http-error";
import { convertQuantity } from "../src/utils/quantity-conversion";

const isConflict = (error: unknown): boolean =>
  error instanceof HttpError && error.statusCode === 409;

void test("TC1: đổi 1.5 kg sang g", () => {
  const result = convertQuantity(new Prisma.Decimal("1.5"), "kg", "g");
  assert.equal(result.toString(), "1500");
});

void test("TC2: đổi 250 ml sang l", () => {
  const result = convertQuantity(new Prisma.Decimal("250"), "ml", "l");
  assert.equal(result.toString(), "0.25");
});

void test("TC3: chuẩn hóa chữ hoa, khoảng trắng và Unicode NFC", () => {
  const mass = convertQuantity(new Prisma.Decimal("2"), " KG ", "gram");
  assert.equal(mass.toString(), "2000");

  const volume = convertQuantity(
    new Prisma.Decimal("1"),
    "lít".normalize("NFD"),
    "mililít".normalize("NFD"),
  );
  assert.equal(volume.toString(), "1000");
});

void test("TC4: giữ số lượng khi hai đơn vị đếm quả trùng nhau", () => {
  const quantity = new Prisma.Decimal("3");
  const result = convertQuantity(quantity, "quả", "quả");
  assert.equal(result.toString(), quantity.toString());
});

void test("TC5: ném HttpError 409 khi đổi kg sang l", () => {
  const quantity = new Prisma.Decimal("1");
  assert.throws(() => convertQuantity(quantity, "kg", "l"), isConflict);
});

void test("TC6: ném HttpError 409 khi đơn vị lạ hoặc rỗng", () => {
  const quantity = new Prisma.Decimal("1");
  assert.throws(() => convertQuantity(quantity, "bó", "kg"), isConflict);
  assert.throws(() => convertQuantity(quantity, "", ""), isConflict);
});

void test("TC7: ném HttpError 409 khi đơn vị là tên thuộc tính prototype", () => {
  const quantity = new Prisma.Decimal("1");
  assert.throws(
    () => convertQuantity(quantity, "constructor", "g"),
    isConflict,
  );
  assert.throws(() => convertQuantity(quantity, "toString", "kg"), isConflict);
});
