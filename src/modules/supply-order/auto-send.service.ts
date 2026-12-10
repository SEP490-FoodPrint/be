import { applyWaitingWasteRates } from "../waste-rate-request/waste-rate-apply";
/**
 * Nhập tự động (specs/batch1-auto-send-run): trường bật "Nhập tự động" thì hệ thống tự tạo và gửi đơn đồ tươi
 * cho nhà cung cấp đúng mốc của BGH, BQL NL không phải bấm tạo nhưng vẫn theo dõi đơn như bình thường.
 *
 * - Theo ngày + tự động: Đợt 1 gửi lúc mốc "Tạo yêu cầu nhập hàng đợt 1" của chính ngày giao (ngày học),
 *   như BQL NL tạo tay; Đợt 2 gửi lúc mốc "Tạo yêu cầu nhập hàng đợt 2" của ngày giao, lớp chưa chốt thì
 *   lấy đủ sĩ số bán trú (specs/next-day-attendance FR-007).
 * - Theo tuần + tự động: chỉ Đợt 2 tự gửi; Đợt 1 vẫn là yêu cầu tuần do BQL NL tạo.
 * - Mốc của BGH là hạn chót: hệ thống gửi lúc mốc − 2 phút (`AUTO_SEND_LEAD_MINUTES`), chỉ trong khoảng
 *   [mốc − 2 phút, mốc], không gửi sau mốc (specs/next-day-attendance FR-012).
 * - Không gửi được (chưa có thực đơn duyệt, hợp đồng hết hiệu lực...) thì báo email BQL NL, mỗi lý do một lần.
 */
import { createHash } from "node:crypto";
import type { Prisma, PrismaClient } from "../../generated/prisma/client";
import { appAction, renderLetterEmail } from "../../utils/branded-email";
import { getPrisma } from "../../utils/database";
import { formatDateDMY } from "../../utils/date-time";
import { HttpError } from "../../utils/http-error";
import { shortList } from "../../utils/short-list";
import { mealAttendanceService } from "../meal-attendance/meal-attendance.service";
import {
  addDays,
  minuteOfTime,
  vietnamDate,
} from "../school-time-window/batch1-meal";
import {
  isSchoolDay,
  type ReminderAcademicYear,
} from "../school-time-window/process-reminder";
import { supplierOrderRepository } from "../supplier-onboarding/supplier-onboarding.repository";
import { supplyRoundService } from "../supply-round/supply-round.service";
import { pickContract } from "../supply-week/supply-week.service";
import { supplyWeekRepository } from "../supply-week/supply-week.repository";
import { missingAutoSendMilestones } from "./auto-send-milestones";
import {
  autoSendRepository,
  type AutoSendRepository,
  type AutoSendSchool,
} from "./auto-send.repository";
import {
  loadFreshDemand,
  saveBatch1Snapshot,
  type FreshDemandResult,
} from "./fresh-demand.service";

const VIETNAM_OFFSET_MS = 7 * 60 * 60 * 1000;
const isoDay = (date: Date) => date.toISOString().slice(0, 10);
const round3 = (value: number) => Number(value.toFixed(3));

/** Thời điểm UTC của giờ `time` (cột time) trong ngày Việt Nam `date`. */
export function vietnamAt(date: Date, time: Date): Date {
  return new Date(
    date.getTime() + minuteOfTime(time) * 60 * 1000 - VIETNAM_OFFSET_MS,
  );
}

export type AutoSendDue = { batchNo: 1 | 2; date: Date };

/** Hệ thống gửi đơn trước mốc của BGH bao nhiêu phút (specs/next-day-attendance FR-012). */
export const AUTO_SEND_LEAD_MINUTES = 2;
const LEAD_MS = AUTO_SEND_LEAD_MINUTES * 60 * 1000;

