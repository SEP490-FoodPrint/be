import type { PrismaClient } from "../../generated/prisma/client";
import { readEmailLogoUrl, renderLetterEmail } from "../../utils/branded-email";
import {
  PROCESS_REMINDER_INTERVAL_MS,
  buildProcessReminderEmail,
  dispatchKey,
  dueProcessReminders,
  dueWeeklyDeliveryReminders,
  nextWeekStart,
  weeklyDeliveryEventKey,
  normalizeRecipients,
  processReminderEventKey,
  reminderCandidateDates,
  reminderDateRange,
  reminderRoleCodes,
  type DueProcessReminder,
  type ReminderRoleConfig,
} from "./process-reminder";
import {
  processReminderRepository,
  type ProcessReminderOutboxRow,
  type ProcessReminderRepository,
} from "./process-reminder.repository";
import {
  DELIVERY_RECEIPT_BATCH_NO,
  isDeliveryReceiptProcess,
} from "./school-process";

/**
 * Job cảnh báo trước mốc thời gian quy trình (specs/school-time-windows, FR-006–FR-010, FR-014).
 * Mỗi cảnh báo đến hạn: nạp người nhận; không có người nhận thì bỏ qua và không ghi nhật ký; có thì giành
 * nhật ký bằng UNIQUE và ghi `EmailOutbox` trong cùng một transaction. Như bộ nhắc thực đơn, email luôn được
 * ghi vào outbox (worker outbox gửi khi email đã cấu hình) và job không đọc trạng thái cấu hình email.
 */

type Logger = (message: string) => void;

export interface RunProcessRemindersOptions {
  now?: Date;
  repository?: ProcessReminderRepository;
  logError?: Logger;
}

export interface ProcessReminderRunResult {
  /** Số cảnh báo đã ghi nhật ký trong lượt này. */
  dispatched: number;
  /** Số email đã ghi vào outbox. */
  emails: number;
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "unknown";
}

/** Vi phạm UNIQUE (P2002) nghĩa là tiến trình khác đã gửi cảnh báo này; không coi là lỗi. */
function isUniqueViolation(error: unknown): boolean {
  return (
    !!error &&
    typeof error === "object" &&
    "code" in error &&
    error.code === "P2002"
  );
}

function outboxRows(
  reminder: DueProcessReminder,
  recipients: readonly { email: string; fullName: string }[],
): ProcessReminderOutboxRow[] {
  const logoUrl = readEmailLogoUrl();
  return recipients.map((recipient) => {
    const { subject, letter } = buildProcessReminderEmail(
      reminder,
      recipient.fullName,
    );
    const { html, text } = renderLetterEmail(letter, { logoUrl });
    return {
      menuEventKey: processReminderEventKey(reminder, recipient.email),
      recipientEmail: recipient.email,
      subject,
      html,
      text,
    };
  });
}

/** Ghi một cảnh báo; trả số email đã ghi, hoặc `null` nếu không có người nhận hay tiến trình khác đã gửi. */
async function dispatchReminder(
  db: PrismaClient,
  repository: ProcessReminderRepository,
  reminder: DueProcessReminder,
  roles: readonly ReminderRoleConfig[],
): Promise<number | null> {
  const users = isDeliveryReceiptProcess(reminder.process)
    ? await repository.supplierRecipients(db, {
        schoolId: reminder.schoolId,
        deliveryDate: reminder.occurrenceDate,
        batchNo: DELIVERY_RECEIPT_BATCH_NO[reminder.process],
      })
    : await repository.schoolRoleRecipients(
        db,
        reminder.schoolId,
        reminderRoleCodes(reminder.process, roles),
        reminder.schoolMealId
          ? {
              schoolMealId: reminder.schoolMealId,
              date: reminder.occurrenceDate,
            }
          : undefined,
      );
  const recipients = normalizeRecipients(users);
  if (!recipients.length) return null;
  const rows = outboxRows(reminder, recipients);
  return db.$transaction(
    async (tx) => {
      const claimed = await repository.claimDispatch(tx, {
        schoolId: reminder.schoolId,
        process: reminder.process,
        schoolMealId: reminder.schoolMealId,
        occurrenceDate: reminder.occurrenceDate,
        minutesBefore: reminder.minutesBefore,
      });
      if (!claimed) return null;
      return repository.queueEmails(tx, rows);
    },
    { maxWait: 10_000, timeout: 30_000 },
  );
}

