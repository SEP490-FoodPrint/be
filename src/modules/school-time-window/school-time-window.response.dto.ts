import type {
  SchoolProcessCode,
  SchoolWindowProcessCode,
} from "./school-process";

export interface SchoolProcessWindowResponseDTO {
  process: SchoolWindowProcessCode;
  label: string;
  /** 1 = Thứ Hai … 7 = Chủ nhật; chỉ có với MENU_SUBMISSION đã cấu hình. */
  dayOfWeek: number | null;
  /** Giờ Việt Nam dạng HH:mm; `null` khi chưa cấu hình. */
  time: string | null;
}

export interface SchoolTimeWindowsResponseDTO {
  /** Đủ 8 quy trình theo thứ tự trong ngày. */
  windows: SchoolProcessWindowResponseDTO[];
  /** `null` khi trường chưa cấu hình (áp dụng mặc định 7 ngày). */
  dryStockMinShelfDays: number | null;
}

export interface ProcessReminderItemResponseDTO {
  minutesBefore: number;
  isActive: boolean;
}

export interface ProcessReminderConfigResponseDTO {
  process: SchoolProcessCode;
  label: string;
  /** `false` với hai quy trình nhận hàng: người nhận là nhà cung cấp, cố định trong code. */
  rolesConfigurable: boolean;
  reminders: ProcessReminderItemResponseDTO[];
  /** Vai trò trường System Admin đã chọn; rỗng thì áp dụng `defaultRoleCodes`. */
  roleCodes: string[];
  defaultRoleCodes: string[];
}

export interface ProcessRemindersResponseDTO {
  /** Đủ 8 quy trình theo thứ tự trong ngày. */
  processes: ProcessReminderConfigResponseDTO[];
}
