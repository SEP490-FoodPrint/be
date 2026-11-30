import assert from "node:assert/strict";
import test from "node:test";
import { Prisma, type PrismaClient } from "../src/generated/prisma/client";
import {
  LOT_EXPIRY_ALERT_INTERVAL_MS,
  alertRecipients,
  groupLotsBySchool,
  isDueLot,
  lotExpiryAlertDate,
  lotHandlingType,
  runLotExpiryAlerts,
  startLotExpiryAlertRuntime,
} from "../src/modules/warehouse/lot-expiry-alert";
import {
  lotExpiryAlertRepository,
  type AlertRecipientRow,
  type DueLotRow,
  type LotExpiryAlertDb,
  type LotExpiryAlertRepository,
  type LotExpiryOutboxRow,
} from "../src/modules/warehouse/lot-expiry-alert.repository";

const SCHOOL_A = "00000000-0000-4000-8000-00000000000a";
const SCHOOL_B = "00000000-0000-4000-8000-00000000000b";
/** Thứ Hai 30/11/2026, 08:00 giờ Việt Nam. */
const NOW = new Date("2026-11-30T01:00:00.000Z");
const TODAY = "2026-11-30";
const TOMORROW = "2026-12-01";
const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
type HandlingType = "DRY_STOCK" | "DIRECT_USE";

function lot(
  id: string,
  options: {
    schoolId?: string;
    schoolName?: string;
    expiry?: string | null;
    quantity?: string;
    unit?: string;
    status?: DueLotRow["status"];
    deliveryStatus?: DueLotRow["DeliveryItem"]["Delivery"]["status"];
    dispatched?: boolean;
    name?: string;
    snapshot?: string | null;
    /** Loại xử lý trên mục nguyên liệu của dòng giao; mặc định đồ lưu kho. */
    entry?: HandlingType | null;
    /** Loại xử lý trên mục nguyên liệu của dòng yêu cầu nhập; mặc định không có dòng yêu cầu. */
    requestEntry?: HandlingType | null;
  } = {},
): DueLotRow {
  const entry = options.entry === undefined ? "DRY_STOCK" : options.entry;
  const requestEntry = options.requestEntry ?? null;
  const schoolId = options.schoolId ?? SCHOOL_A;
  const expiry = options.expiry === undefined ? TOMORROW : options.expiry;
  return {
    id,
    lotCode: `LOT-${id}`,
    availableQuantity: new Prisma.Decimal(options.quantity ?? "12.5"),
    unit: options.unit ?? "kg",
    status: options.status ?? "AVAILABLE",
    expiryDate: expiry === null ? null : day(expiry),
    expiryAlertDispatch: options.dispatched ? { id: `dispatch-${id}` } : null,
    DeliveryItem: {
      ingredientNameSnapshot:
        options.snapshot === undefined ? null : options.snapshot,
      Ingredient: { name: options.name ?? "Gạo tẻ" },
      IngredientEntry: entry === null ? null : { handlingType: entry },
      SupplyRequestItem:
        requestEntry === null
          ? null
          : { IngredientEntry: { handlingType: requestEntry } },
      Delivery: {
        schoolId,
        status: options.deliveryStatus ?? "RECEIVED",
        School: {
          name:
            options.schoolName ??
            (schoolId === SCHOOL_A ? "Trường A" : "Trường B"),
        },
      },
    },
  };
}

const user = (
  id: string,
  email: string | null,
  fullName = `Kho ${id}`,
): AlertRecipientRow => ({ id, email, fullName });

