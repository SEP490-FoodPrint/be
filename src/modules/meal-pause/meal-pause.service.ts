/**
 * Tạm dừng bán trú khi BGH chấm dứt khẩn hợp đồng (specs/meal-pause-on-urgent-termination).
 * - Chọn ngày bắt đầu nghỉ lúc chấm dứt khẩn; nghỉ liên tục cho tới khi BGH gửi thông báo bán trú trở lại
 *   (kèm ngày trở lại). Trong thời gian đó thực đơn các ngày học hiện "Nghỉ bán trú" và đơn hàng bị hủy.
 * - Nút "Gửi thông báo" (một lần, mẫu cố định): email + cảnh báo trang đầu cho NCC khác và phụ huynh.
 * - Nút "Gửi thông báo ăn bán trú trở lại" (một lần): BGH nhập ngày trở lại, gửi cho NCC khác và phụ huynh.
 */
import { createHash } from "node:crypto";
import type { PrismaClient } from "../../generated/prisma/client";
import { ROLES } from "../../constants/roles";
import type { AuthPrincipal } from "../../types/auth";
import {
  authorizationTransaction,
  databaseOperation,
} from "../../utils/authorization";
import { appAction, renderLetterEmail } from "../../utils/branded-email";
import { getPrisma } from "../../utils/database";
import { HttpError } from "../../utils/http-error";
import {
  auditLogWriter,
  type AuditLogWriter,
} from "../audit-log/audit-log.service";
import { vietnamDate } from "../school-time-window/batch1-meal";
import {
  MENU_PAUSE_REASON,
  describePause,
  parentNotice,
  parentResumeNotice,
  resumeDateError,
  supplierNotice,
  supplierResumeNotice,
  weekdayDate,
  type PauseTexts,
} from "./meal-pause.rules";
import {
  mealPauseRepository,
  type MealPauseRepository,
  type PauseEffects,
  type PauseRow,
} from "./meal-pause.repository";

const iso = (day: Date) => day.toISOString().slice(0, 10);
const DAY_MS = 86_400_000;

type Db = Parameters<MealPauseRepository["academicYears"]>[0];
type Audience = "SCHOOL" | "SUPPLIER" | "PARENT";

export interface MealPauseDependencies {
  connect: () => Promise<PrismaClient>;
  now: () => Date;
  repository: MealPauseRepository;
  audit: AuditLogWriter;
}

/** Cộng dồn kết quả hủy của nhiều lần chạy. */
export function mergeEffects(
  before: Partial<PauseEffects> | null,
  next: PauseEffects,
): PauseEffects {
  const union = (a: string[] = [], b: string[] = []) => [
    ...new Set([...a, ...b]),
  ];
  return {
    cancelledOrders: union(before?.cancelledOrders, next.cancelledOrders),
    keptOrders: union(before?.keptOrders, next.keptOrders),
    cancelledBatches: (before?.cancelledBatches ?? 0) + next.cancelledBatches,
    closedRounds: (before?.closedRounds ?? 0) + next.closedRounds,
    cancelledAllocations:
      (before?.cancelledAllocations ?? 0) + next.cancelledAllocations,
  };
}

