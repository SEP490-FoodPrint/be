import assert from "node:assert/strict";
import { test } from "node:test";
import express, { type RequestHandler } from "express";
import { ORG_TYPES, ROLES } from "../src/constants/roles";
import {
  globalErrorHandler,
  notFoundHandler,
} from "../src/middlewares/error.middleware";
import { createIngredientRouter } from "../src/modules/ingredient/ingredient.routes";
import { createIngredientService } from "../src/modules/ingredient/ingredient.service";
import type { IngredientRepository } from "../src/modules/ingredient/ingredient.repository";
import { createSupplyOrderRouter } from "../src/modules/supply-order/supply-order.routes";
import { createSupplyOrderService } from "../src/modules/supply-order/supply-order.service";
import type { SupplyOrderRepository } from "../src/modules/supply-order/supply-order.repository";
import { createDeliveryRouter } from "../src/modules/delivery/delivery.routes";
import { createDeliveryService } from "../src/modules/delivery/delivery.service";
import type { AuthPrincipal } from "../src/types/auth";
import { startHttp } from "./helpers/http";

const SCHOOL_ID = "00000000-0000-4000-8000-000000000101";
const SUPPLIER_ID = "00000000-0000-4000-8000-000000000201";
const INGREDIENT_ID = "00000000-0000-4000-8000-000000000301";
const ORDER_DRY_ID = "00000000-0000-4000-8000-000000000401";
const ORDER_FRESH_1_ID = "00000000-0000-4000-8000-000000000402";
const ORDER_FRESH_2_ID = "00000000-0000-4000-8000-000000000403";
const ENTRY_ID = "00000000-0000-4000-8000-000000000501";

function decimal(val: string) {
  const num = Number(val);
  return {
    toString: () => val,
    gt: (other: number) => num > other,
  };
}