/** Kho dữ liệu giả có transaction thật sự: chỉ ghi khi callback thành công. */
function harness(input: {
  lots: DueLotRow[];
  users?: Record<string, AlertRecipientRow[]>;
  beforeRecord?: (lotIds: string[], state: HarnessState) => void;
  failQueue?: (rows: LotExpiryOutboxRow[]) => boolean;
}) {
  const state: HarnessState = {
    dispatched: new Set<string>(),
    outbox: [],
    transactions: 0,
    findCalls: [],
    recipientCalls: [],
  };
  const TX = { tx: true };
  let staged: { dispatches: string[]; outbox: LotExpiryOutboxRow[] } | null =
    null;
  const db = {
    async $transaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
      state.transactions += 1;
      staged = { dispatches: [], outbox: [] };
      try {
        const value = await fn(TX);
        for (const id of staged.dispatches) state.dispatched.add(id);
        state.outbox.push(...staged.outbox);
        return value;
      } finally {
        staged = null;
      }
    },
  } as unknown as PrismaClient;
  const repository: LotExpiryAlertRepository = {
    findDueLots(_db, expiryDate) {
      state.findCalls.push(expiryDate);
      // Trả cả lô không đủ điều kiện để kiểm tra bộ lọc thuần chạy sau truy vấn.
      return Promise.resolve(
        input.lots.map((row) => ({
          ...row,
          expiryAlertDispatch:
            row.expiryAlertDispatch ??
            (state.dispatched.has(row.id)
              ? { id: `dispatch-${row.id}` }
              : null),
        })),
      );
    },
    recipients(_db, schoolId) {
      state.recipientCalls.push(schoolId);
      return Promise.resolve(input.users?.[schoolId] ?? []);
    },
    recordDispatches(tx, lotIds) {
      assert.equal(tx, TX, "nhật ký phải ghi trong transaction");
      assert.ok(staged);
      input.beforeRecord?.(lotIds, state);
      for (const id of lotIds)
        if (state.dispatched.has(id) || staged.dispatches.includes(id))
          return Promise.reject(
            new Prisma.PrismaClientKnownRequestError("duplicate", {
              code: "P2002",
              clientVersion: "test",
            }),
          );
      staged.dispatches.push(...lotIds);
      return Promise.resolve();
    },
    queueEmails(tx, rows) {
      assert.equal(tx, TX, "outbox phải ghi cùng transaction với nhật ký");
      assert.ok(staged);
      if (input.failQueue?.(rows))
        return Promise.reject(new Error("outbox unavailable"));
      staged.outbox.push(...rows);
      return Promise.resolve(rows.length);
    },
    isDuplicateDispatch: (error) =>
      lotExpiryAlertRepository.isDuplicateDispatch(error),
  };
  const logs: string[] = [];
  const run = (now: Date = NOW) =>
    runLotExpiryAlerts(db, {
      now,
      repository,
      logError: (message) => logs.push(message),
    });
  return { db, repository, state, logs, run };
}

interface HarnessState {
  dispatched: Set<string>;
  outbox: LotExpiryOutboxRow[];
  transactions: number;
  findCalls: Date[];
  recipientCalls: string[];
}

const staffA = [user("u1", "Kho.A@Example.com", "Nguyễn Văn Kho")];
const staffB = [user("u2", "kho.b@example.com", "Trần Thị Kho")];

void test("ngày cần báo là ngày mai theo giờ Việt Nam và chỉ từ 07:00", () => {
  // 23:30 UTC = 06:30 sáng hôm sau ở Việt Nam: chưa tới giờ báo
  assert.equal(lotExpiryAlertDate(new Date("2026-11-30T23:30:00.000Z")), null);
  assert.equal(lotExpiryAlertDate(new Date("2026-11-30T23:59:59.999Z")), null);
  // 00:00 UTC = 07:00 ngày 01/12 ở Việt Nam
  assert.equal(
    lotExpiryAlertDate(new Date("2026-12-01T00:00:00.000Z"))?.toISOString(),
    "2026-12-02T00:00:00.000Z",
  );
  // 16:59 UTC = 23:59 ngày 30/11 ở Việt Nam
  assert.equal(
    lotExpiryAlertDate(new Date("2026-11-30T16:59:00.000Z"))?.toISOString(),
    "2026-12-01T00:00:00.000Z",
  );
  // 17:00 UTC = 00:00 ngày 01/12 ở Việt Nam: chưa tới 07:00
  assert.equal(lotExpiryAlertDate(new Date("2026-11-30T17:00:00.000Z")), null);
  // Cuối tuần vẫn báo (Thứ Bảy 05/12, Chủ nhật 06/12)
  assert.equal(
    lotExpiryAlertDate(new Date("2026-12-05T02:00:00.000Z"))?.toISOString(),
    "2026-12-06T00:00:00.000Z",
  );
  assert.equal(
    lotExpiryAlertDate(new Date("2026-12-06T02:00:00.000Z"))?.toISOString(),
    "2026-12-07T00:00:00.000Z",
  );
});