/** Mốc tạo yêu cầu của từng đợt trường tự gửi (theo ngày: Đợt 1 và Đợt 2; theo tuần: Đợt 2). */
function autoSendMilestones(school: DueSchool) {
  const time = (process: string) =>
    school.processWindows.find((row) => row.process === process)?.timeOfDay ??
    null;
  const rows: { batchNo: 1 | 2; time: Date }[] = [];
  const batch1 = time("SUPPLY_REQUEST_BATCH_1");
  if (school.batch1OrderMode === "DAILY_MANUAL" && batch1)
    rows.push({ batchNo: 1, time: batch1 });
  const batch2 = time("SUPPLY_REQUEST_BATCH_2");
  if (batch2) rows.push({ batchNo: 2, time: batch2 });
  return rows;
}

/** Lần chạy kế tiếp sau `now` của trường: mốc − 2 phút gần nhất của ngày học (tìm trong 31 ngày). */
export function nextAutoSendAt(school: DueSchool, now: Date): Date | null {
  const milestones = autoSendMilestones(school);
  if (!milestones.length) return null;
  const today = vietnamDate(now);
  for (let offset = 0; offset <= 31; offset++) {
    const day = addDays(today, offset);
    if (!isSchoolDay(day, school.academicYears)) continue;
    const next = milestones
      .map(({ time }) => vietnamAt(day, time).getTime() - LEAD_MS)
      .filter((at) => at > now.getTime())
      .sort((a, b) => a - b)[0];
    if (next !== undefined) return new Date(next);
  }
  return null;
}

type DueSchool = Pick<AutoSendSchool, "batch1OrderMode" | "processWindows"> & {
  academicYears: readonly ReminderAcademicYear[];
};

/** Ngày học kế tiếp sau `from` (tìm trong 31 ngày). */
export function nextSchoolDay(
  from: Date,
  years: readonly ReminderAcademicYear[],
): Date | null {
  for (let offset = 1; offset <= 31; offset++) {
    const date = addDays(from, offset);
    if (isSchoolDay(date, years)) return date;
  }
  return null;
}

/** Đợt cần tự gửi lúc `now` (thuần, test được). */
export function dueAutoSends(school: DueSchool, now: Date): AutoSendDue[] {
  const today = vietnamDate(now);
  if (!isSchoolDay(today, school.academicYears)) return [];
  return autoSendMilestones(school)
    .filter(({ time }) => {
      const at = vietnamAt(today, time).getTime();
      return now.getTime() >= at - LEAD_MS && now.getTime() <= at;
    })
    .map(({ batchNo }) => ({ batchNo, date: today }));
}

/** Lượng đặt của một dòng (Đợt 2 đơn vị đếm đã làm tròn trần). */
const orderQuantity = (item: FreshDemandResult["items"][number]) =>
  round3(item.roundedOrderQuantity ?? item.orderQuantity);

export interface AutoSendDependencies {
  connect: () => Promise<PrismaClient>;
  now: () => Date;
  repository: AutoSendRepository;
  autoFinalizeDay: (
    schoolId: string,
    date: Date,
    logError: (message: string) => void,
  ) => Promise<number>;
  /** Đợt 1: lớp chưa điểm danh bữa sáng ngày giao được chốt đủ sĩ số trong transaction gửi đơn. */
  finalizeBatch1Meals: (
    tx: Prisma.TransactionClient,
    schoolId: string,
    date: Date,
    actorId: string,
  ) => Promise<number>;
  ensureRound1Planned: (
    schoolId: string,
    date: Date,
    actorId: string,
  ) => Promise<unknown>;
  logError: (message: string) => void;
}

