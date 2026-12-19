// Hàm thuần của job cảnh báo trước mốc thời gian quy trình (specs/school-time-windows, FR-006–FR-010).
// Không truy cập DB: tính thời điểm đến hạn theo giờ Việt Nam, ngày học, vai trò nhận và nội dung email.
import { createHash } from "node:crypto";
import type { Prisma, SchoolProcess } from "../../generated/prisma/client";
import { appAction, type LetterEmail } from "../../utils/branded-email";
import { BATCH1_ATTENDANCE_LEAD_MINUTES, isBatch1Meal } from "./batch1-meal";
import {
  formatDateDMY,
  getDayOfWeekName,
  getSchoolMonday,
  isoDateOnly,
  vietnamToday,
} from "../../utils/date-time";
import { expandMenuHolidays } from "../../utils/menu-week";
import {
  DELIVERY_RECEIPT_BATCH_NO,
  SCHOOL_PROCESS_LABELS,
  WEEKLY_SCHOOL_PROCESS,
  defaultSchoolReminderRoles,
  isDeliveryReceiptProcess,
  isMealTimeProcess,
  isSchoolProcess,
  type SchoolProcessCode,
} from "./school-process";

/** Job chạy mỗi phút (FR-006). */
export const PROCESS_REMINDER_INTERVAL_MS = 60 * 1000;
/** Cảnh báo chỉ gửi trong 10 phút kể từ thời điểm phải gửi; quá hạn thì bỏ qua (FR-006). */
export const PROCESS_REMINDER_WINDOW_MINUTES = 10;

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const VIETNAM_OFFSET_MS = 7 * 60 * MINUTE_MS;
const WINDOW_MS = PROCESS_REMINDER_WINDOW_MINUTES * MINUTE_MS;

const addDays = (date: Date, days: number) =>
  new Date(date.getTime() + days * DAY_MS);

/** Một mốc của trường: giờ Việt Nam tính bằng phút trong ngày; `dayOfWeek` (1 = Thứ Hai … 7 = Chủ nhật) chỉ có với thực đơn. */
export interface ProcessMilestone {
  process: SchoolProcessCode;
  dayOfWeek: number | null;
  minuteOfDay: number;
  meal?: { id: string; name: string; menuDates: ReadonlySet<number> };
  /** Ngày có thực đơn nhóm B, dùng chung một lời nhắc cho cả nhóm. */
  groupBMenuDates?: ReadonlySet<number>;
  /** Điểm danh nhóm A: ngày ăn = ngày của mốc + số ngày này. */
  mealDateOffsetDays?: number;
}

export interface ReminderAcademicYear {
  startDate: Date;
  endDate: Date;
  holidays: Prisma.JsonValue;
}

/** Dữ liệu một trường `ACTIVE` quanh khoảng ngày xét. */
export interface ReminderSchool {
  id: string;
  name: string;
  schoolMeals: readonly {
    id: string;
    name: string;
    servingStart: Date | null;
    menuDayDishs: readonly { MenuDay: { menuDate: Date } }[];
  }[];
  processWindows: readonly {
    process: SchoolProcess;
    dayOfWeek: number | null;
    timeOfDay: Date;
  }[];
  academicYears: readonly ReminderAcademicYear[];
}

/** Một cảnh báo đang bật: gửi `minutesBefore` phút trước mốc của `process`. */
export interface ReminderRule {
  process: SchoolProcess;
  minutesBefore: number;
}

export interface ReminderRoleConfig {
  process: SchoolProcess;
  roleCode: string;
}

/** Cảnh báo đến hạn của một trường, kèm bữa nếu quy trình là MEAL. */
export interface DueProcessReminder {
  schoolId: string;
  schoolName: string;
  process: SchoolProcessCode;
  schoolMealId: string | null;
  schoolMealName: string | null;
  minutesBefore: number;
  /** Ngày (giờ Việt Nam, 00:00 UTC) của mốc, có thể sau ngày gửi. */
  occurrenceDate: Date;
  minuteOfDay: number;
  /** Trường tự động theo tuần: mốc "Tạo yêu cầu nhập hàng đợt 1" nhắc tạo yêu cầu của tuần này (FR-009). */
  weeklyRequestWeekStart?: Date;
  /** Ngày ăn của bữa nhóm A cần điểm danh. */
  attendanceMealDate?: Date;
}