void test("trước 07:00 giờ Việt Nam job không truy vấn và không gửi", async () => {
  const { state, run } = harness({
    lots: [lot("1", { expiry: "2026-12-02" })],
    users: { [SCHOOL_A]: staffA },
  });
  const result = await run(new Date("2026-11-30T23:30:00.000Z"));
  assert.deepEqual(result, { schools: 0, lots: 0, emails: 0 });
  assert.equal(state.findCalls.length, 0);
  assert.equal(state.transactions, 0);
  assert.equal(state.outbox.length, 0);
});

void test("lô còn tồn hết hạn ngày mai được báo trong một email tổng hợp", async () => {
  const { state, logs, run } = harness({
    lots: [
      lot("1", { quantity: "12.5", unit: "kg", name: "Gạo tẻ" }),
      lot("2", {
        quantity: "1500",
        unit: "g",
        name: "Muối",
        snapshot: "Muối i-ốt",
      }),
    ],
    users: { [SCHOOL_A]: staffA },
  });
  const result = await run();
  assert.deepEqual(result, { schools: 1, lots: 2, emails: 1 });
  assert.equal(state.findCalls[0].toISOString(), `${TOMORROW}T00:00:00.000Z`);
  assert.deepEqual([...state.dispatched].sort(), ["1", "2"]);
  assert.equal(state.transactions, 1);
  assert.equal(state.outbox.length, 1);
  const [row] = state.outbox;
  assert.equal(row.recipientEmail, "kho.a@example.com");
  assert.equal(
    row.subject,
    "[FoodPrint] Cảnh báo 2 lô nguyên liệu trong kho hết hạn ngày 01/12/2026",
  );
  assert.match(row.text, /Kính gửi Nguyễn Văn Kho,/);
  assert.match(row.text, /Trường A/);
  assert.ok(
    row.text.includes("- Gạo tẻ — lô LOT-1: còn 12,5 kg — hạn dùng 01/12/2026"),
  );
  assert.ok(
    row.text.includes(
      "- Muối i-ốt — lô LOT-2: còn 1.500 g — hạn dùng 01/12/2026",
    ),
  );
  assert.match(row.html, /LOT-1/);
  assert.ok(row.menuEventKey.startsWith(`lot-expiry/${SCHOOL_A}/${TOMORROW}/`));
  assert.ok(row.menuEventKey.length <= 255);
  assert.ok(!row.menuEventKey.includes("@"));
  assert.deepEqual(logs, []);
});

void test("lô hết hạn hôm nay, ngày kia, đã hết hàng, đã có nhật ký, không còn trong kho hoặc là đồ tươi thì không báo", async () => {
  const { state, run } = harness({
    lots: [
      lot("today", { expiry: TODAY }),
      lot("after", { expiry: "2026-12-02" }),
      lot("expired", { expiry: "2026-11-29" }),
      lot("no-expiry", { expiry: null }),
      lot("empty", { quantity: "0" }),
      lot("dispatched", { dispatched: true }),
      lot("depleted", { status: "DEPLETED" }),
      lot("blocked", { status: "BLOCKED" }),
      lot("not-received", { deliveryStatus: "ARRIVED" }),
      lot("fresh", { entry: "DIRECT_USE" }),
      lot("unknown", { entry: null }),
      // Mục của dòng giao được ưu tiên như luồng tiếp nhận
      lot("entry-fresh", { entry: "DIRECT_USE", requestEntry: "DRY_STOCK" }),
      lot("due"),
    ],
    users: { [SCHOOL_A]: staffA },
  });
  const result = await run();
  assert.deepEqual(result, { schools: 1, lots: 1, emails: 1 });
  assert.deepEqual([...state.dispatched], ["due"]);
  assert.ok(state.outbox[0].text.includes("LOT-due"));
  for (const id of [
    "today",
    "after",
    "empty",
    "dispatched",
    "blocked",
    "fresh",
    "unknown",
    "entry-fresh",
  ])
    assert.ok(!state.outbox[0].text.includes(`LOT-${id}:`));
});

