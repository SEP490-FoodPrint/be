import { RequestValidationError } from "../src/utils/request-validation";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  activationDate,
  contractIssues,
  intervalsOverlap,
  schoolToday,
  validateDocument,
} from "../src/modules/supplier-onboarding/supplier-onboarding.rules";
import {
  activationPayload,
  contractPayload,
  listQuery,
  orderPayload,
} from "../src/modules/supplier-onboarding/supplier-onboarding.validation";
import {
  assertContractManager,
  createContractDraftService,
  createOrderIntakeService,
  nextContractNumber,
} from "../src/modules/supplier-onboarding/supplier-onboarding.service";
import { supplierOrderRepository } from "../src/modules/supplier-onboarding/supplier-onboarding.repository";
import type { Prisma } from "../src/generated/prisma/client";
import { HttpError } from "../src/utils/http-error";
import { testStaff } from "./helpers/authorization";

const id = "00000000-0000-4000-8000-000000000001";
const today = schoolToday();
const tomorrow = new Date(today.getTime() + 86400000);
const yesterday = new Date(today.getTime() - 86400000);
const complete = () => ({
  number: "HD-01",
  signedOn: yesterday,
  startsOn: yesterday,
  endsOn: tomorrow,
  exemptionNote: null,
  items: [{ id }],
  documents: [{ kind: "SIGNED_CONTRACT" }, { kind: "COMPLIANCE" }],
  certification: {
    status: "ACTIVE",
    issuedDate: yesterday,
    expiryDate: tomorrow,
  },
});

void test("school pause blocks draft creation and sending while SENT retries remain read-only", async () => {
  const schoolActor = { ...testStaff, permissions: ["supply_request.create"] };
  const tx = {} as Prisma.TransactionClient;
  let writes = 0;
  let checks = 0;
  let reads = 0;
  let status: "DRAFT" | "SENT" = "DRAFT";
  const service = createOrderIntakeService({
    write: (_principal, _supplierId, operation) =>
      operation(tx, schoolActor, schoolActor.schoolId!),
    guard: {
      assertAccess: (actual, actor, command) => {
        assert.equal(actual, tx);
        assert.equal(actor, schoolActor);
        assert(
          ["SCHOOL_CREATE_ORDER", "SCHOOL_SEND_ORDER"].includes(
            command.operation,
          ),
        );
        checks++;
        return Promise.reject(
          new HttpError(409, "Trường đang tạm dừng tạo đơn"),
        );
      },
    },
    repository: {
      ...supplierOrderRepository,
      findOwner: () => Promise.resolve({ supplierId: id }),
      findEntries: () => {
        reads++;
        return Promise.resolve([]);
      },
      createDraft: () => {
        writes++;
        throw new Error("Must not create a paused draft");
      },
      markSent: () => {
        writes++;
        throw new Error("Must not send a paused draft");
      },
      findOrderForSend: (actual) => {
        assert.equal(actual, tx);
        return Promise.resolve({
          id,
          supplierId: id,
          status,
          contractId: id,
          requestedDeliveryDate: tomorrow,
          supplyRequestItems: [{ id }],
        } as unknown as NonNullable<
          Awaited<ReturnType<typeof supplierOrderRepository.findOrderForSend>>
        >);
      },
    },
  });
  const body = orderPayload({
    supplierId: id,
    requestNo: "PAUSED-DRAFT",
    orderType: "DRY_STOCK",
    requestedDeliveryDate: tomorrow.toISOString().slice(0, 10),
    items: [{ ingredientEntryId: id, quantity: 1 }],
  });
  await assert.rejects(
    () => service.createOrderDraft(schoolActor, body),
    /tạm dừng/i,
  );
  await assert.rejects(
    () => service.sendOrder(schoolActor, { id }, { contractId: id }),
    /tạm dừng/i,
  );
  assert.equal(checks, 2);
  assert.equal(writes, 0);
  assert.equal(reads, 0);
  status = "SENT";
  assert.deepEqual(
    await service.sendOrder(schoolActor, { id }, { contractId: id }),
    { id, status: "SENT", contractId: id },
  );
  assert.equal(checks, 2, "retry must not be treated as new work");
  assert.equal(writes, 0);
});

