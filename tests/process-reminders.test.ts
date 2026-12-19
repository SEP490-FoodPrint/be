import assert from "node:assert/strict";
import { test } from "node:test";
import { ROLES } from "../src/constants/roles";
import type { Prisma, PrismaClient } from "../src/generated/prisma/client";
import {
  PROCESS_REMINDER_INTERVAL_MS,
  PROCESS_REMINDER_WINDOW_MINUTES,
  buildProcessReminderEmail,
  dueProcessReminders,
  dispatchKey,
  dueOccurrenceDate,
  formatLeadTime,
  isReminderDay,
  normalizeRecipients,
  reminderRoleCodes,
  schoolMilestones,
  type DueProcessReminder,
  type ReminderAcademicYear,
} from "../src/modules/school-time-window/process-reminder";
import {
  createProcessReminderRepository,
  type ProcessReminderDispatchClaim,
  type ProcessReminderOutboxRow,
  type ProcessReminderRecipientRow,
  type ProcessReminderRepository,
  type ProcessReminderRoleRow,
  type ProcessReminderRuleRow,
  type ProcessReminderSchoolRow,
  type WeeklyDeliveryOrderRow,
} from "../src/modules/school-time-window/process-reminder.repository";
import {
  runProcessReminders,
  startProcessReminderRuntime,
} from "../src/modules/school-time-window/process-reminder.runtime";
import { renderLetterEmail } from "../src/utils/branded-email";

const SCHOOL_ID = "10000000-0000-4000-8000-000000000001";
const SCHOOL_NAME = "Trường Tiểu học Hoa Sen";

