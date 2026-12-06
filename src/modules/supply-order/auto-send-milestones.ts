import { SCHOOL_PROCESS_LABELS } from "../school-time-window/school-process";

type AutoSendProcess = "SUPPLY_REQUEST_BATCH_1" | "SUPPLY_REQUEST_BATCH_2";

/**
 * Mốc BGH phải có để nhập tự động chạy (specs/batch1-auto-send-run FR-009):
 * theo ngày cần mốc tạo yêu cầu Đợt 1 và Đợt 2; theo tuần chỉ cần mốc Đợt 2.
 */
export function requiredAutoSendMilestones(
  batch1OrderMode: "DAILY_MANUAL" | "WEEKLY_AUTO",
): AutoSendProcess[] {
  return batch1OrderMode === "DAILY_MANUAL"
    ? ["SUPPLY_REQUEST_BATCH_1", "SUPPLY_REQUEST_BATCH_2"]
    : ["SUPPLY_REQUEST_BATCH_2"];
}

/** Tên các mốc còn thiếu (rỗng khi tắt nhập tự động hoặc đã đủ mốc). */
export function missingAutoSendMilestones(
  settings: {
    batch1OrderMode: "DAILY_MANUAL" | "WEEKLY_AUTO";
    supplyAutoSend: boolean;
  },
  configured: Iterable<string>,
): string[] {
  if (!settings.supplyAutoSend) return [];
  const present = new Set(configured);
  return requiredAutoSendMilestones(settings.batch1OrderMode)
    .filter((process) => !present.has(process))
    .map((process) => SCHOOL_PROCESS_LABELS[process]);
}