void test("contract eligibility requires signed evidence, dates, scope and a valid basis", () => {
  assert.deepEqual(contractIssues(complete(), today), []);
  assert.ok(contractIssues({ ...complete(), documents: [] }, today).length);
  // Chọn chứng nhận ATTP của NCC thì không bắt trường tải lại hồ sơ ATTP.
  assert.deepEqual(
    contractIssues(
      { ...complete(), documents: [{ kind: "SIGNED_CONTRACT" }] },
      today,
    ),
    [],
  );
  // Căn cứ miễn cấp phải kèm minh chứng.
  assert.equal(
    contractIssues(
      {
        ...complete(),
        certification: null,
        exemptionNote: "Cơ sở nhỏ lẻ được miễn",
        documents: [{ kind: "SIGNED_CONTRACT" }],
      },
      today,
    ).length,
    1,
  );
  assert.ok(contractIssues({ ...complete(), items: [] }, today).length);
  assert.ok(
    contractIssues({ ...complete(), startsOn: tomorrow }, today).length,
  );
  assert.ok(contractIssues({ ...complete(), endsOn: yesterday }, today).length);
  assert.ok(
    contractIssues({ ...complete(), signedOn: tomorrow }, today).length,
  );
  assert.ok(
    contractIssues(
      {
        ...complete(),
        certification: {
          status: "ACTIVE",
          issuedDate: yesterday,
          expiryDate: yesterday,
        },
      },
      today,
    ).length,
  );
  assert.ok(
    contractIssues({ ...complete(), certification: null }, today).length,
  );
  assert.deepEqual(
    contractIssues(
      {
        ...complete(),
        certification: null,
        exemptionNote: "Hồ sơ áp dụng được kiểm tra",
      },
      today,
    ),
    [],
  );
  assert.deepEqual(contractIssues({ ...complete(), endsOn: today }, today), []);
});

void test("future contracts can be activated ahead of their start date", () => {
  const nextWeek = new Date(today.getTime() + 7 * 86400000);
  const future = {
    ...complete(),
    startsOn: tomorrow,
    endsOn: nextWeek,
    certification: {
      status: "ACTIVE",
      issuedDate: yesterday,
      expiryDate: nextWeek,
    },
  };
  assert.equal(activationDate(future, today).getTime(), tomorrow.getTime());
  assert.deepEqual(contractIssues(future, activationDate(future, today)), []);
  assert.equal(activationDate(complete(), today).getTime(), today.getTime());
  assert.ok(
    contractIssues(
      { ...complete(), endsOn: yesterday },
      activationDate({ startsOn: yesterday }, today),
    ).length,
  );
});

void test("file verification uses content, restricts size, removes path/control characters and computes immutable hash", () => {
  const content = Buffer.from("%PDF-1.4\n[TEST] agreement\n%%EOF");
  const doc = validateDocument(content, "../../contract\n.pdf");
  assert.equal(doc.fileName, "contract.pdf");
  assert.equal(doc.mimeType, "application/pdf");
  assert.equal(doc.size, content.length);
  assert.match(doc.sha256, /^[a-f0-9]{64}$/);
  assert.equal(doc.sha256, validateDocument(content, "other.pdf").sha256);
  assert.throws(() =>
    validateDocument(Buffer.from("<script>alert(1)</script>"), "contract.pdf"),
  );
  assert.throws(() =>
    validateDocument(Buffer.alloc(10 * 1024 * 1024 + 1), "large.pdf"),
  );
  assert.throws(() => validateDocument(Buffer.alloc(0), "empty.pdf"));
});

