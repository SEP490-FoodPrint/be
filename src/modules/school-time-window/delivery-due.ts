// Giờ giao xong do BGH cấu hình ("Nhận đơn hàng đợt N") cho chuyến giao của NCC (specs/foodprint-updates mục 4).
import type { Prisma } from "../../generated/prisma/client";
import { deliveryDueAt, vietnamDate } from "./batch1-meal";

type WindowDb = Pick<Prisma.TransactionClient, "schoolProcessWindow">;

const PROCESS_BY_BATCH = {
  1: "DELIVERY_RECEIPT_BATCH_1",
  2: "DELIVERY_RECEIPT_BATCH_2",
} as const;

/**
 * Đơn thủ công không thuộc đợt nào: lấy mốc giao xong chưa qua gần nhất trong ngày (Đợt 1 rồi Đợt 2);
 * đã qua cả hai thì lấy mốc muộn nhất.
 */
export function pickStandaloneDueAt(
  candidates: (Date | null)[],
  now: Date,
): Date | null {
  const sorted = candidates
    .filter((value): value is Date => value !== null)
    .sort((a, b) => a.getTime() - b.getTime());
  return sorted.find((value) => value > now) ?? sorted.at(-1) ?? null;
}

/**
 * Giờ giao xong của một chuyến: yêu cầu Đợt 1/2 theo mốc của đợt và ngày giao; chuyến không thuộc yêu cầu
 * (đơn thủ công) theo `pickStandaloneDueAt` trong ngày hôm nay. Không có mốc thì null (NCC tự khai như cũ).
 */
export async function resolveDeliveryDueAt(
  db: WindowDb,
  input: {
    schoolId: string;
    batchNo: number | null;
    deliveryDate: Date | null;
    standalone: boolean;
    now: Date;
  },
): Promise<Date | null> {
  if (input.standalone) {
    const [first, second] = await standaloneTimes(
      db,
      [input.schoolId],
      input.now,
    ).then((map) => map.get(input.schoolId) ?? []);
    return pickStandaloneDueAt([first ?? null, second ?? null], input.now);
  }
  if ((input.batchNo !== 1 && input.batchNo !== 2) || !input.deliveryDate)
    return null;
  const milestone = await db.schoolProcessWindow.findFirst({
    where: {
      schoolId: input.schoolId,
      process: PROCESS_BY_BATCH[input.batchNo],
    },
    select: { timeOfDay: true },
  });
  return milestone
    ? deliveryDueAt(input.deliveryDate, milestone.timeOfDay)
    : null;
}

async function standaloneTimes(
  db: WindowDb,
  schoolIds: string[],
  now: Date,
): Promise<Map<string, [Date | null, Date | null]>> {
  const today = vietnamDate(now);
  const rows = await db.schoolProcessWindow.findMany({
    where: {
      schoolId: { in: schoolIds },
      process: { in: [PROCESS_BY_BATCH[1], PROCESS_BY_BATCH[2]] },
    },
    select: { schoolId: true, process: true, timeOfDay: true },
  });
  const map = new Map<string, [Date | null, Date | null]>();
  for (const row of rows) {
    const entry = map.get(row.schoolId) ?? [null, null];
    entry[row.process === PROCESS_BY_BATCH[1] ? 0 : 1] = deliveryDueAt(
      today,
      row.timeOfDay,
    );
    map.set(row.schoolId, entry);
  }
  return map;
}

/** Giờ giao xong hôm nay của đơn thủ công cho nhiều trường (một truy vấn). */
export async function standaloneDueAtBySchool(
  db: WindowDb,
  schoolIds: string[],
  now: Date,
): Promise<Map<string, Date>> {
  const result = new Map<string, Date>();
  if (!schoolIds.length) return result;
  for (const [schoolId, times] of await standaloneTimes(db, schoolIds, now)) {
    const due = pickStandaloneDueAt(times, now);
    if (due) result.set(schoolId, due);
  }
  return result;
}
