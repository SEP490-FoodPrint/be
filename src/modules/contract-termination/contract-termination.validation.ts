import { objectBody, text, uuid } from "../../utils/auth-validation";
import { HttpError } from "../../utils/http-error";

/** POST /contract-terminations */
export function requestPayload(value: unknown) {
  const body = objectBody(value, ["contractId", "reason", "urgent"]);
  if (body.urgent !== undefined && typeof body.urgent !== "boolean")
    throw new HttpError(400, "Trường urgent phải là true hoặc false.");
  return {
    contractId: uuid(body.contractId),
    reason: text(body.reason, 4000),
    urgent: body.urgent === true,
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