void test("supplier onboarding validation rejects mass assignment, invalid dates, unverified activation and bad order quantities", () => {
  assert.throws(() =>
    contractPayload({ supplierId: id, schoolId: id, items: [] }, true),
  );
  assert.throws(() =>
    contractPayload(
      { supplierId: id, items: [], signedOn: "2026-02-30" },
      true,
    ),
  );
  assert.throws(() =>
    contractPayload(
      {
        supplierId: id,
        items: [],
        startsOn: "2026-12-01",
        endsOn: "2026-01-01",
      },
      true,
    ),
  );
  assert.throws(() =>
    contractPayload(
      {
        supplierId: id,
        items: [],
        certificationId: id,
        exemptionNote: "Other",
      },
      true,
    ),
  );
  assert.throws(() => activationPayload({ revision: 1, verified: false }));
  assert.throws(() =>
    activationPayload({ revision: 1, verified: true, schoolId: id }),
  );
  assert.throws(() => listQuery({ page: "1", wardId: "fake" }));
  assert.throws(() => listQuery({ schoolId: id }));
  assert.throws(() =>
    orderPayload({
      supplierId: id,
      requestNo: "PO-1",
      requestedDeliveryDate: "2026-10-30",
      items: [{ ingredientEntryId: id, quantity: -1 }],
    }),
  );
  assert.throws(() =>
    orderPayload({
      supplierId: id,
      requestNo: "PO-1",
      requestedDeliveryDate: "2026-10-30",
      items: [{ ingredientEntryId: id, quantity: 1.0001 }],
    }),
  );
});

void test("relationship management requires both a permitted role and the current organization grant", () => {
  assert.throws(
    () =>
      assertContractManager({
        ...testStaff,
        permissions: ["supplier_relationship.manage"],
      }),
    { statusCode: 403 },
  );
  assert.throws(
    () =>
      assertContractManager({ ...testStaff, role: "SCHOOL_MANAGEMENT_BOARD" }),
    { statusCode: 403 },
  );
  assert.equal(
    assertContractManager({
      ...testStaff,
      role: "SCHOOL_MANAGEMENT_BOARD",
      permissions: ["supplier_relationship.manage"],
    }),
    testStaff.schoolId,
  );
  assert.equal(intervalsOverlap(today, tomorrow, tomorrow, tomorrow), true);
  assert.equal(intervalsOverlap(yesterday, yesterday, today, tomorrow), false);
});

void test("order validation reports nested field errors without exposing raw values", () => {
  assert.throws(
    () =>
      orderPayload({
        supplierId: id,
        requestNo: " ",
        requestedDeliveryDate: "2026-11-14",
        items: [{ ingredientEntryId: id, quantity: -1, injected: "sensitive" }],
      }),
    (error: unknown) => {
      if (!(error instanceof RequestValidationError)) return false;
      assert(error.fields.some((item) => item.field === "requestNo"));
      assert(error.fields.some((item) => item.field === "items.0.quantity"));
      assert(error.fields.some((item) => item.field === "items.0.injected"));
      assert(!JSON.stringify(error.fields).includes("sensitive"));
      return true;
    },
  );
});

void test("order validation preserves trimming, decimal quantities and calendar dates", () => {
  const result = orderPayload({
    supplierId: id.toUpperCase(),
    requestNo: "  FP-01  ",
    orderType: "DRY_STOCK",
    requestedDeliveryDate: "2026-11-14",
    items: [{ ingredientEntryId: id, quantity: 1.125 }],
  });
  assert.equal(result.supplierId, id);
  assert.equal(result.requestNo, "FP-01");
  assert.equal(result.deliveryDate.toISOString(), "2026-11-14T00:00:00.000Z");
  assert.equal(result.items[0].quantity, 1.125);
  assert.throws(
    () =>
      orderPayload({
        supplierId: id,
        requestNo: "FP-02",
        orderType: "DRY_STOCK",
        requestedDeliveryDate: "2026-02-30",
        items: [{ ingredientEntryId: id, quantity: 1 }],
      }),
    RequestValidationError,
  );
  assert.throws(
    () =>
      orderPayload({
        supplierId: id,
        requestNo: "FP-03",
        orderType: "DRY_STOCK",
        requestedDeliveryDate: "2026-11-14",
        items: [
          { ingredientEntryId: id, quantity: 1 },
          { ingredientEntryId: id.toUpperCase(), quantity: 2 },
        ],
      }),
    RequestValidationError,
  );
});

const baseOrder = {
  supplierId: id,
  requestNo: "PN-20261121-000001-D1",
  requestedDeliveryDate: "2026-11-21",
  items: [{ ingredientEntryId: id, quantity: 1 }],
};
const fieldsOf = (value: unknown) => {
  try {
    orderPayload(value);
  } catch (error) {
    if (error instanceof RequestValidationError)
      return error.fields.map((item) => item.field);
  }
  return [] as string[];
};

