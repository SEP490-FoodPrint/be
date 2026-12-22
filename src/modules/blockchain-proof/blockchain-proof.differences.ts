import { canonicalizeJson } from "../../utils/canonical-hash";
import type { Names } from "./blockchain-proof.lookup";

/**
 * What changed in a sealed record since it was anchored (specs/verification-differences).
 *
 * Pure: it compares the anchored snapshot with the payload rebuilt from the data now and
 * says, in Vietnamese, which item changed and from what to what. The service decides
 * whether the snapshot can be trusted (its hash must still match the chain) and loads the
 * display names; nothing here reads the database or the chain.
 */

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
type Obj = { [key: string]: Json };

export type DifferenceChange = "CHANGED" | "ADDED" | "REMOVED";

/** One change, ready to show. `before`/`after` are display text, never raw ids. */
export interface DataDifference {
  /** The item the change belongs to, e.g. "Gạo tẻ · lô LO-GAOTE-01"; null at record level. */
  subject: string | null;
  /** Payload key that changed; null when a whole item was added or removed. */
  field: string | null;
  /** Vietnamese name of what changed, e.g. "Số lượng giao". */
  label: string;
  change: DifferenceChange;
  /** Value at sealing; null when it cannot be shown (a reference) or did not exist. */
  before: string | null;
  /** Value now; null when it cannot be shown or no longer exists. */
  after: string | null;
}

interface Step {
  field: string;
  before: Obj | null;
  after: Obj | null;
}

export interface RawDifference {
  /** Keyed array items leading to the change, outermost first. */
  path: Step[];
  field: string | null;
  change: DifferenceChange;
  before: Json;
  after: Json;
  /** The objects holding `field` at sealing and now, for sibling values such as `unit`. */
  holder: { before: Obj | null; after: Obj | null };
}

/** Enough to explain a mismatch without flooding the page; the rest is counted as truncated. */
export const DIFFERENCE_LIMIT = 30;

/** Payload format keys: rebuilt from the snapshot's own format, never a data change. */
const IGNORED_KEYS = new Set(["v", "type"]);

/**
 * Keys that identify an item inside a payload array. An item is matched by every one of
 * these it carries, so a cooking lot is `ingredientLotId + dishId` and a distribution batch
 * `mealAllocationId + cookingBatchId + dishId`.
 */
const IDENTITY_KEYS = [
  "deliveryItemId",
  "mealAllocationId",
  "cookingBatchId",
  "ingredientLotId",
  "dishId",
  "menuDayId",
  "roleCode",
  "id",
];

const isObj = (value: unknown): value is Obj =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const same = (a: Json | undefined, b: Json | undefined) =>
  canonicalizeJson(a ?? null) === canonicalizeJson(b ?? null);

/** A scalar as text, for ids and codes; objects and arrays read as empty. */
const idText = (value: Json | undefined): string =>
  typeof value === "string" || typeof value === "number" ? String(value) : "";

function identityOf(item: Obj): string | null {
  const parts = IDENTITY_KEYS.filter(
    (key) => typeof item[key] === "string" || typeof item[key] === "number",
  ).map((key) => `${key}=${idText(item[key])}`);
  return parts.length ? parts.join("|") : null;
}

/** Items of an array keyed by identity, or null when the array cannot be matched item by item. */
function keyed(list: Json[]): Map<string, Obj> | null {
  const map = new Map<string, Obj>();
  for (const item of list) {
    if (!isObj(item)) return null;
    const id = identityOf(item);
    if (id === null || map.has(id)) return null;
    map.set(id, item);
  }
  return map;
}

/**
 * Every leaf that differs between the anchored payload and the payload now. Arrays of items
 * are matched by identity, so a changed quantity reads as that lot's quantity, and an item
 * that appeared or vanished reads as ADDED or REMOVED rather than as a shifted list.
 */
