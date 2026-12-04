import { mealNameKey } from "../../utils/school-meal-code";
export { mealNameKey } from "../../utils/school-meal-code";
import { ROLE_LABELS } from "../../constants/roles";
import type {
  BlockchainProofLookupCheckDTO,
  BlockchainProofLookupFactDTO,
  BlockchainProofLookupSummaryDTO,
  BlockchainProofLookupVerdict,
} from "./blockchain-proof.response.dto";

/**
 * Pure helpers of the hash lookup (specs/blockchain-hash-lookup): which names a snapshot
 * needs, a readable summary of it, and the links to the neighbouring proofs.
 * No Prisma and no chain access here.
 */

type Snapshot = Record<string, unknown>;

export const NAME_KEYS = [
  "suppliers",
  "schools",
  "ingredients",
  "dishes",
  "classes",
  "users",
  "lots",
  "batches",
] as const;
export type NameKey = (typeof NAME_KEYS)[number];
export type NameIds = Record<NameKey, Set<string>> & {
  meals: Map<string, Set<string>>;
};
export type Names = Record<NameKey | "meals", Map<string, string>>;

export const emptyNames = (): Names =>
  Object.fromEntries(
    [...NAME_KEYS, "meals"].map((key) => [key, new Map()]),
  ) as Names;

const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value : null;
const list = (value: unknown): Snapshot[] =>
  Array.isArray(value)
    ? value.filter(
        (item): item is Snapshot =>
          typeof item === "object" && item !== null && !Array.isArray(item),
      )
    : [];
const num = (value: unknown): string | null =>
  typeof value === "string" || typeof value === "number" ? String(value) : null;

const short = (id: string) => id.slice(0, 8);
const nameOf = (map: Map<string, string>, id: unknown): string => {
  const key = text(id);
  return key ? (map.get(key) ?? short(key)) : "—";
};

function mealLabel(names: Names, schoolId: string | null, value: unknown) {
  const code = text(value);
  return schoolId && code
    ? (names.meals.get(mealNameKey(schoolId, code)) ?? code)
    : code;
}

/** Ids whose display names the summary will need, grouped by table. */
export function collectNameIds(
  snapshot: Snapshot,
  usage: LotUsage[] | null = null,
  cookingSchoolId: string | null = null,
): NameIds {
  const ids = Object.fromEntries(
    NAME_KEYS.map((key) => [key, new Set<string>()]),
  ) as Record<NameKey, Set<string>>;
  const meals = new Map<string, Set<string>>();
  const add = (key: NameKey, value: unknown) => {
    const id = text(value);
    if (id) ids[key].add(id);
  };
  const addMeal = (schoolId: string | null, value: unknown) => {
    const code = text(value);
    if (!schoolId || !code) return;
    const codes = meals.get(schoolId) ?? new Set<string>();
    codes.add(code);
    meals.set(schoolId, codes);
  };
  const schoolId = text(snapshot.schoolId) ?? cookingSchoolId;
  addMeal(schoolId, snapshot.mealType);
  for (const entry of usage ?? []) addMeal(entry.schoolId, entry.mealType);
  add("suppliers", snapshot.supplierId);
  add("schools", snapshot.schoolId);
  for (const key of [
    "receivedByUserId",
    "declaredByUserId",
    "completedByUserId",
    "recordedByUserId",
    "disposedByUserId",
    "distributedByUserId",
  ])
    add("users", snapshot[key]);
  add("batches", snapshot.cookingBatchId);
  add("dishes", snapshot.dishId);
  for (const item of list(snapshot.items))
    add("ingredients", item.ingredientId);
  for (const approval of list(snapshot.approvals))
    add("users", approval.userId);
  for (const dish of list(snapshot.dishes)) add("dishes", dish.dishId);
  for (const lot of list(snapshot.lots)) {
    add("lots", lot.ingredientLotId);
    add("dishes", lot.dishId);
  }
  for (const allocation of list(snapshot.allocations)) {
    add("classes", allocation.classId);
    addMeal(schoolId, allocation.mealType);
  }
  for (const batch of list(snapshot.batches)) {
    add("batches", batch.cookingBatchId);
    add("dishes", batch.dishId);
  }
  return { ...ids, meals };
}

const OUTCOME_LABELS: Record<string, string> = {
  RECEIVED: "Đã nhận hàng",
  REJECTED: "Từ chối nhận hàng",
};
const DECISION_LABELS: Record<string, string> = {
  APPROVE: "Đồng ý",
  REJECT: "Từ chối",
};

