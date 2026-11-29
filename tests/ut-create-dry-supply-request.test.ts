import assert from "node:assert/strict";
import { test } from "node:test";
import { ORG_TYPES, ROLES } from "../src/constants/roles";
import {
  validateSupplyOrderListQuery,
  validateSupplyOrderDetailParams,
} from "../src/modules/supply-order/supply-order.validation";
import { createSupplyOrderService } from "../src/modules/supply-order/supply-order.service";
import type { SupplyOrderRepository } from "../src/modules/supply-order/supply-order.repository";
import { validateCreateSupplierOrderBody } from "../src/modules/supplier-order/supplier-order.validation";
import type { AuthPrincipal } from "../src/types/auth";
import { HttpError } from "../src/utils/http-error";
import { RequestValidationError } from "../src/utils/request-validation";

const SCHOOL_ID = "00000000-0000-4000-8000-000000000101";
const SUPPLIER_ID = "00000000-0000-4000-8000-000000000201";
const ORDER_ID = "00000000-0000-4000-8000-000000000401";
const ENTRY_ID = "00000000-0000-4000-8000-000000000501";

function schoolActor(
  permissions: string[] = ["supply_request.view", "supply_request.create"],
): AuthPrincipal {
  return {
    id: "00000000-0000-4000-8000-000000000011",
    email: "bql.nl@school.edu.vn",
    fullName: "Ban quan ly nguyen lieu",
    orgType: ORG_TYPES.SCHOOL,
    role: ROLES.INGREDIENT_MANAGEMENT,
    schoolId: SCHOOL_ID,
    supplierId: null,
    communeFoodSafetyUnitId: null,
    permissions,
    isActive: true,
    mustChangePassword: false,
  } as unknown as AuthPrincipal;
}

function makeDecimal(val: string) {
  const num = Number(val);
  return { toString: () => val, gt: (other: number) => num > other };
}

void test("UTCID01 accepts valid DRY_STOCK list query with defaults", () => {
  const q = validateSupplyOrderListQuery({ orderType: "DRY_STOCK" });
  assert.deepEqual(q, { orderType: "DRY_STOCK", page: 1, limit: 20 });
});

void test("UTCID02 lists DRY_STOCK orders for school with include=items", async () => {
  const now = new Date("2026-11-28T01:00:00.000Z");
  const repo = {
    connect: () => Promise.reject(new Error("no db")),
    listWithItems: () =>
      Promise.resolve([
        {
          id: ORDER_ID,
          requestNo: "YC-KHO-001",
          schoolId: SCHOOL_ID,
          supplierId: SUPPLIER_ID,
          status: "SENT",
          orderType: "DRY_STOCK",
          batchNo: null,
          acceptedAt: null,
          createdAt: now,
          updatedAt: now,
          requestedDeliveryDate: new Date("2026-11-29T00:00:00.000Z"),
          sentAt: now,
          note: "Nhập kho khô",
          Supplier: { name: "NCC Lương Thực A", phone: "0901112222" },
          supplyRequestItems: [
            {
              id: "00000000-0000-4000-8000-000000000601",
              ingredientEntryId: ENTRY_ID,
              requestedQuantity: makeDecimal("100"),
              sampleTopUpQuantity: makeDecimal("0"),
              carryOverQuantity: makeDecimal("0"),
              sampleCompensationQuantity: makeDecimal("0"),
              unit: "kg",
              note: null,
              IngredientEntry: {
                handlingType: "DRY_STOCK",
                Ingredient: { name: "Gạo tám" },
              },
            },
          ],
        },
      ]),
  } as unknown as SupplyOrderRepository;

  const res = await createSupplyOrderService(repo).getAll(
    { page: 1, limit: 20, orderType: "DRY_STOCK", include: "items" },
    schoolActor(),
  );
  assert.equal(res.items.length, 1);
  assert.equal(res.items[0].orderType, "DRY_STOCK");
  assert.equal(res.items[0].batchLabel, null);
});