/**
 * Đơn Đợt 1 theo tuần có giờ giao riêng từng ngày: nhắc NCC trước giờ giao của đơn, không theo mốc chung
 * (specs/batch1-order-mode FR-008). Chống gửi trùng bằng khoá UNIQUE của `EmailOutbox`.
 */
async function dispatchWeeklyDeliveryReminders(
  db: PrismaClient,
  repository: ProcessReminderRepository,
  rules: readonly { process: string; minutesBefore: number }[],
  now: Date,
  result: ProcessReminderRunResult,
  logError: Logger,
): Promise<void> {
  const deliveryRules = rules.filter(
    (rule) => rule.process === "DELIVERY_RECEIPT_BATCH_1",
  ) as { process: "DELIVERY_RECEIPT_BATCH_1"; minutesBefore: number }[];
  if (!deliveryRules.length) return;
  const dates = deliveryRules
    .flatMap((rule) => reminderCandidateDates(rule.minutesBefore, now))
    .map((date) => date.getTime());
  try {
    const rows = await repository.weeklyDeliveryOrders(db, {
      from: new Date(Math.min(...dates)),
      to: new Date(Math.max(...dates)),
    });
    const orders = rows.flatMap((row) =>
      row.requestedDeliveryDate && row.requestedDeliveryTime
        ? [
            {
              id: row.id,
              schoolId: row.schoolId,
              schoolName: row.School.name,
              deliveryDate: row.requestedDeliveryDate,
              deliveryTime: row.requestedDeliveryTime,
              users: row.Supplier.users,
            },
          ]
        : [],
    );
    const logoUrl = readEmailLogoUrl();
    for (const { order, reminder } of dueWeeklyDeliveryReminders(
      orders,
      deliveryRules,
      now,
    )) {
      const users =
        orders.find((candidate) => candidate.id === order.id)?.users ?? [];
      const recipients = normalizeRecipients(users);
      if (!recipients.length) continue;
      const outbox = recipients.map((recipient) => {
        const { subject, letter } = buildProcessReminderEmail(
          reminder,
          recipient.fullName,
        );
        const { html, text } = renderLetterEmail(letter, { logoUrl });
        return {
          menuEventKey: weeklyDeliveryEventKey(
            order.id,
            reminder.minutesBefore,
            recipient.email,
          ),
          recipientEmail: recipient.email,
          subject,
          html,
          text,
        };
      });
      const queued = await db.$transaction((tx) =>
        repository.queueEmails(tx, outbox),
      );
      if (queued) {
        result.dispatched += 1;
        result.emails += queued;
      }
    }
  } catch (error) {
    logError(
      `Chưa ghi được nhắc giờ giao Đợt 1 theo tuần (${errorName(error)}); sẽ thử lại ở lượt sau.`,
    );
  }
}