export const EVENT_TITLES: Record<string, string> = {
  DELIVERY_DECLARED: "Khai báo giao hàng",
  DELIVERY_INSPECTED: "Kiểm nhận đơn giao hàng",
  COOKING_COMPLETED: "Mẻ nấu",
  SAMPLE_STORED: "Lưu mẫu thực phẩm",
  SAMPLE_DISPOSED: "Huỷ mẫu thực phẩm",
  MEAL_DISTRIBUTED: "Phát suất ăn",
};

/** One place an ingredient lot was used: a dish of a batch, or shared seasoning of a meal. */
export type LotUsage = {
  ingredientLotId: string;
  schoolId: string;
  dish: string | null;
  batchCode: string | null;
  mealType: string;
  /** YYYY-MM-DD of the menu day. */
  date: string;
};

const MAX_USED_BY = 20;

const usageLabel = (usage: LotUsage, names: Names): string =>
  `${usage.dish ? `${usage.dish} · mẻ ${usage.batchCode ?? "—"}` : "Gia vị dùng chung"} · ${mealLabel(names, usage.schoolId, usage.mealType)} ${dateOnly(usage.date) ?? ""}`.trim();

/** Ids of the lots a delivery snapshot lists; the usage query is run on these. */
export function lotIdsOf(snapshot: Snapshot): string[] {
  const ids = new Set<string>();
  for (const item of list(snapshot.items))
    for (const lot of list(item.lots)) {
      const id = text(lot.id);
      if (id) ids.add(id);
    }
  return [...ids];
}

const quantity = (value: unknown, unit: unknown): string => {
  const amount = num(value);
  return amount === null
    ? "—"
    : `${amount.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "")} ${text(unit) ?? ""}`.trim();
};
const dateOnly = (value: unknown): string | null => {
  const raw = text(value);
  const match = raw ? /^(\d{4})-(\d{2})-(\d{2})/.exec(raw) : null;
  return match ? `${match[3]}/${match[2]}/${match[1]}` : null;
};

const fact = (
  label: string,
  value: unknown,
  format: BlockchainProofLookupFactDTO["format"] = "text",
): BlockchainProofLookupFactDTO | null => {
  const shown = text(value) ?? num(value);
  return shown === null ? null : { label, value: shown, format };
};
const facts = (
  ...items: (BlockchainProofLookupFactDTO | null)[]
): BlockchainProofLookupFactDTO[] =>
  items.filter((item): item is BlockchainProofLookupFactDTO => item !== null);

function deliveryItems(
  snapshot: Snapshot,
  names: Names,
  usage: LotUsage[] | null,
) {
  const rows = list(snapshot.items).map((item) => {
    const lotIds = new Set(
      list(item.lots).flatMap((lot) => {
        const id = text(lot.id);
        return id ? [id] : [];
      }),
    );
    const usedBy = usage
      ? [
          ...new Set(
            usage
              .filter((entry) => lotIds.has(entry.ingredientLotId))
              .map((entry) => usageLabel(entry, names)),
          ),
        ].slice(0, MAX_USED_BY)
      : null;
    const children = list(item.lots).map((lot) => {
      const expiry = dateOnly(lot.expiryDate);
      return {
        primary: `Lô ${text(lot.lotCode) ?? "—"}`,
        secondary: `${quantity(lot.receivedQuantity ?? lot.quantity, lot.unit)}${expiry ? ` · HSD ${expiry}` : ""}`,
      };
    });
    return {
      primary: nameOf(names.ingredients, item.ingredientId),
      secondary: quantity(item.actualQuantity ?? item.quantity, item.unit),
      ...(children.length ? { children } : {}),
      ...(usedBy ? { usedBy } : {}),
    };
  });
  return rows.length ? [{ title: "Mặt hàng và lô", rows }] : [];
}

/** "7 mặt hàng · 5 đã dùng · 2 chưa dùng"; null when usage was not looked up. */
function usageOverview(
  snapshot: Snapshot,
  usage: LotUsage[] | null,
): string | null {
  if (!usage) return null;
  const items = list(snapshot.items);
  if (!items.length) return null;
  const used = new Set(usage.map((entry) => entry.ingredientLotId));
  const usedCount = items.filter((item) =>
    list(item.lots).some((lot) => used.has(text(lot.id) ?? "")),
  ).length;
  return `${items.length} mặt hàng · ${usedCount} đã dùng · ${items.length - usedCount} chưa dùng`;
}

/**
 * A readable summary of what was sealed; ids become names, raw ids never leave.
 * `usage` (delivery proofs) says where each item's lots went; null leaves it out.
 */