export function payloadDifferences(
  anchored: Obj,
  current: Obj,
  limit = DIFFERENCE_LIMIT,
): { items: RawDifference[]; truncated: boolean } {
  const out: RawDifference[] = [];
  const full = () => out.length > limit;

  function walk(before: Obj | null, after: Obj | null, path: Step[]): void {
    const keys = [
      ...new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]),
    ].sort();
    for (const key of keys) {
      if (full()) return;
      if (IGNORED_KEYS.has(key)) continue;
      const a = before?.[key];
      const b = after?.[key];
      if (same(a, b)) continue;
      if (isObj(a) && isObj(b)) {
        walk(a, b, [...path, { field: key, before: a, after: b }]);
        continue;
      }
      if (Array.isArray(a) && Array.isArray(b)) {
        const left = keyed(a);
        const right = keyed(b);
        if (left && right) {
          const ids = [...new Set([...left.keys(), ...right.keys()])];
          for (const id of ids) {
            if (full()) return;
            const x = left.get(id) ?? null;
            const y = right.get(id) ?? null;
            const step = { field: key, before: x, after: y };
            if (x && y) walk(x, y, [...path, step]);
            else
              out.push({
                path: [...path, step],
                field: null,
                change: x ? "REMOVED" : "ADDED",
                before: x,
                after: y,
                holder: { before: null, after: null },
              });
          }
          continue;
        }
      }
      out.push({
        path,
        field: key,
        change: "CHANGED",
        before: a ?? null,
        after: b ?? null,
        holder: { before, after },
      });
    }
  }

  walk(anchored, current, []);
  return { items: out.slice(0, limit), truncated: out.length > limit };
}

type Kind =
  | "quantity"
  | "date"
  | "time"
  | "person"
  | "ingredient"
  | "dish"
  | "class"
  | "lot"
  | "outcome"
  | "decision"
  | "number"
  | "text"
  | "reference";

/** Payload keys with their Vietnamese label and how their value reads. */
const FIELDS: Record<string, [label: string, kind: Kind]> = {
  actualQuantity: ["Số lượng giao", "quantity"],
  quantity: ["Số lượng", "quantity"],
  requestedQuantity: ["Số lượng yêu cầu", "quantity"],
  receivedQuantity: ["Số lượng nhận", "quantity"],
  quantityUsed: ["Lượng dùng", "quantity"],
  sampleQuantity: ["Lượng lưu mẫu", "quantity"],
  quantityPerPortion: ["Định lượng mỗi suất", "quantity"],
  unit: ["Đơn vị", "text"],
  requestedUnit: ["Đơn vị yêu cầu", "text"],
  lotCode: ["Mã lô", "text"],
  manufactureDate: ["Ngày sản xuất", "date"],
  expiryDate: ["Hạn sử dụng", "date"],
  date: ["Ngày", "date"],
  expectedArrivalAt: ["Giờ dự kiến đến", "time"],
  arrivedAt: ["Giờ xe đến", "time"],
  receivedAt: ["Thời điểm kiểm nhận", "time"],
  declaredAt: ["Thời điểm xuất hàng", "time"],
  completedAt: ["Thời điểm nấu xong", "time"],
  sampledAt: ["Thời điểm lấy mẫu", "time"],
  disposedAt: ["Thời điểm huỷ mẫu", "time"],
  distributedAt: ["Thời điểm phát suất", "time"],
  decidedAt: ["Thời điểm duyệt", "time"],
  submittedAt: ["Thời điểm nộp", "time"],
  reviewedAt: ["Thời điểm duyệt", "time"],
  receivedByUserId: ["Người kiểm nhận", "person"],
  declaredByUserId: ["Người xuất hàng", "person"],
  completedByUserId: ["Người hoàn thành mẻ", "person"],
  recordedByUserId: ["Người lấy mẫu", "person"],
  disposedByUserId: ["Người huỷ mẫu", "person"],
  distributedByUserId: ["Người phát suất", "person"],
  reviewedByUserId: ["Người duyệt", "person"],
  userId: ["Người duyệt", "person"],
  applicantUserId: ["Người nộp hồ sơ", "person"],
  outcome: ["Kết quả kiểm nhận", "outcome"],
  decision: ["Quyết định", "decision"],
  reason: ["Lý do", "text"],
  vehiclePlate: ["Biển số xe", "text"],
  deliveryNo: ["Số phiếu giao", "text"],
  batchCode: ["Mã mẻ", "text"],
  mealType: ["Bữa", "text"],
  cookingMode: ["Cách nấu", "text"],
  // Chỉ món mang `name` trong payload (cooking v4, specs/snapshot-dish-name).
  name: ["Tên món", "text"],
  creationMode: ["Cách tạo phiếu", "text"],
  storageLocation: ["Vị trí lưu mẫu", "text"],
  disposalNote: ["Ghi chú huỷ mẫu", "text"],
  fileName: ["Tên tệp", "text"],
  format: ["Định dạng tệp", "text"],
  ingredientId: ["Nguyên liệu", "ingredient"],
  dishId: ["Món", "dish"],
  classId: ["Lớp", "class"],
  ingredientLotId: ["Lô nguyên liệu", "lot"],
  plannedPortions: ["Số suất dự kiến", "number"],
  portions: ["Số suất", "number"],
  totalPortions: ["Tổng số suất", "number"],
  theoreticalPortions: ["Số suất lý thuyết", "number"],
  bytes: ["Dung lượng tệp", "number"],
  photoHash: ["Ảnh minh chứng", "reference"],
  sha256: ["Nội dung tệp", "reference"],
  storageUnitId: ["Tủ lưu mẫu", "reference"],
  sourceFacilityId: ["Cơ sở sản xuất", "reference"],
  supplyRequestId: ["Yêu cầu cung ứng", "reference"],
  supplyRequestItemId: ["Dòng yêu cầu cung ứng", "reference"],
  supplierId: ["Nhà cung cấp", "reference"],
  schoolId: ["Trường", "reference"],
  menuDayId: ["Ngày thực đơn", "reference"],
  batchGroupId: ["Nhóm mẻ nấu", "reference"],
  dailyMealPortionId: ["Sĩ số bữa ăn", "reference"],
  organizationId: ["Tổ chức", "reference"],
  status: ["Trạng thái", "text"],
  profile: ["Hồ sơ đăng ký", "reference"],
};