export function createAutoSendService(
  overrides: Partial<AutoSendDependencies> = {},
) {
  const deps: AutoSendDependencies = {
    connect: getPrisma,
    now: () => new Date(),
    repository: autoSendRepository,
    autoFinalizeDay: (schoolId, date, logError) =>
      mealAttendanceService.autoFinalizeDay(schoolId, date, logError),
    // TASK-30: trước khi tính đơn Đợt 1, áp dụng tỷ lệ hao hụt đã duyệt của nguyên liệu không khoá.
    finalizeBatch1Meals: async (tx, schoolId, date, actorId) => {
      await applyWaitingWasteRates(tx, schoolId, null);
      return mealAttendanceService.finalizeBatch1MealsForOrder(
        tx,
        schoolId,
        date,
        actorId,
      );
    },
    ensureRound1Planned: (schoolId, date, actorId) =>
      supplyRoundService.ensureRound1Planned(schoolId, date, actorId),
    logError: console.error,
    ...overrides,
  };

  async function notifyBlocked(
    db: PrismaClient,
    school: { id: string; name: string },
    due: AutoSendDue,
    reason: string,
  ) {
    const recipients = await deps.repository.ingredientManagers(db, school.id);
    const batch = `Đợt ${due.batchNo}`;
    const day = formatDateDMY(due.date);
    const subject = `[FoodPrint] Chưa tự gửi được đơn ${batch} ngày ${day}`;
    const reasonKey = createHash("sha256").update(reason).digest("hex");
    for (const recipient of recipients) {
      if (!recipient.email) continue;
      const { html, text } = renderLetterEmail({
        title: subject,
        preheader: `Hệ thống chưa gửi được đơn ${batch} ngày ${day}: ${reason}`,
        greeting: `Kính gửi ${recipient.fullName},`,
        intro: [
          `Trường đang bật "Nhập tự động" nhưng hệ thống chưa tự gửi được đơn đồ tươi ${batch} giao ngày ${day} cho nhà cung cấp.`,
          `Lý do: ${reason}`,
          "Hệ thống không tự gửi lại sau mốc của Ban Giám hiệu. Vui lòng xử lý (duyệt thực đơn, gia hạn hợp đồng...) và tạo đơn ở màn Đồ tươi trước mốc nếu còn kịp.",
        ],
        fields: [
          { label: "Trường", value: school.name },
          { label: "Đợt", value: batch },
          { label: "Ngày giao", value: day },
        ],
        action: appAction("Mở màn Đồ tươi", "/school/ingredient-orders"),
        outro: ["Email này được gửi tự động từ FoodPrint."],
      });
      const recipientKey = createHash("sha256")
        .update(recipient.email.toLowerCase())
        .digest("hex");
      await deps.repository.queueEmail(db, {
        // Mỗi lý do báo một lần cho mỗi người nhận.
        menuEventKey: `auto-send:${school.id}:${isoDay(due.date)}:${due.batchNo}:${reasonKey.slice(0, 24)}:${recipientKey.slice(0, 24)}`,
        recipientEmail: recipient.email,
        subject: Array.from(subject).slice(0, 255).join(""),
        html,
        text,
      });
    }
  }

  /**
   * Bật nhập tự động mà BGH chưa đặt đủ mốc (FR-009): email BGH, mỗi ngày một lần,
   * chỉ vào ngày học hoặc ngày liền trước ngày học.
   */
  async function notifyMissingMilestones(
    db: PrismaClient,
    school: AutoSendSchool,
    today: Date,
  ) {
    const missing = missingAutoSendMilestones(
      { batch1OrderMode: school.batch1OrderMode, supplyAutoSend: true },
      school.processWindows.map((row) => row.process),
    );
    if (!missing.length) return;
    if (
      !isSchoolDay(today, school.academicYears) &&
      !isSchoolDay(addDays(today, 1), school.academicYears)
    )
      return;
    const subject = "[FoodPrint] Nhập tự động chưa chạy do thiếu mốc";
    const mode =
      school.batch1OrderMode === "DAILY_MANUAL"
        ? "nhập Đợt 1 theo ngày"
        : "nhập Đợt 1 theo tuần";
    for (const recipient of await deps.repository.boardMembers(db, school.id)) {
      if (!recipient.email) continue;
      const { html, text } = renderLetterEmail({
        title: subject,
        preheader: `Cần đặt mốc: ${missing.join(", ")}.`,
        greeting: `Kính gửi ${recipient.fullName},`,
        intro: [
          `Trường đang bật "Nhập tự động" (${mode}) nhưng chưa đặt đủ mốc nên hệ thống chưa tự gửi được đơn đồ tươi cho nhà cung cấp.`,
          'Vui lòng đặt các mốc sau ở màn cấu hình mốc thời gian, hoặc tắt "Nhập tự động":',
        ],
        bullets: missing,
        fields: [{ label: "Trường", value: school.name }],
        action: appAction("Đặt mốc thời gian", "/school/meal-serving-times"),
        outro: ["Email này được gửi tự động từ FoodPrint."],
      });
      const recipientKey = createHash("sha256")
        .update(recipient.email.toLowerCase())
        .digest("hex");
      await deps.repository.queueEmail(db, {
        menuEventKey: `auto-send-milestone:${school.id}:${isoDay(today)}:${recipientKey.slice(0, 24)}`,
        recipientEmail: recipient.email,
        subject,
        html,
        text,
      });
    }
  }

  /** Tạo và gửi đơn một đợt cho một ngày; trả số đơn đã gửi. Lỗi nghiệp vụ ném HttpError. */
  async function send(
    db: PrismaClient,
    school: AutoSendSchool,
    due: AutoSendDue,
  ): Promise<number> {
    const { repository } = deps;
    if (await repository.hasRequest(db, school.id, due.date, due.batchNo))
      return 0;
    const actor = await repository.actor(db, school.id);
    if (!actor)
      throw new HttpError(
        409,
        "Trường chưa có tài khoản Ban quản lý nguyên liệu hoặc Ban Giám hiệu đang hoạt động để ghi nhận đơn tự gửi.",
      );
    if (due.batchNo === 2) {
      if (
        (await repository.round2Status(db, school.id, due.date)) ===
        "NOT_NEEDED"
      )
        return 0;
      // Tới mốc Đợt 2: lớp chưa chốt lấy đủ sĩ số bán trú.
      await deps.autoFinalizeDay(school.id, due.date, deps.logError);
      // Đợt 1 nhận đủ mà bước tự lập mẻ lỗi: chạy lại như khi BQL NL mở màn Đợt 2.
      await deps.ensureRound1Planned(school.id, due.date, actor.id);
    }
    const date = isoDay(due.date);
    const sentAt = deps.now();
    return db.$transaction(async (tx) => {
      // Đơn tay vừa tạo song song: không gửi trùng.
      if (await repository.hasRequest(tx, school.id, due.date, due.batchNo))
        return 0;
      if (due.batchNo === 1)
        await deps.finalizeBatch1Meals(tx, school.id, due.date, actor.id);
      const demand = await loadFreshDemand(tx, school.id, date, due.batchNo);
      if (due.batchNo === 2 && demand.batch2NotNeeded) return 0;
      await saveBatch1Snapshot(
        tx,
        school.id,
        date,
        demand.grades,
        due.batchNo === 1 ? demand.items : [],
      );
      const bySupplier = new Map<string, FreshDemandResult["items"]>();
      for (const item of demand.items) {
        if (orderQuantity(item) <= 0) continue;
        bySupplier.set(item.supplierId, [
          ...(bySupplier.get(item.supplierId) ?? []),
          item,
        ]);
      }
      const suppliers = [...bySupplier.keys()].sort();
      let created = 0;
      for (const [index, supplierId] of suppliers.entries()) {
        const items = bySupplier.get(supplierId)!;
        const supplierName = items[0].supplierName;
        const entries = await supplierOrderRepository.findEntries(
          tx,
          items.map((item) => item.ingredientEntryId),
          school.id,
          supplierId,
        );
        if (entries.length !== items.length)
          throw new HttpError(
            409,
            `Có nguyên liệu không còn thuộc NCC ${supplierName} hoặc đã ngừng hoạt động.`,
          );
        const picked = pickContract(
          await supplyWeekRepository.activeContracts(tx, school.id, supplierId),
          [due.date],
          [...new Set(entries.map((entry) => entry.ingredientId))],
        );
        if (!picked.contract)
          throw new HttpError(
            409,
            `NCC ${supplierName} chưa có hợp đồng còn hiệu lực ngày ${formatDateDMY(due.date)}${
              picked.issues.length ? `: ${shortList(picked.issues, " ")}` : "."
            }`,
          );
        const suffix = suppliers.length > 1 ? `-${index + 1}` : "";
        await repository.createRequest(tx, {
          // Mã riêng của trường và ngày; "TD" = tự động.
          requestNo: `PN-${date.replaceAll("-", "")}-TD-${school.id.slice(0, 8).toUpperCase()}-D${due.batchNo}${suffix}`,
          schoolId: school.id,
          supplierId,
          createdByUserId: actor.id,
          deliveryDate: due.date,
          batchNo: due.batchNo,
          note: `Hệ thống tự gửi đơn Đợt ${due.batchNo} đúng mốc của Ban Giám hiệu (nhập tự động).`,
          contractId: picked.contract.id,
          contractSnapshot: {
            contractId: picked.contract.id,
            contract: picked.contract.snapshot,
            deliveryDate: date,
          },
          sentAt,
          items: items.map((item) => ({
            ingredientEntryId: item.ingredientEntryId,
            quantity: orderQuantity(item),
            unit: entries.find((entry) => entry.id === item.ingredientEntryId)!
              .Ingredient.defaultUnit,
            carryOverQuantity:
              due.batchNo === 2 ? round3(item.carryOverQuantity) : 0,
            sampleCompensationQuantity:
              due.batchNo === 2
                ? round3(item.sampleCompensationQuantity ?? 0)
                : 0,
          })),
        });
        created++;
      }
      return created;
    });
  }

  return {
    /** Một lượt: gửi mọi đợt đã tới mốc; trả số đơn đã gửi. */
    async runDue(): Promise<number> {
      const db = await deps.connect();
      const now = deps.now();
      const today = vietnamDate(now);
      const schools = await deps.repository.schools(db, {
        from: today,
        to: addDays(today, 31),
      });
      let sent = 0;
      for (const school of schools) {
        try {
          await notifyMissingMilestones(db, school, today);
        } catch {
          deps.logError(
            `Chưa xếp được email báo thiếu mốc cho trường ${school.id}.`,
          );
        }
        for (const due of dueAutoSends(school, now)) {
          try {
            sent += await send(db, school, due);
          } catch (error) {
            const reason =
              error instanceof HttpError
                ? error.message
                : "Lỗi hệ thống khi tạo đơn.";
            if (!(error instanceof HttpError))
              deps.logError(
                `Nhập tự động lỗi ở trường ${school.id} ngày ${isoDay(due.date)} Đợt ${due.batchNo} (${error instanceof Error ? error.name : "lỗi"}).`,
              );
            try {
              await notifyBlocked(db, school, due, reason);
            } catch {
              deps.logError(
                `Chưa xếp được email báo nhập tự động cho trường ${school.id}.`,
              );
            }
          }
        }
      }
      return sent;
    },

    /** Thời điểm cần chạy tiếp theo (mốc − 2 phút gần nhất của mọi trường bật nhập tự động). */
    async nextRunAt(): Promise<Date | null> {
      const db = await deps.connect();
      const now = deps.now();
      const today = vietnamDate(now);
      const schools = await deps.repository.schools(db, {
        from: today,
        to: addDays(today, 31),
      });
      let next: Date | null = null;
      for (const school of schools) {
        const at = nextAutoSendAt(school, now);
        if (at && (!next || at < next)) next = at;
      }
      return next;
    },
  };
}

export const autoSendService = createAutoSendService();
export type AutoSendService = ReturnType<typeof createAutoSendService>;