export function summarize(
  snapshot: Snapshot,
  names: Names,
  usage: LotUsage[] | null = null,
  cookingSchoolId: string | null = null,
): BlockchainProofLookupSummaryDTO {
  const type = text(snapshot.type) ?? "";
  const base = EVENT_TITLES[type] ?? "Bước niêm phong";
  const schoolId = text(snapshot.schoolId) ?? cookingSchoolId;
  switch (type) {
    case "DELIVERY_DECLARED":
      return {
        title: `${base} ${text(snapshot.deliveryNo) ?? ""}`.trim(),
        subtitle: `${nameOf(names.suppliers, snapshot.supplierId)} → ${nameOf(names.schools, snapshot.schoolId)}`,
        overview: usageOverview(snapshot, usage),
        facts: facts(
          fact("Nhà cung cấp", nameOf(names.suppliers, snapshot.supplierId)),
          fact("Trường nhận", nameOf(names.schools, snapshot.schoolId)),
          fact("Biển số xe", snapshot.vehiclePlate),
          fact("Dự kiến đến", snapshot.expectedArrivalAt, "datetime"),
          fact("Xác nhận giao lúc", snapshot.declaredAt, "datetime"),
          fact(
            "Người xác nhận",
            nameOf(names.users, snapshot.declaredByUserId),
          ),
        ),
        sections: deliveryItems(snapshot, names, usage),
      };
    case "DELIVERY_INSPECTED": {
      const approvals = list(snapshot.approvals).map((approval) => {
        const role = text(approval.roleCode) ?? "";
        const reason = text(approval.reason);
        return {
          primary: `${(ROLE_LABELS as Record<string, string>)[role] ?? role}: ${DECISION_LABELS[text(approval.decision) ?? ""] ?? "—"}`,
          secondary: reason,
        };
      });
      return {
        title: `${base} ${text(snapshot.deliveryNo) ?? ""}`.trim(),
        subtitle: `${nameOf(names.suppliers, snapshot.supplierId)} → ${nameOf(names.schools, snapshot.schoolId)}`,
        overview: usageOverview(snapshot, usage),
        facts: facts(
          fact("Kết quả", OUTCOME_LABELS[text(snapshot.outcome) ?? ""] ?? null),
          fact("Nhà cung cấp", nameOf(names.suppliers, snapshot.supplierId)),
          fact("Biển số xe", snapshot.vehiclePlate),
          fact("Đến lúc", snapshot.arrivedAt, "datetime"),
          fact("Nhận lúc", snapshot.receivedAt, "datetime"),
          fact("Người nhận", nameOf(names.users, snapshot.receivedByUserId)),
        ),
        sections: [
          ...deliveryItems(snapshot, names, usage),
          ...(approvals.length
            ? [{ title: "Phiếu duyệt", rows: approvals }]
            : []),
        ],
      };
    }
    case "COOKING_COMPLETED": {
      // Each dish opens onto the ingredient lots it used; lots of an unlisted dish get a row too.
      const lotsByDish = new Map<
        string,
        { primary: string; secondary: string | null }[]
      >();
      for (const lot of list(snapshot.lots)) {
        const key = text(lot.dishId) ?? "";
        lotsByDish.set(key, [
          ...(lotsByDish.get(key) ?? []),
          {
            primary: nameOf(names.lots, lot.ingredientLotId),
            secondary: quantity(lot.quantityUsed, lot.unit),
          },
        ]);
      }
      const listed = new Set<string>();
      const dishes = list(snapshot.dishes).map((dish) => {
        listed.add(text(dish.dishId) ?? "");
        return {
          primary: nameOf(names.dishes, dish.dishId),
          secondary: `${num(dish.plannedPortions) ?? "—"} suất`,
          children: lotsByDish.get(text(dish.dishId) ?? "") ?? [],
        };
      });
      for (const [dishId, children] of lotsByDish)
        if (!listed.has(dishId))
          dishes.push({
            primary: nameOf(names.dishes, dishId),
            secondary: "—",
            children,
          });
      const meal = mealLabel(names, schoolId, snapshot.mealType);
      return {
        title: `${base} ${text(snapshot.batchCode) ?? ""}`.trim(),
        subtitle: meal,
        facts: facts(
          fact("Bữa ăn", meal),
          fact("Số suất kế hoạch", snapshot.plannedPortions),
          fact("Hoàn thành lúc", snapshot.completedAt, "datetime"),
          fact(
            "Người hoàn thành",
            nameOf(names.users, snapshot.completedByUserId),
          ),
        ),
        sections: dishes.length
          ? [{ title: "Món đã nấu và nguyên liệu", rows: dishes }]
          : [],
      };
    }
    case "SAMPLE_STORED":
      return {
        title: base,
        subtitle: nameOf(names.dishes, snapshot.dishId),
        facts: facts(
          fact("Món", nameOf(names.dishes, snapshot.dishId)),
          fact("Mẻ nấu", nameOf(names.batches, snapshot.cookingBatchId)),
          fact("Lượng mẫu", quantity(snapshot.quantity, snapshot.unit)),
          fact("Vị trí lưu", snapshot.storageLocation),
          fact("Lấy mẫu lúc", snapshot.sampledAt, "datetime"),
          fact("Người ghi", nameOf(names.users, snapshot.recordedByUserId)),
        ),
        sections: [],
      };
    case "SAMPLE_DISPOSED":
      return {
        title: base,
        subtitle: null,
        facts: facts(
          fact("Huỷ lúc", snapshot.disposedAt, "datetime"),
          fact("Ghi chú huỷ", snapshot.disposalNote),
          fact("Người huỷ", nameOf(names.users, snapshot.disposedByUserId)),
        ),
        sections: [],
      };
    case "MEAL_DISTRIBUTED": {
      const classes = list(snapshot.allocations).map((allocation) => ({
        primary: nameOf(names.classes, allocation.classId),
        secondary: `${mealLabel(names, schoolId, allocation.mealType) ?? "—"} · ${num(allocation.portions) ?? "—"} suất`,
      }));
      const batches = list(snapshot.batches).map((batch) => ({
        primary: `Mẻ ${nameOf(names.batches, batch.cookingBatchId)} — ${nameOf(names.dishes, batch.dishId)}`,
        secondary: `${num(batch.portions) ?? "—"} suất`,
      }));
      return {
        title: `${base} ${dateOnly(snapshot.date) ?? ""}`.trim(),
        subtitle: nameOf(names.schools, snapshot.schoolId),
        facts: facts(
          fact("Trường", nameOf(names.schools, snapshot.schoolId)),
          fact("Ngày", dateOnly(snapshot.date)),
          fact("Tổng số suất", snapshot.totalPortions),
          fact("Phát lúc", snapshot.distributedAt, "datetime"),
          fact(
            "Người xác nhận",
            nameOf(names.users, snapshot.distributedByUserId),
          ),
        ),
        sections: [
          ...(classes.length
            ? [{ title: "Lớp nhận suất", rows: classes }]
            : []),
          ...(batches.length
            ? [{ title: "Mẻ nấu đã cấp suất", rows: batches }]
            : []),
        ],
      };
    }
    default:
      return { title: base, subtitle: null, facts: [], sections: [] };
  }
}

