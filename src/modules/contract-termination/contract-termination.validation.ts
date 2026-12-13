import { objectBody, text, uuid } from "../../utils/auth-validation";
import { HttpError } from "../../utils/http-error";

function pauseDay(value: unknown, label: string): Date {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    throw new HttpError(400, `${label} không hợp lệ (định dạng YYYY-MM-DD).`);
  const day = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== value)
    throw new HttpError(400, `${label} không hợp lệ.`);
  return day;
}

/** POST /contract-terminations */
export function requestPayload(value: unknown) {
  const body = objectBody(value, ["contractId", "reason", "urgent", "pause"]);
  if (body.urgent !== undefined && typeof body.urgent !== "boolean")
    throw new HttpError(400, "Trường urgent phải là true hoặc false.");
  const urgent = body.urgent === true;
  let pause: { fromDate: Date } | null = null;
  if (body.pause !== undefined && body.pause !== null) {
    const range = objectBody(body.pause, ["fromDate"]);
    pause = {
      fromDate: pauseDay(range.fromDate, "Ngày bắt đầu tạm dừng bán trú"),
    };
  }
  if (urgent && !pause)
    throw new HttpError(
      400,
      "Chấm dứt khẩn cần chọn ngày bắt đầu tạm dừng bán trú.",
    );
  if (!urgent && pause)
    throw new HttpError(400, "Chỉ chấm dứt khẩn mới tạm dừng bán trú.");
  return {
    contractId: uuid(body.contractId),
    reason: text(body.reason, 4000),
    urgent,
    pause,
  };
}

/** PUT /contract-terminations/:id/replacements */
export function replacementsPayload(value: unknown) {
  const body = objectBody(value, ["items"]);
  if (
    !Array.isArray(body.items) ||
    !body.items.length ||
    body.items.length > 500
  )
    throw new HttpError(400, "Danh sách nguyên liệu thay thế không hợp lệ.");
  const items = body.items.map((item: unknown) => {
    const row = objectBody(item, ["fromEntryId", "toEntryId"]);
    return {
      fromEntryId: uuid(row.fromEntryId),
      toEntryId:
        row.toEntryId === null || row.toEntryId === undefined
          ? null
          : uuid(row.toEntryId),
    };
  });
  if (new Set(items.map((item) => item.fromEntryId)).size !== items.length)
    throw new HttpError(
      400,
      "Mỗi nguyên liệu chỉ chọn một nguyên liệu thay thế.",
    );
  return items;
}

export function statusQuery(query: Record<string, unknown>) {
  objectBody(query, ["status"]);
  return query.status === undefined || query.status === ""
    ? undefined
    : text(query.status, 20);
}

/** GET /contract-terminations/replacement-opportunities?supplierId=... */
export function opportunitiesQuery(query: Record<string, unknown>) {
  objectBody(query, ["supplierId"]);
  return uuid(query.supplierId);
}
