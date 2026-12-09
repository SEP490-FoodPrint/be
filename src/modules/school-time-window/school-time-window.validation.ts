import { z } from "zod";
import {
  attendanceOrderIssue,
  batchOrderIssues,
  batchTimes,
} from "../../utils/meal-timeline";
import { parseRequest } from "../../utils/request-validation";
import {
  MAX_DRY_STOCK_MIN_SHELF_DAYS,
  MAX_REMINDERS_PER_PROCESS,
  MAX_REMINDER_MINUTES_BEFORE,
  MIN_DRY_STOCK_MIN_SHELF_DAYS,
  MIN_REMINDER_MINUTES_BEFORE,
  SCHOOL_PROCESSES,
  SCHOOL_WINDOW_PROCESSES,
  WEEKLY_SCHOOL_PROCESS,
  isDeliveryReceiptProcess,
} from "./school-process";

const TIME_REGEX = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
// Hạn khoá thực đơn (menuWeekLock) là hết Chủ nhật; mốc nộp thực đơn phải trước đó.
const MENU_LOCK_DAY_OF_WEEK = 7;
const MENU_LOCK_TIME = "23:59";

const processSchema = z.enum(SCHOOL_PROCESSES, {
  error: "Quy trình không hợp lệ",
});

const timeSchema = z
  .string({ error: "Giờ phải có dạng HH:mm, ví dụ 07:30" })
  .regex(TIME_REGEX, "Giờ phải có dạng HH:mm, ví dụ 07:30");

const dayOfWeekMessage =
  "Thứ phải là số nguyên từ 1 (Thứ Hai) đến 7 (Chủ nhật)";
const dayOfWeekSchema = z
  .number({ error: dayOfWeekMessage })
  .int(dayOfWeekMessage)
  .min(1, dayOfWeekMessage)
  .max(7, dayOfWeekMessage);

const shelfDaysMessage = `Hạn dùng tối thiểu phải là số nguyên từ ${MIN_DRY_STOCK_MIN_SHELF_DAYS} đến ${MAX_DRY_STOCK_MIN_SHELF_DAYS} ngày`;

export const schoolTimeWindowsBodySchema = z
  .strictObject({
    windows: z
      .array(
        z.strictObject({
          process: z.enum(SCHOOL_WINDOW_PROCESSES, {
            error: "Quy trình không hợp lệ",
          }),
          dayOfWeek: dayOfWeekSchema.nullable().optional(),
          time: timeSchema.nullable(),
        }),
        { error: "Danh sách mốc thời gian phải là một mảng" },
      )
      .length(
        SCHOOL_WINDOW_PROCESSES.length,
        `Phải gửi đủ ${SCHOOL_WINDOW_PROCESSES.length} quy trình`,
      ),
    dryStockMinShelfDays: z
      .number({ error: shelfDaysMessage })
      .int(shelfDaysMessage)
      .min(MIN_DRY_STOCK_MIN_SHELF_DAYS, shelfDaysMessage)
      .max(MAX_DRY_STOCK_MIN_SHELF_DAYS, shelfDaysMessage)
      .nullable(),
  })
  .superRefine((value, context) => {
    const seen = new Set<string>();
    value.windows.forEach((item, index) => {
      if (seen.has(item.process))
        context.addIssue({
          code: "custom",
          path: ["windows", index, "process"],
          message: "Mỗi quy trình chỉ được khai báo một lần",
        });
      seen.add(item.process);
      const dayOfWeek = item.dayOfWeek ?? null;
      if (item.process === WEEKLY_SCHOOL_PROCESS) {
        if ((dayOfWeek === null) !== (item.time === null))
          context.addIssue({
            code: "custom",
            path: ["windows", index, "dayOfWeek"],
            message:
              "Mốc tạo thực đơn cần chọn cả thứ và giờ, hoặc để trống cả hai",
          });
        if (dayOfWeek === MENU_LOCK_DAY_OF_WEEK && item.time === MENU_LOCK_TIME)
          context.addIssue({
            code: "custom",
            path: ["windows", index, "time"],
            message:
              "Mốc tạo thực đơn phải trước hạn khoá thực đơn (23:59 Chủ nhật)",
          });
      } else if (dayOfWeek !== null) {
        context.addIssue({
          code: "custom",
          path: ["windows", index, "dayOfWeek"],
          message: "Chỉ mốc tạo thực đơn mới chọn thứ",
        });
      }
    });
    const times = batchTimes(
      value.windows.filter(
        ({ time }) => time === null || TIME_REGEX.test(time),
      ),
    );
    const attendanceIndex = value.windows.findIndex(
      (window) => window.process === "MEAL_ATTENDANCE",
    );
    const attendanceTime =
      attendanceIndex >= 0 ? value.windows[attendanceIndex].time : null;
    const attendanceIssue = attendanceOrderIssue(
      attendanceTime && TIME_REGEX.test(attendanceTime) ? attendanceTime : null,
      times.sr2,
    );
    if (attendanceIssue)
      context.addIssue({
        code: "custom",
        path: ["windows", attendanceIndex, "time"],
        message: attendanceIssue.message,
      });
    for (const { process, message } of batchOrderIssues(times)) {
      context.addIssue({
        code: "custom",
        path: [
          "windows",
          value.windows.findIndex((window) => window.process === process),
          "time",
        ],
        message,
      });
    }
  });

