/**
 * Unit test — Report5.1 sheet "sendOrder" (luồng 5: Tạo yêu cầu nhập hàng).
 * Hàm: supplier-onboarding.service → createOrderIntakeService().sendOrder
 * API: POST /supply-requests/:id/send (Ban QL NL gửi đơn nháp cho NCC theo hợp đồng).
 * Params/body đi qua validateOrderSendParams / validateOrderSendBody như controller thật.
 * Mỗi test() là một UTCID trong sheet.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Prisma } from "../src/generated/prisma/client";
import { schoolToday } from "../src/modules/supplier-onboarding/supplier-onboarding.rules";
import { createOrderIntakeService } from "../src/modules/supplier-onboarding/supplier-onboarding.service";
import { supplierOrderRepository } from "../src/modules/supplier-onboarding/supplier-onboarding.repository";
import {
  validateOrderSendBody,
  validateOrderSendParams,
} from "../src/modules/supplier-onboarding/supplier-onboarding.validation";
import type { AuthPrincipal } from "../src/types/auth";
import { HttpError } from "../src/utils/http-error";
import { RequestValidationError } from "../src/utils/request-validation";

const SCHOOL_ID = "00000000-0000-4000-8000-000000000101";
const SUPPLIER_ID = "00000000-0000-4000-8000-000000000201";
const OTHER_SUPPLIER_ID = "00000000-0000-4000-8000-000000000202";
const CONTRACT_ID = "00000000-0000-4000-8000-000000000301";
const ORDER_ID = "00000000-0000-4000-8000-000000000401";
const WEEK_ID = "00000000-0000-4000-8000-000000000601";
const INGREDIENT_ID = "00000000-0000-4000-8000-000000000701";
const DAY = 86_400_000;

const today = schoolToday();
const tomorrow = new Date(today.getTime() + DAY);
const yesterday = new Date(today.getTime() - DAY);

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

type OrderSetup = {
  status?: string;
  contractId?: string | null;
  supplierId?: string;
  orderType?: "DIRECT_USE" | "DRY_STOCK";
  batchNo?: 1 | 2 | null;
  weekId?: string | null;
  deliveryDate?: Date | null;
  noItems?: boolean;
  /** Nguyên liệu đã ngừng hoạt động. */
  inactiveIngredient?: boolean;
};

type Setup = {
  order?: OrderSetup;
  /** findOwner không thấy đơn của trường. */
  noOwner?: boolean;
  /** Không có hợp đồng còn liên kết, đã kích hoạt. */
  noContract?: boolean;
  /** Mốc "Nhận đơn hàng đợt 1" (HH:mm giờ VN). */
  batch1Receipt?: string;
  now?: Date;
  paused?: boolean;
};