void test("đồ tươi hết hạn ngày mai không được báo và không ghi nhật ký", async () => {
  const { state, run } = harness({
    lots: [
      lot("fresh", { entry: "DIRECT_USE" }),
      lot("fresh-request", { entry: null, requestEntry: "DIRECT_USE" }),
      lot("unknown", { entry: null }),
    ],
    users: { [SCHOOL_A]: staffA },
  });
  assert.deepEqual(await run(), { schools: 0, lots: 0, emails: 0 });
  assert.equal(state.recipientCalls.length, 0);
  assert.equal(state.transactions, 0);
  assert.equal(state.dispatched.size, 0);
  assert.equal(state.outbox.length, 0);
});

void test("đồ lưu kho xác định qua dòng yêu cầu nhập vẫn được báo", async () => {
  const { state, run } = harness({
    lots: [lot("via-request", { entry: null, requestEntry: "DRY_STOCK" })],
    users: { [SCHOOL_A]: staffA },
  });
  assert.deepEqual(await run(), { schools: 1, lots: 1, emails: 1 });
  assert.deepEqual([...state.dispatched], ["via-request"]);
  assert.ok(state.outbox[0].text.includes("LOT-via-request"));
});

void test("chỉ toàn lô không đủ điều kiện thì không ghi gì", async () => {
  const { state, run } = harness({
    lots: [lot("today", { expiry: TODAY }), lot("empty", { quantity: "0" })],
    users: { [SCHOOL_A]: staffA },
  });
  assert.deepEqual(await run(), { schools: 0, lots: 0, emails: 0 });
  assert.equal(state.recipientCalls.length, 0);
  assert.equal(state.transactions, 0);
});

void test("gom đúng theo trường: mỗi trường một transaction, email chỉ có lô của trường đó", async () => {
  const { state, run } = harness({
    lots: [
      lot("a1", { schoolId: SCHOOL_A, name: "Đường" }),
      lot("b1", { schoolId: SCHOOL_B, name: "Nước mắm" }),
      lot("a2", { schoolId: SCHOOL_A, name: "Bột mì" }),
    ],
    users: {
      [SCHOOL_A]: [
        ...staffA,
        user("u3", "kho2.a@example.com"),
        // Trùng email sau chuẩn hoá: chỉ gửi một lần
        user("u4", " kho.a@example.com "),
      ],
      [SCHOOL_B]: staffB,
    },
  });
  const result = await run();
  assert.deepEqual(result, { schools: 2, lots: 3, emails: 3 });
  assert.equal(state.transactions, 2);
  const forA = state.outbox.filter((row) => row.text.includes("Trường A"));
  const forB = state.outbox.filter((row) => row.text.includes("Trường B"));
  assert.deepEqual(forA.map((row) => row.recipientEmail).sort(), [
    "kho.a@example.com",
    "kho2.a@example.com",
  ]);
  assert.deepEqual(
    forB.map((row) => row.recipientEmail),
    ["kho.b@example.com"],
  );
  for (const row of forA) {
    assert.ok(row.text.includes("LOT-a1") && row.text.includes("LOT-a2"));
    assert.ok(!row.text.includes("LOT-b1"));
    // Sắp theo tên nguyên liệu
    assert.ok(row.text.indexOf("Bột mì") < row.text.indexOf("Đường"));
  }
  assert.ok(forB[0].text.includes("LOT-b1") && !forB[0].text.includes("LOT-a"));
  assert.equal(
    new Set(state.outbox.map((row) => row.menuEventKey)).size,
    state.outbox.length,
  );
});