/** Every hash or proof pointer reads the same way: the link to an earlier proof moved. */
const LINK_FIELD = /(Hash|ProofId)$/;

/** A shared key that reads differently in one kind of proof. */
const TYPE_LABELS: Record<string, Record<string, string>> = {
  DELIVERY_DECLARED: { quantity: "Số lượng xuất" },
  SAMPLE_STORED: { quantity: "Lượng mẫu" },
  MEAL_DISTRIBUTED: { quantity: "Lượng nguyên liệu" },
};

function fieldOf(key: string, type?: string): [string, Kind] {
  const special = type ? TYPE_LABELS[type]?.[key] : undefined;
  if (special) return [special, fieldOf(key)[1]];
  if (FIELDS[key]) return FIELDS[key];
  if (LINK_FIELD.test(key)) return ["Liên kết bằng chứng nguồn", "reference"];
  return ["Thông tin khác", "text"];
}

const OUTCOMES: Record<string, string> = {
  RECEIVED: "Nhận hàng",
  REJECTED: "Từ chối nhận hàng",
};
const DECISIONS: Record<string, string> = {
  ACCEPTED: "Chấp thuận",
  APPROVE: "Đồng ý",
  APPROVED: "Đồng ý",
  REJECTED: "Từ chối",
  REJECT: "Từ chối",
};
const ROLES: Record<string, string> = {
  SCHOOL_KITCHEN_STAFF: "Bếp",
  INGREDIENT_MANAGEMENT_DEPARTMENT: "Kho",
  SCHOOL_NUTRITION_OFFICER: "Dinh dưỡng",
  PARENTS_COMMITTEE: "Ban đại diện phụ huynh",
  SCHOOL_MANAGEMENT_BOARD: "Ban Giám hiệu",
};

const text = (value: Json | undefined): string | null =>
  typeof value === "string" && value.trim() ? value : null;

/** "15.000" → "15", "1.500" → "1,5": the payload keeps three decimals, people do not. */
function quantityText(value: Json): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return String(value);
  return String(Math.round(numeric * 1000) / 1000).replace(".", ",");
}

function dateText(value: Json): string | null {
  const raw = text(value);
  const match = raw?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : raw;
}