function makeService(setup: Setup = {}) {
  const calls = { sent: [] as string[], guards: 0 };
  const o = setup.order ?? {};
  const tx = {
    schoolProcessWindow: {
      findFirst: ({ where }: { where: { process: string } }) =>
        Promise.resolve(
          setup.batch1Receipt && where.process === "DELIVERY_RECEIPT_BATCH_1"
            ? {
                timeOfDay: new Date(
                  `1970-01-01T${setup.batch1Receipt}:00.000Z`,
                ),
              }
            : null,
        ),
    },
  } as unknown as Prisma.TransactionClient;
  const service = createOrderIntakeService({
    ...(setup.now ? { now: () => setup.now! } : {}),
    write: (_principal, _supplierId, operation) =>
      operation(tx, bqlNl, SCHOOL_ID),
    guard: {
      assertAccess: () => {
        calls.guards++;
        return setup.paused
          ? Promise.reject(
              new HttpError(409, "Trường đang tạm dừng bán trú, không gửi đơn"),
            )
          : Promise.resolve(bqlNl);
      },
    },
    repository: {
      ...supplierOrderRepository,
      findOwner: () =>
        Promise.resolve(setup.noOwner ? null : { supplierId: SUPPLIER_ID }),
      findOrderForSend: () =>
        Promise.resolve({
          id: ORDER_ID,
          supplierId: o.supplierId ?? SUPPLIER_ID,
          status: o.status ?? "DRAFT",
          contractId: o.contractId ?? null,
          orderType: o.orderType ?? "DRY_STOCK",
          batchNo: o.batchNo ?? null,
          weekId: o.weekId ?? null,
          requestedDeliveryDate:
            o.deliveryDate === undefined ? tomorrow : o.deliveryDate,
          supplyRequestItems: o.noItems
            ? []
            : [
                {
                  id: "item-1",
                  IngredientEntry: {
                    schoolId: SCHOOL_ID,
                    status: "ACTIVE",
                    ingredientId: INGREDIENT_ID,
                    Ingredient: {
                      status: o.inactiveIngredient ? "INACTIVE" : "ACTIVE",
                      supplierId: SUPPLIER_ID,
                    },
                  },
                },
              ],
        } as never),
      findEligibleContract: () =>
        Promise.resolve(
          setup.noContract
            ? null
            : ({
                id: CONTRACT_ID,
                number: "HD-01",
                signedOn: yesterday,
                startsOn: yesterday,
                endsOn: new Date(today.getTime() + 365 * DAY),
                exemptionNote: null,
                documents: [{ kind: "SIGNED_CONTRACT" }],
                certification: {
                  status: "ACTIVE",
                  issuedDate: yesterday,
                  expiryDate: new Date(today.getTime() + 365 * DAY),
                },
                items: [
                  {
                    ingredientId: INGREDIENT_ID,
                    ingredient: { status: "ACTIVE" },
                  },
                ],
                snapshot: { number: "HD-01" },
              } as never),
        ),
      markSent: (_tx, id, contractId) => {
        calls.sent.push(id);
        return Promise.resolve({ id, status: "SENT", contractId } as never);
      },
    },
  });
  return { service, calls };
}

const send = (service: ReturnType<typeof makeService>["service"]) =>
  service.sendOrder(
    bqlNl,
    validateOrderSendParams({ id: ORDER_ID }),
    validateOrderSendBody({ contractId: CONTRACT_ID }),
  );

/** Hạn giờ giao Đợt 1 (06:00 giờ VN) của ngày giao `date`. */
const batch1Due = (date: Date) => new Date(date.getTime() - 60 * 60 * 1000);

// ---------- Normal ----------

void test("UTCID01 gửi đơn nháp đồ lưu kho cho NCC theo hợp đồng còn hiệu lực", async () => {
  const { service, calls } = makeService();
  assert.deepEqual(await send(service), {
    id: ORDER_ID,
    status: "SENT",
    contractId: CONTRACT_ID,
  });
  assert.deepEqual(calls.sent, [ORDER_ID]);
});

void test("UTCID02 gửi lại đơn đã gửi cùng hợp đồng: trả kết quả cũ, không gửi lần hai", async () => {
  const { service, calls } = makeService({
    order: { status: "SENT", contractId: CONTRACT_ID },
  });
  assert.deepEqual(await send(service), {
    id: ORDER_ID,
    status: "SENT",
    contractId: CONTRACT_ID,
  });
  assert.equal(calls.sent.length, 0);
  assert.equal(calls.guards, 0);
});

void test("UTCID03 đơn Đợt 1 thuộc yêu cầu theo tuần không bị chặn bởi giờ giao theo ngày", async () => {
  const { service, calls } = makeService({
    order: { orderType: "DIRECT_USE", batchNo: 1, weekId: WEEK_ID },
    batch1Receipt: "06:00",
    now: new Date(batch1Due(tomorrow).getTime() + 60_000),
  });
  assert.equal((await send(service)).status, "SENT");
  assert.deepEqual(calls.sent, [ORDER_ID]);
});

// ---------- Boundary ----------

void test("UTCID04 gửi đơn có ngày giao là hôm nay (biên dưới ngày giao)", async () => {
  const { service } = makeService({ order: { deliveryDate: today } });
  assert.equal((await send(service)).status, "SENT");
});

