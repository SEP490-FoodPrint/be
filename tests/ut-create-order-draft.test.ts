/**
 * Unit test — Report5.1 sheet "createOrderDraft" (luồng 5: Tạo yêu cầu nhập hàng).
 * Hàm: supplier-onboarding.service → createOrderIntakeService().createOrderDraft
 * API: POST /supply-requests (Ban QL NL tạo đơn nháp đồ tươi Đợt 1/Đợt 2 hoặc đồ lưu kho).
 * Body đi qua orderPayload (orderDraftSchema) như controller thật.
 * Mỗi test() là một UTCID trong sheet.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Prisma } from "../src/generated/prisma/client";
import { createOrderIntakeService } from "../src/modules/supplier-onboarding/supplier-onboarding.service";
import { supplierOrderRepository } from "../src/modules/supplier-onboarding/supplier-onboarding.repository";
import { orderPayload } from "../src/modules/supplier-onboarding/supplier-onboarding.validation";
import type { AuthPrincipal } from "../src/types/auth";
import { HttpError } from "../src/utils/http-error";
import { RequestValidationError } from "../src/utils/request-validation";

const SCHOOL_ID = "00000000-0000-4000-8000-000000000101";
const SUPPLIER_ID = "00000000-0000-4000-8000-000000000201";
const ENTRY_ID = "00000000-0000-4000-8000-000000000501";
const ORDER_ID = "00000000-0000-4000-8000-000000000401";
const DELIVERY_DATE = "2026-11-21";

const bqlNl: AuthPrincipal = {
  id: "00000000-0000-4000-8000-000000000011",
  username: "bqlnl",
  fullName: "Ban quản lý nguyên liệu",
  roleId: "00000000-0000-4000-8000-000000000021",
  role: "INGREDIENT_MANAGEMENT_DEPARTMENT",
  orgType: "SCHOOL",
  schoolId: SCHOOL_ID,
  supplierId: null,
  communeFoodSafetyUnitId: null,
  permissions: ["supply_request.create", "supply_request.view"],
};

type Setup = {
  /** Loại nguyên liệu trong danh mục trường (DIRECT_USE = đồ tươi, DRY_STOCK = đồ lưu kho). */
  handlingType?: "DIRECT_USE" | "DRY_STOCK";
  /** findEntries trả về rỗng: nguyên liệu không thuộc trường / sai NCC. */
  noEntries?: boolean;
  batch1OrderMode?: "WEEKLY_AUTO" | "DAILY_MANUAL";
  /** Số đơn hệ thống đã tự gửi cùng ngày, cùng đợt. */
  autoSent?: number;
  /** Lớp chưa chốt điểm danh ngày giao (Đợt 2). */
  notFinalized?: string[];
  /** Trạng thái round Đợt 2 của ngày giao. */
  round2Status?: string;
  /** Mốc "Nhận đơn hàng đợt N" của BGH (HH:mm giờ VN). */
  windows?: Record<string, string>;
  now?: string;
  /** Lượng hệ thống tính cho đợt. */
  systemQuantity?: number;
  /** Trường đang tạm dừng bán trú: guard từ chối. */
  paused?: boolean;
};

