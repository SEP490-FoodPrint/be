/**
 * Unit test — Report5.1 sheet "createSupplyWeek" (luồng 5: Tạo yêu cầu nhập hàng).
 * Hàm: supply-week.service → createSupplyWeekService().create
 * API: POST /supply-request-weeks (Ban QL NL tạo yêu cầu nhập hàng Đợt 1 đồ tươi cho cả tuần;
 * mỗi ngày giao một đơn đã gửi NCC kèm giờ giao theo mốc của BGH).
 * Body đi qua validateSupplyWeekCreateBody như controller thật.
 * Mỗi test() là một UTCID trong sheet.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { AuthPrincipal } from "../src/types/auth";
import {
  createSupplyWeekService,
  RECEIPT_TIME_MISSING,
  timeValue,
} from "../src/modules/supply-week/supply-week.service";
import type { SupplyWeekRepository } from "../src/modules/supply-week/supply-week.repository";
import { validateSupplyWeekCreateBody } from "../src/modules/supply-week/supply-week.validation";
import { RequestValidationError } from "../src/utils/request-validation";

const SCHOOL = "00000000-0000-4000-8000-0000000000a1";
const SUPPLIER = "00000000-0000-4000-8000-0000000000b1";
const WEEK_ID = "00000000-0000-4000-8000-0000000000e1";
const ENTRY = "00000000-0000-4000-8000-0000000000c1";
// Thứ Năm 03/12/2026 (giờ VN): tuần sau bắt đầu Thứ Hai 07/12/2026.
const NOW = new Date("2026-12-03T03:00:00.000Z");

const bqlNl: AuthPrincipal = {
  id: "00000000-0000-4000-8000-000000000011",
  username: "bqlnl",
  fullName: "Ban quản lý nguyên liệu",
  roleId: "00000000-0000-4000-8000-000000000021",
  role: "INGREDIENT_MANAGEMENT_DEPARTMENT",
  orgType: "SCHOOL",
  schoolId: SCHOOL,
  supplierId: null,
  communeFoodSafetyUnitId: null,
  permissions: ["supply_request.create", "supply_request.view"],
};

/** Giao dịch giả: nạp lại tài khoản, đọc trường và `$transaction`. */
function fakeDb(batch1OrderMode?: "WEEKLY_AUTO" | "DAILY_MANUAL") {
  const tx = {
    user: {
      findUnique: () =>
        Promise.resolve({
          id: bqlNl.id,
          username: bqlNl.username,
          fullName: bqlNl.fullName,
          status: "ACTIVE",
          roleId: bqlNl.roleId,
          schoolId: bqlNl.schoolId,
          supplierId: null,
          communeFoodSafetyUnitId: null,
          Role: {
            code: bqlNl.role,
            type: bqlNl.orgType,
            rolePermissions: bqlNl.permissions.map((code) => ({
              permission: { code, isActive: true },
            })),
          },
          permissionDenials: [],
        }),
    },
    school: {
      findUnique: () => Promise.resolve({ status: "ACTIVE", batch1OrderMode }),
    },
    $queryRaw: () => Promise.resolve([]),
  };
  return {
    ...tx,
    $transaction: (operation: (client: typeof tx) => Promise<unknown>) =>
      operation(tx),
  };
}

const demandItem = (quantity: number) => ({
  ingredientEntryId: ENTRY,
  ingredientId: "ing-chicken",
  name: "Thịt gà",
  unit: "kg",
  supplierId: SUPPLIER,
  supplierName: "NCC Tươi",
  quantity: quantity + 0.4,
  carryOverQuantity: 0.4,
  sampleCompensationQuantity: 0,
  orderQuantity: quantity,
  roundedOrderQuantity: quantity,
  details: [],
});

