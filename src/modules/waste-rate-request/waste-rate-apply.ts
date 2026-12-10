import type { Prisma } from "../../generated/prisma/client";
import type { AuthPrincipal } from "../../types/auth";
import { formatDateDMY } from "../../utils/date-time";
import {
  auditLogWriter,
  type AuditLogWriter,
} from "../audit-log/audit-log.service";
import { wasteRateLockedDay } from "../supply-round/pipeline-lock";
import {
  wasteRateRequestRepository,
  type WasteRateRequestRepository,
} from "./waste-rate-request.repository";

type Tx = Prisma.TransactionClient;

const percent = (rate: Prisma.Decimal) =>
  `${rate.mul(100).toDecimalPlaces(2).toString()}%`;

export interface ApplyWaitingResult {
  applied: number;
  /** Nguyên liệu còn khoá: dòng giữ WAITING, kèm ngày đang khoá. */
  waiting: { ingredientEntryId: string; lockedDay: string }[];
}

/**
 * TASK-30 Q2: ghi tỷ lệ đã duyệt vào `ingredient_entries.waste_rate` cho những nguyên liệu không còn khoá.
 * Nguyên liệu ngừng dùng thì bỏ dòng (SUPERSEDED). Gọi ngay khi BGH duyệt và trong job định kỳ;
 * chạy trong giao dịch của người gọi, có thể chạy lại nhiều lần.
 */
export async function applyWaitingWasteRates(
  tx: Tx,
  schoolId: string,
  actor: AuthPrincipal | null,
  options: {
    now?: Date;
    repository?: WasteRateRequestRepository;
    audit?: AuditLogWriter;
    lockedDay?: typeof wasteRateLockedDay;
  } = {},
): Promise<ApplyWaitingResult> {
  const repository = options.repository ?? wasteRateRequestRepository;
  const audit = options.audit ?? auditLogWriter;
  const lockedDayOf = options.lockedDay ?? wasteRateLockedDay;
  const now = options.now ?? new Date();
  const result: ApplyWaitingResult = { applied: 0, waiting: [] };
  const doneCache = new Map<string, boolean>();
  for (const item of await repository.waitingItems(tx, schoolId)) {
    const entry = item.IngredientEntry;
    if (entry.status !== "ACTIVE") {
      await repository.markSuperseded(
        tx,
        item.id,
        "Nguyên liệu không còn dùng trong danh mục của trường",
      );
      continue;
    }
    const lockedDay = await lockedDayOf(tx, schoolId, entry.id, doneCache);
    if (lockedDay) {
      result.waiting.push({
        ingredientEntryId: entry.id,
        lockedDay: formatDateDMY(lockedDay),
      });
      continue;
    }
    await repository.setWasteRate(tx, entry.id, item.newRate);
    await repository.markApplied(tx, item.id, now);
    await audit.record(tx, actor, schoolId, {
      action: "CONFIGURATION_CHANGE",
      entityType: "SCHOOL_CONFIGURATION",
      entityId: item.requestId,
      summary: `Áp dụng tỷ lệ hao hụt đã duyệt cho ${entry.Ingredient.name}`,
      changes: [
        {
          field: "wasteRate",
          label: `Tỷ lệ hao hụt – ${entry.Ingredient.name}`,
          before: percent(entry.wasteRate),
          after: percent(item.newRate),
        },
      ],
    });
    result.applied += 1;
  }
  return result;
}