void test("UTCID03 returns DRY_STOCK order detail for valid UUID", async () => {
  const now = new Date("2026-11-28T01:00:00.000Z");
  const repo = {
    connect: () => Promise.reject(new Error("no db")),
    findDetailForSchool: () =>
      Promise.resolve({
        id: ORDER_ID,
        requestNo: "YC-KHO-001",
        schoolId: SCHOOL_ID,
        supplierId: SUPPLIER_ID,
        status: "SENT",
        orderType: "DRY_STOCK",
        batchNo: null,
        acceptedAt: null,
        acceptedByUserId: null,
        createdAt: now,
        updatedAt: now,
        requestedDeliveryDate: new Date("2026-11-29T00:00:00.000Z"),
        sentAt: now,
        note: null,
        _count: { deliveries: 0 },
        School: { name: "Trường A", cookingMode: "SEPARATE_BY_LOT" },
        Supplier: { name: "NCC A", phone: "0901112222" },
        supplyRequestItems: [],
      }),
  } as unknown as SupplyOrderRepository;

  const detail = await createSupplyOrderService(repo).getDetail(
    { id: ORDER_ID },
    schoolActor(),
  );
  assert.equal(detail.id, ORDER_ID);
  assert.equal(detail.orderType, "DRY_STOCK");
});

void test("UTCID04 accepts boundary limit = 1 on DRY_STOCK list query", () => {
  assert.equal(
    validateSupplyOrderListQuery({ orderType: "DRY_STOCK", limit: "1" }).limit,
    1,
  );
});

void test("UTCID05 accepts boundary limit = 100 on DRY_STOCK list query", () => {
  assert.equal(
    validateSupplyOrderListQuery({ orderType: "DRY_STOCK", limit: "100" })
      .limit,
    100,
  );
});

void test("UTCID06 rejects limit = 101 on DRY_STOCK list query", () => {
  assert.throws(
    () =>
      validateSupplyOrderListQuery({ orderType: "DRY_STOCK", limit: "101" }),
    RequestValidationError,
  );
});

void test("UTCID07 rejects invalid orderType value", () => {
  assert.throws(
    () => validateSupplyOrderListQuery({ orderType: "FROZEN" }),
    RequestValidationError,
  );
});

void test("UTCID08 rejects school list query when status filter is passed", async () => {
  const repo = {
    connect: () => Promise.reject(new Error("no db")),
  } as unknown as SupplyOrderRepository;
  await assert.rejects(
    () =>
      createSupplyOrderService(repo).getAll(
        { page: 1, limit: 20, status: "SENT" },
        schoolActor(),
      ),
    (err: unknown) => err instanceof HttpError && err.statusCode === 400,
  );
});

void test("UTCID09 throws 403 when actor lacks supply_request.view on getDetail", async () => {
  const repo = {
    connect: () => Promise.reject(new Error("no db")),
  } as unknown as SupplyOrderRepository;
  await assert.rejects(
    () =>
      createSupplyOrderService(repo).getDetail(
        { id: ORDER_ID },
        schoolActor([]),
      ),
    (err: unknown) => err instanceof HttpError && err.statusCode === 403,
  );
});

void test("UTCID10 throws 404 when DRY_STOCK order is not found", async () => {
  const repo = {
    connect: () => Promise.reject(new Error("no db")),
    findDetailForSchool: () => Promise.resolve(null),
  } as unknown as SupplyOrderRepository;
  await assert.rejects(
    () =>
      createSupplyOrderService(repo).getDetail({ id: ORDER_ID }, schoolActor()),
    (err: unknown) => err instanceof HttpError && err.statusCode === 404,
  );
});

void test("UTCID11 rejects non-UUID order id on detail params", () => {
  assert.throws(
    () => validateSupplyOrderDetailParams({ id: "not-a-uuid" }),
    RequestValidationError,
  );
});

void test("UTCID12 rejects empty items array on create supplier order body", () => {
  assert.throws(
    () =>
      validateCreateSupplierOrderBody({
        schoolId: SCHOOL_ID,
        orderType: "DRY_STOCK",
        items: [],
      }),
    RequestValidationError,
  );
});