/** Thứ Hai của tuần sau tuần chứa `date` (tuần cần tạo yêu cầu Đợt 1 theo tuần). */
export function nextWeekStart(date: Date): Date {
  return addDays(getSchoolMonday(date), 7);
}

export interface ReminderRecipient {
  email: string;
  fullName: string;
}

/** Phút trong ngày của cột `@db.Time` (lưu giờ Việt Nam dạng 1970-01-01THH:mm UTC). */
export function timeOfDayMinutes(time: Date): number {
  return time.getUTCHours() * 60 + time.getUTCMinutes();
}

export function formatMinuteOfDay(minuteOfDay: number): string {
  const hours = Math.floor(minuteOfDay / 60);
  const minutes = minuteOfDay % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

/** Thứ ISO của một ngày `@db.Date`: 1 = Thứ Hai … 7 = Chủ nhật. */
export function isoWeekday(date: Date): number {
  return date.getUTCDay() || 7;
}

/** Thời điểm tuyệt đối (UTC) của mốc `minuteOfDay` giờ Việt Nam trong ngày `occurrenceDate`. */
export function milestoneAt(occurrenceDate: Date, minuteOfDay: number): Date {
  return new Date(
    occurrenceDate.getTime() + minuteOfDay * MINUTE_MS - VIETNAM_OFFSET_MS,
  );
}

/** Hai ngày có thể chứa mốc của cảnh báo `minutesBefore` tại `now` (mốc có thể rơi vào đầu ngày sau ngày gửi). */
export function reminderCandidateDates(
  minutesBefore: number,
  now: Date,
): Date[] {
  const targetDay = vietnamToday(
    new Date(now.getTime() + minutesBefore * MINUTE_MS),
  );
  return [targetDay, addDays(targetDay, -1)];
}

/** Khoảng ngày của mốc mà các cảnh báo đang bật có thể đến hạn tại `now`. */
export function reminderDateRange(
  rules: readonly ReminderRule[],
  now: Date,
): { from: Date; to: Date } | null {
  const dates = rules.flatMap((rule) =>
    reminderCandidateDates(rule.minutesBefore, now),
  );
  if (!dates.length) return null;
  const times = dates.map((date) => date.getTime());
  return {
    from: new Date(Math.min(...times)),
    to: new Date(Math.max(...times)),
  };
}

/**
 * Ngày của mốc nếu cảnh báo đến hạn tại `now`, ngược lại `null`.
 * Đến hạn khi `mốc − minutesBefore ≤ now < mốc − minutesBefore + 10 phút` (FR-006); mốc tuần chỉ xét đúng thứ đã cấu hình.
 */
export function dueOccurrenceDate(
  milestone: Pick<ProcessMilestone, "dayOfWeek" | "minuteOfDay">,
  minutesBefore: number,
  now: Date,
): Date | null {
  const at = now.getTime();
  for (const day of reminderCandidateDates(minutesBefore, now)) {
    if (milestone.dayOfWeek !== null && isoWeekday(day) !== milestone.dayOfWeek)
      continue;
    const sendAt =
      milestoneAt(day, milestone.minuteOfDay).getTime() -
      minutesBefore * MINUTE_MS;
    if (sendAt <= at && at < sendAt + WINDOW_MS) return day;
  }
  return null;
}

function yearsContaining(
  date: Date,
  years: readonly ReminderAcademicYear[],
): ReminderAcademicYear[] {
  const time = date.getTime();
  return years.filter(
    (year) =>
      year.startDate.getTime() <= time && time <= year.endDate.getTime(),
  );
}

export function isWithinAcademicYear(
  date: Date,
  years: readonly ReminderAcademicYear[],
): boolean {
  return yearsContaining(date, years).length > 0;
}

/**
 * Ngày học: Thứ Hai–Thứ Sáu, nằm trong một năm học và không là ngày nghỉ của năm học chứa ngày đó.
 * Cấu hình ngày nghỉ hỏng thì coi như không phải ngày học (không gửi khi không chắc).
 */
export function isSchoolDay(
  date: Date,
  years: readonly ReminderAcademicYear[],
): boolean {
  if (isoWeekday(date) > 5) return false;
  const containing = yearsContaining(date, years);
  if (!containing.length) return false;
  const iso = isoDateOnly(date);
  try {
    return containing.every(
      (year) => expandMenuHolidays(year.holidays, iso, iso).length === 0,
    );
  } catch {
    return false;
  }
}

/** FR-008: quy trình hằng ngày chỉ nhắc vào ngày học; thực đơn nhắc hằng tuần khi ngày của mốc nằm trong năm học. */
export function isReminderDay(
  process: SchoolProcessCode,
  occurrenceDate: Date,
  years: readonly ReminderAcademicYear[],
): boolean {
  return process === WEEKLY_SCHOOL_PROCESS
    ? isWithinAcademicYear(occurrenceDate, years)
    : isSchoolDay(occurrenceDate, years);
}

/** Mốc của trường cho từng quy trình và từng bữa có món trong khoảng ngày xét. */
export function schoolMilestones(school: ReminderSchool): ProcessMilestone[] {
  const milestones: ProcessMilestone[] = [];
  for (const window of school.processWindows) {
    if (
      !isSchoolProcess(window.process) ||
      isMealTimeProcess(window.process) ||
      window.process === "MEAL_ATTENDANCE"
    )
      continue;
    const weekly = window.process === WEEKLY_SCHOOL_PROCESS;
    if (
      weekly &&
      (window.dayOfWeek === null ||
        window.dayOfWeek < 1 ||
        window.dayOfWeek > 7)
    )
      continue;
    milestones.push({
      process: window.process,
      dayOfWeek: weekly ? window.dayOfWeek : null,
      minuteOfDay: timeOfDayMinutes(window.timeOfDay),
    });
  }
  // Trường có bữa giữa Đợt 1 và Đợt 2: hạn điểm danh = mốc "Tạo yêu cầu nhập hàng đợt 1" của ngày ăn.
  const windowTime = (process: SchoolProcess) =>
    school.processWindows.find((window) => window.process === process)
      ?.timeOfDay ?? null;
  const supplyRequest = windowTime("SUPPLY_REQUEST_BATCH_1");
  const receipts = {
    deliveryReceiptBatch1: windowTime("DELIVERY_RECEIPT_BATCH_1"),
    deliveryReceiptBatch2: windowTime("DELIVERY_RECEIPT_BATCH_2"),
  };
  const groupBDeadline = windowTime("MEAL_ATTENDANCE");
  if (groupBDeadline)
    milestones.push({
      process: "MEAL_ATTENDANCE",
      dayOfWeek: null,
      minuteOfDay: timeOfDayMinutes(groupBDeadline),
      groupBMenuDates: new Set(
        school.schoolMeals
          .filter((meal) => !isBatch1Meal(meal.servingStart, receipts))
          .flatMap((meal) =>
            meal.menuDayDishs.map(({ MenuDay }) => MenuDay.menuDate.getTime()),
          ),
      ),
    });
  if (supplyRequest)
    for (const meal of school.schoolMeals) {
      if (
        !meal.menuDayDishs.length ||
        !isBatch1Meal(meal.servingStart, receipts)
      )
        continue;
      let minute =
        timeOfDayMinutes(supplyRequest) - BATCH1_ATTENDANCE_LEAD_MINUTES;
      // Đợt 1 tạo đúng ngày ăn: mốc rơi vào chính ngày ăn (trước 00:30 thì lùi sang tối hôm trước).
      let offset = 0;
      if (minute < 0) {
        minute += 24 * 60;
        offset = 1;
      }
      milestones.push({
        process: "BATCH1_MEAL_ATTENDANCE",
        dayOfWeek: null,
        minuteOfDay: minute,
        mealDateOffsetDays: offset,
        meal: {
          id: meal.id,
          name: meal.name,
          menuDates: new Set(
            meal.menuDayDishs.map(({ MenuDay }) =>
              addDays(MenuDay.menuDate, -offset).getTime(),
            ),
          ),
        },
      });
    }
  for (const meal of school.schoolMeals) {
    if (!meal.servingStart || !meal.menuDayDishs.length) continue;
    milestones.push({
      process: "MEAL",
      dayOfWeek: null,
      minuteOfDay: timeOfDayMinutes(meal.servingStart),
      meal: {
        id: meal.id,
        name: meal.name,
        menuDates: new Set(
          meal.menuDayDishs.map(({ MenuDay }) => MenuDay.menuDate.getTime()),
        ),
      },
    });
  }
  return milestones;
}

/** Mọi cảnh báo của trường đến hạn tại `now` và rơi vào ngày được nhắc (FR-006, FR-008). */
export function dueProcessReminders(
  school: ReminderSchool,
  rules: readonly ReminderRule[],
  now: Date,
): DueProcessReminder[] {
  const due: DueProcessReminder[] = [];
  for (const milestone of schoolMilestones(school)) {
    for (const rule of rules) {
      if (rule.process !== milestone.process) continue;
      const occurrenceDate = dueOccurrenceDate(
        milestone,
        rule.minutesBefore,
        now,
      );
      if (
        !occurrenceDate ||
        (milestone.meal &&
          !milestone.meal.menuDates.has(occurrenceDate.getTime())) ||
        (milestone.groupBMenuDates &&
          !milestone.groupBMenuDates.has(occurrenceDate.getTime())) ||
        // Điểm danh nhóm A đã lọc theo thực đơn của ngày ăn.
        (milestone.mealDateOffsetDays === undefined &&
          !isReminderDay(
            milestone.process,
            occurrenceDate,
            school.academicYears,
          ))
      )
        continue;
      due.push({
        schoolId: school.id,
        schoolName: school.name,
        process: milestone.process,
        schoolMealId: milestone.meal?.id ?? null,
        schoolMealName: milestone.meal?.name ?? null,
        minutesBefore: rule.minutesBefore,
        occurrenceDate,
        minuteOfDay: milestone.minuteOfDay,
        ...(milestone.mealDateOffsetDays !== undefined
          ? {
              attendanceMealDate: addDays(
                occurrenceDate,
                milestone.mealDateOffsetDays,
              ),
            }
          : {}),
      });
    }
  }
  return due;
}

/** Đơn Đợt 1 theo tuần: ngày và giờ giao riêng của đơn. */
export interface WeeklyDeliveryOrder {
  id: string;
  schoolId: string;
  schoolName: string;
  deliveryDate: Date;
  deliveryTime: Date;
}

/**
 * Đơn Đợt 1 theo tuần đến hạn nhắc tại `now`: nhắc NCC trước giờ giao riêng của đơn theo số phút System Admin
 * cài cho quy trình "Nhận đơn hàng đợt 1" (specs/batch1-order-mode FR-008).
 */
export function dueWeeklyDeliveryReminders(
  orders: readonly WeeklyDeliveryOrder[],
  rules: readonly ReminderRule[],
  now: Date,
): { order: WeeklyDeliveryOrder; reminder: DueProcessReminder }[] {
  const due: { order: WeeklyDeliveryOrder; reminder: DueProcessReminder }[] =
    [];
  for (const order of orders) {
    const minuteOfDay = timeOfDayMinutes(order.deliveryTime);
    for (const rule of rules) {
      if (rule.process !== "DELIVERY_RECEIPT_BATCH_1") continue;
      const occurrenceDate = dueOccurrenceDate(
        { dayOfWeek: null, minuteOfDay },
        rule.minutesBefore,
        now,
      );
      if (occurrenceDate?.getTime() !== order.deliveryDate.getTime()) continue;
      due.push({
        order,
        reminder: {
          schoolId: order.schoolId,
          schoolName: order.schoolName,
          process: "DELIVERY_RECEIPT_BATCH_1",
          schoolMealId: null,
          schoolMealName: null,
          minutesBefore: rule.minutesBefore,
          occurrenceDate,
          minuteOfDay,
        },
      });
    }
  }
  return due;
}

/** Khoá idempotent email nhắc giờ giao của một đơn theo tuần (mỗi đơn, mỗi số phút, mỗi người nhận một lần). */
export function weeklyDeliveryEventKey(
  orderId: string,
  minutesBefore: number,
  email: string,
): string {
  const emailHash = createHash("sha256")
    .update(email.toLowerCase())
    .digest("hex");
  return `process-reminder/order/${orderId}/${minutesBefore}/${emailHash}`;
}

/** Khoá nhật ký của một cảnh báo (trường, quy trình, bữa, ngày của mốc, số phút). */
export function dispatchKey(reminder: {
  schoolId: string;
  process: string;
  schoolMealId: string | null;
  occurrenceDate: Date;
  minutesBefore: number;
}): string {
  const mealKey = reminder.schoolMealId ? `/${reminder.schoolMealId}` : "";
  return `${reminder.schoolId}/${reminder.process}${mealKey}/${isoDateOnly(reminder.occurrenceDate)}/${reminder.minutesBefore}`;
}

/** Vai trò trường nhận cảnh báo: cấu hình của System Admin, chưa cấu hình thì mặc định (FR-009); rỗng với quy trình nhận hàng. */
export function reminderRoleCodes(
  process: SchoolProcessCode,
  configured: readonly ReminderRoleConfig[],
): string[] {
  if (isDeliveryReceiptProcess(process)) return [];
  const roles = configured
    .filter((row) => row.process === process)
    .map((row) => row.roleCode);
  return [
    ...new Set(roles.length ? roles : defaultSchoolReminderRoles(process)),
  ];
}

/** Bỏ tài khoản không có email hợp lệ và email trùng (không phân biệt hoa thường). */
export function normalizeRecipients(
  users: readonly { email: string | null; fullName: string }[],
): ReminderRecipient[] {
  const seen = new Set<string>();
  return users.flatMap((user) => {
    const email = user.email?.trim().toLowerCase();
    if (
      !email ||
      email.length > 254 ||
      !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email) ||
      seen.has(email)
    )
      return [];
    seen.add(email);
    return [{ email, fullName: user.fullName }];
  });
}

