import assert from "node:assert/strict";
import test from "node:test";
import type { PrismaClient } from "../src/generated/prisma/client";
import type {
  AutoSendRepository,
  AutoSendSchool,
} from "../src/modules/supply-order/auto-send.repository";
import {
  AUTO_SEND_REFRESH_MS,
  CLOCK_CHECK_MS,
  autoSendDelay,
  clockJumped,
  startAutoSendRuntime,
} from "../src/modules/supply-order/auto-send.runtime";
import {
  createAutoSendService,
  dueAutoSends,
  nextAutoSendAt,
  nextSchoolDay,
  vietnamAt,
} from "../src/modules/supply-order/auto-send.service";

// specs/batch1-auto-send-run: mốc BGH Đợt 1 lúc 05:00, Đợt 2 lúc 07:00 (giờ Việt Nam).
const time = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00.000Z`);
const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
/** Giờ Việt Nam → UTC. */
const vn = (iso: string, hhmm: string) =>
  new Date(new Date(`${iso}T${hhmm}:00.000Z`).getTime() - 7 * 3600 * 1000);
const years = [
  { startDate: day("2026-09-01"), endDate: day("2027-05-31"), holidays: [] },
];
const school = (
  batch1OrderMode: "DAILY_MANUAL" | "WEEKLY_AUTO",
): AutoSendSchool => ({
  id: "00000000-0000-4000-8000-0000000000aa",
  name: "Trường A",
  batch1OrderMode,
  processWindows: [
    { process: "SUPPLY_REQUEST_BATCH_1", timeOfDay: time("05:00") },
    { process: "SUPPLY_REQUEST_BATCH_2", timeOfDay: time("07:00") },
  ],
  academicYears: years,
});
const iso = (date: Date) => date.toISOString().slice(0, 10);
const summary = (rows: { batchNo: number; date: Date }[]) =>
  rows.map((row) => `${row.batchNo}:${iso(row.date)}`);

void test("vietnamAt converts a milestone of a Vietnam day to UTC", () => {
  assert.equal(
    vietnamAt(day("2026-12-13"), time("15:00")).toISOString(),
    "2026-12-13T08:00:00.000Z",
  );
});

void test("nextSchoolDay skips the weekend", () => {
  assert.equal(iso(nextSchoolDay(day("2026-12-11"), years)!), "2026-12-14");
});

void test("specs/next-day-attendance FR-012: đơn tới hạn chỉ trong [mốc − 2 phút, mốc] của chính ngày học", () => {
  const due = (
    at: Date,
    mode: "DAILY_MANUAL" | "WEEKLY_AUTO" = "DAILY_MANUAL",
  ) => summary(dueAutoSends(school(mode), at));
  // Mốc Đợt 1 05:00: chưa tới 04:58 thì chưa gửi; 04:58–05:00 gửi Đợt 1 của chính Thứ Hai.
  assert.deepEqual(due(vn("2026-12-14", "04:57")), []);
  assert.deepEqual(due(vn("2026-12-14", "04:58")), ["1:2026-12-14"]);
  assert.deepEqual(due(vn("2026-12-14", "05:00")), ["1:2026-12-14"]);
  // Sau mốc không gửi nữa (mốc BGH là hạn chót).
  assert.deepEqual(due(vn("2026-12-14", "05:01")), []);
  // Mốc Đợt 2 07:00.
  assert.deepEqual(due(vn("2026-12-14", "06:58")), ["2:2026-12-14"]);
  assert.deepEqual(due(vn("2026-12-14", "07:01")), []);
  // Chủ nhật không phải ngày học.
  assert.deepEqual(due(vn("2026-12-13", "04:59")), []);
  // Theo tuần: chỉ Đợt 2.
  assert.deepEqual(due(vn("2026-12-14", "04:59"), "WEEKLY_AUTO"), []);
  assert.deepEqual(due(vn("2026-12-14", "06:59"), "WEEKLY_AUTO"), [
    "2:2026-12-14",
  ]);
});

void test("specs/next-day-attendance FR-012: lần chạy kế tiếp là mốc − 2 phút gần nhất, bỏ qua ngày nghỉ", () => {
  const next = (
    at: Date,
    mode: "DAILY_MANUAL" | "WEEKLY_AUTO" = "DAILY_MANUAL",
  ) => nextAutoSendAt(school(mode), at)?.toISOString();
  assert.equal(
    next(vn("2026-12-14", "03:00")),
    vn("2026-12-14", "04:58").toISOString(),
  );
  assert.equal(
    next(vn("2026-12-14", "04:58")),
    vn("2026-12-14", "06:58").toISOString(),
  );
  // Thứ Sáu chiều -> Thứ Hai 04:58.
  assert.equal(
    next(vn("2026-12-11", "15:00")),
    vn("2026-12-14", "04:58").toISOString(),
  );
  assert.equal(
    next(vn("2026-12-14", "03:00"), "WEEKLY_AUTO"),
    vn("2026-12-14", "06:58").toISOString(),
  );
});

void test("runtime hẹn giờ đúng lần chạy kế tiếp, tối đa 30 phút", () => {
  const now = vn("2026-12-14", "04:50");
  assert.equal(autoSendDelay(vn("2026-12-14", "04:58"), now), 8 * 60 * 1000);
  assert.equal(
    autoSendDelay(vn("2026-12-14", "09:00"), now),
    AUTO_SEND_REFRESH_MS,
  );
  assert.equal(autoSendDelay(null, now), AUTO_SEND_REFRESH_MS);
  assert.equal(autoSendDelay(vn("2026-12-14", "04:00"), now), 0);
});

function fakeRepository(overrides: Partial<AutoSendRepository>) {
  const emails: {
    menuEventKey: string;
    recipientEmail: string;
    subject: string;
  }[] = [];
  const repository = {
    schools: () => Promise.resolve([school("DAILY_MANUAL")]),
    hasRequest: () => Promise.resolve(false),
    round2Status: () => Promise.resolve(null),
    actor: () => Promise.resolve(null),
    boardMembers: () =>
      Promise.resolve([{ email: "bgh@example.com", fullName: "BGH" }]),
    ingredientManagers: () =>
      Promise.resolve([{ email: "bqlnl@example.com", fullName: "BQL NL" }]),
    queueEmail: (_db: unknown, data: (typeof emails)[number]) => {
      emails.push(data);
      return Promise.resolve({ count: 1 });
    },
    createRequest: () => {
      throw new Error("must not create");
    },
    ...overrides,
  } as unknown as AutoSendRepository;
  return { repository, emails };
}

void test("orders already sent for the batch are not sent again", async () => {
  const { repository, emails } = fakeRepository({
    hasRequest: () => Promise.resolve(true),
  });
  const service = createAutoSendService({
    connect: () => Promise.resolve({} as PrismaClient),
    now: () => vn("2026-12-14", "06:59"),
    repository,
    autoFinalizeDay: () => {
      throw new Error("must not finalize");
    },
  });
  assert.equal(await service.runDue(), 0);
  assert.equal(emails.length, 0);
});

void test("a blocked auto-send emails BQL NL once per reason, retries only until the milestone", async () => {
  const { repository, emails } = fakeRepository({});
  const errors: string[] = [];
  const service = createAutoSendService({
    connect: () => Promise.resolve({} as PrismaClient),
    now: () => vn("2026-12-14", "05:00"),
    repository,
    logError: (message) => errors.push(message),
  });
  assert.equal(await service.runDue(), 0);
  assert.equal(emails.length, 1);
  assert.equal(emails[0].recipientEmail, "bqlnl@example.com");
  assert.match(
    emails[0].subject,
    /Chưa tự gửi được đơn Đợt 1 ngày 14\/12\/2026/,
  );
  // Lượt sau cùng lý do: cùng khóa, outbox bỏ qua bản trùng.
  await service.runDue();
  assert.equal(emails[1].menuEventKey, emails[0].menuEventKey);
  assert.match(emails[0].subject, /Đợt 1/);
  assert.deepEqual(errors, []);
  // Sau mốc: không thử lại, không email thêm.
  const late = createAutoSendService({
    connect: () => Promise.resolve({} as PrismaClient),
    now: () => vn("2026-12-14", "05:01"),
    repository,
  });
  assert.equal(await late.runDue(), 0);
  assert.equal(emails.length, 2);
});

void test("Đợt 2 is skipped when the round is not needed", async () => {
  let finalized = 0;
  const { repository, emails } = fakeRepository({
    schools: (() => Promise.resolve([school("WEEKLY_AUTO")])) as never,
    actor: () =>
      Promise.resolve({ id: "00000000-0000-4000-8000-0000000000bb" }),
    round2Status: () => Promise.resolve("NOT_NEEDED"),
  });
  const service = createAutoSendService({
    connect: () => Promise.resolve({} as PrismaClient),
    now: () => vn("2026-12-14", "07:00"),
    repository,
    autoFinalizeDay: () => {
      finalized++;
      return Promise.resolve(0);
    },
  });
  assert.equal(await service.runDue(), 0);
  assert.equal(finalized, 0);
  assert.equal(emails.length, 0);
});

void test("runtime does not overlap runs, schedules the next run and stop waits for the active run", async () => {
  let release!: () => void;
  let runs = 0;
  let tick: (() => void) | undefined;
  const delays: number[] = [];
  const runtime = startAutoSendRuntime(undefined, {
    run: () => {
      runs++;
      return new Promise<void>((resolve) => {
        release = resolve;
      });
    },
    nextRunAt: () => Promise.resolve(vn("2026-12-14", "04:58")),
    now: () => vn("2026-12-14", "04:50"),
    setTimer: (callback, delayMs) => {
      tick = callback;
      delays.push(delayMs);
      return () => undefined;
    },
  });
  // Lượt đầu chạy ngay khi khởi động; chưa xong thì chưa hẹn giờ.
  await Promise.resolve();
  assert.equal(runs, 1);
  assert.equal(tick, undefined);
  release();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(delays, [8 * 60 * 1000]);
  tick!();
  await Promise.resolve();
  assert.equal(runs, 2);
  tick!();
  assert.equal(runs, 2, "không chạy chồng");
  const stopped = runtime.stop();
  release();
  await stopped;
  assert.deepEqual(delays, [8 * 60 * 1000], "đã dừng thì không hẹn thêm");
});

// specs/supply-round-qa-fixes phần C: chỉnh giờ máy (vd. lùi về 07:56 để thử mốc 08:00) thì hẹn lại theo giờ mới.
void test("runtime: giờ máy bị chỉnh thì chạy lại ngay và hẹn theo giờ mới; giờ không đổi thì không làm gì", async () => {
  let wall = vn("2026-12-22", "08:07").getTime();
  let real = 0;
  let runs = 0;
  let watch: (() => void) | undefined;
  let watchCancelled = false;
  const delays: number[] = [];
  const cancelled: number[] = [];
  const runtime = startAutoSendRuntime(undefined, {
    run: () => {
      runs++;
      return Promise.resolve();
    },
    // Lượt kế tiếp: mốc 07:58 gần nhất sau giờ máy hiện tại.
    nextRunAt: () =>
      Promise.resolve(
        wall < vn("2026-12-22", "07:58").getTime()
          ? vn("2026-12-22", "07:58")
          : vn("2026-12-23", "07:58"),
      ),
    now: () => new Date(wall),
    monotonic: () => real,
    setTimer: (_callback, delayMs) => {
      const id = delays.push(delayMs);
      return () => cancelled.push(id);
    },
    setInterval: (callback, intervalMs) => {
      assert.equal(intervalMs, CLOCK_CHECK_MS);
      watch = callback;
      return () => {
        watchCancelled = true;
      };
    },
  });
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  await settle();
  // Khởi động lúc 08:07: mốc hôm nay đã qua, hẹn tối đa 30 phút.
  assert.equal(runs, 1);
  assert.deepEqual(delays, [AUTO_SEND_REFRESH_MS]);

  // Một phút trôi bình thường: không chạy lại.
  wall += 60_000;
  real += 60_000;
  watch!();
  await settle();
  assert.equal(runs, 1);

  // Người dùng lùi giờ máy về 07:56: chạy lại ngay, hủy lượt cũ, hẹn tới 07:58 (2 phút).
  real += 60_000;
  wall = vn("2026-12-22", "07:56").getTime();
  watch!();
  await settle();
  assert.equal(runs, 2);
  assert.deepEqual(cancelled, [1]);
  assert.deepEqual(delays, [AUTO_SEND_REFRESH_MS, 2 * 60 * 1000]);

  await runtime.stop();
  assert.equal(watchCancelled, true);
});

void test("clockJumped: lệch quá 1 phút giữa giờ máy và thời gian thật", () => {
  assert.equal(clockJumped(60_000, 60_000), false);
  assert.equal(clockJumped(60_000 + 30_000, 60_000), false);
  assert.equal(clockJumped(-11 * 60_000, 60_000), true);
  assert.equal(clockJumped(3 * 60 * 60_000, 60_000), true);
});

void test("missing milestones: BGH is emailed once per school day, weekly mode only needs Đợt 2", async () => {
  const onlyBatch2 = (mode: "DAILY_MANUAL" | "WEEKLY_AUTO") => {
    const row = school(mode);
    return {
      ...row,
      processWindows: row.processWindows.filter(
        (window) => window.process === "SUPPLY_REQUEST_BATCH_2",
      ),
    };
  };
  const run = async (mode: "DAILY_MANUAL" | "WEEKLY_AUTO", at: Date) => {
    const { repository, emails } = fakeRepository({
      schools: (() => Promise.resolve([onlyBatch2(mode)])) as never,
      hasRequest: () => Promise.resolve(true),
    });
    const service = createAutoSendService({
      connect: () => Promise.resolve({} as PrismaClient),
      now: () => at,
      repository,
    });
    await service.runDue();
    return emails;
  };
  // Thứ Hai: theo ngày thiếu mốc Đợt 1 → báo BGH.
  const monday = await run("DAILY_MANUAL", vn("2026-12-14", "09:00"));
  assert.equal(monday.length, 1);
  assert.equal(monday[0].recipientEmail, "bgh@example.com");
  assert.match(monday[0].menuEventKey, /^auto-send-milestone:.*:2026-12-14:/);
  // Thứ Bảy (ngày mai Chủ nhật cũng nghỉ): không báo.
  assert.equal(
    (await run("DAILY_MANUAL", vn("2026-12-12", "09:00"))).length,
    0,
  );
  // Theo tuần chỉ cần mốc Đợt 2: đủ, không báo.
  assert.equal((await run("WEEKLY_AUTO", vn("2026-12-14", "09:00"))).length, 0);
});