function makeService(setup: Setup = {}) {
  const calls = {
    created: undefined as Record<string, unknown> | undefined,
    finalizedDays: [] as string[],
    entryReads: 0,
  };
  const tx = {
    school: {
      findUnique: () =>
        Promise.resolve({
          batch1OrderMode: setup.batch1OrderMode ?? "WEEKLY_AUTO",
        }),
    },
    supplyRequest: { count: () => Promise.resolve(setup.autoSent ?? 0) },
    supplyRound: {
      findUnique: () =>
        Promise.resolve(
          setup.round2Status ? { status: setup.round2Status } : null,
        ),
    },
    schoolProcessWindow: {
      findMany: () => Promise.resolve([]),
      findFirst: ({ where }: { where: { process: string } }) => {
        const time = setup.windows?.[where.process];
        return Promise.resolve(
          time ? { timeOfDay: new Date(`1970-01-01T${time}:00.000Z`) } : null,
        );
      },
    },
    class: {
      findMany: () =>
        Promise.resolve(
          (setup.notFinalized ?? []).map((name) => ({
            name,
            gradeId: null,
            dailyMealPortions: [],
          })),
        ),
    },
    weeklyMenu: {
      findMany: () =>
        Promise.resolve([
          {
            isSchoolWide: true,
            grades: [],
            menuDays: [
              {
                menuDayDishes: [
                  { mealType: "LUNCH", schoolMeal: { code: "LUNCH" } },
                ],
              },
            ],
          },
        ]),
    },
    schoolMeal: {
      findMany: () =>
        Promise.resolve([{ code: "LUNCH", sortOrder: 10, servingStart: null }]),
    },
  } as unknown as Prisma.TransactionClient;

  const service = createOrderIntakeService({
    ...(setup.now ? { now: () => new Date(setup.now!) } : {}),
    write: (_principal, _supplierId, operation) =>
      operation(tx, bqlNl, SCHOOL_ID),
    guard: {
      assertAccess: () =>
        setup.paused
          ? Promise.reject(
              new HttpError(409, "Trường đang tạm dừng bán trú, không tạo đơn"),
            )
          : Promise.resolve(bqlNl),
    },
    finalizeBatch1Meals: (_tx, _schoolId, date) => {
      calls.finalizedDays.push(date.toISOString().slice(0, 10));
      return Promise.resolve(0);
    },
    freshDemand: {
      load: (_tx, _schoolId, date, batchNo) =>
        Promise.resolve({
          date,
          batchNo,
          batch1Saved: true,
          schoolWide: true,
          grades: [],
          items: [
            {
              ingredientEntryId: ENTRY_ID,
              ingredientId: ENTRY_ID,
              name: "Thịt gà",
              unit: "kg",
              supplierId: SUPPLIER_ID,
              supplierName: "NCC Tươi",
              quantity: 12.5,
              carryOverQuantity: 0.5,
              sampleCompensationQuantity: 0.2,
              orderQuantity: setup.systemQuantity ?? 12,
              details: [],
            },
          ],
        }),
      saveBatch1: () => Promise.resolve(),
    },
    repository: {
      ...supplierOrderRepository,
      findEntries: () => {
        calls.entryReads++;
        return Promise.resolve(
          setup.noEntries
            ? []
            : ([
                {
                  id: ENTRY_ID,
                  handlingType: setup.handlingType ?? "DIRECT_USE",
                  Ingredient: { defaultUnit: "kg", name: "Thịt gà" },
                },
              ] as never),
        );
      },
      createDraft: (_tx, input) => {
        calls.created = input;
        return Promise.resolve({
          id: ORDER_ID,
          status: "DRAFT",
          requestNo: input.requestNo,
          orderType: input.orderType,
          batchNo: input.batchNo,
        } as never);
      },
    },
  });
  return { service, calls };
}

const freshBody = (batchNo: 1 | 2, quantity = 12) =>
  orderPayload({
    supplierId: SUPPLIER_ID,
    requestNo: `PN-20261121-000001-D${batchNo}`,
    orderType: "DIRECT_USE",
    batchNo,
    requestedDeliveryDate: DELIVERY_DATE,
    items: [{ ingredientEntryId: ENTRY_ID, quantity }],
  });

const dryBody = (extra: Record<string, unknown> = {}) => ({
  supplierId: SUPPLIER_ID,
  requestNo: "PN-KHO-20261121-01",
  orderType: "DRY_STOCK",
  requestedDeliveryDate: DELIVERY_DATE,
  items: [{ ingredientEntryId: ENTRY_ID, quantity: 25 }],
  ...extra,
});

/** Lấy danh sách field + message của lỗi validate. */
function validationIssues(value: unknown) {
  try {
    orderPayload(value);
  } catch (error) {
    if (error instanceof RequestValidationError) return error.fields;
    throw error;
  }
  return [];
}

const uuid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

// ---------- Normal ----------

void test("UTCID01 tạo đơn nháp đồ lưu kho (DRY_STOCK) hợp lệ", async () => {
  const { service, calls } = makeService({ handlingType: "DRY_STOCK" });
  const result = await service.createOrderDraft(bqlNl, orderPayload(dryBody()));
  assert.deepEqual(result, {
    id: ORDER_ID,
    status: "DRAFT",
    requestNo: "PN-KHO-20261121-01",
    orderType: "DRY_STOCK",
    batchNo: null,
  });
  assert.equal(
    (calls.created?.items as { unit: string }[])[0].unit,
    "kg",
    "đơn vị lấy theo danh mục nguyên liệu",
  );
});