void test("trường không có người nhận hợp lệ thì không ghi nhật ký", async () => {
  const { state, run } = harness({
    lots: [
      lot("a1", { schoolId: SCHOOL_A }),
      lot("b1", { schoolId: SCHOOL_B }),
    ],
    users: {
      [SCHOOL_A]: [user("u1", null), user("u2", "không-phải-email")],
      [SCHOOL_B]: staffB,
    },
  });
  const result = await run();
  assert.deepEqual(result, { schools: 1, lots: 1, emails: 1 });
  assert.deepEqual([...state.dispatched], ["b1"]);
  assert.equal(state.transactions, 1);
  // Lượt sau có người nhận thì lô của trường A vẫn được báo
  const later = harness({
    lots: [lot("a1", { schoolId: SCHOOL_A })],
    users: { [SCHOOL_A]: staffA },
  });
  assert.deepEqual(await later.run(), { schools: 1, lots: 1, emails: 1 });
});

void test("chạy lại không gửi trùng", async () => {
  const { state, run } = harness({
    lots: [lot("1"), lot("2", { schoolId: SCHOOL_B })],
    users: { [SCHOOL_A]: staffA, [SCHOOL_B]: staffB },
  });
  assert.deepEqual(await run(), { schools: 2, lots: 2, emails: 2 });
  assert.deepEqual(
    await run(new Date(NOW.getTime() + LOT_EXPIRY_ALERT_INTERVAL_MS)),
    { schools: 0, lots: 0, emails: 0 },
  );
  assert.equal(state.outbox.length, 2);
  assert.equal(state.transactions, 2);
});

void test("tiến trình khác đã ghi nhật ký (vi phạm UNIQUE) thì bỏ qua trường đó, không coi là lỗi", async () => {
  const { state, logs, run } = harness({
    lots: [
      lot("a1", { schoolId: SCHOOL_A }),
      lot("b1", { schoolId: SCHOOL_B }),
    ],
    users: { [SCHOOL_A]: staffA, [SCHOOL_B]: staffB },
    beforeRecord: (lotIds, current) => {
      // Tiến trình khác commit nhật ký của trường A ngay trước lượt này
      if (lotIds.includes("a1")) current.dispatched.add("a1");
    },
  });
  const result = await run();
  assert.deepEqual(result, { schools: 1, lots: 1, emails: 1 });
  assert.deepEqual(logs, []);
  assert.deepEqual(
    state.outbox.map((row) => row.recipientEmail),
    ["kho.b@example.com"],
  );
});

void test("lỗi khác chỉ ghi log không có địa chỉ email, transaction của trường đó bị huỷ và trường khác vẫn được báo", async () => {
  let fail = true;
  const { state, logs, run } = harness({
    lots: [
      lot("a1", { schoolId: SCHOOL_A }),
      lot("b1", { schoolId: SCHOOL_B }),
    ],
    users: { [SCHOOL_A]: staffA, [SCHOOL_B]: staffB },
    failQueue: (rows) =>
      fail && rows.some((row) => row.recipientEmail === "kho.a@example.com"),
  });
  assert.deepEqual(await run(), { schools: 1, lots: 1, emails: 1 });
  assert.deepEqual([...state.dispatched], ["b1"]);
  assert.equal(logs.length, 1);
  assert.ok(!logs[0].includes("@"));
  assert.ok(!logs[0].toLowerCase().includes("kho.a"));
  // Lượt sau lỗi đã hết: lô của trường A được báo, trường B không bị báo lại
  fail = false;
  assert.deepEqual(await run(), { schools: 1, lots: 1, emails: 1 });
  assert.deepEqual([...state.dispatched].sort(), ["a1", "b1"]);
  assert.equal(state.outbox.length, 2);
});

