import assert from "node:assert/strict";
import { test } from "node:test";
import { ORG_TYPES, ROLES } from "../src/constants/roles";
import {
  validateFreshDemandQuery,
  validateSupplyOrderListQuery,
} from "../src/modules/supply-order/supply-order.validation";
import { createSupplyOrderService } from "../src/modules/supply-order/supply-order.service";
import type { SupplyOrderRepository } from "../src/modules/supply-order/supply-order.repository";
import type { AuthPrincipal } from "../src/types/auth";
import { HttpError } from "../src/utils/http-error";
import { RequestValidationError } from "../src/utils/request-validation";

const SCHOOL_ID = "00000000-0000-4000-8000-000000000101";
const SUPPLIER_ID = "00000000-0000-4000-8000-000000000201";
const ORDER_1_ID = "00000000-0000-4000-8000-000000000402";
const ORDER_2_ID = "00000000-0000-4000-8000-000000000403";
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

void test("UTCID01 accepts valid fresh demand query for Batch 1", () => {
  const res = validateFreshDemandQuery({ date: "2026-11-28", batchNo: "1" });
  assert.deepEqual(res, { date: "2026-11-28", batchNo: 1 });
});

void test("UTCID02 accepts valid fresh demand query for Batch 2", () => {
  const res = validateFreshDemandQuery({ date: "2026-11-28", batchNo: "2" });
  assert.deepEqual(res, { date: "2026-11-28", batchNo: 2 });
});

void test("UTCID03 lists DIRECT_USE Batch 1 orders with batchLabel = 'Đợt 1'", async () => {
  const now = new Date("2026-11-28T01:00:00.000Z");
  const repo = {
    connect: () => Promise.reject(new Error("no db")),
    list: () =>
      Promise.resolve([
        {
          id: ORDER_1_ID,
          requestNo: "YC-TUOI-D1",
          schoolId: SCHOOL_ID,
          supplierId: SUPPLIER_ID,
          status: "SENT",
          orderType: "DIRECT_USE",
          batchNo: 1,
          acceptedAt: null,
          createdAt: now,
          updatedAt: now,
        },
      ]),
  } as unknown as SupplyOrderRepository;

  const res = await createSupplyOrderService(repo).getAll(
    { page: 1, limit: 20, orderType: "DIRECT_USE", batchNo: 1 },
    schoolActor(),
  );
  assert.equal(res.items[0].batchNo, 1);
  assert.equal(res.items[0].batchLabel, "Đợt 1");
});

void test("UTCID04 lists DIRECT_USE Batch 2 orders with carryOverQuantity and sampleCompensationQuantity", async () => {
  const now = new Date("2026-11-28T01:00:00.000Z");
  const repo = {
    connect: () => Promise.reject(new Error("no db")),
    listWithItems: () =>
      Promise.resolve([
        {
          id: ORDER_2_ID,
          requestNo: "YC-TUOI-D2",
          schoolId: SCHOOL_ID,
          supplierId: SUPPLIER_ID,
          status: "SENT",
          orderType: "DIRECT_USE",
          batchNo: 2,
          acceptedAt: null,
          createdAt: now,
          updatedAt: now,
          requestedDeliveryDate: new Date("2026-11-28T00:00:00.000Z"),
          sentAt: now,
          note: "Đợt 2",
          Supplier: { name: "NCC Tươi", phone: "0903334444" },
          supplyRequestItems: [
            {
              id: "00000000-0000-4000-8000-000000000602",
              ingredientEntryId: ENTRY_ID,
              requestedQuantity: makeDecimal("28.5"),
              sampleTopUpQuantity: makeDecimal("0"),
              carryOverQuantity: makeDecimal("0.5"),
              sampleCompensationQuantity: makeDecimal("0.2"),
              unit: "kg",
              note: null,
              IngredientEntry: {
                handlingType: "DIRECT_USE",
                Ingredient: { name: "Thịt heo" },
              },
            },
          ],
        },
      ]),
  } as unknown as SupplyOrderRepository;

  const res = await createSupplyOrderService(repo).getAll(
    {
      page: 1,
      limit: 20,
      orderType: "DIRECT_USE",
      batchNo: 2,
      include: "items",
    },
    schoolActor(),
  );
  const item = res.items[0] as {
    batchLabel: string;
    items: Array<{
      carryOverQuantity?: string;
      sampleCompensationQuantity?: string;
    }>;
  };
  assert.equal(item.batchLabel, "Đợt 2");
  assert.equal(item.items[0].carryOverQuantity, "0.5");
  assert.equal(item.items[0].sampleCompensationQuantity, "0.2");
});

void test("UTCID05 accepts leap day date 2024-02-29 on fresh demand query", () => {
  const res = validateFreshDemandQuery({ date: "2024-02-29", batchNo: "1" });
  assert.equal(res.date, "2024-02-29");
});

void test("UTCID06 accepts boundary batchNo = 1 and batchNo = 2 on list query", () => {
  assert.equal(validateSupplyOrderListQuery({ batchNo: "1" }).batchNo, 1);
  assert.equal(validateSupplyOrderListQuery({ batchNo: "2" }).batchNo, 2);
});

void test("UTCID07 rejects batchNo = 0 on fresh demand query", () => {
  assert.throws(
    () => validateFreshDemandQuery({ date: "2026-11-28", batchNo: "0" }),
    RequestValidationError,
  );
});

void test("UTCID08 rejects batchNo = 3 on fresh demand query", () => {
  assert.throws(
    () => validateFreshDemandQuery({ date: "2026-11-28", batchNo: "3" }),
    RequestValidationError,
  );
});

void test("UTCID09 rejects invalid date format DD/MM/YYYY", () => {
  assert.throws(
    () => validateFreshDemandQuery({ date: "28/11/2026", batchNo: "1" }),
    RequestValidationError,
  );
});

void test("UTCID10 rejects impossible month 2026-13-01", () => {
  assert.throws(
    () => validateFreshDemandQuery({ date: "2026-13-01", batchNo: "1" }),
    RequestValidationError,
  );
});

void test("UTCID11 rejects missing date on fresh demand query", () => {
  assert.throws(
    () => validateFreshDemandQuery({ batchNo: "1" }),
    RequestValidationError,
  );
});

void test("UTCID12 rejects missing batchNo on fresh demand query", () => {
  assert.throws(
    () => validateFreshDemandQuery({ date: "2026-11-28" }),
    RequestValidationError,
  );
});

void test("UTCID13 rejects non-items include parameter on list query", () => {
  assert.throws(
    () =>
      validateSupplyOrderListQuery({ orderType: "DIRECT_USE", include: "all" }),
    RequestValidationError,
  );
});

void test("UTCID14 throws 403 when supplier actor attempts to list school fresh orders without supplierId", async () => {
  const repo = {
    connect: () => Promise.reject(new Error("no db")),
  } as unknown as SupplyOrderRepository;
  const badSupplier = {
    ...schoolActor(),
    orgType: ORG_TYPES.SUPPLIER,
    supplierId: null,
  } as unknown as AuthPrincipal;
  await assert.rejects(
    () =>
      createSupplyOrderService(repo).getAll(
        { page: 1, limit: 20 },
        badSupplier,
      ),
    (err: unknown) => err instanceof HttpError && err.statusCode === 403,
  );
});