/** Times are shown in Vietnam time (UTC+7), the school's business time zone. */
function timeText(value: Json): string | null {
  const raw = text(value);
  if (!raw) return null;
  const at = new Date(raw);
  if (Number.isNaN(at.getTime())) return raw;
  const local = new Date(at.getTime() + 7 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(local.getUTCHours())}:${pad(local.getUTCMinutes())} ${pad(local.getUTCDate())}/${pad(local.getUTCMonth() + 1)}/${local.getUTCFullYear()}`;
}

const clip = (value: string) =>
  value.length > 120 ? `${value.slice(0, 117)}...` : value;

function valueText(
  key: string,
  kind: Kind,
  value: Json,
  holder: Obj | null,
  names: Names,
): string | null {
  if (kind === "reference") return null;
  if (value === null || value === undefined) return "(trống)";
  switch (kind) {
    case "quantity": {
      const amount = quantityText(value);
      const unit = text(
        holder?.[key === "requestedQuantity" ? "requestedUnit" : "unit"],
      );
      return amount === null ? null : unit ? `${amount} ${unit}` : amount;
    }
    case "date":
      return dateText(value);
    case "time":
      return timeText(value);
    case "person":
      return names.users.get(idText(value)) ?? "(không rõ)";
    case "ingredient":
      return names.ingredients.get(idText(value)) ?? "(không rõ)";
    case "dish":
      return names.dishes.get(idText(value)) ?? "(không rõ)";
    case "class":
      return names.classes.get(idText(value)) ?? "(không rõ)";
    case "lot":
      return names.lots.get(idText(value)) ?? "(không rõ)";
    case "outcome":
      return OUTCOMES[idText(value)] ?? idText(value);
    case "decision":
      return DECISIONS[idText(value)] ?? idText(value);
    case "number":
      return idText(value) || clip(canonicalizeJson(value));
    default:
      return typeof value === "string"
        ? clip(value)
        : clip(canonicalizeJson(value));
  }
}

const classText = (name: string | undefined) =>
  name ? (/^lớp\b/i.test(name) ? name : `Lớp ${name}`) : null;

/** The item a step points at, in words; null when it adds nothing to the subject. */
function stepText(step: Step, names: Names, roots: Obj[]): string | null {
  const item = step.after ?? step.before;
  if (!item) return null;
  const join = (...parts: (string | null | undefined)[]) =>
    parts.filter((part): part is string => Boolean(part)).join(" · ") || null;
  switch (step.field) {
    case "items":
      return (
        names.ingredients.get(idText(item.ingredientId)) ??
        text(item.lotCode) ??
        "Mặt hàng"
      );
    case "lots":
      return text(item.lotCode)
        ? `lô ${item.lotCode as string}`
        : join(
            names.dishes.get(idText(item.dishId)),
            names.lots.get(idText(item.ingredientLotId)),
          );
    case "dishes":
    case "menus":
      return names.dishes.get(idText(item.dishId)) ?? "Món";
    case "allocations":
      return classText(names.classes.get(idText(item.classId))) ?? "Lớp";
    case "batches": {
      const allocation = roots
        .flatMap((root) =>
          Array.isArray(root.allocations) ? root.allocations : [],
        )
        .find(
          (entry) =>
            isObj(entry) && entry.mealAllocationId === item.mealAllocationId,
        ) as Obj | undefined;
      return join(
        classText(names.classes.get(idText(allocation?.classId))),
        names.dishes.get(idText(item.dishId)),
      );
    }
    case "materials":
      return names.lots.get(idText(item.ingredientLotId)) ?? "Nguyên liệu";
    case "approvals":
      return ROLES[idText(item.roleCode)] ?? "Người duyệt";
    case "documents":
      return text(item.fileName) ?? "Tệp hồ sơ";
    default:
      return fieldOf(step.field)[0];
  }
}

/** Raw differences in words, with display names filled in from `names`. */
export function describeDifferences(
  items: RawDifference[],
  names: Names,
  roots: { anchored: Obj; current: Obj },
): DataDifference[] {
  const rootList = [roots.current, roots.anchored];
  return items.map((item) => {
    const subject =
      item.path
        .map((step) => stepText(step, names, rootList))
        .filter((part): part is string => Boolean(part))
        .join(" · ") || null;
    if (item.field === null)
      return {
        subject,
        field: null,
        label:
          item.change === "ADDED"
            ? "Được thêm sau khi niêm phong"
            : "Bị xoá sau khi niêm phong",
        change: item.change,
        before: null,
        after: null,
      };
    const [label, kind] = fieldOf(
      item.field,
      typeof roots.anchored.type === "string" ? roots.anchored.type : undefined,
    );
    return {
      subject,
      field: item.field,
      label,
      change: item.change,
      before: valueText(
        item.field,
        kind,
        item.before,
        item.holder.before,
        names,
      ),
      after: valueText(item.field, kind, item.after, item.holder.after, names),
    };
  });
}

/**
 * What a page without a login may show: which part changed, never the values and never the
 * payload key. Two changes to the same part read as one line.
 */
export function publicDifferences(
  differences: DataDifference[],
): DataDifference[] {
  const seen = new Set<string>();
  const out: DataDifference[] = [];
  for (const item of differences) {
    const key = `${item.subject ?? ""}|${item.label}|${item.change}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...item, field: null, before: null, after: null });
  }
  return out;
}

/** Lot ids a payload's `materials` mention; `collectNameIds` does not look there. */
export function materialLotIds(payload: Obj): string[] {
  const ids: string[] = [];
  for (const batch of Array.isArray(payload.batches) ? payload.batches : [])
    if (isObj(batch) && Array.isArray(batch.materials))
      for (const material of batch.materials)
        if (isObj(material) && typeof material.ingredientLotId === "string")
          ids.push(material.ingredientLotId);
  return ids;
}
