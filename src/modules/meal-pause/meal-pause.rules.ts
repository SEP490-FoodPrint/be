/**
 * Quy tắc thuần của tạm dừng bán trú (specs/meal-pause-on-urgent-termination).
 * Ngày là `Date` lúc 00:00 UTC của ngày Việt Nam (như cột `@db.Date`).
 */
import {
  isSchoolDay,
  type ReminderAcademicYear,
} from "../school-time-window/process-reminder";

/** Từ lúc tạm dừng đến ngày bán trú trở lại tối đa 90 ngày. */
export const MAX_PAUSE_DAYS = 90;

const WEEKDAYS = [
  "Chủ nhật",
  "Thứ Hai",
  "Thứ Ba",
  "Thứ Tư",
  "Thứ Năm",
  "Thứ Sáu",
  "Thứ Bảy",
];

const dmy = (day: Date) =>
  day.toISOString().slice(0, 10).split("-").reverse().join("/");

/** "Thứ Năm, 11/12/2026". */
export const weekdayDate = (day: Date) =>
  `${WEEKDAYS[day.getUTCDay()]}, ${dmy(day)}`;

/** Đợt nghỉ chưa biết ngày quay lại: "từ Thứ Năm, 11/12/2026". */
export const describePause = (from: Date) => `từ ${weekdayDate(from)}`;

/** Lỗi ngày bắt đầu tạm dừng (null = hợp lệ): từ ngày mai trở đi. */
export function pauseStartError(from: Date | null, today: Date): string | null {
  if (!from) return "Vui lòng chọn ngày bắt đầu tạm dừng bán trú.";
  if (from <= today)
    return "Tạm dừng bán trú bắt đầu từ ngày mai trở đi (hôm nay bữa ăn vẫn chạy bình thường).";
  return null;
}

/** Lỗi ngày bán trú trở lại (null = hợp lệ): ngày học, từ ngày mai, sau ngày bắt đầu nghỉ, không quá 90 ngày. */
export function resumeDateError(
  resume: Date | null,
  from: Date,
  today: Date,
  years: readonly ReminderAcademicYear[],
): string | null {
  if (!resume) return "Vui lòng chọn ngày bắt đầu ăn bán trú trở lại.";
  if (resume <= today)
    return "Ngày ăn bán trú trở lại phải từ ngày mai trở đi.";
  if (resume <= from)
    return "Ngày ăn bán trú trở lại phải sau ngày bắt đầu tạm dừng.";
  if ((resume.getTime() - from.getTime()) / 86_400_000 > MAX_PAUSE_DAYS)
    return `Ngày ăn bán trú trở lại không quá ${MAX_PAUSE_DAYS} ngày sau ngày tạm dừng.`;
  if (!isSchoolDay(resume, years))
    return "Ngày ăn bán trú trở lại phải là ngày học (không phải cuối tuần hoặc ngày nghỉ).";
  return null;
}

/** Dòng hiển thị trên thực đơn các ngày nghỉ. */
export const MENU_PAUSE_REASON =
  "Nhà trường tạm dừng bán trú để đảm bảo an toàn thực phẩm.";

export interface PauseTexts {
  subject: string;
  intro: string[];
  banner: string;
}

interface NoticeInput {
  school: string;
  /** "từ Thứ Năm, 11/12/2026" */
  range: string;
}

/** Thư báo tạm dừng gửi nhà cung cấp khác đang hợp tác với trường. */
export function supplierNotice(input: NoticeInput): PauseTexts {
  return {
    subject: `[FoodPrint] ${input.school} tạm dừng bán trú ${input.range}`,
    intro: [
      `${input.school} tạm dừng tổ chức ăn bán trú ${input.range} để làm việc về an toàn thực phẩm.`,
      "Trong thời gian này, các đơn đặt hàng của trường cho những ngày nghỉ được hủy. Quý nhà cung cấp vui lòng không chuẩn bị và không giao hàng cho trường.",
      "Nhà trường sẽ thông báo sớm nhất khi tổ chức ăn bán trú trở lại.",
    ],
    banner: `${input.school} tạm dừng bán trú ${input.range} để làm việc về an toàn thực phẩm. Vui lòng không giao hàng cho trường trong thời gian này. Nhà trường sẽ thông báo sớm nhất khi bán trú trở lại.`,
  };
}

/** Thư báo tạm dừng gửi phụ huynh (Ban đại diện phụ huynh). */
export function parentNotice(input: NoticeInput): PauseTexts {
  return {
    subject: `[FoodPrint] ${input.school} tạm dừng bán trú ${input.range}`,
    intro: [
      `${input.school} tạm dừng tổ chức ăn bán trú ${input.range} để đảm bảo an toàn cho học sinh.`,
      "Trong thời gian này, các em sẽ ăn tại nhà. Kính mong quý phụ huynh chuẩn bị bữa ăn cho các em.",
      "Nhà trường sẽ thông báo sớm nhất khi tổ chức ăn bán trú trở lại.",
      "Nhà trường rất mong quý phụ huynh thông cảm và phối hợp. Mọi thắc mắc, xin liên hệ nhà trường.",
    ],
    banner: `${input.school} tạm dừng bán trú ${input.range} để đảm bảo an toàn cho học sinh: các em ăn tại nhà trong thời gian này. Nhà trường sẽ thông báo sớm nhất khi bán trú trở lại.`,
  };
}

interface ResumeInput {
  school: string;
  /** "Thứ Hai, 14/12/2026" */
  resume: string;
}

/** Thư báo bán trú trở lại gửi nhà cung cấp. */
export function supplierResumeNotice(input: ResumeInput): PauseTexts {
  return {
    subject: `[FoodPrint] ${input.school} ăn bán trú trở lại từ ${input.resume}`,
    intro: [
      `${input.school} sẽ tổ chức ăn bán trú trở lại bình thường từ ${input.resume}.`,
      "Từ ngày này, quý nhà cung cấp tiếp nhận và thực hiện các đơn đặt hàng của trường như thường lệ.",
      "Cảm ơn quý nhà cung cấp đã thông cảm và phối hợp trong thời gian trường tạm dừng.",
    ],
    banner: `${input.school} ăn bán trú trở lại bình thường từ ${input.resume}. Các đơn đặt hàng của trường từ ngày này thực hiện như thường lệ.`,
  };
}

/** Thư báo bán trú trở lại gửi phụ huynh. */
export function parentResumeNotice(input: ResumeInput): PauseTexts {
  return {
    subject: `[FoodPrint] ${input.school} ăn bán trú trở lại từ ${input.resume}`,
    intro: [
      `${input.school} thông báo: học sinh sẽ ăn bán trú trở lại bình thường từ ${input.resume}.`,
      "Từ ngày này, quý phụ huynh không cần chuẩn bị bữa ăn cho các em ở nhà như thời gian vừa qua.",
      "Nhà trường cảm ơn quý phụ huynh đã thông cảm và phối hợp.",
    ],
    banner: `${input.school} thông báo: học sinh ăn bán trú trở lại bình thường từ ${input.resume}.`,
  };
}