const contract = {
  id: "00000000-0000-4000-8000-0000000000d1",
  number: "HD-01",
  signedOn: new Date("2026-01-01T00:00:00.000Z"),
  startsOn: new Date("2026-01-01T00:00:00.000Z"),
  endsOn: new Date("2027-12-31T00:00:00.000Z"),
  items: [{ ingredientId: "ing-chicken", ingredient: { status: "ACTIVE" } }],
  documents: [{ kind: "SIGNED_CONTRACT" }],
  certification: {
    status: "ACTIVE",
    issuedDate: new Date("2026-01-01T00:00:00.000Z"),
    expiryDate: new Date("2027-12-31T00:00:00.000Z"),
  },
  exemptionNote: null,
  snapshot: { number: "HD-01" },
};

type Setup = {
  batch1OrderMode?: "WEEKLY_AUTO" | "DAILY_MANUAL";
  /** Thực đơn của tuần: trạng thái và các ngày có món. */
  menus?: { status: string; dates: string[] }[];
  /** Tuần đã có yêu cầu Đợt 1. */
  weekExists?: boolean;
  /** Mốc "Nhận đơn hàng đợt 1" của BGH; null = chưa cấu hình. */
  receiptTime?: string | null;
  /** NCC không còn hợp đồng hiệu lực. */
  noContract?: boolean;
};

const WEEK_DAYS = ["2026-12-07", "2026-12-08", "2026-12-09"];

function makeService(setup: Setup = {}) {
  const state = {
    savedDays: [] as string[],
    weeks: [] as { code: string; note: string | null }[],
    requests: [] as {
      requestNo: string;
      deliveryDate: string;
      deliveryTime: string;
      note: string | null;
      quantity: number;
      contractId: string;
    }[],
  };
  const menus = setup.menus ?? [{ status: "APPROVED", dates: WEEK_DAYS }];
  const repository = {
    connect: () => Promise.resolve(fakeDb(setup.batch1OrderMode)),
    lockSchoolWeek: () => Promise.resolve(),
    countSchoolWeeks: () => Promise.resolve(setup.weekExists ? 1 : 0),
    weekMenus: () =>
      Promise.resolve(
        menus.map((menu, index) => ({
          id: `m${index}`,
          title: `Thực đơn khối ${index + 1}`,
          status: menu.status,
          menuDays: menu.dates.map((date) => ({
            menuDate: new Date(`${date}T00:00:00.000Z`),
          })),
        })),
      ),
    batch1Dates: () => Promise.resolve(new Set<string>()),
    deliveryReceiptTime: () =>
      Promise.resolve(
        setup.receiptTime === null
          ? null
          : timeValue(setup.receiptTime ?? "06:15"),
      ),
    activeContracts: () => Promise.resolve(setup.noContract ? [] : [contract]),
    allocateCode: () => Promise.resolve("FP-WR-00001"),
    createWeek: (_tx: unknown, data: { code: string; note: string | null }) => {
      state.weeks.push({ code: data.code, note: data.note });
      return Promise.resolve({ id: WEEK_ID });
    },
    createDayRequest: (
      _tx: unknown,
      data: {
        requestNo: string;
        deliveryDate: Date;
        deliveryTime: Date;
        note: string | null;
        contractId: string;
        items: { quantity: number }[];
      },
    ) => {
      state.requests.push({
        requestNo: data.requestNo,
        deliveryDate: data.deliveryDate.toISOString().slice(0, 10),
        deliveryTime: data.deliveryTime.toISOString().slice(11, 16),
        note: data.note,
        quantity: data.items[0].quantity,
        contractId: data.contractId,
      });
      return Promise.resolve({ id: `r${state.requests.length}` });
    },
    list: () => Promise.resolve([]),
  } as unknown as SupplyWeekRepository;

  const service = createSupplyWeekService({
    repository,
    now: () => NOW,
    guard: { assertAccess: (_tx, actor) => Promise.resolve(actor) },
    loadDemand: (_tx, _schoolId, date) =>
      Promise.resolve({
        batchNo: 1,
        batch1Saved: false,
        date,
        schoolWide: true,
        grades: [],
        items: [demandItem(date === "2026-12-08" ? 3 : 5)],
      } as never),
    saveBatch1: (_tx, _schoolId, date) => {
      state.savedDays.push(date);
      return Promise.resolve();
    },
    intake: {
      findEntries: () =>
        Promise.resolve([
          {
            id: ENTRY,
            ingredientId: "ing-chicken",
            Ingredient: { defaultUnit: "kg", name: "Thịt gà" },
          },
        ] as never),
    },
  });
  return { service, state };
}