export function createMealPauseService(
  overrides: Partial<MealPauseDependencies> = {},
) {
  const deps: MealPauseDependencies = {
    connect: getPrisma,
    now: () => new Date(),
    repository: mealPauseRepository,
    audit: auditLogWriter,
    ...overrides,
  };
  const repo = deps.repository;

  const noticeInput = (row: PauseRow) => ({
    school: row.school.name,
    range: describePause(row.fromDate),
  });

  /** Nội dung đang hiệu lực: đã có ngày trở lại thì là thông báo trở lại, chưa thì thông báo tạm dừng. */
  function activeTexts(row: PauseRow, audience: Audience): PauseTexts {
    if (row.resumeOn) {
      const input = {
        school: row.school.name,
        resume: weekdayDate(row.resumeOn),
      };
      return audience === "SUPPLIER"
        ? supplierResumeNotice(input)
        : parentResumeNotice(input);
    }
    return audience === "SUPPLIER"
      ? supplierNotice(noticeInput(row))
      : parentNotice(noticeInput(row));
  }

  function view(row: PauseRow, audience: Audience) {
    return {
      id: row.id,
      terminationId: row.terminationId,
      schoolId: row.schoolId,
      schoolName: row.school.name,
      status: row.status,
      fromDate: iso(row.fromDate),
      /** Null = chưa biết ngày trở lại: nghỉ liên tục. */
      toDate: row.toDate ? iso(row.toDate) : null,
      resumeOn: row.resumeOn ? iso(row.resumeOn) : null,
      noticeSent: row.noticeSentAt !== null,
      noticeSentAt: row.noticeSentAt?.toISOString() ?? null,
      resumeNoticeSent: row.resumeNoticeSentAt !== null,
      resumeNoticeSentAt: row.resumeNoticeSentAt?.toISOString() ?? null,
      reason: MENU_PAUSE_REASON,
      message: activeTexts(row, audience).banner,
    };
  }

  /** Mẫu thư tạm dừng (để FE xem trước). */
  function preview(row: PauseRow) {
    return {
      supplier: supplierNotice(noticeInput(row)).intro,
      parent: parentNotice(noticeInput(row)).intro,
    };
  }

  async function queue(
    db: Db,
    recipients: { email: string | null; fullName: string }[],
    key: string,
    texts: PauseTexts,
    fields: { label: string; value: string }[],
    action: { label: string; url: string } | null,
  ) {
    for (const recipient of recipients) {
      if (!recipient.email) continue;
      const { html, text } = renderLetterEmail({
        title: texts.subject,
        preheader: texts.intro[0] ?? texts.subject,
        greeting: `Kính gửi ${recipient.fullName},`,
        intro: texts.intro,
        fields,
        action,
        outro: ["Email này được gửi tự động từ FoodPrint."],
      });
      const recipientKey = createHash("sha256")
        .update(recipient.email.toLowerCase())
        .digest("hex")
        .slice(0, 24);
      await repo.queueEmail(db, {
        menuEventKey: `meal-pause:${key}:${recipientKey}`.slice(0, 255),
        recipientEmail: recipient.email,
        subject: texts.subject,
        text,
        html,
      });
    }
  }

  async function sendBoth(
    db: Db,
    row: PauseRow,
    key: string,
    supplier: PauseTexts,
    parent: PauseTexts,
    fields: { label: string; value: string }[],
  ) {
    await queue(
      db,
      await repo.otherSupplierRecipients(
        db,
        row.schoolId,
        row.termination.supplierId,
      ),
      `${row.id}:${key}:supplier`,
      supplier,
      fields,
      // Trang đầu của NCC (danh mục nguyên liệu) có cảnh báo tạm dừng / trở lại bán trú.
      appAction("Xem thông báo của trường", "/supplier/ingredient-catalog"),
    );
    await queue(
      db,
      await repo.parentRecipients(db, row.schoolId),
      `${row.id}:${key}:parent`,
      parent,
      fields,
      // Trang đầu của phụ huynh (tổng quan trường) có cảnh báo tạm dừng / trở lại bán trú.
      appAction("Xem thông báo của trường", "/school/overview"),
    );
  }

  function boardScope(principal: AuthPrincipal) {
    if (
      principal.orgType !== "SCHOOL" ||
      principal.role !== ROLES.SCHOOL_MANAGEMENT_BOARD ||
      !principal.schoolId
    )
      throw new HttpError(403, "Chỉ Ban Giám hiệu được gửi thông báo này.");
    return principal.schoolId;
  }

  async function ownedPause(db: Db, schoolId: string, id: string) {
    const row = await repo.find(db, id);
    if (!row || row.schoolId !== schoolId)
      throw new HttpError(404, "Không tìm thấy đợt tạm dừng bán trú.");
    if (row.status !== "ACTIVE")
      throw new HttpError(409, "Đợt tạm dừng bán trú đã bị hủy.");
    return row;
  }

  /** BGH gửi thông báo tạm dừng bán trú một lần cho NCC khác và phụ huynh. */
  async function sendNotice(principal: AuthPrincipal, pauseId: string) {
    const schoolId = boardScope(principal);
    const db = await databaseOperation(deps.connect);
    const row = await ownedPause(db, schoolId, pauseId);
    if (row.toDate && row.toDate < vietnamDate(deps.now()))
      throw new HttpError(409, "Đợt tạm dừng bán trú đã kết thúc.");
    const sent = await authorizationTransaction(db, async (tx) => {
      const marked = await repo.markNoticeSent(
        tx,
        pauseId,
        principal.id,
        deps.now(),
      );
      if (marked.count === 0) return false;
      await sendBoth(
        tx,
        row,
        "pause",
        supplierNotice(noticeInput(row)),
        parentNotice(noticeInput(row)),
        [
          { label: "Trường", value: row.school.name },
          { label: "Tạm dừng bán trú", value: describePause(row.fromDate) },
        ],
      );
      await deps.audit.record(tx, principal, schoolId, {
        action: "SUBMIT",
        entityType: "SCHOOL_MEAL_PAUSE",
        entityId: pauseId,
        summary: `Gửi thông báo tạm dừng bán trú ${describePause(row.fromDate)} tới nhà cung cấp và phụ huynh`,
        changes: [
          {
            field: "noticeSentAt",
            label: "Thông báo tạm dừng",
            before: null,
            after: deps.now().toISOString(),
          },
        ],
      });
      return true;
    });
    if (!sent)
      throw new HttpError(409, "Thông báo tạm dừng bán trú đã được gửi.");
    return view((await repo.find(db, pauseId)) ?? row, "SCHOOL");
  }

  /**
   * BGH gửi thông báo ăn bán trú trở lại (một lần) kèm ngày trở lại. Từ đó đợt nghỉ kết thúc ngày hôm trước,
   * thực đơn và đơn hàng từ ngày trở lại dùng bình thường.
   */
  async function sendResume(
    principal: AuthPrincipal,
    pauseId: string,
    resumeOn: Date,
  ) {
    const schoolId = boardScope(principal);
    const db = await databaseOperation(deps.connect);
    const row = await ownedPause(db, schoolId, pauseId);
    if (!row.noticeSentAt)
      throw new HttpError(
        409,
        "Hãy gửi thông báo tạm dừng bán trú trước, rồi mới gửi thông báo ăn bán trú trở lại.",
      );
    if (row.resumeOn)
      throw new HttpError(409, "Thông báo ăn bán trú trở lại đã được gửi.");
    const today = vietnamDate(deps.now());
    const years = await repo.academicYears(
      db,
      schoolId,
      row.fromDate,
      new Date(resumeOn.getTime() + 45 * DAY_MS),
    );
    const problem = resumeDateError(resumeOn, row.fromDate, today, years);
    if (problem) throw new HttpError(422, problem);
    const sent = await authorizationTransaction(db, async (tx) => {
      const marked = await repo.markResume(
        tx,
        pauseId,
        resumeOn,
        principal.id,
        deps.now(),
      );
      if (marked.count === 0) return false;
      // Đã áp dụng hủy: dọn nốt đơn/mẻ/phân bổ của các ngày nghỉ còn sót (đến ngày trước ngày trở lại).
      if (row.appliedAt) {
        const effects = await repo.cancelMealDays(
          tx,
          schoolId,
          row.fromDate,
          new Date(resumeOn.getTime() - DAY_MS),
        );
        await repo.saveEffects(
          tx,
          pauseId,
          mergeEffects(row.effects as Partial<PauseEffects> | null, effects),
        );
      }
      const input = {
        school: row.school.name,
        resume: weekdayDate(resumeOn),
      };
      await sendBoth(
        tx,
        row,
        "resume",
        supplierResumeNotice(input),
        parentResumeNotice(input),
        [
          { label: "Trường", value: row.school.name },
          { label: "Ăn bán trú trở lại từ", value: input.resume },
        ],
      );
      await deps.audit.record(tx, principal, schoolId, {
        action: "UPDATE",
        entityType: "SCHOOL_MEAL_PAUSE",
        entityId: pauseId,
        summary: `Gửi thông báo ăn bán trú trở lại từ ${input.resume}`,
        changes: [
          {
            field: "resumeOn",
            label: "Ngày ăn bán trú trở lại",
            before: null,
            after: iso(resumeOn),
          },
        ],
      });
      return true;
    });
    if (!sent)
      throw new HttpError(409, "Thông báo ăn bán trú trở lại đã được gửi.");
    return view((await repo.find(db, pauseId)) ?? row, "SCHOOL");
  }

  /**
   * Danh sách đợt tạm dừng còn hiệu lực cho người dùng hiện tại: trường (mọi vai trò) thấy đợt của trường mình;
   * NCC thấy đợt đã gửi thông báo của các trường còn liên kết.
   */
  async function list(principal: AuthPrincipal) {
    const db = await databaseOperation(deps.connect);
    const today = vietnamDate(deps.now());
    if (principal.orgType === "SCHOOL" && principal.schoolId) {
      const isParent = principal.role === ROLES.PARENTS_COMMITTEE;
      const rows = await repo.activeOfSchool(
        db,
        principal.schoolId,
        today,
        isParent,
      );
      const audience: Audience = isParent ? "PARENT" : "SCHOOL";
      return rows.map((row) => view(row, audience));
    }
    if (principal.orgType === "SUPPLIER" && principal.supplierId) {
      const rows = await repo.noticedForSupplier(
        db,
        principal.supplierId,
        today,
      );
      return rows.map((row) => view(row, "SUPPLIER"));
    }
    return [];
  }

  /**
   * Job mỗi sáng: đợt nghỉ chưa biết ngày trở lại và đã áp dụng thì hủy tiếp mọi đơn, mẻ nấu, phân bổ phát sinh
   * từ ngày nghỉ trở đi (khóa tới khi có ngày trở lại).
   */
  async function applyOpenPauses(): Promise<number> {
    const db = await deps.connect();
    let touched = 0;
    for (const pause of await repo.openApplied(db)) {
      try {
        await authorizationTransaction(db, async (tx) => {
          const effects = await repo.cancelMealDays(
            tx,
            pause.schoolId,
            pause.fromDate,
            null,
          );
          const any =
            effects.cancelledOrders.length +
              effects.cancelledBatches +
              effects.closedRounds +
              effects.cancelledAllocations >
            0;
          if (!any) return;
          await repo.saveEffects(
            tx,
            pause.id,
            mergeEffects(
              pause.effects as Partial<PauseEffects> | null,
              effects,
            ),
          );
          touched++;
        });
      } catch {
        console.error(
          `Chưa hủy tiếp đơn của đợt tạm dừng bán trú ${pause.id}.`,
        );
      }
    }
    return touched;
  }

  return { sendNotice, sendResume, list, view, preview, applyOpenPauses };
}

export const mealPauseService = createMealPauseService();
export type MealPauseService = ReturnType<typeof createMealPauseService>;