void test("ranh giới ngày theo giờ Việt Nam khi chạy job", async () => {
  // 16:59 UTC ngày 30/11 = 23:59 ngày 30/11 ở Việt Nam → báo lô hết hạn 01/12
  const late = harness({
    lots: [lot("dec1", { expiry: "2026-12-01" })],
    users: { [SCHOOL_A]: staffA },
  });
  assert.deepEqual(await late.run(new Date("2026-11-30T16:59:00.000Z")), {
    schools: 1,
    lots: 1,
    emails: 1,
  });
  // 23:30 UTC ngày 30/11 = 06:30 ngày 01/12 ở Việt Nam → chưa chạy, dù theo UTC lô hết hạn "ngày mai"
  const early = harness({
    lots: [lot("dec1", { expiry: "2026-12-01" })],
    users: { [SCHOOL_A]: staffA },
  });
  assert.deepEqual(await early.run(new Date("2026-11-30T23:30:00.000Z")), {
    schools: 0,
    lots: 0,
    emails: 0,
  });
  // 00:30 UTC ngày 01/12 = 07:30 ngày 01/12 ở Việt Nam → ngày mai là 02/12, lô hết hạn 01/12 không báo
  const morning = harness({
    lots: [
      lot("dec1", { expiry: "2026-12-01" }),
      lot("dec2", { expiry: "2026-12-02" }),
    ],
    users: { [SCHOOL_A]: staffA },
  });
  assert.deepEqual(await morning.run(new Date("2026-12-01T00:30:00.000Z")), {
    schools: 1,
    lots: 1,
    emails: 1,
  });
  assert.deepEqual([...morning.state.dispatched], ["dec2"]);
});

void test("hàm thuần: isDueLot, groupLotsBySchool, alertRecipients", () => {
  const tomorrow = day(TOMORROW);
  assert.equal(isDueLot(lot("1"), tomorrow), true);
  assert.equal(isDueLot(lot("2", { quantity: "0" }), tomorrow), false);
  assert.equal(isDueLot(lot("3", { expiry: TODAY }), tomorrow), false);
  assert.equal(isDueLot(lot("4", { dispatched: true }), tomorrow), false);
  assert.equal(isDueLot(lot("5", { entry: "DIRECT_USE" }), tomorrow), false);
  assert.equal(
    isDueLot(lot("6", { entry: null, requestEntry: "DRY_STOCK" }), tomorrow),
    true,
  );
  assert.equal(lotHandlingType(lot("7", { entry: null })), "DIRECT_USE");
  assert.equal(
    lotHandlingType(
      lot("8", { entry: "DIRECT_USE", requestEntry: "DRY_STOCK" }),
    ),
    "DIRECT_USE",
  );
  assert.equal(
    lotHandlingType(lot("9", { entry: null, requestEntry: "DRY_STOCK" })),
    "DRY_STOCK",
  );
  const groups = groupLotsBySchool([
    lot("b", { schoolId: SCHOOL_B }),
    lot("a", { schoolId: SCHOOL_A }),
  ]);
  assert.deepEqual(
    groups.map((group) => [group.schoolId, group.lots.map((row) => row.id)]),
    [
      [SCHOOL_A, ["a"]],
      [SCHOOL_B, ["b"]],
    ],
  );
  assert.deepEqual(
    alertRecipients([
      user("1", " A@Example.COM ", "A"),
      user("2", "a@example.com", "A2"),
      user("3", null),
      user("4", "bad"),
    ]),
    [{ email: "a@example.com", fullName: "A" }],
  );
});