void test("UTCID02 tạo đơn Đợt 1 đồ tươi theo ngày (trường chọn xác nhận từng ngày) và chốt bữa sáng ngày giao", async () => {
  const { service, calls } = makeService({ batch1OrderMode: "DAILY_MANUAL" });
  const result = await service.createOrderDraft(bqlNl, freshBody(1));
  assert.equal(result.status, "DRAFT");
  assert.equal(result.orderType, "DIRECT_USE");
  assert.equal(result.batchNo, 1);
  assert.deepEqual(calls.finalizedDays, [DELIVERY_DATE]);
});

void test("UTCID03 tạo đơn Đợt 2 khi mọi lớp đã chốt, lưu phần chuyển tiếp và bù lưu mẫu", async () => {
  const { service, calls } = makeService();
  const result = await service.createOrderDraft(bqlNl, freshBody(2));
  assert.equal(result.batchNo, 2);
  const [item] = calls.created?.items as {
    carryOverQuantity: number;
    sampleCompensationQuantity: number;
  }[];
  assert.equal(item.carryOverQuantity, 0.5);
  assert.equal(item.sampleCompensationQuantity, 0.2);
});

// ---------- Boundary ----------

void test("UTCID04 chấp nhận đơn có đúng 100 dòng nguyên liệu (biên trên)", () => {
  const items = Array.from({ length: 100 }, (_, i) => ({
    ingredientEntryId: uuid(1000 + i),
    quantity: 1,
  }));
  const body = orderPayload(dryBody({ items }));
  assert.equal(body.items.length, 100);
});

void test("UTCID05 tạo Đợt 1 đúng giờ giao Đợt 1 (06:00) vẫn được", async () => {
  const { service } = makeService({
    batch1OrderMode: "DAILY_MANUAL",
    windows: { DELIVERY_RECEIPT_BATCH_1: "06:00" },
    now: "2026-11-20T23:00:00.000Z", // 06:00 ngày 21/11 giờ VN
  });
  const result = await service.createOrderDraft(bqlNl, freshBody(1));
  assert.equal(result.status, "DRAFT");
});

void test("UTCID06 từ chối mã yêu cầu dài 81 ký tự (vượt tối đa 80)", () => {
  assert.equal(
    validationIssues(dryBody({ requestNo: "A".repeat(80) })).length,
    0,
  );
  const issues = validationIssues(dryBody({ requestNo: "A".repeat(81) }));
  assert.ok(issues.some((issue) => issue.field === "requestNo"));
});

// ---------- Abnormal: validate body ----------

void test("UTCID07 từ chối đơn không có dòng nguyên liệu nào", () => {
  const issues = validationIssues(dryBody({ items: [] }));
  assert.ok(
    issues.some(
      (issue) =>
        issue.field === "items" &&
        issue.message === "Đơn phải có từ 1 đến 100 dòng nguyên liệu",
    ),
  );
});

void test("UTCID08 từ chối đơn đồ tươi không chọn đợt giao", () => {
  const issues = validationIssues(dryBody({ orderType: "DIRECT_USE" }));
  assert.ok(
    issues.some(
      (issue) =>
        issue.field === "batchNo" &&
        issue.message === "Đơn đồ tươi phải chọn Đợt 1 hoặc Đợt 2",
    ),
  );
});

void test("UTCID09 từ chối đơn đồ lưu kho có chọn đợt giao", () => {
  const issues = validationIssues(dryBody({ batchNo: 1 }));
  assert.ok(issues.some((issue) => issue.field === "batchNo"));
});

void test("UTCID10 từ chối đơn lặp cùng một nguyên liệu", () => {
  const issues = validationIssues(
    dryBody({
      items: [
        { ingredientEntryId: ENTRY_ID, quantity: 1 },
        { ingredientEntryId: ENTRY_ID, quantity: 2 },
      ],
    }),
  );
  assert.ok(
    issues.some(
      (issue) =>
        issue.field === "items" &&
        issue.message === "Không lặp nguyên liệu trong đơn",
    ),
  );
});

// ---------- Abnormal: nghiệp vụ ----------