void test("T1: order type and batch validation", () => {
  assert(
    fieldsOf({ ...baseOrder, orderType: "DIRECT_USE" }).includes("batchNo"),
  );
  assert(
    fieldsOf({ ...baseOrder, orderType: "DRY_STOCK", batchNo: 1 }).includes(
      "batchNo",
    ),
  );
  assert(fieldsOf({ ...baseOrder, orderType: "FROZEN" }).includes("orderType"));
  assert(fieldsOf({ ...baseOrder }).includes("orderType"));
  assert(
    fieldsOf({ ...baseOrder, orderType: "DRY_STOCK", extra: 1 }).includes(
      "extra",
    ),
  );
  assert.equal(
    orderPayload({ ...baseOrder, orderType: "DRY_STOCK", batchNo: null })
      .batchNo,
    null,
  );
  assert.equal(
    orderPayload({ ...baseOrder, orderType: "DIRECT_USE", batchNo: 2 }).batchNo,
    2,
  );
});

function draftService(
  handlingType: "DRY_STOCK" | "DIRECT_USE",
  notFinalized: { name: string }[],
  batch1OrderMode: "WEEKLY_AUTO" | "DAILY_MANUAL" = "WEEKLY_AUTO",
  autoSentOrders = 0,
  options: {
    /** Giờ của từng mốc (process → HH:mm UTC 1970), dùng cho giờ giao Đợt 1/Đợt 2. */
    windows?: Record<string, Date>;
    now?: Date;
    breakfast?: boolean;
  } = {},
) {
  const schoolActor = { ...testStaff, permissions: ["supply_request.create"] };
  // Lớp chưa chốt: thiếu bản chốt của bữa có thực đơn (thực đơn toàn trường bữa trưa).
  const tx = {
    school: {
      findUnique: () => Promise.resolve({ batch1OrderMode }),
    },
    // specs/batch1-auto-send-run: số đơn hệ thống đã tự gửi cùng ngày, cùng đợt.
    supplyRequest: { count: () => Promise.resolve(autoSentOrders) },
    // specs/next-day-attendance FR-010: mốc tạo yêu cầu Đợt 1 của BGH; trường có bữa sáng khi có
    // hai mốc nhận hàng và bữa phát giữa hai mốc.
    schoolProcessWindow: {
      findMany: () =>
        Promise.resolve(
          options.breakfast
            ? [
                {
                  process: "DELIVERY_RECEIPT_BATCH_1",
                  timeOfDay: new Date("1970-01-01T06:00:00.000Z"),
                },
                {
                  process: "DELIVERY_RECEIPT_BATCH_2",
                  timeOfDay: new Date("1970-01-01T09:00:00.000Z"),
                },
              ]
            : [],
        ),
      findFirst: ({ where }: { where: { process: string } }) =>
        Promise.resolve(
          options.windows?.[where.process]
            ? { timeOfDay: options.windows[where.process] }
            : null,
        ),
    },
    class: {
      findMany: () =>
        Promise.resolve(
          notFinalized.map((row) => ({
            ...row,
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
        Promise.resolve([
          { code: "LUNCH", sortOrder: 10, servingStart: null },
          {
            code: "MEAL_3",
            sortOrder: 5,
            servingStart: new Date("1970-01-01T07:00:00.000Z"),
          },
        ]),
    },
  } as unknown as Prisma.TransactionClient;
  let created: Record<string, unknown> | undefined;
  const finalizedDays: string[] = [];
  const service = createOrderIntakeService({
    ...(options.now ? { now: () => options.now! } : {}),
    // specs/batch1-order-finalize-breakfast: ghi lại ngày giao được chốt bữa sáng khi tạo Đợt 1.
    finalizeBatch1Meals: (_tx, _schoolId, date) => {
      finalizedDays.push(date.toISOString().slice(0, 10));
      return Promise.resolve(0);
    },
    write: (_p, _s, operation) =>
      operation(tx, schoolActor, schoolActor.schoolId!),
    guard: { assertAccess: () => Promise.resolve(schoolActor) },
    freshDemand: {
      load: (_tx, _s, date, batchNo) =>
        Promise.resolve({
          date,
          batchNo,
          batch1Saved: true,
          schoolWide: true,
          grades: [],
          // V15: số lượng đơn đồ tươi theo đợt phải đúng lượng hệ thống tính.
          items: [
            {
              ingredientEntryId: id,
              ingredientId: id,
              name: "Cá",
              unit: "kg",
              supplierId: id,
              supplierName: "NCC",
              quantity: 1,
              carryOverQuantity: 0,
              orderQuantity: 1,
              details: [],
            },
          ],
        }),
      saveBatch1: () => Promise.resolve(),
    },
    repository: {
      ...supplierOrderRepository,
      findEntries: () =>
        Promise.resolve([
          { id, handlingType, Ingredient: { defaultUnit: "kg", name: "Cá" } },
        ] as never),
      createDraft: (_tx, input) => {
        created = input;
        return Promise.resolve({
          id,
          status: "DRAFT",
          requestNo: input.requestNo,
          orderType: input.orderType,
          batchNo: input.batchNo,
        } as never);
      },
    },
  });
  return { service, created: () => created, finalizedDays };
}

void test("T2: mismatched ingredient handling type is rejected", async () => {
  const { service } = draftService("DRY_STOCK", []);
  await assert.rejects(
    () =>
      service.createOrderDraft(
        { ...testStaff, permissions: ["supply_request.create"] },
        orderPayload({ ...baseOrder, orderType: "DIRECT_USE", batchNo: 1 }),
      ),
    { statusCode: 400 },
  );
});

void test("auto-send: manual fresh order is blocked once the system already sent that batch", async () => {
  const { service, created } = draftService(
    "DIRECT_USE",
    [],
    "DAILY_MANUAL",
    1,
  );
  await assert.rejects(
    () =>
      service.createOrderDraft(
        { ...testStaff, permissions: ["supply_request.create"] },
        orderPayload({ ...baseOrder, orderType: "DIRECT_USE", batchNo: 1 }),
      ),
    { statusCode: 409, message: /Hệ thống đã tự gửi đơn Đợt 1/ },
  );
  assert.equal(created(), undefined);
});

void test("specs/batch1-order-finalize-breakfast: tạo Đợt 1 không đợi điểm danh đóng, chốt bữa sáng ngày giao; giờ giao Đợt 1 là hạn chót", async () => {
  const principal = { ...testStaff, permissions: ["supply_request.create"] };
  const windows = {
    SUPPLY_REQUEST_BATCH_1: new Date("1970-01-01T05:00:00.000Z"),
    DELIVERY_RECEIPT_BATCH_1: new Date("1970-01-01T06:00:00.000Z"),
  };
  const attempt = async (now: string, breakfast = true) => {
    const { service, created, finalizedDays } = draftService(
      "DIRECT_USE",
      [],
      "DAILY_MANUAL",
      0,
      { windows, now: new Date(now), breakfast },
    );
    try {
      await service.createOrderDraft(
        principal,
        orderPayload({ ...baseOrder, orderType: "DIRECT_USE", batchNo: 1 }),
      );
      return { message: "", created: created(), finalizedDays };
    } catch (error) {
      return {
        message: (error as Error).message,
        created: created(),
        finalizedDays,
      };
    }
  };
  // Giao 21/11. Chiều hôm trước (điểm danh chưa đóng) vẫn tạo được và chốt bữa sáng ngày giao.
  const afternoon = await attempt("2026-11-20T07:00:00.000Z");
  assert.equal(afternoon.message, "");
  assert.ok(afternoon.created);
  assert.deepEqual(afternoon.finalizedDays, ["2026-11-21"]);
  // Mốc "Tạo yêu cầu" 05:00 chỉ để thông báo: 05:30 vẫn tạo được.
  assert.equal((await attempt("2026-11-20T22:30:00.000Z")).message, "");
  // Giờ giao Đợt 1 06:00 là hạn chót: đúng 06:00 vẫn tạo được, 06:01 thì không và không chốt gì.
  assert.equal((await attempt("2026-11-20T23:00:00.000Z")).message, "");
  const late = await attempt("2026-11-20T23:01:00.000Z");
  assert.match(
    late.message,
    /Đã qua giờ giao Đợt 1 \("Nhận đơn hàng đợt 1"\) của ngày giao 21\/11\/2026 \(06:00 21\/11\/2026\)/,
  );
  assert.equal(late.created, undefined);
  assert.deepEqual(late.finalizedDays, []);
  assert.match(
    (await attempt("2026-11-20T23:01:00.000Z", false)).message,
    /Đã qua giờ giao Đợt 1/,
  );
});

void test("specs/batch1-order-finalize-breakfast FR-006: tạo Đợt 2 bị chặn sau giờ giao Đợt 2", async () => {
  const principal = { ...testStaff, permissions: ["supply_request.create"] };
  const windows = {
    SUPPLY_REQUEST_BATCH_2: new Date("1970-01-01T08:00:00.000Z"),
    DELIVERY_RECEIPT_BATCH_2: new Date("1970-01-01T09:00:00.000Z"),
  };
  const attempt = async (now: string) => {
    const { service } = draftService("DIRECT_USE", [], "DAILY_MANUAL", 0, {
      windows,
      now: new Date(now),
    });
    try {
      await service.createOrderDraft(
        principal,
        orderPayload({ ...baseOrder, orderType: "DIRECT_USE", batchNo: 2 }),
      );
      return "";
    } catch (error) {
      return (error as Error).message;
    }
  };
  // 08:30 ngày giao: đã qua mốc "Tạo yêu cầu Đợt 2" nhưng chưa tới giờ giao 09:00, không bị chặn theo giờ.
  assert.doesNotMatch(await attempt("2026-11-21T01:30:00.000Z"), /giờ giao/);
  assert.doesNotMatch(await attempt("2026-11-21T02:00:00.000Z"), /giờ giao/);
  assert.match(
    await attempt("2026-11-21T02:01:00.000Z"),
    /Đã qua giờ giao Đợt 2 \("Nhận đơn hàng đợt 2"\) của ngày giao 21\/11\/2026 \(09:00 21\/11\/2026\)/,
  );
});

void test("specs/next-day-attendance FR-011: đơn nháp Đợt 1 theo ngày không gửi NCC sau giờ giao Đợt 1; đơn tuần không bị chặn", async () => {
  const schoolActor = { ...testStaff, permissions: ["supply_request.create"] };
  const tx = {
    schoolProcessWindow: {
      findFirst: () =>
        Promise.resolve({ timeOfDay: new Date("1970-01-01T05:00:00.000Z") }),
    },
  } as unknown as Prisma.TransactionClient;
  const serviceFor = (weekId: string | null) =>
    createOrderIntakeService({
      now: () => new Date("2026-11-20T22:01:00.000Z"),
      write: (_p, _s, operation) =>
        operation(tx, schoolActor, schoolActor.schoolId!),
      guard: { assertAccess: () => Promise.resolve(schoolActor) },
      repository: {
        ...supplierOrderRepository,
        findOwner: () => Promise.resolve({ supplierId: id }),
        findOrderForSend: () =>
          Promise.resolve({
            id,
            supplierId: id,
            status: "DRAFT",
            contractId: null,
            orderType: "DIRECT_USE",
            batchNo: 1,
            weekId,
            requestedDeliveryDate: new Date("2026-11-21T00:00:00.000Z"),
            supplyRequestItems: [{ id }],
          } as unknown as NonNullable<
            Awaited<ReturnType<typeof supplierOrderRepository.findOrderForSend>>
          >),
        findEligibleContract: () => Promise.resolve(null),
      },
    });
  await assert.rejects(
    () => serviceFor(null).sendOrder(schoolActor, { id }, { contractId: id }),
    { statusCode: 409, message: /Đã qua giờ giao Đợt 1/ },
  );
  // Đơn tuần đi qua bước hợp đồng (ở đây không có hợp đồng), không bị chặn theo mốc ngày.
  await assert.rejects(
    () => serviceFor(id).sendOrder(schoolActor, { id }, { contractId: id }),
    { statusCode: 409, message: /hợp đồng/ },
  );
});

void test("T3/T4: batch 2 rule follows batchNo, never requestNo", async () => {
  const principal = { ...testStaff, permissions: ["supply_request.create"] };
  const blocked = draftService("DIRECT_USE", [{ name: "1A" }]);
  await assert.rejects(
    () =>
      blocked.service.createOrderDraft(
        principal,
        orderPayload({
          ...baseOrder,
          requestNo: "PN-NOSUFFIX",
          orderType: "DIRECT_USE",
          batchNo: 2,
        }),
      ),
    { statusCode: 409 },
  );
  // Đợt 1 đồ tươi chỉ tạo theo tuần (specs/weekly-batch1-order FR-009), kể cả mã đuôi -D2.
  const free = draftService("DIRECT_USE", [{ name: "1A" }]);
  await assert.rejects(
    () =>
      free.service.createOrderDraft(
        principal,
        orderPayload({
          ...baseOrder,
          requestNo: "PN-X-D2",
          orderType: "DIRECT_USE",
          batchNo: 1,
        }),
      ),
    { statusCode: 409, message: /theo tuần/ },
  );
});

void test("Đợt 1 theo ngày không bị chặn khi trường chọn xác nhận từng ngày (specs/batch1-order-mode FR-003)", async () => {
  const principal = { ...testStaff, permissions: ["supply_request.create"] };
  const daily = draftService("DIRECT_USE", [], "DAILY_MANUAL");
  // Các bước sau (hợp đồng, NCC…) có thể lỗi vì dữ liệu giả; chỉ cần không bị chặn "theo tuần".
  let weeklyError: unknown;
  try {
    await daily.service.createOrderDraft(
      principal,
      orderPayload({ ...baseOrder, orderType: "DIRECT_USE", batchNo: 1 }),
    );
  } catch (error) {
    weeklyError = error;
  }
  assert.ok(
    !/theo tuần/.test(
      String((weeklyError as Error | undefined)?.message ?? ""),
    ),
  );
});

void test("saveDraft tự sinh số hợp đồng khi tạo mới và giữ nguyên số cũ khi cập nhật không gửi number", async () => {
  const createdData: Array<Record<string, unknown>> = [];
  const updatedData: Array<Record<string, unknown>> = [];
  const mockTx = {
    supplier: { findFirst: () => Promise.resolve({ id }) },
    supplierContract: {
      findMany: () => Promise.resolve([{ number: "HD-20261218-01" }]),
      findFirst: () =>
        Promise.resolve({
          id,
          schoolId: testStaff.schoolId,
          status: "DRAFT",
          revision: 1,
          number: "HD-20261218-02",
        }),
      create: ({ data }: { data: Record<string, unknown> }) => {
        createdData.push(data);
        return Promise.resolve({ id });
      },
      update: ({ data }: { data: Record<string, unknown> }) => {
        updatedData.push(data);
        return Promise.resolve({ id });
      },
    },
  };
  const service = createContractDraftService({
    write: (principal, _supplierId, operation) =>
      operation(mockTx as never, principal, principal.schoolId!),
    findContract: () => Promise.resolve({ supplierId: id } as never),
    getContract: (_principal, contractId) =>
      Promise.resolve({ id: contractId } as never),
    validateScope: () => Promise.resolve(),
    syncDraftItemsAndSources: () => Promise.resolve(),
  });

  const next = await nextContractNumber(
    mockTx as never,
    testStaff.schoolId!,
    id,
    new Date("2026-12-18T00:00:00.000Z"),
  );
  assert.equal(next, "HD-20261218-02");

  await service.saveDraft(
    testStaff,
    contractPayload(
      {
        supplierId: id,
        signedOn: "2026-12-18",
        startsOn: "2026-12-18",
        endsOn: "2027-12-18",
        items: [{ ingredientId: id, handlingType: "DIRECT_USE" }],
      },
      true,
    ),
  );
  assert.equal(createdData[0].number, "HD-20261218-02");

  await service.saveDraft(
    testStaff,
    contractPayload(
      {
        revision: 1,
        signedOn: "2026-12-18",
        startsOn: "2026-12-18",
        endsOn: "2027-12-18",
        items: [{ ingredientId: id, handlingType: "DIRECT_USE" }],
      },
      false,
    ),
    id,
  );
  assert.equal(updatedData[0].number, "HD-20261218-02");
});