/** Khoảng báo trước dạng chữ: "15 phút", "1 giờ 30 phút", "1 ngày". */
export function formatLeadTime(minutes: number): string {
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const rest = minutes % 60;
  return (
    [
      days ? `${days} ngày` : "",
      hours ? `${hours} giờ` : "",
      rest ? `${rest} phút` : "",
    ]
      .filter(Boolean)
      .join(" ") || "0 phút"
  );
}

/** Khoá idempotent của email trong `EmailOutbox`; địa chỉ email chỉ xuất hiện dưới dạng băm. */
export function processReminderEventKey(
  reminder: DueProcessReminder,
  email: string,
): string {
  const emailHash = createHash("sha256")
    .update(email.toLowerCase())
    .digest("hex");
  return `process-reminder/${dispatchKey(reminder)}/${emailHash}`;
}

const AUTO_NOTE =
  "Email được gửi tự động theo mốc thời gian nhà trường đã cấu hình; mốc chỉ dùng để nhắc việc, không khoá thao tác trên hệ thống.";

function truncateSubject(subject: string): string {
  return Array.from(subject).slice(0, 255).join("");
}

/** Nội dung email tiếng Việt của một cảnh báo; email thực đơn ghi hạn mong muốn nộp và hạn khoá hết Chủ nhật. */
/** Nút trong email nhắc việc: dẫn tới màn của quy trình tương ứng (NCC nhận hàng vào màn đơn hàng cung ứng). */
function reminderAction(process: SchoolProcess) {
  switch (process) {
    case "MENU_SUBMISSION":
      return appAction("Soạn thực đơn tuần", "/school/menu-planning");
    case "SUPPLY_REQUEST_BATCH_1":
    case "SUPPLY_REQUEST_BATCH_2":
      return appAction("Mở màn đặt hàng", "/school/ingredient-orders");
    case "DELIVERY_RECEIPT_BATCH_1":
    case "DELIVERY_RECEIPT_BATCH_2":
      return appAction("Mở đơn hàng cung ứng", "/supplier/supply-orders");
    case "MEAL_ATTENDANCE":
    case "BATCH1_MEAL_ATTENDANCE":
      return appAction("Mở màn điểm danh", "/school/daily-meal-confirmation");
    default:
      return appAction("Mở FoodPrint", "/");
  }
}