const body = (extra: Record<string, unknown> = {}) =>
  validateSupplyWeekCreateBody({
    weekStart: "2026-12-07",
    days: WEEK_DAYS.map((date) => ({ date })),
    ...extra,
  });

/** Field + message của lỗi validate body. */
function validationIssues(value: unknown) {
  try {
    validateSupplyWeekCreateBody(value);
  } catch (error) {
    if (error instanceof RequestValidationError) return error.fields;
    throw error;
  }
  return [];
}

// ---------- Normal ----------

void test("UTCID01 tạo yêu cầu Đợt 1 cả tuần: mỗi ngày giao một đơn đã gửi kèm giờ giao của BGH", async () => {
  const { service, state } = makeService();
  await service.create(bqlNl, body({ note: "  Giao trước 6h15  " }));
  assert.deepEqual(state.savedDays, WEEK_DAYS);
  assert.deepEqual(state.weeks, [
    { code: "FP-WR-00001", note: "Giao trước 6h15" },
  ]);
  assert.deepEqual(
    state.requests.map((r) => [
      r.requestNo,
      r.deliveryDate,
      r.deliveryTime,
      r.quantity,
    ]),
    [
      ["FP-WR-00001-20261207", "2026-12-07", "06:15", 5],
      ["FP-WR-00001-20261208", "2026-12-08", "06:15", 3],
      ["FP-WR-00001-20261209", "2026-12-09", "06:15", 5],
    ],
  );
  assert.ok(state.requests.every((r) => r.contractId === contract.id));
});

void test("UTCID02 bỏ qua ngày đã qua hoặc là hôm nay trong tuần, chỉ tạo các ngày còn lại", async () => {
  const { service, state } = makeService({
    menus: [{ status: "APPROVED", dates: ["2026-12-03", ...WEEK_DAYS] }],
  });
  await service.create(bqlNl, body());
  assert.deepEqual(
    state.requests.map((r) => r.deliveryDate),
    WEEK_DAYS,
  );
});

// ---------- Boundary ----------

void test("UTCID03 chấp nhận đủ 7 ngày giao trong một tuần (biên trên)", () => {
  const days = Array.from({ length: 7 }, (_, i) => ({
    date: `2026-12-${String(7 + i).padStart(2, "0")}`,
  }));
  assert.equal(
    validateSupplyWeekCreateBody({ weekStart: "2026-12-07", days }).days.length,
    7,
  );
});

void test("UTCID04 từ chối 8 ngày giao trong một tuần (vượt biên trên)", () => {
  const days = Array.from({ length: 8 }, (_, i) => ({
    date: `2026-12-${String(7 + i).padStart(2, "0")}`,
  }));
  const issues = validationIssues({ weekStart: "2026-12-07", days });
  assert.ok(issues.some((issue) => issue.message === "Một tuần tối đa 7 ngày"));
});

void test("UTCID05 ghi chú 2000 ký tự được nhận, 2001 ký tự bị từ chối", () => {
  assert.equal(
    validationIssues({
      weekStart: "2026-12-07",
      days: [{ date: "2026-12-07" }],
      note: "a".repeat(2000),
    }).length,
    0,
  );
  const issues = validationIssues({
    weekStart: "2026-12-07",
    days: [{ date: "2026-12-07" }],
    note: "a".repeat(2001),
  });
  assert.ok(
    issues.some((issue) => issue.message === "Ghi chú tối đa 2000 ký tự"),
  );
});

// ---------- Abnormal: validate body ----------

void test("UTCID06 từ chối ngày đầu tuần không phải Thứ Hai", () => {
  const issues = validationIssues({
    weekStart: "2026-12-08",
    days: [{ date: "2026-12-08" }],
  });
  assert.ok(
    issues.some(
      (issue) =>
        issue.field === "weekStart" &&
        issue.message === "Ngày đầu tuần phải là Thứ Hai",
    ),
  );
});