void test("UTCID11 từ chối nguyên liệu không thuộc trường hoặc sai nhà cung cấp", async () => {
  const { service, calls } = makeService({ noEntries: true });
  await assert.rejects(
    () => service.createOrderDraft(bqlNl, orderPayload(dryBody())),
    {
      statusCode: 400,
      message: "Nguyên liệu phải thuộc trường và đúng nhà cung cấp.",
    },
  );
  assert.equal(calls.created, undefined);
});

void test("UTCID12 từ chối nguyên liệu đồ lưu kho trong đơn đồ tươi", async () => {
  const { service } = makeService({
    handlingType: "DRY_STOCK",
    batch1OrderMode: "DAILY_MANUAL",
  });
  await assert.rejects(() => service.createOrderDraft(bqlNl, freshBody(1)), {
    statusCode: 400,
    message: "Thịt gà không phải Đồ tươi.",
  });
});

void test("UTCID13 từ chối tạo tay khi hệ thống đã tự gửi đơn đợt đó trong ngày", async () => {
  const { service, calls } = makeService({
    batch1OrderMode: "DAILY_MANUAL",
    autoSent: 1,
  });
  await assert.rejects(() => service.createOrderDraft(bqlNl, freshBody(1)), {
    statusCode: 409,
    message:
      "Hệ thống đã tự gửi đơn Đợt 1 ngày này; theo dõi đơn ở danh sách đơn đặt hàng.",
  });
  assert.equal(calls.created, undefined);
});

void test("UTCID14 từ chối tạo Đợt 1 theo ngày khi trường chọn tự động theo tuần", async () => {
  const { service } = makeService({ batch1OrderMode: "WEEKLY_AUTO" });
  await assert.rejects(() => service.createOrderDraft(bqlNl, freshBody(1)), {
    statusCode: 409,
    message:
      'Đợt 1 đồ tươi tạo theo tuần: dùng "Tạo yêu cầu Đợt 1 theo tuần" ở màn Đồ tươi.',
  });
});

void test("UTCID15 từ chối tạo Đợt 1 sau giờ giao Đợt 1 (06:01) và không chốt bữa sáng", async () => {
  const { service, calls } = makeService({
    batch1OrderMode: "DAILY_MANUAL",
    windows: { DELIVERY_RECEIPT_BATCH_1: "06:00" },
    now: "2026-11-20T23:01:00.000Z", // 06:01 ngày 21/11 giờ VN
  });
  await assert.rejects(() => service.createOrderDraft(bqlNl, freshBody(1)), {
    statusCode: 409,
    message: /^Đã qua giờ giao Đợt 1/,
  });
  assert.deepEqual(calls.finalizedDays, []);
  assert.equal(calls.created, undefined);
});

void test("UTCID16 từ chối tạo Đợt 2 khi còn lớp chưa chốt điểm danh", async () => {
  const { service } = makeService({ notFinalized: ["1A"] });
  await assert.rejects(() => service.createOrderDraft(bqlNl, freshBody(2)), {
    statusCode: 409,
    message: "Còn 1 lớp chưa chốt: 1A",
  });
});

void test("UTCID17 từ chối tạo Đợt 2 khi hệ thống xác định Đợt 2 không cần đặt thêm", async () => {
  const { service } = makeService({ round2Status: "NOT_NEEDED" });
  await assert.rejects(() => service.createOrderDraft(bqlNl, freshBody(2)), {
    statusCode: 409,
    message: "Đợt 2 không cần đặt thêm hàng",
  });
});

void test("UTCID18 từ chối sửa số lượng khác lượng hệ thống tính cho đợt", async () => {
  const { service, calls } = makeService({
    batch1OrderMode: "DAILY_MANUAL",
    systemQuantity: 12,
  });
  await assert.rejects(
    () => service.createOrderDraft(bqlNl, freshBody(1, 15)),
    {
      statusCode: 400,
      message:
        "Số lượng Thịt gà phải đúng lượng hệ thống tính cho đợt (không được sửa)",
    },
  );
  assert.equal(calls.created, undefined);
});

void test("UTCID19 từ chối khi trường đang tạm dừng bán trú, không đọc nguyên liệu", async () => {
  const { service, calls } = makeService({ paused: true });
  await assert.rejects(
    () => service.createOrderDraft(bqlNl, orderPayload(dryBody())),
    { statusCode: 409, message: /tạm dừng/ },
  );
  assert.equal(calls.entryReads, 0);
  assert.equal(calls.created, undefined);
});