/** How to find the neighbours of a proof: hashes it points at, and its own record. */
export type RelatedRefs = {
  hashes: string[];
  deliveryId: string | null;
  cookingBatchId: string | null;
  sampleId: string | null;
  schoolDay: { schoolId: string; date: string } | null;
  /** Sample proofs of this batch are steps after it. */
  samplesOfBatchId: string | null;
};

export function relatedRefs(snapshot: Snapshot): RelatedRefs {
  const hashes = new Set<string>();
  const hash = (value: unknown) => {
    const found = text(value);
    if (found) hashes.add(found.toLowerCase());
  };
  const type = text(snapshot.type);
  hash(snapshot.declarationHash);
  hash(snapshot.cookingCompletedHash);
  hash(snapshot.previousHash);
  for (const lot of list(snapshot.lots)) hash(lot.deliveryInspectionHash);
  for (const batch of list(snapshot.batches)) hash(batch.cookingCompletedHash);
  const schoolId = text(snapshot.schoolId);
  const date = text(snapshot.date);
  return {
    hashes: [...hashes],
    deliveryId: text(snapshot.deliveryId),
    cookingBatchId:
      type === "COOKING_COMPLETED" ? text(snapshot.batchId) : null,
    sampleId: text(snapshot.sampleId),
    schoolDay:
      type === "MEAL_DISTRIBUTED" && schoolId && date
        ? { schoolId, date }
        : null,
    samplesOfBatchId:
      type === "COOKING_COMPLETED" ? text(snapshot.batchId) : null,
  };
}

/** Short label of a neighbour: what it was, and for which record. */
export function relatedTitle(eventType: string, snapshot: Snapshot): string {
  const base = EVENT_TITLES[eventType] ?? "Bước niêm phong";
  const subject =
    text(snapshot.deliveryNo) ??
    text(snapshot.batchCode) ??
    dateOnly(snapshot.date);
  return subject ? `${base} ${subject}` : base;
}

/** Overall answer; a failed layer always wins, then "not on chain", then "unchecked". */
export function verdictOf(
  checks: readonly BlockchainProofLookupCheckDTO[],
  state: { confirmed: boolean; unchecked: boolean },
): BlockchainProofLookupVerdict {
  if (checks.some((check) => check.status === "FAIL")) return "MISMATCH";
  if (!state.confirmed) return "NOT_ON_CHAIN";
  if (state.unchecked) return "UNCHECKED";
  return "MATCH";
}