void test("UTCID07 từ chối danh sách ngày giao rỗng", () => {
  const issues = validationIssues({ weekStart: "2026-12-07", days: [] });
  assert.ok(
    issues.some((issue) => issue.message === "Chọn ít nhất 1 ngày giao"),
  );
});

void test("UTCID08 từ chối ngày giao bị trùng", () => {
  const issues = validationIssues({
    weekStart: "2026-12-07",
    days: [{ date: "2026-12-07" }, { date: "2026-12-07" }],
  });
  assert.ok(issues.some((issue) => issue.message === "Ngày giao bị trùng"));
});

// ---------- Abnormal: nghiệp vụ ----------

void test("UTCID09 từ chối khi trường chọn nhập Đợt 1 theo từng ngày", async () => {
  const { service, state } = makeService({ batch1OrderMode: "DAILY_MANUAL" });
  await assert.rejects(service.create(bqlNl, body()), {
    statusCode: 409,
    message:
      "Trường đang nhập hàng Đợt 1 theo từng ngày: tạo đơn Đợt 1 ở màn Đồ tươi.",
  });
  assert.equal(state.requests.length, 0);
});

void test("UTCID10 từ chối khi tuần đã có yêu cầu nhập hàng Đợt 1", async () => {
  const { service } = makeService({ weekExists: true });
  await assert.rejects(service.create(bqlNl, body()), {
    statusCode: 409,
    message: "Tuần này đã có yêu cầu nhập hàng Đợt 1.",
  });
});

void test("UTCID11 từ chối khi tuần chưa có thực đơn", async () => {
  const { service } = makeService({ menus: [] });
  await assert.rejects(service.create(bqlNl, body()), {
    statusCode: 409,
    message: "Tuần 07/12 – 11/12/2026 chưa có thực đơn.",
  });
});

void test("UTCID12 từ chối khi còn thực đơn tuần chưa được duyệt", async () => {
  const { service } = makeService({
    menus: [
      { status: "APPROVED", dates: WEEK_DAYS },
      { status: "PENDING_APPROVAL", dates: WEEK_DAYS },
    ],
  });
  await assert.rejects(service.create(bqlNl, body()), {
    statusCode: 409,
    message: /^Còn 1 thực đơn tuần .* chưa được duyệt: Thực đơn khối 2\./,
  });
});

void test("UTCID13 từ chối khi BGH chưa cấu hình mốc Nhận đơn hàng đợt 1", async () => {
  const { service, state } = makeService({ receiptTime: null });
  await assert.rejects(service.create(bqlNl, body()), {
    statusCode: 409,
    message: RECEIPT_TIME_MISSING,
  });
  assert.equal(state.requests.length, 0);
});

void test("UTCID14 từ chối khi thiếu ngày giao so với hệ thống tính", async () => {
  const { service } = makeService();
  await assert.rejects(
    service.create(bqlNl, body({ days: [{ date: "2026-12-07" }] })),
    { statusCode: 400, message: /^Thiếu ngày giao 08\/12\/2026, 09\/12\/2026/ },
  );
});

void test("UTCID15 từ chối ngày giao không cần tạo đơn Đợt 1", async () => {
  const { service } = makeService();
  await assert.rejects(
    service.create(
      bqlNl,
      body({
        days: [...WEEK_DAYS, "2026-12-10"].map((date) => ({ date })),
      }),
    ),
    { statusCode: 400, message: /^Ngày 10\/12\/2026 không cần tạo đơn Đợt 1/ },
  );
});

void test("UTCID16 từ chối khi NCC chưa có hợp đồng còn hiệu lực cho cả tuần", async () => {
  const { service, state } = makeService({ noContract: true });
  await assert.rejects(service.create(bqlNl, body()), {
    statusCode: 409,
    message: /^NCC NCC Tươi chưa có hợp đồng còn hiệu lực cho cả tuần/,
  });
  assert.equal(state.requests.length, 0);
});
