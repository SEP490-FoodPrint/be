import assert from "node:assert/strict";
import { test } from "node:test";
import { ORG_TYPES, ROLES } from "../src/constants/roles";
import {
  ingredientQuerySchema,
  ingredientParamsSchema,
} from "../src/modules/ingredient/ingredient.validation";
import {
  validateSupplyOrderListQuery,
  validateSupplyOrderDetailParams,
  validateFreshDemandQuery,
} from "../src/modules/supply-order/supply-order.validation";
import { createSupplyOrderService } from "../src/modules/supply-order/supply-order.service";
import type { SupplyOrderRepository } from "../src/modules/supply-order/supply-order.repository";
import type { AuthPrincipal } from "../src/types/auth";
import { HttpError } from "../src/utils/http-error";
import { RequestValidationError } from "../src/utils/request-validation";

const SCHOOL_ID = "00000000-0000-4000-8000-000000000101";
const SUPPLIER_ID = "00000000-0000-4000-8000-000000000201";
const ORDER_ID = "00000000-0000-4000-8000-000000000301";
const ENTRY_ID = "00000000-0000-4000-8000-000000000401";

function makeSchoolIngredientManager(
  permissions: string[] = ["supply_request.view", "supply_request.create"],
): AuthPrincipal {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    email: "nl@school.edu.vn",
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

function makeDecimalLike(val: string) {
  const num = Number(val);
  return {
    toString: () => val,
    gt: (other: number) => num > other,
  };
}

// =============================================================================
// 1. DANH MỤC NGUYÊN LIỆU — Validation
// =============================================================================
void test("ingredientQuerySchema: normal, boundary, and abnormal pagination", () => {
  // Normal: default values
  assert.deepEqual(ingredientQuerySchema.parse({}), { page: 1, limit: 20 });
  assert.deepEqual(ingredientQuerySchema.parse({ page: "2", limit: "50" }), {
    page: 2,
    limit: 50,
  });

  // Boundary: min & max limit
  assert.deepEqual(ingredientQuerySchema.parse({ page: "1", limit: "1" }), {
    page: 1,
    limit: 1,
  });
  assert.deepEqual(ingredientQuerySchema.parse({ page: "1", limit: "100" }), {
    page: 1,
    limit: 100,
  });

  // Abnormal: limit > 100, page = 0, negative, unknown field
  assert.throws(() => ingredientQuerySchema.parse({ limit: "101" }));
  assert.throws(() => ingredientQuerySchema.parse({ page: "0" }));
  assert.throws(() => ingredientQuerySchema.parse({ page: "-1" }));
  assert.throws(() => ingredientQuerySchema.parse({ extra: "bad" }));
});

void test("ingredientParamsSchema: normal UUID vs abnormal IDs", () => {
  // Normal
  assert.deepEqual(ingredientParamsSchema.parse({ ingredientId: ORDER_ID }), {
    ingredientId: ORDER_ID,
  });

  // Abnormal
  assert.throws(() => ingredientParamsSchema.parse({ ingredientId: "abc" }));
  assert.throws(() => ingredientParamsSchema.parse({}));
});

// =============================================================================
// 2. ĐỒ LƯU KHO (ĐỒ KHÔ) & ĐỒ TƯƠI — Supply Order Query Validation
// =============================================================================
void test("validateSupplyOrderListQuery: normal DRY_STOCK/DIRECT_USE, boundary, and abnormal", () => {
  // Normal: DRY_STOCK
  assert.deepEqual(
    validateSupplyOrderListQuery({
      orderType: "DRY_STOCK",
      page: "1",
      limit: "20",
    }),
    { orderType: "DRY_STOCK", page: 1, limit: 20 },
  );

  // Normal: DIRECT_USE + batchNo=1 + include=items
  assert.deepEqual(
    validateSupplyOrderListQuery({
      orderType: "DIRECT_USE",
      batchNo: "1",
      include: "items",
    }),
    {
      orderType: "DIRECT_USE",
      batchNo: 1,
      include: "items",
      page: 1,
      limit: 20,
    },
  );

  // Normal: batchNo=2
  assert.equal(validateSupplyOrderListQuery({ batchNo: "2" }).batchNo, 2);

  // Boundary: limit=1 and limit=100
  assert.equal(validateSupplyOrderListQuery({ limit: "1" }).limit, 1);
  assert.equal(validateSupplyOrderListQuery({ limit: "100" }).limit, 100);

  // Abnormal: invalid orderType, batchNo out of range, invalid include, limit > 100
  assert.throws(
    () => validateSupplyOrderListQuery({ orderType: "FROZEN" }),
    RequestValidationError,
  );
  assert.throws(
    () => validateSupplyOrderListQuery({ batchNo: "3" }),
    RequestValidationError,
  );
  assert.throws(
    () => validateSupplyOrderListQuery({ batchNo: "0" }),
    RequestValidationError,
  );
  assert.throws(
    () => validateSupplyOrderListQuery({ include: "all" }),
    RequestValidationError,
  );
  assert.throws(
    () => validateSupplyOrderListQuery({ limit: "101" }),
    RequestValidationError,
  );
});

void test("validateSupplyOrderDetailParams: normal UUID vs abnormal ID", () => {
  assert.deepEqual(validateSupplyOrderDetailParams({ id: ORDER_ID }), {
    id: ORDER_ID,
  });
  assert.throws(
    () => validateSupplyOrderDetailParams({ id: "not-a-uuid" }),
    RequestValidationError,
  );
});

// =============================================================================
// 3. ĐỒ TƯƠI 2 ĐỢT — Fresh Demand Query Validation
// =============================================================================
void test("validateFreshDemandQuery: normal batch 1 & 2, boundary, and abnormal", () => {
  // Normal: Batch 1 and Batch 2
  assert.deepEqual(
    validateFreshDemandQuery({ date: "2026-11-27", batchNo: "1" }),
    { date: "2026-11-27", batchNo: 1 },
  );
  assert.deepEqual(
    validateFreshDemandQuery({ date: "2026-11-27", batchNo: "2" }),
    { date: "2026-11-27", batchNo: 2 },
  );

  // Boundary: leap/end-of-month date
  assert.deepEqual(
    validateFreshDemandQuery({ date: "2024-02-29", batchNo: "1" }),
    { date: "2024-02-29", batchNo: 1 },
  );

  // Abnormal: invalid format, invalid month, invalid batchNo, missing date
  assert.throws(
    () => validateFreshDemandQuery({ date: "27/11/2026", batchNo: "1" }),
    RequestValidationError,
  );
  assert.throws(
    () => validateFreshDemandQuery({ date: "2026-13-01", batchNo: "1" }),
    RequestValidationError,
  );
  assert.throws(
    () => validateFreshDemandQuery({ date: "2026-11-27", batchNo: "3" }),
    RequestValidationError,
  );
  assert.throws(
    () => validateFreshDemandQuery({ batchNo: "1" }),
    RequestValidationError,
  );
});

// =============================================================================
// 4. SUPPLY ORDER SERVICE — School List & Detail (Dry & Fresh 2-Batch)
// =============================================================================
void test("supplyOrderService.getAll: school lists DRY_STOCK and DIRECT_USE batch 2 with items", async () => {
  const now = new Date("2026-11-27T01:00:00.000Z");
  const mockRepo = {
    connect: () => Promise.reject(new Error("should not connect")),
    list: () =>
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
        },
      ]),
    listWithItems: () =>
      Promise.resolve([
        {
          id: ORDER_ID,
          requestNo: "YC-TUOI-002",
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
          note: "Giao dot 2",
          Supplier: { name: "NCC Rau Sach", phone: "0901234567" },
          supplyRequestItems: [
            {
              id: "00000000-0000-4000-8000-000000000501",
              ingredientEntryId: ENTRY_ID,
              requestedQuantity: makeDecimalLike("15.5"),
              sampleTopUpQuantity: makeDecimalLike("0"),
              carryOverQuantity: makeDecimalLike("0.5"),
              sampleCompensationQuantity: makeDecimalLike("0.2"),
              unit: "kg",
              note: null,
              IngredientEntry: {
                handlingType: "DIRECT_USE",
                Ingredient: { name: "Cai xanh" },
              },
            },
          ],
        },
      ]),
  } as unknown as SupplyOrderRepository;

  const service = createSupplyOrderService(mockRepo);
  const principal = makeSchoolIngredientManager();

  // Normal: DRY_STOCK list without items
  const dryResult = await service.getAll(
    { page: 1, limit: 20, orderType: "DRY_STOCK" },
    principal,
  );
  assert.equal(dryResult.items.length, 1);
  assert.equal(dryResult.items[0].orderType, "DRY_STOCK");
  assert.equal(dryResult.items[0].batchLabel, null);

  // Normal: DIRECT_USE Batch 2 with include=items
  const freshResult = await service.getAll(
    {
      page: 1,
      limit: 20,
      orderType: "DIRECT_USE",
      batchNo: 2,
      include: "items",
    },
    principal,
  );
  assert.equal(freshResult.items.length, 1);
  const freshOrder = freshResult.items[0] as {
    batchLabel: string | null;
    items: Array<{
      carryOverQuantity?: string;
      sampleCompensationQuantity?: string;
    }>;
  };
  assert.equal(freshOrder.batchLabel, "Đợt 2");
  assert.equal(freshOrder.items[0].carryOverQuantity, "0.5");
  assert.equal(freshOrder.items[0].sampleCompensationQuantity, "0.2");

  // Abnormal: School passing status filter is rejected with 400
  await assert.rejects(
    () => service.getAll({ page: 1, limit: 20, status: "SENT" }, principal),
    (err: unknown) => err instanceof HttpError && err.statusCode === 400,
  );
});

void test("supplyOrderService.getDetail: enforces permission and 404 when missing", async () => {
  const mockRepo = {
    connect: () => Promise.reject(new Error("should not connect")),
    findDetailForSchool: () => Promise.resolve(null),
  } as unknown as SupplyOrderRepository;

  const service = createSupplyOrderService(mockRepo);

  // Abnormal: missing permission -> 403
  await assert.rejects(
    () => service.getDetail({ id: ORDER_ID }, makeSchoolIngredientManager([])),
    (err: unknown) => err instanceof HttpError && err.statusCode === 403,
  );

  // Abnormal: not found -> 404
  await assert.rejects(
    () => service.getDetail({ id: ORDER_ID }, makeSchoolIngredientManager()),
    (err: unknown) => err instanceof HttpError && err.statusCode === 404,
  );
});