void test("UTCID05 gửi đơn Đợt 1 theo ngày đúng giờ giao Đợt 1 vẫn được", async () => {
  const { service } = makeService({
    order: { orderType: "DIRECT_USE", batchNo: 1 },
    batch1Receipt: "06:00",
    now: batch1Due(tomorrow),
  });
  assert.equal((await send(service)).status, "SENT");
});

// ---------- Abnormal ----------

void test("UTCID06 từ chối contractId không phải UUID", () => {
  assert.throws(
    () => validateOrderSendBody({ contractId: "HD-01" }),
    (error: unknown) =>
      error instanceof RequestValidationError &&
      error.fields.some((issue) => issue.field === "contractId"),
  );
});

void test("UTCID07 từ chối đơn không thuộc trường", async () => {
  const { service } = makeService({ noOwner: true });
  await assert.rejects(() => send(service), {
    statusCode: 404,
    message: "Không tìm thấy đơn đặt hàng của trường.",
  });
});

void test("UTCID08 từ chối khi NCC của đơn đã thay đổi so với lúc kiểm tra", async () => {
  const { service } = makeService({
    order: { supplierId: OTHER_SUPPLIER_ID },
  });
  await assert.rejects(() => send(service), {
    statusCode: 404,
    message: "Không tìm thấy đơn đặt hàng của trường.",
  });
});

void test("UTCID09 từ chối đơn không còn ở trạng thái nháp", async () => {
  const { service, calls } = makeService({ order: { status: "CANCELLED" } });
  await assert.rejects(() => send(service), {
    statusCode: 409,
    message: "Đơn chưa ở trạng thái nháp hoặc thiếu ngày giao/nguyên liệu.",
  });
  assert.equal(calls.sent.length, 0);
});

void test("UTCID10 từ chối đơn nháp không có dòng nguyên liệu", async () => {
  const { service } = makeService({ order: { noItems: true } });
  await assert.rejects(() => send(service), {
    statusCode: 409,
    message: "Đơn chưa ở trạng thái nháp hoặc thiếu ngày giao/nguyên liệu.",
  });
});

void test("UTCID11 từ chối gửi đơn Đợt 1 theo ngày sau giờ giao Đợt 1", async () => {
  const { service, calls } = makeService({
    order: { orderType: "DIRECT_USE", batchNo: 1 },
    batch1Receipt: "06:00",
    now: new Date(batch1Due(tomorrow).getTime() + 60_000),
  });
  await assert.rejects(() => send(service), {
    statusCode: 409,
    message: /^Đã qua giờ giao Đợt 1/,
  });
  assert.equal(calls.sent.length, 0);
});

void test("UTCID12 từ chối khi NCC không còn liên kết hoặc chưa có hợp đồng kích hoạt", async () => {
  const { service } = makeService({ noContract: true });
  await assert.rejects(() => send(service), {
    statusCode: 409,
    message: "NCC phải đang liên kết và có hợp đồng được kích hoạt.",
  });
});

void test("UTCID13 từ chối đơn có ngày giao đã qua", async () => {
  const { service } = makeService({ order: { deliveryDate: yesterday } });
  await assert.rejects(() => send(service), {
    statusCode: 409,
    message: /Ngày giao dự kiến đã qua\./,
  });
});

void test("UTCID14 từ chối đơn có nguyên liệu đã ngừng hoạt động", async () => {
  const { service } = makeService({ order: { inactiveIngredient: true } });
  await assert.rejects(() => send(service), {
    statusCode: 409,
    message: "Có nguyên liệu ngoài phạm vi hợp đồng hoặc đã ngừng hoạt động.",
  });
});

void test("UTCID15 từ chối khi trường đang tạm dừng bán trú", async () => {
  const { service, calls } = makeService({ paused: true });
  await assert.rejects(() => send(service), {
    statusCode: 409,
    message: /tạm dừng/,
  });
  assert.equal(calls.sent.length, 0);
});
