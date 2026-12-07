/**
 * Quy tắc thuần của yêu cầu chấm dứt hợp đồng (specs/supplier-contract-termination).
 * Ngày lưu dạng `Date` lúc 00:00 UTC của ngày Việt Nam (như cột `@db.Date`).
 */
import { addDays, vietnamDate } from "../school-time-window/batch1-meal";
import {
  isSchoolDay,
  type ReminderAcademicYear,
} from "../school-time-window/process-reminder";

export type TerminationSide = "SCHOOL" | "SUPPLIER";
export type TerminationStatus = "PENDING" | "WITHDRAWN" | "COMPLETED";

/** Bên kia có 2 ngày để xác nhận đã nhận thông báo (không ảnh hưởng ngày hiệu lực). */
export const ACKNOWLEDGE_DAYS = 2;
/** Nhắc ghép nguyên liệu từ 3 ngày trước ngày hiệu lực. */
export const REPLACEMENT_REMINDER_DAYS = 3;
/** Sau ngày hiệu lực còn nhắc ghép nguyên liệu tối đa 7 ngày. */
export const REPLACEMENT_REMINDER_AFTER_DAYS = 7;
/** Email nhắc gửi từ 07:00 giờ Việt Nam. */
export const REMINDER_HOUR = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Ngày cuối hợp đồng còn hiệu lực: hết ngày học cuối cùng của tuần hiện tại (Thứ Hai–Thứ Sáu theo lịch năm
 * học, bỏ ngày nghỉ), tính cả ngày gửi. Không còn ngày học nào sau hôm nay trong tuần → hết hôm nay.
 * Chấm dứt khẩn hết hôm nay. Hợp đồng vốn kết thúc sớm hơn thì giữ ngày cũ.
 */
export function terminationEffectiveOn(
  requestedAt: Date,
  endsOn: Date,
  years: readonly ReminderAcademicYear[],
  urgent = false,
): Date {
  const today = vietnamDate(requestedAt);
  let last = today;
  if (!urgent) {
    const weekday = today.getUTCDay() === 0 ? 7 : today.getUTCDay();
    for (let offset = 7 - weekday; offset >= 1; offset--) {
      const day = addDays(today, offset);
      if (isSchoolDay(day, years)) {
        last = day;
        break;
      }
    }
  }
  return endsOn < last ? endsOn : last;
}

/** Bên còn lại phải xác nhận. */
export const otherSide = (side: TerminationSide): TerminationSide =>
  side === "SCHOOL" ? "SUPPLIER" : "SCHOOL";

/** Hạn xác nhận đã nhận thông báo. */
export const acknowledgeDeadline = (requestedAt: Date) =>
  new Date(requestedAt.getTime() + ACKNOWLEDGE_DAYS * DAY_MS);

/**
 * Hoàn tất được chưa: đã qua ngày hiệu lực, hoặc đang đúng ngày hiệu lực và quy trình suất ăn của ngày đó đã
 * xong (phân bổ xong bữa cuối cùng, hoặc ngày không có thực đơn đã duyệt).
 */
export const isTerminationDue = (
  effectiveOn: Date,
  now: Date,
  effectiveDayDone = false,
) => {
  const today = vietnamDate(now);
  return (
    today > effectiveOn ||
    (today.getTime() === effectiveOn.getTime() && effectiveDayDone)
  );
};

/** Đã tới giờ gửi email nhắc trong ngày (07:00 giờ Việt Nam). */
export function isReminderHour(now: Date): boolean {
  const vietnamHour = (now.getUTCHours() + 7) % 24;
  return vietnamHour >= REMINDER_HOUR;
}

/** Có nhắc ghép nguyên liệu hôm nay không (chỉ khi còn nguyên liệu chưa ghép). */
export function shouldRemindReplacements(
  status: TerminationStatus,
  effectiveOn: Date,
  now: Date,
): boolean {
  const today = vietnamDate(now);
  if (status === "PENDING")
    return today >= addDays(effectiveOn, -REPLACEMENT_REMINDER_DAYS);
  if (status === "COMPLETED")
    return today <= addDays(effectiveOn, REPLACEMENT_REMINDER_AFTER_DAYS);
  return false;
}

/** Chuẩn hóa tên nguyên liệu để so khớp giữa các NCC: bỏ dấu, chữ thường, gộp khoảng trắng. */
export function normalizeIngredientName(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/đ/gi, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export interface SuggestionInput {
  supplierId: string;
  supplierName: string;
  sameProvince: boolean;
  validCertification: boolean;
  ingredients: { name: string; category: string | null }[];
}

export interface AffectedIngredient {
  name: string;
  category: string | null;
}

/**
 * Đề xuất NCC: nhiều nguyên liệu trùng tên trước, rồi trùng danh mục, cùng tỉnh, chứng nhận còn hạn.
 * NCC không trùng gì thì bỏ.
 */
export function rankSuggestions(
  affected: AffectedIngredient[],
  candidates: SuggestionInput[],
  limit = 10,
) {
  return candidates
    .map((candidate) => {
      const names = new Set(
        candidate.ingredients.map((row) => normalizeIngredientName(row.name)),
      );
      const categories = new Set(
        candidate.ingredients
          .map((row) => row.category)
          .filter((value): value is string => Boolean(value)),
      );
      const matched = affected.filter((row) =>
        names.has(normalizeIngredientName(row.name)),
      );
      const similar = affected.filter(
        (row) =>
          !names.has(normalizeIngredientName(row.name)) &&
          row.category !== null &&
          categories.has(row.category),
      );
      const missing = affected.filter(
        (row) => !matched.includes(row) && !similar.includes(row),
      );
      return {
        supplierId: candidate.supplierId,
        supplierName: candidate.supplierName,
        sameProvince: candidate.sameProvince,
        validCertification: candidate.validCertification,
        matchedCount: matched.length,
        similarCount: similar.length,
        total: affected.length,
        missing: missing.map((row) => row.name),
      };
    })
    .filter((row) => row.matchedCount + row.similarCount > 0)
    .sort(
      (a, b) =>
        b.matchedCount - a.matchedCount ||
        b.similarCount - a.similarCount ||
        Number(b.sameProvince) - Number(a.sameProvince) ||
        Number(b.validCertification) - Number(a.validCertification) ||
        a.supplierName.localeCompare(b.supplierName, "vi"),
    )
    .slice(0, limit);
}

/** Ngày dạng dd/mm/yyyy từ cột ngày. */
export const formatDay = (day: Date) =>
  day.toISOString().slice(0, 10).split("-").reverse().join("/");