const minutesBeforeMessage = `Số phút trước mốc phải là số nguyên từ ${MIN_REMINDER_MINUTES_BEFORE} đến ${MAX_REMINDER_MINUTES_BEFORE}`;

export const processReminderBodySchema = z
  .strictObject({
    process: processSchema,
    reminders: z
      .array(
        z.strictObject({
          minutesBefore: z
            .number({ error: minutesBeforeMessage })
            .int(minutesBeforeMessage)
            .min(MIN_REMINDER_MINUTES_BEFORE, minutesBeforeMessage)
            .max(MAX_REMINDER_MINUTES_BEFORE, minutesBeforeMessage),
          isActive: z.boolean({ error: "Trạng thái bật/tắt không hợp lệ" }),
        }),
        { error: "Danh sách cảnh báo phải là một mảng" },
      )
      .max(
        MAX_REMINDERS_PER_PROCESS,
        `Mỗi quy trình có tối đa ${MAX_REMINDERS_PER_PROCESS} cảnh báo`,
      ),
    roleCodes: z
      .array(
        z
          .string({ error: "Mã vai trò không hợp lệ" })
          .regex(/^[A-Z][A-Z0-9_]{0,59}$/, "Mã vai trò không hợp lệ"),
        { error: "Danh sách vai trò phải là một mảng" },
      )
      .max(20, "Danh sách vai trò quá dài"),
  })
  .superRefine((value, context) => {
    const minutes = new Set<number>();
    value.reminders.forEach((reminder, index) => {
      if (minutes.has(reminder.minutesBefore))
        context.addIssue({
          code: "custom",
          path: ["reminders", index, "minutesBefore"],
          message: "Số phút trước mốc bị trùng",
        });
      minutes.add(reminder.minutesBefore);
    });
    const roles = new Set<string>();
    value.roleCodes.forEach((roleCode, index) => {
      if (roles.has(roleCode))
        context.addIssue({
          code: "custom",
          path: ["roleCodes", index],
          message: "Vai trò bị trùng",
        });
      roles.add(roleCode);
    });
    if (isDeliveryReceiptProcess(value.process) && value.roleCodes.length)
      context.addIssue({
        code: "custom",
        path: ["roleCodes"],
        message:
          "Người nhận cảnh báo nhận hàng là nhà cung cấp, không chọn vai trò",
      });
  });

export const emptyQuerySchema = z.strictObject({});

export const validateSchoolTimeWindows = (value: unknown) =>
  parseRequest(schoolTimeWindowsBodySchema, value);
export const validateProcessReminder = (value: unknown) =>
  parseRequest(processReminderBodySchema, value);
export const validateEmptyQuery = (value: unknown) =>
  parseRequest(emptyQuerySchema, value);