/** Ngày `@db.Date` (00:00 UTC). */
const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
/** Giờ `@db.Time` (giờ Việt Nam lưu dạng 1970-01-01THH:mm UTC). */
const time = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00.000Z`);
/** Thời điểm theo giờ Việt Nam. */
const vn = (iso: string, hhmm: string, seconds = "00") =>
  new Date(`${iso}T${hhmm}:${seconds}+07:00`);

// 2026-12-07 là Thứ Hai (ngày học), 2026-12-08 là ngày nghỉ, 2026-12-12/13 là cuối tuần.
const MONDAY = "2026-12-07";
const lunch = {
  id: "meal-lunch",
  name: "Bữa trưa",
  servingStart: time("11:00"),
  menuDayDishs: [{ MenuDay: { menuDate: day(MONDAY) } }],
};
const YEAR: ReminderAcademicYear = {
  startDate: day("2026-09-05"),
  endDate: day("2027-05-31"),
  holidays: [
    { date: "2026-12-08", reason: "Nghỉ bù" },
    { startDate: "2027-01-26", endDate: "2027-02-05", reason: "Tết" },
  ],
};

function school(
  overrides: Partial<ProcessReminderSchoolRow> = {},
): ProcessReminderSchoolRow {
  return {
    id: SCHOOL_ID,
    name: SCHOOL_NAME,
    schoolMeals: [lunch],
    processWindows: [
      { process: "MENU_SUBMISSION", dayOfWeek: 5, timeOfDay: time("17:00") },
      {
        process: "DELIVERY_RECEIPT_BATCH_1",
        dayOfWeek: null,
        timeOfDay: time("06:00"),
      },
      { process: "MEAL_ATTENDANCE", dayOfWeek: null, timeOfDay: time("07:30") },
    ],
    academicYears: [YEAR],
    ...overrides,
  };
}

interface FakeState {
  rules: ProcessReminderRuleRow[];
  roles?: ProcessReminderRoleRow[];
  schools?: ProcessReminderSchoolRow[];
  schoolUsers?: ProcessReminderRecipientRow[];
  findUsers?: (query: Prisma.UserFindManyArgs) => ProcessReminderRecipientRow[];
  supplierUsers?: (order: {
    schoolId: string;
    deliveryDate: Date;
    batchNo: number;
  }) => ProcessReminderRecipientRow[];
  /** Mô phỏng đọc nhật ký trước khi tiến trình khác commit. */
  hideExistingDispatches?: boolean;
  claimError?: Error;
  queueError?: Error;
  weeklyOrders?: WeeklyDeliveryOrderRow[];
  weeklyRequestMissing?: boolean;
}

/** Repository giả + transaction giả có rollback, ghi lại lời gọi để kiểm tra. */
function fakeJob(state: FakeState) {
  const dispatches: ProcessReminderDispatchClaim[] = [];
  const outbox: ProcessReminderOutboxRow[] = [];
  const calls = {
    activeSchools: 0,
    schoolRoleRecipients: [] as { schoolId: string; roleCodes: string[] }[],
    supplierRecipients: [] as {
      schoolId: string;
      deliveryDate: Date;
      batchNo: number;
    }[],
    claims: 0,
    weeklyRequestMissing: [] as { schoolId: string; weekStart: Date }[],
  };
  const repository: ProcessReminderRepository = {
    activeRules: () => Promise.resolve(state.rules),
    reminderRoles: () => Promise.resolve(state.roles ?? []),
    activeSchools: () => {
      calls.activeSchools += 1;
      return Promise.resolve(state.schools ?? [school()]);
    },
    existingDispatches: () =>
      Promise.resolve(state.hideExistingDispatches ? [] : [...dispatches]),
    schoolRoleRecipients: (db, schoolId, roleCodes, meal) => {
      calls.schoolRoleRecipients.push({ schoolId, roleCodes: [...roleCodes] });
      if (state.findUsers)
        return createProcessReminderRepository().schoolRoleRecipients(
          db,
          schoolId,
          roleCodes,
          meal,
        );
      return Promise.resolve(state.schoolUsers ?? []);
    },
    supplierRecipients: (_db, order) => {
      calls.supplierRecipients.push(order);
      return Promise.resolve(state.supplierUsers?.(order) ?? []);
    },
    claimDispatch: (_tx, claim) => {
      calls.claims += 1;
      if (state.claimError) return Promise.reject(state.claimError);
      if (dispatches.some((row) => dispatchKey(row) === dispatchKey(claim)))
        return Promise.resolve(false);
      dispatches.push(claim);
      return Promise.resolve(true);
    },
    weeklyDeliveryOrders: () => Promise.resolve(state.weeklyOrders ?? []),
    weeklyRequestMissing: (_db, schoolId, weekStart) => {
      calls.weeklyRequestMissing.push({ schoolId, weekStart });
      return Promise.resolve(state.weeklyRequestMissing ?? false);
    },
    queueEmails: (_tx, rows) => {
      if (state.queueError) return Promise.reject(state.queueError);
      const fresh = rows.filter(
        (row) => !outbox.some((sent) => sent.menuEventKey === row.menuEventKey),
      );
      outbox.push(...fresh);
      return Promise.resolve(fresh.length);
    },
  };
  const db = {
    user: {
      findMany: (query: Prisma.UserFindManyArgs) =>
        Promise.resolve(state.findUsers?.(query) ?? []),
    },
    async $transaction<T>(
      fn: (tx: Prisma.TransactionClient) => Promise<T>,
    ): Promise<T> {
      const dispatchCount = dispatches.length;
      const outboxCount = outbox.length;
      try {
        return await fn({} as Prisma.TransactionClient);
      } catch (error) {
        dispatches.length = dispatchCount;
        outbox.length = outboxCount;
        throw error;
      }
    },
  } as unknown as PrismaClient;
  const errors: string[] = [];
  const run = (now: Date) =>
    runProcessReminders(db, {
      now,
      repository,
      logError: (message) => errors.push(message),
    });
  return { run, dispatches, outbox, calls, errors };
}

const teacher = {
  email: "  GVCN.Lan@Example.com ",
  fullName: "Nguyễn Thị Lan",
};

// ---------------------------------------------------------------------------
// Hàm thuần (T008)
// ---------------------------------------------------------------------------

void test("FR-006: cảnh báo đến hạn từ đúng phút mốc − X và bỏ qua khi quá 10 phút", () => {
  const attendance = { dayOfWeek: null, minuteOfDay: 7 * 60 + 30 };
  assert.equal(PROCESS_REMINDER_WINDOW_MINUTES, 10);
  assert.equal(
    dueOccurrenceDate(attendance, 15, vn(MONDAY, "07:14", "59")),
    null,
  );
  assert.deepEqual(
    dueOccurrenceDate(attendance, 15, vn(MONDAY, "07:15")),
    day(MONDAY),
  );
  assert.deepEqual(
    dueOccurrenceDate(attendance, 15, vn(MONDAY, "07:24", "59")),
    day(MONDAY),
  );
  assert.equal(dueOccurrenceDate(attendance, 15, vn(MONDAY, "07:25")), null);
});

void test("FR-006: ngày của mốc là ngày sau khi mốc − X rơi sang hôm trước", () => {
  const receipt = { dayOfWeek: null, minuteOfDay: 6 * 60 };
  // 06:00 Thứ Hai, nhắc trước 8 giờ = 22:00 Chủ nhật.
  assert.deepEqual(
    dueOccurrenceDate(receipt, 480, vn("2026-12-06", "22:00")),
    day(MONDAY),
  );
  const earlyMilestone = { dayOfWeek: null, minuteOfDay: 5 };
  assert.deepEqual(
    dueOccurrenceDate(earlyMilestone, 10, vn("2026-12-06", "23:55")),
    day(MONDAY),
  );
  // Nhắc trước 2 ngày.
  assert.deepEqual(
    dueOccurrenceDate(receipt, 2880, vn("2026-12-05", "06:03")),
    day(MONDAY),
  );
});

void test("FR-008: mốc thực đơn theo thứ đã cấu hình trong tuần", () => {
  const menu = { dayOfWeek: 5, minuteOfDay: 17 * 60 };
  assert.deepEqual(
    dueOccurrenceDate(menu, 60, vn("2026-12-11", "16:00")),
    day("2026-12-11"),
  );
  assert.equal(dueOccurrenceDate(menu, 60, vn("2026-12-10", "16:00")), null);
  assert.deepEqual(
    dueOccurrenceDate(menu, 1440, vn("2026-12-10", "17:05")),
    day("2026-12-11"),
  );
});

void test("FR-008: quy trình hằng ngày chỉ nhắc vào ngày học; thực đơn chỉ cần trong năm học", () => {
  const years = [YEAR];
  assert.equal(isReminderDay("MEAL_ATTENDANCE", day(MONDAY), years), true);
  assert.equal(isReminderDay("MEAL", day("2026-12-08"), years), false);
  assert.equal(isReminderDay("MEAL", day("2027-01-27"), years), false);
  assert.equal(isReminderDay("MEAL", day("2026-12-12"), years), false);
  assert.equal(isReminderDay("MEAL", day("2026-12-13"), years), false);
  assert.equal(isReminderDay("MEAL", day("2027-06-14"), years), false);
  assert.equal(isReminderDay("MEAL", day(MONDAY), []), false);
  assert.equal(
    isReminderDay("MENU_SUBMISSION", day("2026-12-12"), years),
    true,
  );
  assert.equal(
    isReminderDay("MENU_SUBMISSION", day("2026-12-08"), years),
    true,
  );
  assert.equal(
    isReminderDay("MENU_SUBMISSION", day("2027-06-12"), years),
    false,
  );
  const broken = { ...YEAR, holidays: [{ date: "07/12/2026" }] };
  assert.equal(isReminderDay("MEAL", day(MONDAY), [broken]), false);
});

void test("FR-009: vai trò mặc định khi System Admin chưa cấu hình", () => {
  assert.deepEqual(reminderRoleCodes("MEAL_ATTENDANCE", []), [
    ROLES.HOMEROOM_TEACHER,
  ]);
  assert.deepEqual(reminderRoleCodes("MENU_SUBMISSION", []), [
    ROLES.SCHOOL_NUTRITION_OFFICER,
  ]);
  assert.deepEqual(
    reminderRoleCodes("MEAL_ATTENDANCE", [
      { process: "MEAL_ATTENDANCE", roleCode: ROLES.SCHOOL_MANAGEMENT_BOARD },
      { process: "MEAL", roleCode: ROLES.SCHOOL_KITCHEN_STAFF },
    ]),
    [ROLES.SCHOOL_MANAGEMENT_BOARD],
  );
  assert.deepEqual(reminderRoleCodes("DELIVERY_RECEIPT_BATCH_1", []), []);
  assert.deepEqual(reminderRoleCodes("MEAL", []), [ROLES.SCHOOL_KITCHEN_STAFF]);
});

void test("người nhận: bỏ email trống/sai định dạng và trùng không phân biệt hoa thường", () => {
  assert.deepEqual(
    normalizeRecipients([
      teacher,
      { email: "gvcn.lan@example.com", fullName: "Trùng" },
      { email: null, fullName: "Không email" },
      { email: "khong-hop-le", fullName: "Sai" },
    ]),
    [{ email: "gvcn.lan@example.com", fullName: "Nguyễn Thị Lan" }],
  );
  assert.equal(formatLeadTime(15), "15 phút");
  assert.equal(formatLeadTime(90), "1 giờ 30 phút");
  assert.equal(formatLeadTime(1440), "1 ngày");
});

void test("Email tiếng Việt: hạn điểm danh nhóm B, tên trường và các hạn thực đơn", () => {
  const attendance: DueProcessReminder = {
    schoolId: SCHOOL_ID,
    schoolName: SCHOOL_NAME,
    process: "MEAL_ATTENDANCE",
    schoolMealId: null,
    schoolMealName: null,
    minutesBefore: 15,
    occurrenceDate: day(MONDAY),
    minuteOfDay: 7 * 60 + 30,
  };
  const daily = buildProcessReminderEmail(attendance, "Nguyễn Thị Lan");
  const dailyText = renderLetterEmail(daily.letter, { logoUrl: null }).text;
  assert.match(
    daily.subject,
    /điểm danh các bữa nhóm B.*hạn 07:30 Thứ Hai 07\/12\/2026/,
  );
  for (const part of [
    "Kính gửi Nguyễn Thị Lan,",
    "Điểm danh",
    "Hạn điểm danh",
    SCHOOL_NAME,
    "15 phút",
  ])
    assert.ok(dailyText.includes(part), part);

  const menu = buildProcessReminderEmail(
    {
      ...attendance,
      process: "MENU_SUBMISSION",
      minutesBefore: 60,
      occurrenceDate: day("2026-12-11"),
      minuteOfDay: 17 * 60,
    },
    "Trần Văn Dinh",
  );
  const menuText = renderLetterEmail(menu.letter, { logoUrl: null }).text;
  assert.match(menu.subject, /thực đơn tuần 14\/12\/2026 – 18\/12\/2026/);
  for (const part of [
    "Tạo thực đơn",
    SCHOOL_NAME,
    "Hạn mong muốn nộp",
    "17:00 Thứ Sáu 11/12/2026",
    "Hết Chủ nhật 13/12/2026",
  ])
    assert.ok(menuText.includes(part), part);

  const receipt = buildProcessReminderEmail(
    {
      ...attendance,
      process: "DELIVERY_RECEIPT_BATCH_2",
      minuteOfDay: 9 * 60 + 30,
    },
    "NCC An Phát",
  );
  const receiptText = renderLetterEmail(receipt.letter, { logoUrl: null }).text;
  assert.ok(receiptText.includes("Nhận đơn hàng đợt 2"));
  assert.ok(receiptText.includes("đợt 2 cho"));
  assert.ok(receiptText.includes("là 09:30"));
  assert.ok(receiptText.includes("quá hạn trường không nhận hàng"));
  assert.match(receipt.subject, /Nhận đơn hàng đợt 2 hạn giao 09:30/);
  assert.ok(receiptText.includes("Hạn giao 09:30"));
});

// ---------------------------------------------------------------------------
// Runtime + repository giả (T009)
// ---------------------------------------------------------------------------

void test("US3-1: điểm danh 07:30, nhắc 15 phút → GVCN nhận một email lúc 07:15; chạy lại không gửi trùng", async () => {
  const job = fakeJob({
    rules: [{ process: "MEAL_ATTENDANCE", minutesBefore: 15 }],
    schoolUsers: [teacher],
  });
  assert.deepEqual(await job.run(vn(MONDAY, "07:15")), {
    dispatched: 1,
    emails: 1,
  });
  assert.deepEqual(job.calls.schoolRoleRecipients, [
    { schoolId: SCHOOL_ID, roleCodes: [ROLES.HOMEROOM_TEACHER] },
  ]);
  assert.deepEqual(job.dispatches, [
    {
      schoolId: SCHOOL_ID,
      process: "MEAL_ATTENDANCE",
      schoolMealId: null,
      occurrenceDate: day(MONDAY),
      minutesBefore: 15,
    },
  ]);
  assert.equal(job.outbox.length, 1);
  const [email] = job.outbox;
  assert.equal(email.recipientEmail, "gvcn.lan@example.com");
  assert.match(email.subject, /điểm danh các bữa nhóm B.*hạn 07:30/);
  assert.ok(
    email.menuEventKey.startsWith(
      `process-reminder/${SCHOOL_ID}/MEAL_ATTENDANCE/${MONDAY}/15/`,
    ),
  );
  assert.ok(!email.menuEventKey.includes("example.com"));

  assert.deepEqual(await job.run(vn(MONDAY, "07:16")), {
    dispatched: 0,
    emails: 0,
  });
  assert.equal(job.calls.schoolRoleRecipients.length, 1);
  assert.equal(job.outbox.length, 1);
  assert.deepEqual(job.errors, []);
});

void test("FR-007: tiến trình khác đã giành nhật ký thì không ghi outbox và không coi là lỗi", async () => {
  const job = fakeJob({
    rules: [{ process: "MEAL_ATTENDANCE", minutesBefore: 15 }],
    schoolUsers: [teacher],
    hideExistingDispatches: true,
  });
  await job.run(vn(MONDAY, "07:15"));
  assert.deepEqual(await job.run(vn(MONDAY, "07:16")), {
    dispatched: 0,
    emails: 0,
  });
  assert.equal(job.calls.claims, 2);
  assert.equal(job.outbox.length, 1);
  assert.deepEqual(job.errors, []);

  const conflict = fakeJob({
    rules: [{ process: "MEAL_ATTENDANCE", minutesBefore: 15 }],
    schoolUsers: [teacher],
    claimError: Object.assign(new Error("Unique constraint failed"), {
      code: "P2002",
    }),
  });
  assert.deepEqual(await conflict.run(vn(MONDAY, "07:15")), {
    dispatched: 0,
    emails: 0,
  });
  assert.deepEqual(conflict.errors, []);
});

void test("US3-2: ngày nghỉ, cuối tuần hoặc ngoài năm học thì không gửi cảnh báo hằng ngày", async () => {
  for (const date of ["2026-12-08", "2026-12-12", "2026-12-13", "2027-06-14"]) {
    const job = fakeJob({
      rules: [{ process: "MEAL_ATTENDANCE", minutesBefore: 15 }],
      schoolUsers: [teacher],
    });
    assert.deepEqual(await job.run(vn(date, "07:15")), {
      dispatched: 0,
      emails: 0,
    });
    assert.equal(job.calls.schoolRoleRecipients.length, 0, date);
    assert.equal(job.dispatches.length, 0, date);
  }
});

void test("US3-3: nhận hàng đợt 1 chỉ gửi nhà cung cấp có đơn tươi giao hôm đó; không có đơn thì không gửi", async () => {
  const supplier = { email: "ncc@anphat.vn", fullName: "NCC An Phát" };
  const job = fakeJob({
    rules: [{ process: "DELIVERY_RECEIPT_BATCH_1", minutesBefore: 30 }],
    schoolUsers: [teacher],
    supplierUsers: (order) =>
      order.schoolId === SCHOOL_ID &&
      order.batchNo === 1 &&
      +order.deliveryDate === +day(MONDAY)
        ? [supplier]
        : [],
  });
  assert.deepEqual(await job.run(vn(MONDAY, "05:30")), {
    dispatched: 1,
    emails: 1,
  });
  assert.deepEqual(job.calls.supplierRecipients, [
    { schoolId: SCHOOL_ID, deliveryDate: day(MONDAY), batchNo: 1 },
  ]);
  assert.equal(job.calls.schoolRoleRecipients.length, 0);
  assert.equal(job.outbox[0].recipientEmail, "ncc@anphat.vn");
  assert.match(job.outbox[0].subject, /Nhận đơn hàng đợt 1/);

  const noOrder = fakeJob({
    rules: [{ process: "DELIVERY_RECEIPT_BATCH_1", minutesBefore: 30 }],
    schoolUsers: [teacher],
    supplierUsers: () => [],
  });
  assert.deepEqual(await noOrder.run(vn(MONDAY, "05:30")), {
    dispatched: 0,
    emails: 0,
  });
  assert.equal(noOrder.calls.claims, 0);
  assert.equal(noOrder.dispatches.length, 0);
});

void test("US3-4: quá 10 phút sau thời điểm phải gửi thì bỏ qua", async () => {
  const job = fakeJob({
    rules: [{ process: "MEAL_ATTENDANCE", minutesBefore: 15 }],
    schoolUsers: [teacher],
  });
  assert.deepEqual(await job.run(vn(MONDAY, "07:25")), {
    dispatched: 0,
    emails: 0,
  });
  assert.equal(job.calls.schoolRoleRecipients.length, 0);
});

void test("US3-5: chưa có rule bật hoặc trường chưa cấu hình mốc thì không gửi", async () => {
  const noRule = fakeJob({ rules: [], schoolUsers: [teacher] });
  assert.deepEqual(await noRule.run(vn(MONDAY, "07:15")), {
    dispatched: 0,
    emails: 0,
  });
  assert.equal(noRule.calls.activeSchools, 0);

  const noWindow = fakeJob({
    rules: [{ process: "MEAL_ATTENDANCE", minutesBefore: 15 }],
    schools: [school({ processWindows: [] })],
    schoolUsers: [teacher],
  });
  assert.deepEqual(await noWindow.run(vn(MONDAY, "07:15")), {
    dispatched: 0,
    emails: 0,
  });
  assert.equal(noWindow.calls.schoolRoleRecipients.length, 0);
});

void test("không có người nhận thì không ghi nhật ký", async () => {
  const job = fakeJob({
    rules: [{ process: "MEAL_ATTENDANCE", minutesBefore: 15 }],
    schoolUsers: [{ email: null, fullName: "Không email" }],
  });
  assert.deepEqual(await job.run(vn(MONDAY, "07:15")), {
    dispatched: 0,
    emails: 0,
  });
  assert.equal(job.calls.schoolRoleRecipients.length, 1);
  assert.equal(job.calls.claims, 0);
  assert.equal(job.dispatches.length, 0);
});

void test("mốc tuần thực đơn và giờ ăn trưa dùng vai trò cấu hình hoặc mặc định", async () => {
  const menu = fakeJob({
    rules: [{ process: "MENU_SUBMISSION", minutesBefore: 60 }],
    schoolUsers: [{ email: "dinhduong@hoasen.edu.vn", fullName: "Trần Dinh" }],
  });
  assert.deepEqual(await menu.run(vn("2026-12-10", "16:00")), {
    dispatched: 0,
    emails: 0,
  });
  assert.deepEqual(await menu.run(vn("2026-12-11", "16:00")), {
    dispatched: 1,
    emails: 1,
  });
  assert.deepEqual(menu.calls.schoolRoleRecipients, [
    { schoolId: SCHOOL_ID, roleCodes: [ROLES.SCHOOL_NUTRITION_OFFICER] },
  ]);
  assert.ok(menu.outbox[0].text.includes("Hết Chủ nhật 13/12/2026"));

  const lunch = fakeJob({
    rules: [{ process: "MEAL", minutesBefore: 30 }],
    roles: [{ process: "MEAL", roleCode: ROLES.SCHOOL_MANAGEMENT_BOARD }],
    schoolUsers: [{ email: "bgh@hoasen.edu.vn", fullName: "Hiệu trưởng" }],
  });
  assert.deepEqual(await lunch.run(vn(MONDAY, "10:30")), {
    dispatched: 1,
    emails: 1,
  });
  assert.deepEqual(lunch.calls.schoolRoleRecipients, [
    { schoolId: SCHOOL_ID, roleCodes: [ROLES.SCHOOL_MANAGEMENT_BOARD] },
  ]);
  assert.match(lunch.outbox[0].subject, /Bữa trưa bắt đầu lúc 11:00/);
});

void test("TC6: mốc MEAL theo serving_start từng bữa, ngày thực đơn và khóa nhật ký theo bữa", async () => {
  const breakfast = {
    ...lunch,
    id: "meal-breakfast",
    name: "Bữa sáng",
    servingStart: time("10:55"),
    menuDayDishs: [...lunch.menuDayDishs, ...lunch.menuDayDishs],
  };
  const mealSchool = school({
    schoolMeals: [
      breakfast,
      lunch,
      { ...lunch, id: "no-dishes", menuDayDishs: [] },
      {
        ...lunch,
        id: "different-day",
        menuDayDishs: [{ MenuDay: { menuDate: day("2026-12-04") } }],
      },
      { ...lunch, id: "no-serving-start", servingStart: null },
    ],
  });
  const milestones = schoolMilestones(mealSchool).filter(
    (milestone) => milestone.process === "MEAL",
  );
  assert.deepEqual(
    milestones.map(({ minuteOfDay, meal }) => [minuteOfDay, meal?.id]),
    [
      [10 * 60 + 55, breakfast.id],
      [11 * 60, lunch.id],
      [11 * 60, "different-day"],
    ],
  );
  const job = fakeJob({
    rules: [{ process: "MEAL", minutesBefore: 30 }],
    schools: [mealSchool],
    schoolUsers: [teacher],
    hideExistingDispatches: true,
  });
  assert.deepEqual(await job.run(vn(MONDAY, "10:30")), {
    dispatched: 2,
    emails: 2,
  });
  assert.deepEqual(await job.run(vn(MONDAY, "10:31")), {
    dispatched: 0,
    emails: 0,
  });
  assert.deepEqual(
    job.dispatches.map((claim) => claim.schoolMealId),
    [breakfast.id, lunch.id],
  );
  assert.equal(new Set(job.outbox.map((email) => email.menuEventKey)).size, 2);
  assert.match(job.outbox[0].subject, /Bữa sáng bắt đầu lúc 10:55/);
  assert.match(job.outbox[1].subject, /Bữa trưa bắt đầu lúc 11:00/);
  assert.equal(job.calls.claims, 4);
});

void test("TC6: nhắc MEAL từ hôm trước dựa vào thực đơn đúng ngày của mốc", async () => {
  const job = fakeJob({
    rules: [{ process: "MEAL", minutesBefore: 720 }],
    schools: [school()],
    schoolUsers: [teacher],
  });
  assert.deepEqual(await job.run(vn("2026-12-06", "23:00")), {
    dispatched: 1,
    emails: 1,
  });
  assert.deepEqual(job.dispatches[0].occurrenceDate, day(MONDAY));
  assert.equal(job.dispatches[0].schoolMealId, lunch.id);
});

void test("T21-5: nhắc MEAL chỉ gửi cho GVCN có lớp ăn bữa đó", async () => {
  const date = day(MONDAY);
  const a = lunch.id,
    b = "meal-afternoon",
    c = "meal-3",
    d = "meal-4";
  const codes = [a, b, c, d];
  const teachers = [
    { email: "khoi1@example.com", fullName: "GVCN 1A", grade: "g1" },
    { email: "khoi2@example.com", fullName: "GVCN 2A", grade: "g2" },
  ];
  const kitchen = { email: "bep@example.com", fullName: "Bếp" };
  const roles = [ROLES.HOMEROOM_TEACHER, ROLES.SCHOOL_KITCHEN_STAFF];
  for (const schoolWide of [false, true]) {
    const menus = schoolWide
      ? [{ grades: ["g1", "g2"], meals: [a, b, c] }]
      : [
          { grades: ["g1"], meals: [a, b, c] },
          { grades: ["g2"], meals: [a, b, d] },
        ];
    const job = fakeJob({
      rules: [{ process: "MEAL", minutesBefore: 30 }],
      roles: roles.map((roleCode) => ({ process: "MEAL", roleCode })),
      schools: [
        school({
          schoolMeals: codes.map((id) => ({
            ...lunch,
            id,
            name: id,
            menuDayDishs: menus.some((menu) => menu.meals.includes(id))
              ? lunch.menuDayDishs
              : [],
          })),
        }),
      ],
      findUsers({ where }) {
        const classScope = where?.OR?.[1].homeroomAssignments?.some
          ?.Class as Prisma.ClassWhereInput;
        const gradeMenu = classScope.OR?.[1]
          .grade as Prisma.SchoolGradeWhereInput;
        const menu = gradeMenu.weeklyMenus?.some
          ?.weeklyMenu as Prisma.WeeklyMenuWhereInput;
        const mealId = menu.menuDays?.some?.menuDayDishes?.some?.schoolMealId;
        assert.equal(typeof mealId, "string");
        const matchesMenu = {
          schoolId: SCHOOL_ID,
          menuDays: {
            some: {
              menuDate: date,
              approvalStatus: "APPROVED",
              menuDayDishes: { some: { schoolMealId: mealId } },
            },
          },
        };
        assert.deepEqual(where, {
          schoolId: SCHOOL_ID,
          status: "ACTIVE",
          email: { not: null },
          roleCode: { in: roles },
          OR: [
            { roleCode: { not: ROLES.HOMEROOM_TEACHER } },
            {
              homeroomAssignments: {
                some: {
                  endedAt: null,
                  Class: {
                    schoolId: SCHOOL_ID,
                    status: "ACTIVE",
                    OR: [
                      {
                        School: {
                          weeklyMenus: {
                            some: { ...matchesMenu, isSchoolWide: true },
                          },
                        },
                      },
                      {
                        grade: {
                          weeklyMenus: { some: { weeklyMenu: matchesMenu } },
                        },
                      },
                    ],
                  },
                },
              },
            },
          ],
        });
        return [
          kitchen,
          ...teachers.filter(({ grade }) =>
            menus.some(
              (row) =>
                row.grades.includes(grade) &&
                row.meals.includes(mealId as string),
            ),
          ),
        ];
      },
    });
    assert.deepEqual(await job.run(vn("2026-12-06", "23:00")), {
      dispatched: 0,
      emails: 0,
    });
    assert.deepEqual(
      await job.run(vn(MONDAY, "10:30")),
      schoolWide ? { dispatched: 3, emails: 9 } : { dispatched: 4, emails: 10 },
    );
    const recipients = (id: string) =>
      job.outbox
        .filter(({ menuEventKey }) => menuEventKey.includes(`/MEAL/${id}/`))
        .map(({ recipientEmail }) => recipientEmail);
    assert.deepEqual(recipients(a), [
      kitchen.email,
      teachers[0].email,
      teachers[1].email,
    ]);
    assert.deepEqual(recipients(b), recipients(a));
    assert.deepEqual(recipients(c), [
      kitchen.email,
      ...teachers.slice(0, schoolWide ? 2 : 1).map(({ email }) => email),
    ]);
    assert.deepEqual(
      recipients(d),
      schoolWide ? [] : [kitchen.email, teachers[1].email],
    );
  }
});

void test("T21-5: mốc MEAL chỉ đọc món từ ngày thực đơn đã duyệt", async () => {
  const db = {
    school: {
      findMany({ select }: Prisma.SchoolFindManyArgs) {
        const meals = select?.schoolMeals as Prisma.School$schoolMealsArgs;
        const dishes = meals.select
          ?.menuDayDishs as Prisma.SchoolMeal$menuDayDishsArgs;
        assert.deepEqual(dishes.where, {
          MenuDay: {
            menuDate: { gte: day(MONDAY), lte: day(MONDAY) },
            approvalStatus: "APPROVED",
          },
        });
        assert.deepEqual(meals.where?.menuDayDishs?.some, dishes.where);
        return Promise.resolve([]);
      },
    },
  } as unknown as PrismaClient;
  await createProcessReminderRepository().activeSchools(db, {
    processes: ["MEAL"],
    from: day(MONDAY),
    to: day(MONDAY),
  });
});

void test("FR-014: lỗi ghi outbox rollback nhật ký, chỉ ghi log không chứa email, lượt sau gửi lại", async () => {
  const state: FakeState = {
    rules: [{ process: "MEAL_ATTENDANCE", minutesBefore: 15 }],
    schoolUsers: [teacher],
    queueError: new Error(`connection lost for ${teacher.email}`),
  };
  const job = fakeJob(state);
  assert.deepEqual(await job.run(vn(MONDAY, "07:15")), {
    dispatched: 0,
    emails: 0,
  });
  assert.equal(job.dispatches.length, 0);
  assert.equal(job.errors.length, 1);
  assert.ok(!job.errors[0].toLowerCase().includes("example.com"));
  assert.match(job.errors[0], /MEAL_ATTENDANCE/);

  delete state.queueError;
  assert.deepEqual(await job.run(vn(MONDAY, "07:20")), {
    dispatched: 1,
    emails: 1,
  });
});

void test("runtime: tick mỗi phút, không chạy chồng, lỗi chỉ ghi log, stop chờ lượt đang chạy", async () => {
  assert.equal(PROCESS_REMINDER_INTERVAL_MS, 60_000);
  let tick: () => void = () => undefined;
  let runs = 0;
  let release: () => void = () => undefined;
  let cancelled = false;
  const errors: string[] = [];
  const runtime = startProcessReminderRuntime({} as PrismaClient, {
    run: () => {
      runs += 1;
      if (runs === 1)
        return new Promise<void>((resolve) => {
          release = resolve;
        });
      return Promise.reject(new Error(`smtp failed for ${teacher.email}`));
    },
    schedule: (next) => {
      tick = next;
      return () => {
        cancelled = true;
      };
    },
    logError: (message) => errors.push(message),
  });
  tick();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(runs, 1);
  release();
  await new Promise((resolve) => setImmediate(resolve));
  tick();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(runs, 2);
  assert.equal(errors.length, 1);
  assert.ok(!errors[0].includes("example.com"));
  await runtime.stop();
  assert.equal(cancelled, true);
  tick();
  assert.equal(runs, 2);
});

void test("specs/batch1-order-mode FR-008: đơn Đợt 1 theo tuần nhắc nhà cung cấp trước giờ giao riêng của đơn, không gửi trùng", async () => {
  const supplier = { email: "ncc@anphat.vn", fullName: "NCC An Phát" };
  const order: WeeklyDeliveryOrderRow = {
    id: "20000000-0000-4000-8000-000000000001",
    schoolId: SCHOOL_ID,
    requestedDeliveryDate: day(MONDAY),
    requestedDeliveryTime: time("05:00"),
    School: { name: SCHOOL_NAME },
    Supplier: { users: [supplier] },
  };
  const job = fakeJob({
    rules: [{ process: "DELIVERY_RECEIPT_BATCH_1", minutesBefore: 30 }],
    supplierUsers: () => [],
    weeklyOrders: [order],
  });
  // Mốc chung của trường là 06:00, nhưng đơn tuần giao 05:00: nhắc lúc 04:30.
  assert.deepEqual(await job.run(vn(MONDAY, "04:30")), {
    dispatched: 1,
    emails: 1,
  });
  assert.equal(job.outbox[0].recipientEmail, "ncc@anphat.vn");
  assert.match(job.outbox[0].subject, /05:00/);
  assert.match(
    job.outbox[0].menuEventKey,
    new RegExp(`^process-reminder/order/${order.id}/30/`),
  );
  // Lượt sau trong cửa sổ 10 phút không gửi lại.
  assert.deepEqual(await job.run(vn(MONDAY, "04:35")), {
    dispatched: 0,
    emails: 0,
  });
  // Chưa tới giờ nhắc của đơn thì không gửi.
  const early = fakeJob({
    rules: [{ process: "DELIVERY_RECEIPT_BATCH_1", minutesBefore: 30 }],
    weeklyOrders: [order],
  });
  assert.deepEqual(await early.run(vn(MONDAY, "04:00")), {
    dispatched: 0,
    emails: 0,
  });
});

void test("specs/batch1-order-mode FR-009: trường tự động theo tuần chỉ nhắc tạo yêu cầu khi tuần sau đã duyệt thực đơn mà chưa có yêu cầu", async () => {
  const ingredientStaff = { email: "bqlnl@hoasen.edu.vn", fullName: "BQL NL" };
  const withWindow = school({
    processWindows: [
      {
        process: "SUPPLY_REQUEST_BATCH_1",
        dayOfWeek: null,
        timeOfDay: time("08:00"),
      },
    ],
  });
  const missing = fakeJob({
    rules: [{ process: "SUPPLY_REQUEST_BATCH_1", minutesBefore: 30 }],
    schools: [withWindow],
    schoolUsers: [ingredientStaff],
    weeklyRequestMissing: true,
  });
  assert.deepEqual(await missing.run(vn(MONDAY, "07:30")), {
    dispatched: 1,
    emails: 1,
  });
  assert.deepEqual(missing.calls.weeklyRequestMissing, [
    { schoolId: SCHOOL_ID, weekStart: day("2026-12-14") },
  ]);
  assert.match(
    missing.outbox[0].subject,
    /Nhắc tạo yêu cầu nhập hàng Đợt 1 tuần 14\/12\/2026 – 18\/12\/2026/,
  );

  const created = fakeJob({
    rules: [{ process: "SUPPLY_REQUEST_BATCH_1", minutesBefore: 30 }],
    schools: [withWindow],
    schoolUsers: [ingredientStaff],
    weeklyRequestMissing: false,
  });
  assert.deepEqual(await created.run(vn(MONDAY, "07:30")), {
    dispatched: 0,
    emails: 0,
  });

  // Trường xác nhận từng ngày: nhắc tạo đơn mỗi ngày, không cần kiểm tra yêu cầu tuần.
  const daily = fakeJob({
    rules: [{ process: "SUPPLY_REQUEST_BATCH_1", minutesBefore: 30 }],
    schools: [{ ...withWindow, batch1OrderMode: "DAILY_MANUAL" }],
    schoolUsers: [ingredientStaff],
  });
  assert.deepEqual(await daily.run(vn(MONDAY, "07:30")), {
    dispatched: 1,
    emails: 1,
  });
  assert.equal(daily.calls.weeklyRequestMissing.length, 0);
  assert.match(daily.outbox[0].subject, /Tạo yêu cầu nhập hàng đợt 1/);
});

void test("specs/batch1-meal-attendance: nhắc GVCN điểm danh trước hạn (mốc tạo yêu cầu Đợt 1 của ngày ăn)", () => {
  const breakfast = {
    id: "meal-breakfast",
    name: "Bữa sáng",
    servingStart: time("07:00"),
    // Ăn Thứ Ba 08/12 và Thứ Hai 14/12.
    menuDayDishs: [
      { MenuDay: { menuDate: day("2026-12-08") } },
      { MenuDay: { menuDate: day("2026-12-14") } },
    ],
  };
  const withBreakfast = school({
    schoolMeals: [breakfast],
    processWindows: [
      {
        process: "SUPPLY_REQUEST_BATCH_1",
        dayOfWeek: null,
        timeOfDay: time("05:00"),
      },
      {
        process: "DELIVERY_RECEIPT_BATCH_1",
        dayOfWeek: null,
        timeOfDay: time("06:00"),
      },
      {
        process: "DELIVERY_RECEIPT_BATCH_2",
        dayOfWeek: null,
        timeOfDay: time("09:00"),
      },
    ],
  });
  const rules = [
    { process: "BATCH1_MEAL_ATTENDANCE" as const, minutesBefore: 30 },
  ];
  // Đợt 1 Thứ Ba tạo 05:00 Thứ Ba -> hạn 05:00 Thứ Ba; nhắc trước 30 phút -> 04:30 Thứ Ba.
  const due = dueProcessReminders(
    withBreakfast,
    rules,
    vn("2026-12-08", "04:30"),
  );
  assert.equal(due.length, 1);
  assert.equal(due[0].schoolMealId, "meal-breakfast");
  assert.equal(
    due[0].attendanceMealDate?.toISOString(),
    "2026-12-08T00:00:00.000Z",
  );
  const email = buildProcessReminderEmail(due[0], "Cô Lan");
  assert.match(
    email.subject,
    /Nhắc điểm danh Bữa sáng Thứ Ba 08\/12\/2026: hạn 05:00 Thứ Ba/,
  );
  // Ăn Thứ Hai 14/12: nhắc 04:30 chính Thứ Hai, Chủ nhật không nhắc.
  assert.equal(
    dueProcessReminders(withBreakfast, rules, vn("2026-12-14", "04:30")).length,
    1,
  );
  // Không có thực đơn bữa sáng Thứ Tư 09/12 -> Thứ Tư không nhắc.
  assert.equal(
    dueProcessReminders(withBreakfast, rules, vn("2026-12-09", "04:30")).length,
    0,
  );
});

void test("Mốc Điểm danh chỉ nhắc khi có thực đơn nhóm B và nhắc chung một lần", () => {
  const breakfast = {
    ...lunch,
    id: "meal-breakfast",
    name: "Bữa sáng",
    servingStart: time("07:00"),
  };
  const base = school();
  const processWindows = [
    ...base.processWindows,
    {
      process: "DELIVERY_RECEIPT_BATCH_2" as const,
      dayOfWeek: null,
      timeOfDay: time("09:00"),
    },
  ];
  const rules = [{ process: "MEAL_ATTENDANCE" as const, minutesBefore: 15 }];
  const now = vn(MONDAY, "07:15");
  assert.deepEqual(
    dueProcessReminders(
      school({ schoolMeals: [breakfast], processWindows }),
      rules,
      now,
    ),
    [],
  );
  const due = dueProcessReminders(
    school({
      schoolMeals: [
        breakfast,
        lunch,
        { ...lunch, id: "meal-afternoon", servingStart: time("14:00") },
      ],
      processWindows,
    }),
    rules,
    now,
  );
  assert.equal(due.length, 1);
  assert.equal(due[0].minuteOfDay, 7 * 60 + 30);
  assert.equal(due[0].schoolMealId, null);
});
