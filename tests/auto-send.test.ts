import assert from "node:assert/strict";
import test from "node:test";
import type { PrismaClient } from "../src/generated/prisma/client";
import type {
  AutoSendRepository,
  AutoSendSchool,
} from "../src/modules/supply-order/auto-send.repository";
import { startAutoSendRuntime } from "../src/modules/supply-order/auto-send.runtime";
import {
  createAutoSendService,
  dueAutoSends,
  nextSchoolDay,
  vietnamAt,
} from "../src/modules/supply-order/auto-send.service";

// specs/batch1-auto-send-run: mốc BGH Đợt 1 lúc 15:00, Đợt 2 lúc 07:00 (giờ Việt Nam).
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
    { process: "SUPPLY_REQUEST_BATCH_1", timeOfDay: time("15:00") },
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

void test("daily + auto: Đợt 1 for Monday is due at Sunday's milestone, not before", () => {
  // Thứ Sáu 15:05: Đợt 1 Thứ Hai chưa tới mốc (mốc là 15:00 Chủ nhật); Đợt 2 hôm nay đã tới mốc.
  assert.deepEqual(
    summary(dueAutoSends(school("DAILY_MANUAL"), vn("2026-12-11", "15:05"))),
    ["2:2026-12-11"],
  );
  // Chủ nhật 14:59: chưa tới mốc; 15:00: tới mốc. Chủ nhật không có Đợt 2.
  assert.deepEqual(
    summary(dueAutoSends(school("DAILY_MANUAL"), vn("2026-12-13", "14:59"))),
    [],
  );
  assert.deepEqual(
    summary(dueAutoSends(school("DAILY_MANUAL"), vn("2026-12-13", "15:00"))),
    ["1:2026-12-14"],
  );
  // Thứ Hai 06:59 chưa tới mốc Đợt 2; 15:00 tới mốc Đợt 1 của Thứ Ba.
  assert.deepEqual(
    summary(dueAutoSends(school("DAILY_MANUAL"), vn("2026-12-14", "06:59"))),
    [],
  );
  assert.deepEqual(
    summary(dueAutoSends(school("DAILY_MANUAL"), vn("2026-12-14", "15:00"))),
    ["1:2026-12-15", "2:2026-12-14"],
  );
});

void test("weekly + auto: only Đợt 2 is sent automatically", () => {
  assert.deepEqual(
    summary(dueAutoSends(school("WEEKLY_AUTO"), vn("2026-12-14", "15:00"))),
    ["2:2026-12-14"],
  );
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
    now: () => vn("2026-12-14", "15:00"),
    repository,
    autoFinalizeDay: () => {
      throw new Error("must not finalize");
    },
  });
  assert.equal(await service.runDue(), 0);
  assert.equal(emails.length, 0);
});

void test("a blocked auto-send emails BQL NL once per reason and retries later", async () => {
  const { repository, emails } = fakeRepository({});
  const errors: string[] = [];
  const service = createAutoSendService({
    connect: () => Promise.resolve({} as PrismaClient),
    now: () => vn("2026-12-13", "15:00"),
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
  assert.deepEqual(errors, []);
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

void test("runtime does not overlap runs and stop waits for the active run", async () => {
  let release!: () => void;
  let runs = 0;
  let tick!: () => void;
  const runtime = startAutoSendRuntime(undefined, {
    run: () => {
      runs++;
      return new Promise<void>((resolve) => {
        release = resolve;
      });
    },
    schedule: (callback) => {
      tick = callback;
      return () => undefined;
    },
  });
  // Lượt đầu chạy ngay khi khởi động; tick trong lúc đang chạy bị bỏ qua.
  await Promise.resolve();
  tick();
  await Promise.resolve();
  assert.equal(runs, 1);
  const stopped = runtime.stop();
  release();
  await stopped;
  tick();
  assert.equal(runs, 1);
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