function schoolPrincipal(
  permissions: string[] = [
    "ingredient.view",
    "supply_request.view",
    "supply_request.create",
    "delivery.view",
  ],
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

function buildTestApp(getPrincipal: () => AuthPrincipal) {
  const now = new Date("2026-11-27T02:00:00.000Z");

  const ingredientRepo = {
    listLegacy: () =>
      Promise.resolve([
        {
          id: INGREDIENT_ID,
          supplierId: SUPPLIER_ID,
          name: "Gạo tám thơm",
          description: "Gạo lưu kho dài ngày",
          defaultUnit: "kg",
          status: "ACTIVE",
          createdAt: now,
          updatedAt: now,
          Supplier: { id: SUPPLIER_ID, name: "NCC Lương Thực A" },
          ingredientCategory: { categoryName: "Lương thực khô" },
        },
      ]),
    list: () =>
      Promise.resolve([
        {
          id: INGREDIENT_ID,
          supplierId: SUPPLIER_ID,
          name: "Gạo tám thơm",
          description: "Gạo lưu kho dài ngày",
          defaultUnit: "kg",
          status: "ACTIVE",
          createdAt: now,
          updatedAt: now,
          Supplier: { id: SUPPLIER_ID, name: "NCC Lương Thực A" },
          ingredientCategory: { categoryName: "Lương thực khô" },
        },
      ]),
  } as unknown as IngredientRepository;

  const dryOrder = {
    id: ORDER_DRY_ID,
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
    note: "Nhập kho khô tháng 12",
    Supplier: { name: "NCC Lương Thực A", phone: "0901112222" },
    supplyRequestItems: [
      {
        id: "00000000-0000-4000-8000-000000000601",
        ingredientEntryId: ENTRY_ID,
        requestedQuantity: decimal("100"),
        sampleTopUpQuantity: decimal("0"),
        carryOverQuantity: decimal("0"),
        sampleCompensationQuantity: decimal("0"),
        unit: "kg",
        note: null,
        IngredientEntry: {
          handlingType: "DRY_STOCK",
          Ingredient: { name: "Gạo tám thơm" },
        },
      },
    ],
  };

  const freshBatch1Order = {
    id: ORDER_FRESH_1_ID,
    requestNo: "YC-TUOI-D1",
    schoolId: SCHOOL_ID,
    supplierId: SUPPLIER_ID,
    status: "SENT",
    orderType: "DIRECT_USE",
    batchNo: 1,
    acceptedAt: null,
    createdAt: now,
    updatedAt: now,
    requestedDeliveryDate: new Date("2026-11-28T00:00:00.000Z"),
    sentAt: now,
    note: "Đợt 1 (50% suất tối đa)",
    Supplier: { name: "NCC Thực Phẩm Tươi", phone: "0903334444" },
    supplyRequestItems: [
      {
        id: "00000000-0000-4000-8000-000000000602",
        ingredientEntryId: ENTRY_ID,
        requestedQuantity: decimal("25"),
        sampleTopUpQuantity: decimal("0"),
        carryOverQuantity: decimal("0"),
        sampleCompensationQuantity: decimal("0"),
        unit: "kg",
        note: null,
        IngredientEntry: {
          handlingType: "DIRECT_USE",
          Ingredient: { name: "Thịt heo nạc" },
        },
      },
    ],
  };

  const freshBatch2Order = {
    ...freshBatch1Order,
    id: ORDER_FRESH_2_ID,
    requestNo: "YC-TUOI-D2",
    batchNo: 2,
    note: "Đợt 2 (Cân đối sĩ số)",
    supplyRequestItems: [
      {
        ...freshBatch1Order.supplyRequestItems[0],
        id: "00000000-0000-4000-8000-000000000603",
        requestedQuantity: decimal("28.5"),
        carryOverQuantity: decimal("0.5"),
        sampleCompensationQuantity: decimal("0.2"),
      },
    ],
  };

  const allOrders = [dryOrder, freshBatch1Order, freshBatch2Order];

  const supplyOrderRepo = {
    connect: () => Promise.reject(new Error("no real DB needed")),
    list: (query: { orderType?: string; batchNo?: number }) =>
      Promise.resolve(
        allOrders.filter(
          (o) =>
            (!query.orderType || o.orderType === query.orderType) &&
            (!query.batchNo || o.batchNo === query.batchNo),
        ),
      ),
    listWithItems: (query: { orderType?: string; batchNo?: number }) =>
      Promise.resolve(
        allOrders.filter(
          (o) =>
            (!query.orderType || o.orderType === query.orderType) &&
            (!query.batchNo || o.batchNo === query.batchNo),
        ),
      ),
    findDetailForSchool: (id: string) => {
      const found = allOrders.find((o) => o.id === id);
      if (!found) return Promise.resolve(null);
      return Promise.resolve({
        ...found,
        acceptedByUserId: null,
        _count: { deliveries: 0 },
        School: {
          name: "Trường Tiểu học FoodPrint",
          cookingMode: "SEPARATE_BY_LOT",
        },
      });
    },
  } as unknown as SupplyOrderRepository;

  const deliveryReader = () =>
    Promise.resolve([
      {
        id: "00000000-0000-4000-8000-000000000701",
        deliveryNo: "DN-KHO-001",
        supplyRequestId: ORDER_DRY_ID,
        SupplyRequest: {
          requestNo: "YC-KHO-001",
          orderType: "DRY_STOCK",
          batchNo: null,
          requestedDeliveryDate: new Date("2026-11-29T00:00:00.000Z"),
          note: "Đơn tiếp nhận đồ khô",
        },
        supplierId: SUPPLIER_ID,
        Supplier: { name: "NCC Lương Thực A", phone: "0901112222" },
        status: "RECEIVED",
        preparationStage: null,
        vehiclePlate: "29C-12345",
        expectedArrivalAt: now,
        arrivedAt: now,
        receivedAt: now,
        note: "Đã nhận đủ hàng",
        deliveryApprovals: [],
        deliveryItems: [
          {
            id: "00000000-0000-4000-8000-000000000702",
            actualQuantity: decimal("100"),
            sampleTopUpQuantity: decimal("0"),
            unit: "kg",
            note: null,
            SupplyRequestItem: {
              requestedQuantity: decimal("100"),
              IngredientEntry: {
                handlingType: "DRY_STOCK",
                Ingredient: { name: "Gạo tám thơm" },
              },
            },
            Ingredient: { name: "Gạo tám thơm" },
            IngredientEntry: { handlingType: "DRY_STOCK" },
          },
        ],
        createdAt: now,
        updatedAt: now,
      },
    ]);

  const authHandler: RequestHandler = (req, _res, next) => {
    req.auth = getPrincipal();
    next();
  };

  const app = express();
  app.use(express.json());
  app.use(
    "/api/ingredients",
    createIngredientRouter(
      createIngredientService(ingredientRepo),
      authHandler,
    ),
  );
  app.use(
    "/api/supply-requests",
    createSupplyOrderRouter(
      createSupplyOrderService(supplyOrderRepo),
      authHandler,
    ),
  );
  app.use(
    "/api/deliveries",
    createDeliveryRouter(
      createDeliveryService(deliveryReader as never),
      authHandler,
    ),
  );
  app.use(notFoundHandler);
  app.use(globalErrorHandler);
  return app;
}

void test("HTTP Integration: Ingredient Catalog, Dry Stock Orders, and Fresh 2-Batch Orders", async () => {
  let currentPrincipal = schoolPrincipal();
  const app = buildTestApp(() => currentPrincipal);
  const http = await startHttp(app);

  try {
    // 1. Xem danh mục nguyên liệu (200)
    const catalogRes = await http.request("/api/ingredients?page=1&limit=20");
    assert.equal(catalogRes.status, 200);
    const catalogBody = catalogRes.body as {
      success: boolean;
      data: { items: Array<{ name: string; defaultUnit: string }> };
    };
    assert.equal(catalogBody.success, true);
    assert.equal(catalogBody.data.items[0].name, "Gạo tám thơm");

    // 2. Không có quyền xem danh mục -> 403
    currentPrincipal = schoolPrincipal([]);
    const forbiddenRes = await http.request("/api/ingredients");
    assert.equal(forbiddenRes.status, 403);

    // Khôi phục quyền
    currentPrincipal = schoolPrincipal();

    // 3. Đồ lưu kho (DRY_STOCK): xem danh sách kèm items -> 200
    const dryRes = await http.request(
      "/api/supply-requests?orderType=DRY_STOCK&include=items",
    );
    assert.equal(dryRes.status, 200);
    const dryBody = dryRes.body as {
      success: boolean;
      data: { items: Array<{ orderType: string; requestNo: string }> };
    };
    assert.equal(dryBody.data.items.length, 1);
    assert.equal(dryBody.data.items[0].orderType, "DRY_STOCK");
    assert.equal(dryBody.data.items[0].requestNo, "YC-KHO-001");

    // 4. Đồ tươi (DIRECT_USE) Đợt 1 và Đợt 2 -> 200
    const fresh1Res = await http.request(
      "/api/supply-requests?orderType=DIRECT_USE&batchNo=1&include=items",
    );
    assert.equal(fresh1Res.status, 200);
    const fresh1Body = fresh1Res.body as {
      data: { items: Array<{ batchNo: number; batchLabel: string }> };
    };
    assert.equal(fresh1Body.data.items.length, 1);
    assert.equal(fresh1Body.data.items[0].batchNo, 1);
    assert.equal(fresh1Body.data.items[0].batchLabel, "Đợt 1");

    const fresh2Res = await http.request(
      "/api/supply-requests?orderType=DIRECT_USE&batchNo=2&include=items",
    );
    assert.equal(fresh2Res.status, 200);
    const fresh2Body = fresh2Res.body as {
      data: {
        items: Array<{
          batchNo: number;
          batchLabel: string;
          items: Array<{ carryOverQuantity?: string }>;
        }>;
      };
    };
    assert.equal(fresh2Body.data.items[0].batchNo, 2);
    assert.equal(fresh2Body.data.items[0].batchLabel, "Đợt 2");
    assert.equal(fresh2Body.data.items[0].items[0].carryOverQuantity, "0.5");

    // 5. Xem chi tiết đơn & trường hợp không tồn tại (404)
    const detailRes = await http.request(
      `/api/supply-requests/${ORDER_DRY_ID}`,
    );
    assert.equal(detailRes.status, 200);

    const notFoundRes = await http.request(
      "/api/supply-requests/00000000-0000-4000-8000-000000000999",
    );
    assert.equal(notFoundRes.status, 404);

    // 6. Validate lỗi HTTP 400 (batchNo=3, hoặc school truyền status=SENT)
    const badBatchRes = await http.request(
      "/api/supply-requests/fresh-demand?date=2026-11-27&batchNo=3",
    );
    assert.equal(badBatchRes.status, 400);

    const badStatusRes = await http.request("/api/supply-requests?status=SENT");
    assert.equal(badStatusRes.status, 400);

    // 7. Xem đơn tiếp nhận nguyên liệu (/api/deliveries) -> 200
    const deliveriesRes = await http.request("/api/deliveries?page=1&limit=20");
    assert.equal(deliveriesRes.status, 200);
    const deliveriesBody = deliveriesRes.body as {
      success: boolean;
      data: {
        items: Array<{
          deliveryNo: string;
          orderType: string;
          status: string;
        }>;
      };
    };
    assert.equal(deliveriesBody.success, true);
    assert.equal(deliveriesBody.data.items.length, 1);
    assert.equal(deliveriesBody.data.items[0].deliveryNo, "DN-KHO-001");
    assert.equal(deliveriesBody.data.items[0].orderType, "DRY_STOCK");
  } finally {
    await http.close();
  }
});