/** Một lượt quét: gửi mọi cảnh báo đến hạn tại `now` chưa có nhật ký. Lỗi của từng cảnh báo chỉ ghi log. */
export async function runProcessReminders(
  db: PrismaClient,
  options: RunProcessRemindersOptions = {},
): Promise<ProcessReminderRunResult> {
  const now = options.now ?? new Date();
  const repository = options.repository ?? processReminderRepository;
  const logError = options.logError ?? console.error;
  const result: ProcessReminderRunResult = { dispatched: 0, emails: 0 };

  const rules = await repository.activeRules(db);
  const range = reminderDateRange(rules, now);
  if (!range) return result;
  const processes = [...new Set(rules.map((rule) => rule.process))];
  const [roles, schools] = await Promise.all([
    repository.reminderRoles(db),
    repository.activeSchools(db, { processes, ...range }),
  ]);
  // Mốc "Tạo yêu cầu nhập hàng đợt 1": trường xác nhận từng ngày nhắc tạo đơn mỗi ngày như cũ; trường tự động theo
  // tuần chỉ nhắc khi tuần sau đã duyệt hết thực đơn mà chưa có yêu cầu tuần (specs/batch1-order-mode FR-009).
  const dailyBatch1 = new Set(
    schools
      .filter((school) => school.batch1OrderMode === "DAILY_MANUAL")
      .map((school) => school.id),
  );
  await dispatchWeeklyDeliveryReminders(
    db,
    repository,
    rules,
    now,
    result,
    logError,
  );

  const due: DueProcessReminder[] = [];
  for (const reminder of schools.flatMap((school) =>
    dueProcessReminders(school, rules, now),
  )) {
    if (
      reminder.process !== "SUPPLY_REQUEST_BATCH_1" ||
      dailyBatch1.has(reminder.schoolId)
    ) {
      due.push(reminder);
      continue;
    }
    const weekStart = nextWeekStart(reminder.occurrenceDate);
    try {
      if (
        await repository.weeklyRequestMissing(db, reminder.schoolId, weekStart)
      )
        due.push({ ...reminder, weeklyRequestWeekStart: weekStart });
    } catch (error) {
      logError(
        `Chưa kiểm tra được yêu cầu Đợt 1 theo tuần (${errorName(error)}); sẽ thử lại ở lượt sau.`,
      );
    }
  }
  if (!due.length) return result;

  const sent = new Set(
    (
      await repository.existingDispatches(db, {
        schoolIds: [...new Set(due.map((reminder) => reminder.schoolId))],
        processes: [...new Set(due.map((reminder) => reminder.process))],
        occurrenceDates: [
          ...new Set(due.map((reminder) => reminder.occurrenceDate.getTime())),
        ].map((time) => new Date(time)),
      })
    ).map(dispatchKey),
  );

  for (const reminder of due) {
    if (sent.has(dispatchKey(reminder))) continue;
    try {
      const queued = await dispatchReminder(db, repository, reminder, roles);
      if (queued === null) continue;
      result.dispatched += 1;
      result.emails += queued;
    } catch (error) {
      if (isUniqueViolation(error)) continue;
      logError(
        `Chưa ghi được cảnh báo quy trình ${reminder.process} (${errorName(error)}); sẽ thử lại ở lượt sau.`,
      );
    }
  }
  return result;
}

export interface ProcessReminderRuntimeDependencies {
  run: (db: PrismaClient) => Promise<unknown>;
  schedule: (tick: () => void) => () => void;
  logError: Logger;
}

function scheduleEveryMinute(tick: () => void): () => void {
  const timer = setInterval(tick, PROCESS_REMINDER_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}

/** Chạy job cảnh báo mỗi phút trong tiến trình API; không chạy chồng; `stop()` chờ lượt đang chạy. */
export function startProcessReminderRuntime(
  db: PrismaClient,
  dependencies: Partial<ProcessReminderRuntimeDependencies> = {},
): { stop(): Promise<void> } {
  const logError = dependencies.logError ?? console.error;
  const run =
    dependencies.run ??
    ((client: PrismaClient) => runProcessReminders(client, { logError }));
  const schedule = dependencies.schedule ?? scheduleEveryMinute;
  let closing = false;
  let active: Promise<void> | undefined;
  let stopping: Promise<void> | undefined;
  const tick = () => {
    if (closing || active) return;
    active = Promise.resolve()
      .then(() => run(db))
      .then(() => undefined)
      .catch(() =>
        logError(
          "Job cảnh báo mốc thời gian quy trình tạm thời không hoạt động.",
        ),
      )
      .finally(() => {
        active = undefined;
      });
  };
  const cancel = schedule(tick);
  tick();
  return {
    stop(): Promise<void> {
      stopping ??= (async () => {
        closing = true;
        cancel();
        await active;
      })();
      return stopping;
    },
  };
}