void test("repository: truy vấn lô còn tồn hết hạn đúng ngày, chưa có nhật ký; người nhận đúng vai trò", async () => {
  const calls: Record<string, unknown> = {};
  const fakeDb = {
    ingredientLot: {
      findMany: (args: unknown) => {
        calls.lots = args;
        return Promise.resolve([]);
      },
    },
    user: {
      findMany: (args: unknown) => {
        calls.users = args;
        return Promise.resolve([]);
      },
    },
    lotExpiryAlertDispatch: {
      createMany: (args: unknown) => {
        calls.dispatches = args;
        return Promise.resolve({ count: 2 });
      },
    },
    emailOutbox: {
      createMany: (args: unknown) => {
        calls.outbox = args;
        return Promise.resolve({ count: 1 });
      },
    },
  } as unknown as LotExpiryAlertDb;
  const tomorrow = day(TOMORROW);
  await lotExpiryAlertRepository.findDueLots(fakeDb, tomorrow);
  const lotArgs = calls.lots as { where: unknown };
  assert.deepEqual(lotArgs.where, {
    status: "AVAILABLE",
    availableQuantity: { gt: 0 },
    expiryDate: tomorrow,
    expiryAlertDispatch: { is: null },
    DeliveryItem: {
      Delivery: { status: "RECEIVED" },
      OR: [
        { IngredientEntry: { is: { handlingType: "DRY_STOCK" } } },
        {
          ingredientEntryId: null,
          SupplyRequestItem: {
            is: { IngredientEntry: { is: { handlingType: "DRY_STOCK" } } },
          },
        },
      ],
    },
  });
  await lotExpiryAlertRepository.recipients(fakeDb, SCHOOL_A);
  assert.deepEqual((calls.users as { where: unknown }).where, {
    schoolId: SCHOOL_A,
    status: "ACTIVE",
    roleCode: "INGREDIENT_MANAGEMENT_DEPARTMENT",
    email: { not: null },
  });
  await lotExpiryAlertRepository.recordDispatches(fakeDb, ["l1", "l2"]);
  assert.deepEqual(calls.dispatches, {
    data: [{ ingredientLotId: "l1" }, { ingredientLotId: "l2" }],
  });
  const row: LotExpiryOutboxRow = {
    menuEventKey: "lot-expiry/x",
    recipientEmail: "kho@example.com",
    subject: "s",
    text: "t",
    html: "h",
  };
  assert.equal(await lotExpiryAlertRepository.queueEmails(fakeDb, [row]), 1);
  assert.deepEqual(calls.outbox, { data: [row], skipDuplicates: true });
  assert.equal(
    lotExpiryAlertRepository.isDuplicateDispatch(
      new Prisma.PrismaClientKnownRequestError("duplicate", {
        code: "P2002",
        clientVersion: "test",
      }),
    ),
    true,
  );
  assert.equal(
    lotExpiryAlertRepository.isDuplicateDispatch(new Error("other")),
    false,
  );
});

void test("runtime không chạy chồng, stop chờ lượt đang chạy và lỗi chỉ ghi log", async () => {
  let tick: () => void = () => undefined;
  let runs = 0;
  let release: () => void = () => undefined;
  let cancelled = false;
  const logs: string[] = [];
  const runtime = startLotExpiryAlertRuntime({} as PrismaClient, {
    run: () => {
      runs++;
      return new Promise<void>((resolve) => {
        release = resolve;
      });
    },
    schedule: (next) => {
      tick = next;
      return () => {
        cancelled = true;
      };
    },
    logError: (message) => logs.push(message),
  });
  tick();
  tick();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(runs, 1);
  const stopped = runtime.stop();
  release();
  await stopped;
  assert.equal(cancelled, true);
  tick();
  assert.equal(runs, 1);
  assert.equal(logs.length, 0);

  const failing = startLotExpiryAlertRuntime({} as PrismaClient, {
    run: () => Promise.reject(new Error("db down kho.a@example.com")),
    schedule: () => () => undefined,
    logError: (message) => logs.push(message),
  });
  await failing.stop();
  assert.deepEqual(logs, [
    "Job cảnh báo đồ kho sắp hết hạn tạm thời không hoạt động.",
  ]);
});