export function buildProcessReminderEmail(
  reminder: DueProcessReminder,
  fullName: string,
): { subject: string; letter: LetterEmail } {
  const label =
    reminder.schoolMealName ?? SCHOOL_PROCESS_LABELS[reminder.process];
  const time = formatMinuteOfDay(reminder.minuteOfDay);
  const date = formatDateDMY(reminder.occurrenceDate);
  const day = `${getDayOfWeekName(reminder.occurrenceDate)} ${date}`;
  const lead = formatLeadTime(reminder.minutesBefore);
  const greeting = `Kính gửi ${fullName},`;

  if (
    reminder.process === "BATCH1_MEAL_ATTENDANCE" ||
    reminder.process === "MEAL_ATTENDANCE"
  ) {
    const mealDate = reminder.attendanceMealDate ?? reminder.occurrenceDate;
    const mealDay = `${getDayOfWeekName(mealDate)} ${formatDateDMY(mealDate)}`;
    const meal =
      reminder.process === "MEAL_ATTENDANCE"
        ? "các bữa nhóm B"
        : (reminder.schoolMealName ?? "các bữa nhóm A");
    const subject = truncateSubject(
      `[FoodPrint] Nhắc điểm danh ${meal} ${mealDay}: hạn ${time} ${day}`,
    );
    return {
      subject,
      letter: {
        title: subject,
        preheader: `Điểm danh ${meal} ${mealDay} trước ${time} ${day}.`,
        greeting,
        action: appAction(
          "Mở màn điểm danh",
          "/school/daily-meal-confirmation",
        ),
        intro: [
          `Vui lòng điểm danh ${meal} ${mealDay} của lớp trước ${time} ${day}. Điểm danh mở sau giờ hoàn thành phân bổ của bữa cuối có thực đơn ngày học trước đó. Quá hạn, hệ thống tự lấy đủ sĩ số bán trú cho các bữa chưa chốt.`,
          `Đây là lời nhắc trước hạn ${lead}.`,
        ],
        fields: [
          {
            label: "Quy trình",
            value: SCHOOL_PROCESS_LABELS[reminder.process],
          },
          { label: "Trường", value: reminder.schoolName },
          { label: "Ngày ăn", value: mealDay },
          { label: "Hạn điểm danh", value: `${time}, ${day}` },
        ],
        outro: [AUTO_NOTE],
      },
    };
  }

  if (reminder.weeklyRequestWeekStart) {
    const monday = reminder.weeklyRequestWeekStart;
    const week = `${formatDateDMY(monday)} – ${formatDateDMY(addDays(monday, 4))}`;
    const subject = truncateSubject(
      `[FoodPrint] Nhắc tạo yêu cầu nhập hàng Đợt 1 tuần ${week}`,
    );
    return {
      subject,
      letter: {
        title: subject,
        preheader: `Thực đơn tuần ${week} đã duyệt nhưng chưa có yêu cầu nhập hàng Đợt 1.`,
        greeting,
        action: appAction("Mở màn đặt hàng", "/school/ingredient-orders"),
        intro: [
          `Thực đơn tuần ${week} của ${reminder.schoolName} đã được duyệt nhưng chưa có yêu cầu nhập hàng Đợt 1. Vui lòng tạo yêu cầu cho cả tuần; hạn giao mọi ngày là mốc "Nhận đơn hàng đợt 1" của trường.`,
          `Đây là lời nhắc trước mốc ${time} ${day} ${lead}.`,
        ],
        fields: [
          {
            label: "Quy trình",
            value: "Tạo yêu cầu nhập hàng Đợt 1 theo tuần",
          },
          { label: "Trường", value: reminder.schoolName },
          { label: "Tuần cần tạo", value: week },
        ],
        outro: [AUTO_NOTE],
      },
    };
  }

  if (reminder.process === WEEKLY_SCHOOL_PROCESS) {
    const occurrenceMonday = getSchoolMonday(reminder.occurrenceDate);
    const lockSunday = addDays(occurrenceMonday, 6);
    const appliedMonday = addDays(occurrenceMonday, 7);
    const week = `${formatDateDMY(appliedMonday)} – ${formatDateDMY(addDays(appliedMonday, 4))}`;
    const deadline = `${time} ${day}`;
    const lock = `Hết Chủ nhật ${formatDateDMY(lockSunday)}`;
    const subject = truncateSubject(
      `[FoodPrint] Nhắc nộp thực đơn tuần ${week}`,
    );
    return {
      subject,
      letter: {
        title: subject,
        preheader: `Ban Giám hiệu mong muốn nhận thực đơn tuần ${week} trước ${deadline}.`,
        greeting,
        action: appAction("Soạn thực đơn tuần", "/school/menu-planning"),
        intro: [
          `Ban Giám hiệu ${reminder.schoolName} mong muốn thực đơn tuần ${week} được tạo và gửi duyệt trước ${deadline}. Đây là lời nhắc trước hạn ${lead}.`,
        ],
        fields: [
          { label: "Quy trình", value: label },
          { label: "Trường", value: reminder.schoolName },
          { label: "Tuần áp dụng", value: week },
          { label: "Hạn mong muốn nộp", value: deadline },
          { label: "Hạn khoá thực đơn", value: lock },
        ],
        note: `Sau hạn mong muốn vẫn tạo và sửa được thực đơn; thực đơn tuần bị khoá chỉnh sửa sau hết Chủ nhật ${formatDateDMY(lockSunday)}, trừ khi Ban Giám hiệu yêu cầu chỉnh sửa.`,
        outro: [AUTO_NOTE],
      },
    };
  }

  // Nhận hàng: mốc của trường là hạn giao — NCC giao đúng hoặc sớm hơn, quá hạn trường không nhận.
  const receipt = isDeliveryReceiptProcess(reminder.process);
  const startsAt = receipt ? `hạn giao ${time}` : `bắt đầu lúc ${time}`;
  const subject = truncateSubject(
    `[FoodPrint] Nhắc lịch: ${label} ${startsAt} ngày ${date}`,
  );
  const intro = isDeliveryReceiptProcess(reminder.process)
    ? [
        `Hạn giao đơn hàng đồ tươi đợt ${DELIVERY_RECEIPT_BATCH_NO[reminder.process]} cho ${reminder.schoolName} là ${time} ${day}. Vui lòng giao đúng hoặc sớm hơn giờ này; quá hạn trường không nhận hàng.`,
        `Đây là lời nhắc trước mốc ${lead}.`,
      ]
    : [
        `Quy trình "${label}" của ${reminder.schoolName} ${startsAt} ${day}. Đây là lời nhắc trước mốc ${lead}.`,
      ];
  return {
    subject,
    letter: {
      title: subject,
      preheader: `${label} tại ${reminder.schoolName} ${startsAt} ${day}.`,
      greeting,
      action: reminderAction(reminder.process),
      intro,
      fields: [
        { label: "Quy trình", value: label },
        { label: "Trường", value: reminder.schoolName },
        {
          label: "Thời gian",
          value: receipt
            ? `Hạn giao ${time}, ${day}`
            : `Bắt đầu lúc ${time}, ${day}`,
        },
      ],
      outro: [AUTO_NOTE],
    },
  };
}
