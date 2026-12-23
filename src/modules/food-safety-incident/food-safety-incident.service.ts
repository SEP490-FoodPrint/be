import { createHash } from "node:crypto";
import {
  formatMealTime,
  mealCodeOf,
  mealNameKey,
} from "../../utils/school-meal-code";
import type { Prisma, PrismaClient } from "../../generated/prisma/client";
import type { AuthPrincipal } from "../../types/auth";
import { ROLES } from "../../constants/roles";
import {
  assertPermission,
  authorizationTransaction,
  databaseOperation,
  loadPrincipal,
  withSchoolTransaction,
} from "../../utils/authorization";
import {
  appAction,
  readEmailLogoUrl,
  renderLetterEmail,
} from "../../utils/branded-email";
import {
  canonicalizeJson,
  computeCanonicalHash,
} from "../../utils/canonical-hash";
import { getPrisma } from "../../utils/database";
import {
  cloudinaryEvidenceStorage,
  signedEvidenceUrl,
  withStoredEvidence,
  type EvidenceStorage,
} from "../../utils/evidence-files";
import { HttpError } from "../../utils/http-error";
import { parseInspectionTeam } from "../../utils/inspection-team";
import { readListPage } from "../../utils/list-query";
import { RequestValidationError } from "../../utils/request-validation";
import { listScopes } from "../../utils/resource-access";
import {
  createFoodSafetyIncidentRepository,
  type FoodSafetyIncidentDetailRow,
  type FoodSafetyIncidentListRow,
  type FoodSafetyIncidentRepository,
  type FoodSafetyIncidentTarget,
  type IncidentActor,
  type IncidentAttachmentRow,
  type IncidentCulpritRow,
  type IncidentRecipient,
  type MealOptionCandidateRow,
  type RelatedSchoolDeliveryItemRow,
  type SchoolAlertStatRow,
  type SnapshotEvidenceRow,
  type IncidentTraceSnapshotRow,
  type TraceSnapshotRow,
  type TraceSourceRow,
} from "./food-safety-incident.repository";
import type {
  CancelFoodSafetyIncidentRequestDTO,
  DirectFoodSafetyIncidentRequestDTO,
  FoodSafetyIncidentListRequestDTO,
  FoodSafetyIncidentMealOptionsRequestDTO,
  ForwardFoodSafetyIncidentRequestDTO,
  ReportFoodSafetyIncidentRequestDTO,
  SendFoodSafetyIncidentSchoolAlertsRequestDTO,
} from "./food-safety-incident.request.dto";
import type {
  CreatedIncidentSchoolAlertDTO,
  FoodSafetyIncidentActionDTO,
  FoodSafetyIncidentAttachmentDTO,
  FoodSafetyIncidentClassDTO,
  FoodSafetyIncidentCulpritDTO,
  FoodSafetyIncidentDetailResponseDTO,
  FoodSafetyIncidentFullDetailDTO,
  FoodSafetyIncidentListItemDTO,
  FoodSafetyIncidentListResponseDTO,
  FoodSafetyIncidentMealOptionDTO,
  FoodSafetyIncidentMealOptionsResponseDTO,
  FoodSafetyIncidentRelatedSchoolsResponseDTO,
  FoodSafetyIncidentReporterDetailDTO,
  FoodSafetyIncidentSchoolAlertsResponseDTO,
  FoodSafetyIncidentTraceSnapshotDTO,
  FoodSafetyIncidentTraceSnapshotSummaryDTO,
  FoodSafetyIncidentTraceTreeResponseDTO,
  RelatedSchoolItemDTO,
  RelatedSchoolMatchLevelDTO,
  TraceCompletenessDTO,
  TraceMissingReasonDTO,
  TracePayloadV1DTO,
  TracePayloadV2DTO,
  TraceTreeLotDTO,
  TraceTreeNodeDTO,
} from "./food-safety-incident.response.dto";

type Tx = Prisma.TransactionClient;

const NOT_FOUND = "Không tìm thấy hồ sơ sự cố";
const ONLY_BOARD = "Chỉ Ban Giám hiệu được thực hiện thao tác này";
const ONLY_REPORTER =
  "Chỉ phụ huynh (Ban đại diện) hoặc GVCN được báo cáo sự cố";
const ONLY_OFFICER = "Chỉ cán bộ ATTP được thực hiện thao tác này";
const NOT_PENDING = "Hồ sơ không còn ở bước Ban Giám hiệu xác minh";
const NO_RESULT =
  "Chỉ xem và cảnh báo trường liên đới sau khi hồ sơ có kết quả kiểm tra";
const TRACE_NOT_PUBLISHED =
  "Cây truy xuất chỉ hiển thị sau khi cơ quan ATTP công bố kết quả";
const MEAL_OPTION_ROLES = new Set<string>([
  ROLES.SCHOOL_MANAGEMENT_BOARD,
  ROLES.HOMEROOM_TEACHER,
  ROLES.PARENTS_COMMITTEE,
]);

export const MEAL_WINDOW_HOURS = 24;
export const MEAL_WINDOW_MS = MEAL_WINDOW_HOURS * 60 * 60 * 1000;
const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const MAX_FUTURE_OCCURRED_AT_MS = 5 * 60 * 1000;

const MATCH_LEVEL_PRIORITY: Record<RelatedSchoolMatchLevelDTO, number> = {
  SAME_LOT: 1,
  SAME_SOURCE_SAME_DAY: 2,
  SAME_SUPPLIER_SAME_DAY: 3,
};

const MATCH_LEVEL_LABELS: Record<RelatedSchoolMatchLevelDTO, string> = {
  SAME_LOT: "Cùng lô nguyên liệu",
  SAME_SOURCE_SAME_DAY: "Cùng nguồn cung trong ngày",
  SAME_SUPPLIER_SAME_DAY: "Cùng nhà cung cấp trong ngày",
};

/** Q20: chỉ PH (Ban đại diện) và GVCN gửi báo cáo lên BGH. */
export function reporterSource(
  role: string,
): "PARENT_REPORT" | "TEACHER_REPORT" | null {
  if (role === ROLES.PARENTS_COMMITTEE) return "PARENT_REPORT";
  if (role === ROLES.HOMEROOM_TEACHER) return "TEACHER_REPORT";
  return null;
}

const isBoard = (p: AuthPrincipal) =>
  p.orgType === "SCHOOL" && p.role === ROLES.SCHOOL_MANAGEMENT_BOARD;

/** Người xem rút gọn: mọi vai trò trường ngoài BGH (phạm vi đã giới hạn ở hồ sơ mình báo hoặc lớp chủ nhiệm). */
export function isReporterView(p: AuthPrincipal): boolean {
  return p.orgType === "SCHOOL" && !isBoard(p);
}

/** PR6a: cán bộ ATTP của đơn vị đang nhận hồ sơ. */
export function isRecipientOfficer(
  p: AuthPrincipal,
  recipientUnitId: string | null,
): boolean {
  return (
    p.orgType === "AUTHORITY" &&
    p.role === ROLES.COMMUNE_FOOD_SAFETY_OFFICER &&
    recipientUnitId !== null &&
    p.communeFoodSafetyUnitId === recipientUnitId
  );
}

function isAuthorityOfficer(
  p: AuthPrincipal,
): p is AuthPrincipal & { communeFoodSafetyUnitId: string } {
  return (
    p.orgType === "AUTHORITY" &&
    p.role === ROLES.COMMUNE_FOOD_SAFETY_OFFICER &&
    Boolean(p.communeFoodSafetyUnitId)
  );
}

/**
 * specs/update-tree-map: hồ sơ đã có kết quả kiểm tra. Nguyên nhân, NCC, nguồn cung và trường
 * liên đới chỉ được xem từ lúc này, như nhau cho mọi vai trò.
 */
export function hasInspectionResult(status: string): boolean {
  return status === "INSPECTION_COMPLETED" || status === "CLOSED";
}

/**
 * specs/incident-trace-after-publish (FR-001): BGH, GVCN và phụ huynh chỉ xem dữ liệu truy xuất
 * sau khi ATTP công bố kết quả. Gọi sau khi đã xác nhận hồ sơ thuộc phạm vi người xem.
 */
function assertTraceVisible(principal: AuthPrincipal, status: string): void {
  if (principal.orgType === "SCHOOL" && !hasInspectionResult(status))
    throw new HttpError(409, TRACE_NOT_PUBLISHED);
}

export function allowedIncidentActions(
  principal: AuthPrincipal,
  status: string,
  recipientUnitId: string | null = null,
): FoodSafetyIncidentActionDTO[] {
  const has = (code: string) => principal.permissions.includes(code);
  if (isRecipientOfficer(principal, recipientUnitId)) {
    if (!has("food_safety_inspection.manage")) return [];
    if (status === "AUTHORITY_ACKNOWLEDGED") return ["PLAN_INSPECTION"];
    if (status === "UNDER_INSPECTION")
      return ["RECORD_INSPECTION_RESULT", "UPDATE_INSPECTION_TEAM"];
    if (status === "INSPECTION_COMPLETED") return ["CLOSE"];
    return [];
  }
  if (!isBoard(principal)) return [];
  const actions: FoodSafetyIncidentActionDTO[] = [];
  if (status === "PENDING_SCHOOL_REVIEW") {
    if (has("food_safety_incident.forward")) actions.push("FORWARD");
    if (has("food_safety_incident.manage")) actions.push("CANCEL");
  }
  return actions;
}

const iso = (value: Date | null) => value?.toISOString() ?? null;
const isoDate = (value: Date) => value.toISOString().slice(0, 10);

/** Ngày lịch (YYYY-MM-DD) theo múi giờ Việt Nam (Asia/Ho_Chi_Minh, UTC+7). */
export function vietnamDateKey(date: Date): string {
  return new Date(date.getTime() + VN_OFFSET_MS).toISOString().slice(0, 10);
}

/**
 * GĐ1 (D3): Xác định mốc thời gian thực tế của bữa ăn theo Asia/Ho_Chi_Minh (+07:00):
 * ưu tiên `distributedAt`; nếu null thì ghép `mealDate` + `servingEnd ?? servingStart ?? "12:00"` (+07:00),
 * fallback `createdAt`.
 */
export function resolveMealEventTime(input: {
  distributedAt: Date | null;
  mealDate: Date;
  servingStart?: Date | null;
  servingEnd?: Date | null;
  createdAt?: Date | null;
}): Date {
  if (input.distributedAt) return input.distributedAt;
  const hhmm =
    formatMealTime(input.servingEnd ?? null) ??
    formatMealTime(input.servingStart ?? null) ??
    "12:00";
  const parsed = new Date(`${isoDate(input.mealDate)}T${hhmm}:00+07:00`);
  if (!Number.isNaN(parsed.getTime())) return parsed;
  return input.createdAt ?? input.mealDate;
}

/** GĐ1 (D3): Kiểm tra bữa ăn nằm trong cửa sổ 24 giờ TRƯỚC `occurredAt`: `[occurredAt - 24h, occurredAt]`. */
export function isMealWithin24HoursBefore(
  mealTime: Date,
  occurredAt: Date,
): boolean {
  const diff = occurredAt.getTime() - mealTime.getTime();
  return diff >= 0 && diff <= MEAL_WINDOW_MS;
}

function mealDateQueryBounds(occurredAt: Date): {
  fromMealDate: Date;
  toMealDate: Date;
} {
  // Lấy rộng hơn 1 ngày mỗi đầu theo giờ Việt Nam để tránh sai lệch ranh giới nửa đêm UTC/VN.
  const fromDay = vietnamDateKey(
    new Date(occurredAt.getTime() - MEAL_WINDOW_MS - 24 * 60 * 60 * 1000),
  );
  const toDay = vietnamDateKey(
    new Date(occurredAt.getTime() + 24 * 60 * 60 * 1000),
  );
  return {
    fromMealDate: new Date(`${fromDay}T00:00:00.000Z`),
    toMealDate: new Date(`${toDay}T00:00:00.000Z`),
  };
}

const toPortionNumber = (value: unknown): number => {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 100) / 100;
};

/**
 * Tính số suất ăn cho một `MealAllocation` từ các dòng `MealAllocationBatch`:
 * cộng dồn theo từng món rồi lấy giá trị lớn nhất giữa các món trong cùng bữa để tránh đếm trùng nhiều món.
 * Không vượt số suất đã chốt của lớp (`totalPortions`): một món ghi trùng ở nhiều mẻ không làm tăng số người ăn.
 */
export function computeAllocationExposedPortions(
  batches: readonly {
    dishId: string;
    allocatedPortions: string | number | { toString(): string };
  }[],
  totalPortions: number,
): number {
  if (!batches.length) return 0;
  const perDish = new Map<string, number>();
  for (const batch of batches) {
    const portion = toPortionNumber(batch.allocatedPortions.toString());
    perDish.set(batch.dishId, (perDish.get(batch.dishId) ?? 0) + portion);
  }
  let maxPortions = 0;
  for (const total of perDish.values()) {
    if (total > maxPortions) maxPortions = total;
  }
  return Math.round(Math.min(maxPortions, totalPortions) * 100) / 100;
}

// ---- PR5b: snapshot truy xuất (specs/food-safety-incident-trace-snapshots) ----

/** v2 (PR-G): thêm `evidenceFiles`; snapshot v1 cũ giữ nguyên payload và hash. */
export const TRACE_PAYLOAD_VERSION = 2;

type DecimalLike = { toFixed(digits: number): string };
const fixed3 = (value: DecimalLike) => value.toFixed(3);
const optionalDay = (value: Date | null) => (value ? isoDate(value) : null);

/** So sánh theo mã ký tự (không phụ thuộc locale) để thứ tự payload cố định. */
function byKeys<T>(...keys: ((item: T) => string)[]) {
  return (left: T, right: T): number => {
    for (const key of keys) {
      const a = key(left);
      const b = key(right);
      if (a !== b) return a < b ? -1 : 1;
    }
    return 0;
  };
}

function uniqueBy<T>(items: T[], key: (item: T) => string): T[] {
  const seen = new Map<string, T>();
  for (const item of items) if (!seen.has(key(item))) seen.set(key(item), item);
  return [...seen.values()];
}

export type TraceSnapshotDraft = {
  completeness: TraceCompletenessDTO;
  missingReasons: TraceMissingReasonDTO[];
  payload: TracePayloadV2DTO;
};

/**
 * FR-004: dựng payload chuẩn hóa + lý do thiếu từ chuỗi truy xuất của các suất ăn đã gắn.
 * PR-G: kèm file REPORT/SCHOOL_REVIEW (sha256); file không ảnh hưởng mức đầy đủ.
 */
export function buildTraceSnapshot(
  incident: { id: string; code: string | null; schoolId: string },
  rows: readonly TraceSourceRow[],
  evidence: readonly SnapshotEvidenceRow[] = [],
): TraceSnapshotDraft {
  const allocations = uniqueBy(
    rows.map((row) => row.MealAllocation),
    (allocation) => allocation.id,
  );
  const links = allocations.flatMap((allocation) =>
    allocation.mealAllocationBatches.map((link) => ({
      ...link,
      mealAllocationId: allocation.id,
    })),
  );
  const dishKey = (link: { cookingBatchId: string; dishId: string }) =>
    `${link.cookingBatchId}:${link.dishId}`;
  const batchDishes = uniqueBy(links, dishKey);
  const usages = batchDishes.flatMap((link) =>
    link.CookingBatchDish.cookingBatchLots.map((usage) => ({
      ...usage,
      cookingBatchId: link.cookingBatchId,
      dishId: link.dishId,
    })),
  );
  const lots = uniqueBy(
    usages.map((usage) => usage.IngredientLot),
    (lot) => lot.id,
  );
  const samples = batchDishes.flatMap((link) =>
    link.CookingBatchDish.retainedFoodSamples.map((sample) => ({
      ...sample,
      cookingBatchId: link.cookingBatchId,
      dishId: link.dishId,
    })),
  );

  const missingReasons: TraceMissingReasonDTO[] = [];
  if (allocations.length === 0) missingReasons.push({ code: "NO_ALLOCATIONS" });
  for (const allocation of allocations)
    if (allocation.mealAllocationBatches.length === 0)
      missingReasons.push({
        code: "ALLOCATION_WITHOUT_COOKING_BATCH",
        mealAllocationId: allocation.id,
      });
  for (const link of batchDishes) {
    const ref = { cookingBatchId: link.cookingBatchId, dishId: link.dishId };
    if (link.CookingBatchDish.cookingBatchLots.length === 0)
      missingReasons.push({ code: "COOKING_BATCH_DISH_WITHOUT_LOTS", ...ref });
    if (link.CookingBatchDish.retainedFoodSamples.length === 0)
      missingReasons.push({
        code: "COOKING_BATCH_DISH_WITHOUT_RETAINED_SAMPLE",
        ...ref,
      });
  }
  missingReasons.sort(byKeys((reason) => canonicalizeJson(reason)));

  const byId = byKeys<{ id: string }>((item) => item.id);
  const payload: TracePayloadV2DTO = {
    incident: {
      id: incident.id,
      code: incident.code,
      schoolId: incident.schoolId,
    },
    allocations: allocations
      .map((allocation) => ({
        id: allocation.id,
        dailyMealPortionId: allocation.DailyMealPortion.id,
        classId: allocation.DailyMealPortion.Class.id,
        className: allocation.DailyMealPortion.Class.name,
        mealDate: isoDate(allocation.DailyMealPortion.mealDate),
        mealType: mealCodeOf(allocation.DailyMealPortion),
        totalPortions: allocation.DailyMealPortion.totalPortions,
        status: allocation.status,
        distributedAt: iso(allocation.distributedAt),
        finalizedAt: iso(allocation.finalizedAt),
      }))
      .sort(byId),
    cookingBatches: uniqueBy(
      links.map((link) => link.CookingBatch),
      (batch) => batch.id,
    )
      .map((batch) => ({
        id: batch.id,
        batchCode: batch.batchCode,
        menuDayId: batch.menuDayId,
        mealType: mealCodeOf(batch),
        status: batch.status,
        completedAt: iso(batch.completedAt),
      }))
      .sort(byId),
    allocationBatches: links
      .map((link) => ({
        mealAllocationId: link.mealAllocationId,
        cookingBatchId: link.cookingBatchId,
        dishId: link.dishId,
        dishName: link.CookingBatchDish.Dish.name,
        allocatedPortions: fixed3(link.allocatedPortions),
      }))
      .sort(
        byKeys(
          (item) => item.mealAllocationId,
          (item) => item.cookingBatchId,
          (item) => item.dishId,
        ),
      ),
    lotUsages: usages
      .map((usage) => ({
        cookingBatchId: usage.cookingBatchId,
        dishId: usage.dishId,
        ingredientLotId: usage.ingredientLotId,
        quantityUsed: fixed3(usage.quantityUsed),
        unit: usage.unit,
      }))
      .sort(
        byKeys(
          (item) => item.cookingBatchId,
          (item) => item.dishId,
          (item) => item.ingredientLotId,
        ),
      ),
    ingredientLots: lots
      .map((lot) => ({
        id: lot.id,
        lotCode: lot.lotCode,
        ingredientId: lot.DeliveryItem.ingredientId,
        ingredientName:
          lot.DeliveryItem.ingredientNameSnapshot ??
          lot.DeliveryItem.Ingredient.name,
        supplierId: lot.DeliveryItem.Delivery.Supplier.id,
        deliveryId: lot.DeliveryItem.Delivery.id,
        deliveryNo: lot.DeliveryItem.Delivery.deliveryNo,
        sourceFacilityId: lot.SourceFacility?.id ?? null,
        manufactureDate: optionalDay(lot.manufactureDate),
        expiryDate: optionalDay(lot.expiryDate),
        unit: lot.unit,
      }))
      .sort(byId),
    suppliers: uniqueBy(
      lots.map((lot) => lot.DeliveryItem.Delivery.Supplier),
      (supplier) => supplier.id,
    )
      .map((supplier) => ({ id: supplier.id, name: supplier.name }))
      .sort(byId),
    sourceFacilities: uniqueBy(
      lots.flatMap((lot) => (lot.SourceFacility ? [lot.SourceFacility] : [])),
      (facility) => facility.id,
    )
      .map((facility) => ({
        id: facility.id,
        supplierId: facility.supplierId,
        name: facility.name,
        facilityCode: facility.facilityCode,
      }))
      .sort(byId),
    retainedSamples: samples
      .map((sample) => ({
        id: sample.id,
        cookingBatchId: sample.cookingBatchId,
        dishId: sample.dishId,
        sampledAt: sample.sampledAt.toISOString(),
        status: sample.status,
        quantity: sample.quantity ? fixed3(sample.quantity) : null,
        unit: sample.unit,
        storageLocation: sample.storageLocation,
        photoHash: sample.photoHash,
      }))
      .sort(byId),
    potentialExposedPortionCount: allocations.reduce(
      (total, allocation) => total + allocation.DailyMealPortion.totalPortions,
      0,
    ),
    evidenceFiles: evidence
      .flatMap((file) =>
        file.stage === "INSPECTION_RESULT"
          ? []
          : [
              {
                id: file.id,
                stage: file.stage,
                mimeType: file.mimeType,
                sizeBytes: file.sizeBytes,
                sha256: file.sha256,
              },
            ],
      )
      .sort(byId),
  };
  const completeness: TraceCompletenessDTO =
    allocations.length === 0
      ? "MISSING"
      : missingReasons.length > 0
        ? "PARTIAL"
        : "COMPLETE";
  return { completeness, missingReasons, payload };
}

export function hashTracePayload(payload: unknown): string {
  return computeCanonicalHash(payload).toLowerCase();
}

// ---- GĐ2: Cây truy xuất, nguyên nhân & phân loại trường liên đới ----

export interface TraceTreeCulpritInput {
  nodeType: "INGREDIENT_LOT" | "SUPPLIER" | "SOURCE_FACILITY";
  ingredientLotId: string | null;
  supplierId: string | null;
  sourceFacilityId: string | null;
}

/** specs/incident-sample-assessment: xác nhận mẫu lưu (theo mẻ nấu, món). */
export interface TraceTreeAssessmentInput {
  cookingBatchId: string;
  dishId: string;
  status: "NO_ISSUE" | "HAS_ISSUE";
  description: string | null;
  ingredientLotIds: readonly string[];
}

/** Suất ăn đã phát của một lớp, nhận một món từ một mẻ nấu (đọc lúc xem cây). */
export interface TraceTreeServingInput {
  mealAllocationId: string;
  cookingBatchId: string;
  dishId: string;
  allocatedPortions: number | string | { toString(): string };
  classId: string;
  className: string;
  mealDate: string;
  mealType: string;
}

type TracePayload = TracePayloadV1DTO | TracePayloadV2DTO;

/** Gốc của cây: một món trong một mẻ nấu (đúng một mẫu lưu, kể cả khi không có mẫu). */
export interface TraceSampleRoot {
  cookingBatchId: string;
  batchCode: string;
  dishId: string;
  dishName: string;
  sample: TracePayload["retainedSamples"][number] | null;
  assessment: Pick<TraceTreeAssessmentInput, "status" | "description"> | null;
  /** Lô nguyên nhân của chính mẫu này. */
  lots: (TracePayload["ingredientLots"][number] & {
    quantityUsed: string;
    usageUnit: string;
  })[];
}

/** Số suất ăn của các lớp trong phiếu (không tính lớp ăn chung mẻ ngoài phiếu). */
function snapshotExposedPortions(payload: TracePayload | null): number {
  if (!payload) return 0;
  return roundPortions(
    payload.allocations.reduce(
      (total, allocation) =>
        total +
        computeAllocationExposedPortions(
          payload.allocationBatches.filter(
            (link) => link.mealAllocationId === allocation.id,
          ),
          allocation.totalPortions,
        ),
      0,
    ),
  );
}

const RETAINED_SAMPLE_LABELS: Record<"STORED" | "DISPOSED", string> = {
  STORED: "Mẫu lưu — Đã lưu",
  DISPOSED: "Mẫu lưu — Đã hủy",
};

const batchDishKey = (item: { cookingBatchId: string; dishId: string }) =>
  `${item.cookingBatchId}:${item.dishId}`;

const roundPortions = (value: number) => Math.round(value * 100) / 100;

function groupBy<T>(items: readonly T[], key: (item: T) => string): T[][] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const group = groups.get(key(item));
    if (group) group.push(item);
    else groups.set(key(item), [item]);
  }
  return [...groups.values()];
}

/**
 * specs/incident-trace-after-publish (FR-003, FR-005): các mẫu nguyên nhân làm gốc của hai cây sau
 * kết quả, kèm lô nguyên nhân của chính mẫu đó. Hồ sơ cũ không có xác nhận mẫu lưu: suy từ `culprits`.
 */
export function selectSampleRoots(
  payload: TracePayload | null,
  options: {
    assessments?: readonly TraceTreeAssessmentInput[];
    culprits?: readonly TraceTreeCulpritInput[];
  },
): TraceSampleRoot[] {
  if (!payload) return [];
  const { assessments = [], culprits = [] } = options;
  const assessmentByKey = new Map(
    assessments.map((item) => [batchDishKey(item), item]),
  );
  const sampleByKey = new Map(
    payload.retainedSamples.map((item) => [batchDishKey(item), item]),
  );
  const batchCodes = new Map(
    payload.cookingBatches.map((batch) => [batch.id, batch.batchCode]),
  );
  const lotsById = new Map(payload.ingredientLots.map((lot) => [lot.id, lot]));
  const markedByCulprit = (lot: TracePayload["ingredientLots"][number]) =>
    culprits.some(
      (item) =>
        (item.nodeType === "INGREDIENT_LOT" &&
          item.ingredientLotId === lot.id) ||
        (item.nodeType === "SUPPLIER" && item.supplierId === lot.supplierId) ||
        (item.nodeType === "SOURCE_FACILITY" &&
          item.sourceFacilityId !== null &&
          item.sourceFacilityId === lot.sourceFacilityId),
    );

  return uniqueBy(payload.allocationBatches, batchDishKey)
    .flatMap((link): TraceSampleRoot[] => {
      const key = batchDishKey(link);
      const usedLots = payload.lotUsages
        .filter((usage) => batchDishKey(usage) === key)
        .flatMap((usage) => {
          const lot = lotsById.get(usage.ingredientLotId);
          return lot
            ? [
                {
                  ...lot,
                  quantityUsed: usage.quantityUsed,
                  usageUnit: usage.unit,
                },
              ]
            : [];
        });
      const root = {
        cookingBatchId: link.cookingBatchId,
        batchCode: batchCodes.get(link.cookingBatchId) ?? link.cookingBatchId,
        dishId: link.dishId,
        dishName: link.dishName,
        sample: sampleByKey.get(key) ?? null,
      };
      if (assessments.length) {
        const assessment = assessmentByKey.get(key);
        if (assessment?.status !== "HAS_ISSUE") return [];
        const causal = new Set(assessment.ingredientLotIds);
        return [
          {
            ...root,
            assessment,
            lots: usedLots.filter((lot) => causal.has(lot.id)),
          },
        ];
      }
      const lots = usedLots.filter(markedByCulprit);
      return lots.length ? [{ ...root, assessment: null, lots }] : [];
    })
    .sort(
      byKeys(
        (item) => item.dishName,
        (item) => item.batchCode,
        (item) => batchDishKey(item),
      ),
    );
}

/** Một nút mẫu lưu cho mỗi (mẻ nấu, món), kể cả khi không có mẫu. */
function sampleNode(
  item: { cookingBatchId: string; dishId: string },
  sample: TraceSampleRoot["sample"],
  children: TraceTreeNodeDTO[],
): TraceTreeNodeDTO {
  const status = sample
    ? sample.status === "DISPOSED"
      ? "DISPOSED"
      : "STORED"
    : null;
  return {
    type: "RETAINED_SAMPLE",
    id: sample?.id ?? batchDishKey(item),
    label: status ? RETAINED_SAMPLE_LABELS[status] : "Không có mẫu lưu",
    meta: {
      cookingBatchId: item.cookingBatchId,
      dishId: item.dishId,
      retainedFoodSampleId: sample?.id ?? null,
      sampledAt: sample?.sampledAt ?? null,
    },
    flagged: false,
    hasRetainedSample: sample !== null,
    retainedSampleStatus: status,
    assessmentStatus: null,
    assessmentDescription: null,
    children,
  };
}

function sampleRootNode(
  root: TraceSampleRoot,
  children: TraceTreeNodeDTO[],
): TraceTreeNodeDTO {
  const node = sampleNode(root, root.sample, children);
  return {
    ...node,
    meta: { ...node.meta, batchCode: root.batchCode, dishName: root.dishName },
    flagged: true,
    assessmentStatus: root.assessment?.status ?? null,
    assessmentDescription: root.assessment?.description ?? null,
  };
}

/**
 * FR-009: cây điều tra trước kết quả, dựng từ snapshot của phiếu: lớp học → bữa ăn → món ăn →
 * mẻ nấu → mẫu lưu → lô nguyên liệu. Không có kết luận, NCC hay nguồn cung.
 */
export function buildInvestigationTree(
  payload: TracePayload | null,
  mealNames: ReadonlyMap<string, string> = new Map(),
): TraceTreeNodeDTO[] {
  if (!payload) return [];
  const batchesById = new Map(
    payload.cookingBatches.map((batch) => [batch.id, batch]),
  );
  const lotsById = new Map(payload.ingredientLots.map((lot) => [lot.id, lot]));
  const sampleByKey = new Map(
    payload.retainedSamples.map((item) => [batchDishKey(item), item]),
  );
  type Link = TracePayload["allocationBatches"][number];

  const lotNodes = (key: string): TraceTreeNodeDTO[] =>
    payload.lotUsages
      .filter((usage) => batchDishKey(usage) === key)
      .flatMap((usage): TraceTreeNodeDTO[] => {
        const lot = lotsById.get(usage.ingredientLotId);
        if (!lot) return [];
        return [
          {
            type: "INGREDIENT_LOT",
            id: lot.id,
            label: `${lot.ingredientName} — ${lot.lotCode}`,
            meta: {
              lotCode: lot.lotCode,
              ingredientId: lot.ingredientId,
              ingredientName: lot.ingredientName,
              deliveryId: lot.deliveryId,
              deliveryNo: lot.deliveryNo,
              quantityUsed: usage.quantityUsed,
              unit: usage.unit,
              manufactureDate: lot.manufactureDate,
              expiryDate: lot.expiryDate,
            },
            flagged: false,
            children: [],
          },
        ];
      });

  const batchNode = (links: Link[]): TraceTreeNodeDTO => {
    const [link] = links;
    const batch = batchesById.get(link.cookingBatchId);
    const key = batchDishKey(link);
    return {
      type: "COOKING_BATCH",
      id: link.cookingBatchId,
      label: batch?.batchCode ?? link.cookingBatchId,
      meta: {
        batchCode: batch?.batchCode ?? null,
        status: batch?.status ?? null,
        completedAt: batch?.completedAt ?? null,
      },
      portionCount: roundPortions(
        links.reduce(
          (total, item) => total + toPortionNumber(item.allocatedPortions),
          0,
        ),
      ),
      flagged: false,
      children: [sampleNode(link, sampleByKey.get(key) ?? null, lotNodes(key))],
    };
  };

  const dishNodes = (links: Link[]): TraceTreeNodeDTO[] =>
    groupBy(links, (link) => link.dishId)
      .map((group): TraceTreeNodeDTO => ({
        type: "DISH",
        id: group[0].dishId,
        label: group[0].dishName,
        flagged: false,
        children: groupBy(group, (link) => link.cookingBatchId)
          .map(batchNode)
          .sort(byKeys((node) => node.id)),
      }))
      .sort(
        byKeys(
          (node) => node.label,
          (node) => node.id,
        ),
      );

  return groupBy(payload.allocations, (allocation) => allocation.classId)
    .map((allocations): TraceTreeNodeDTO => {
      const meals = [...allocations]
        .sort(
          byKeys(
            (item) => item.mealDate,
            (item) => item.mealType,
            (item) => item.id,
          ),
        )
        .map((allocation) => ({
          allocation,
          links: payload.allocationBatches.filter(
            (link) => link.mealAllocationId === allocation.id,
          ),
        }));
      return {
        type: "CLASS",
        id: allocations[0].classId,
        label: allocations[0].className,
        portionCount: roundPortions(
          meals.reduce(
            (total, meal) =>
              total +
              computeAllocationExposedPortions(
                meal.links,
                meal.allocation.totalPortions,
              ),
            0,
          ),
        ),
        flagged: false,
        children: meals.map(({ allocation, links }): TraceTreeNodeDTO => {
          const { mealDate, mealType } = allocation;
          const mealName =
            mealNames.get(mealNameKey(payload.incident.schoolId, mealType)) ??
            null;
          return {
            type: "MEAL",
            id: allocation.id,
            label: `${mealName ?? mealType} (${mealDate})`,
            meta: {
              dailyMealPortionId: allocation.dailyMealPortionId,
              mealDate,
              mealType,
              mealName,
              distributedAt: allocation.distributedAt,
              totalPortions: allocation.totalPortions,
            },
            flagged: false,
            children: dishNodes(links),
          };
        }),
      };
    })
    .sort(
      byKeys(
        (node) => node.label,
        (node) => node.id,
      ),
    );
}

/**
 * FR-004: mẫu lưu → mẻ nấu → món ăn → bữa ăn → lớp học. Lớp là hợp của suất ăn trong snapshot
 * (`reported`) và mọi suất đã phát nhận món từ cùng mẻ; trùng suất ăn thì lấy theo snapshot.
 */
export function buildAffectedClassTree(
  payload: TracePayload | null,
  roots: readonly TraceSampleRoot[],
  servings: readonly TraceTreeServingInput[],
  mealNames: ReadonlyMap<string, string> = new Map(),
): TraceTreeNodeDTO[] {
  if (!payload) return [];
  const allocationsById = new Map(
    payload.allocations.map((allocation) => [allocation.id, allocation]),
  );
  const reportedServings = payload.allocationBatches.flatMap(
    (link): TraceTreeServingInput[] => {
      const allocation = allocationsById.get(link.mealAllocationId);
      return allocation
        ? [
            {
              ...link,
              classId: allocation.classId,
              className: allocation.className,
              mealDate: allocation.mealDate,
              mealType: allocation.mealType,
            },
          ]
        : [];
    },
  );
  const allServings = uniqueBy(
    [...reportedServings, ...servings],
    (item) => `${item.mealAllocationId}:${batchDishKey(item)}`,
  );

  return roots.map((root) => {
    const received = allServings
      .filter((item) => batchDishKey(item) === batchDishKey(root))
      .sort(
        byKeys(
          (item) => item.mealDate,
          (item) => item.mealType,
          (item) => item.className,
          (item) => item.classId,
        ),
      );
    const mealNodes = groupBy(
      received,
      (item) => `${item.mealDate}:${item.mealType}`,
    ).map((group): TraceTreeNodeDTO => {
      const { mealDate, mealType } = group[0];
      const mealName =
        mealNames.get(mealNameKey(payload.incident.schoolId, mealType)) ?? null;
      return {
        type: "MEAL",
        id: `${mealDate}:${mealType}`,
        label: `${mealName ?? mealType} (${mealDate})`,
        meta: { mealDate, mealType, mealName },
        flagged: false,
        children: group.map((item) => ({
          type: "CLASS",
          id: item.classId,
          label: item.className,
          portionCount: toPortionNumber(item.allocatedPortions.toString()),
          reported: allocationsById.has(item.mealAllocationId),
          flagged: false,
          children: [],
        })),
      };
    });
    return sampleRootNode(root, [
      {
        type: "COOKING_BATCH",
        id: root.cookingBatchId,
        label: root.batchCode,
        flagged: false,
        children: [
          {
            type: "DISH",
            id: root.dishId,
            label: root.dishName,
            flagged: false,
            children: mealNodes,
          },
        ],
      },
    ]);
  });
}

/**
 * FR-005: mẫu lưu → nguyên liệu → nhà cung cấp → nguồn cung, dựng từ `root.lots`. Mã lô là thông tin
 * trên nút nguyên liệu và NCC.
 */
export function buildViolatingLotTree(
  payload: TracePayload | null,
  roots: readonly TraceSampleRoot[],
  options: {
    culprits?: readonly TraceTreeCulpritInput[];
    /** Phiếu có xác nhận mẫu lưu: kết luận nằm ở mẫu và lô, không đánh dấu NCC hay nguồn cung. */
    hasAssessments?: boolean;
    suspendedSupplierIds?: ReadonlySet<string>;
    suspendedSourceFacilityIds?: ReadonlySet<string>;
  },
): TraceTreeNodeDTO[] {
  if (!payload) return [];
  const marked = options.hasAssessments ? [] : (options.culprits ?? []);
  const suppliersById = new Map(
    payload.suppliers.map((supplier) => [supplier.id, supplier]),
  );
  const sourcesById = new Map(
    payload.sourceFacilities.map((facility) => [facility.id, facility]),
  );
  const byLabel = byKeys<TraceTreeNodeDTO>(
    (node) => node.label,
    (node) => node.id,
  );
  const mapLots = (lots: TraceSampleRoot["lots"]): TraceTreeLotDTO[] =>
    lots
      .map((lot) => ({
        id: lot.id,
        lotCode: lot.lotCode,
        quantityUsed: lot.quantityUsed,
        unit: lot.usageUnit,
        expiryDate: lot.expiryDate,
      }))
      .sort(
        byKeys(
          (lot) => lot.lotCode,
          (lot) => lot.id,
        ),
      );

  const sourceNodes = (lots: TraceSampleRoot["lots"]): TraceTreeNodeDTO[] =>
    uniqueBy(
      lots.flatMap((lot) => {
        const facility = lot.sourceFacilityId
          ? sourcesById.get(lot.sourceFacilityId)
          : undefined;
        return facility ? [facility] : [];
      }),
      (facility) => facility.id,
    )
      .map((facility): TraceTreeNodeDTO => ({
        type: "SOURCE_FACILITY",
        id: facility.id,
        label: facility.facilityCode
          ? `${facility.name} (${facility.facilityCode})`
          : facility.name,
        meta: {
          facilityCode: facility.facilityCode,
          supplierId: facility.supplierId,
        },
        flagged: marked.some(
          (item) =>
            item.nodeType === "SOURCE_FACILITY" &&
            item.sourceFacilityId === facility.id,
        ),
        suspended:
          options.suspendedSourceFacilityIds?.has(facility.id) ?? false,
        children: [],
      }))
      .sort(byLabel);

  const supplierNodes = (lots: TraceSampleRoot["lots"]): TraceTreeNodeDTO[] =>
    groupBy(lots, (lot) => lot.supplierId)
      .flatMap((group): TraceTreeNodeDTO[] => {
        const supplier = suppliersById.get(group[0].supplierId);
        if (!supplier) return [];
        return [
          {
            type: "SUPPLIER",
            id: supplier.id,
            label: supplier.name,
            lots: mapLots(group),
            flagged: marked.some(
              (item) =>
                item.nodeType === "SUPPLIER" && item.supplierId === supplier.id,
            ),
            suspended: options.suspendedSupplierIds?.has(supplier.id) ?? false,
            children: sourceNodes(group),
          },
        ];
      })
      .sort(byLabel);

  return roots.map((root) =>
    sampleRootNode(
      root,
      groupBy(root.lots, (lot) => lot.ingredientId)
        .map((group): TraceTreeNodeDTO => ({
          type: "INGREDIENT",
          id: group[0].ingredientId,
          label: group[0].ingredientName,
          lots: mapLots(group),
          flagged: true,
          children: supplierNodes(group),
        }))
        .sort(byLabel),
    ),
  );
}

export interface SnapshotIncidentLotSeed {
  lotCode: string;
  ingredientId: string;
  supplierId: string;
  sourceFacilityId: string | null;
  deliveryDate: string | null;
}

/**
 * specs/update-tree-map (FR-004): lô được kết luận là nguyên nhân. Hồ sơ cũ chỉ đánh dấu NCC hoặc
 * nguồn cung (không đánh dấu lô) thì lấy các lô của đối tượng đó.
 */
export function selectCausalLots<
  T extends { id: string; supplierId: string; sourceFacilityId: string | null },
>(lots: readonly T[], culprits: readonly TraceTreeCulpritInput[]): T[] {
  const idsOf = (key: "ingredientLotId" | "supplierId" | "sourceFacilityId") =>
    new Set(culprits.flatMap((item) => (item[key] ? [item[key]] : [])));
  const lotIds = idsOf("ingredientLotId");
  if (lotIds.size) return lots.filter((lot) => lotIds.has(lot.id));
  const supplierIds = idsOf("supplierId");
  const sourceIds = idsOf("sourceFacilityId");
  return lots.filter(
    (lot) =>
      supplierIds.has(lot.supplierId) ||
      (lot.sourceFacilityId !== null && sourceIds.has(lot.sourceFacilityId)),
  );
}

/**
 * GĐ2 (FR-208, D12): Hàm thuần phân loại các trường liên đới trên toàn hệ thống theo 3 mức ưu tiên giảm dần:
 * 1. `SAME_LOT`: khớp `(supplierId, ingredientId, lotCode)` (và khớp `sourceFacilityId` nếu lô sự cố có nguồn cung).
 * 2. `SAME_SOURCE_SAME_DAY`: cùng `sourceFacilityId` trong cùng ngày giao (Asia/Ho_Chi_Minh).
 * 3. `SAME_SUPPLIER_SAME_DAY`: cùng `supplierId` trong cùng ngày giao (Asia/Ho_Chi_Minh).
 * Mỗi trường xuất hiện tối đa 1 lần với mức hẹp nhất (`matchLevel`).
 * specs/update-tree-map: `incidentLots` chỉ gồm lô được kết luận là nguyên nhân (`selectCausalLots`).
 */
export function classifyRelatedSchools(
  incidentSchoolId: string,
  incidentLots: readonly SnapshotIncidentLotSeed[],
  candidates: readonly RelatedSchoolDeliveryItemRow[],
  alertStats: readonly SchoolAlertStatRow[] = [],
): RelatedSchoolItemDTO[] {
  if (!incidentLots.length || !candidates.length) return [];

  const sourceDayKeys = new Set<string>();
  const supplierDayKeys = new Set<string>();
  for (const lot of incidentLots) {
    if (lot.deliveryDate) {
      if (lot.sourceFacilityId) {
        sourceDayKeys.add(`${lot.sourceFacilityId}|${lot.deliveryDate}`);
      }
      supplierDayKeys.add(`${lot.supplierId}|${lot.deliveryDate}`);
    }
  }

  const statsBySchool = new Map(
    alertStats.map((stat) => [stat.targetSchoolId, stat]),
  );

  type Bucket = {
    schoolId: string;
    schoolName: string;
    wardName: string | null;
    provinceName: string | null;
    matchLevel: RelatedSchoolMatchLevelDTO;
    ingredients: Set<string>;
    lots: Set<string>;
    suppliers: Set<string>;
    sourceFacilities: Set<string>;
  };

  const buckets = new Map<string, Bucket>();

  const ensureBucket = (
    item: RelatedSchoolDeliveryItemRow,
    level: RelatedSchoolMatchLevelDTO,
  ): Bucket => {
    const school = item.Delivery.School;
    const existing = buckets.get(school.id);
    if (existing) {
      if (
        MATCH_LEVEL_PRIORITY[level] < MATCH_LEVEL_PRIORITY[existing.matchLevel]
      ) {
        existing.matchLevel = level;
      }
      return existing;
    }
    const wardName = school.location?.name ?? null;
    const provinceName =
      school.location?.parent?.parent?.name ??
      school.location?.parent?.name ??
      null;
    const bucket: Bucket = {
      schoolId: school.id,
      schoolName: school.name,
      wardName,
      provinceName,
      matchLevel: level,
      ingredients: new Set(),
      lots: new Set(),
      suppliers: new Set(),
      sourceFacilities: new Set(),
    };
    buckets.set(school.id, bucket);
    return bucket;
  };

  for (const item of candidates) {
    const delivery = item.Delivery;
    if (delivery.schoolId === incidentSchoolId) continue;
    const deliveryDay = vietnamDateKey(
      delivery.receivedAt ?? delivery.arrivedAt ?? delivery.createdAt,
    );
    const ingredientName = item.ingredientNameSnapshot ?? item.Ingredient.name;
    const supplierName = delivery.Supplier.name;

    // 1. Kiểm tra SAME_LOT trên từng IngredientLot của dòng giao hàng
    let matchedAnyLot = false;
    for (const lot of item.ingredientLots) {
      const effectiveSourceId = lot.sourceFacilityId ?? item.sourceFacilityId;
      const matched = incidentLots.some(
        (seed) =>
          seed.supplierId === delivery.supplierId &&
          seed.ingredientId === item.ingredientId &&
          seed.lotCode === lot.lotCode &&
          (seed.sourceFacilityId === null ||
            seed.sourceFacilityId === effectiveSourceId),
      );
      if (matched) {
        matchedAnyLot = true;
        const bucket = ensureBucket(item, "SAME_LOT");
        bucket.ingredients.add(ingredientName);
        bucket.lots.add(lot.lotCode);
        bucket.suppliers.add(supplierName);
        const sfName =
          lot.SourceFacility?.name ??
          item.SourceFacility?.name ??
          item.sourceFacilityNameSnapshot;
        if (sfName) bucket.sourceFacilities.add(sfName);
      }
    }

    // 2. Kiểm tra SAME_SOURCE_SAME_DAY
    const candidateSourceIds = new Map<string, string | null>();
    if (item.sourceFacilityId) {
      candidateSourceIds.set(
        item.sourceFacilityId,
        item.SourceFacility?.name ?? item.sourceFacilityNameSnapshot ?? null,
      );
    }
    for (const lot of item.ingredientLots) {
      if (lot.sourceFacilityId) {
        candidateSourceIds.set(
          lot.sourceFacilityId,
          lot.SourceFacility?.name ??
            item.SourceFacility?.name ??
            item.sourceFacilityNameSnapshot ??
            null,
        );
      }
    }

    let matchedSameSource = false;
    for (const [sfId, sfName] of candidateSourceIds.entries()) {
      if (sourceDayKeys.has(`${sfId}|${deliveryDay}`)) {
        matchedSameSource = true;
        const bucket = ensureBucket(item, "SAME_SOURCE_SAME_DAY");
        bucket.ingredients.add(ingredientName);
        bucket.suppliers.add(supplierName);
        if (sfName) bucket.sourceFacilities.add(sfName);
        for (const lot of item.ingredientLots) {
          if ((lot.sourceFacilityId ?? item.sourceFacilityId) === sfId) {
            bucket.lots.add(lot.lotCode);
          }
        }
      }
    }

    // 3. Kiểm tra SAME_SUPPLIER_SAME_DAY
    if (
      !matchedAnyLot &&
      !matchedSameSource &&
      supplierDayKeys.has(`${delivery.supplierId}|${deliveryDay}`)
    ) {
      const bucket = ensureBucket(item, "SAME_SUPPLIER_SAME_DAY");
      bucket.ingredients.add(ingredientName);
      bucket.suppliers.add(supplierName);
      const sfName =
        item.SourceFacility?.name ?? item.sourceFacilityNameSnapshot;
      if (sfName) bucket.sourceFacilities.add(sfName);
      for (const lot of item.ingredientLots) {
        bucket.lots.add(lot.lotCode);
      }
    }
  }

  return [...buckets.values()]
    .sort((left, right) => {
      const diff =
        MATCH_LEVEL_PRIORITY[left.matchLevel] -
        MATCH_LEVEL_PRIORITY[right.matchLevel];
      if (diff !== 0) return diff;
      if (left.schoolName !== right.schoolName) {
        return left.schoolName < right.schoolName ? -1 : 1;
      }
      return left.schoolId < right.schoolId ? -1 : 1;
    })
    .map((bucket) => {
      const stat = statsBySchool.get(bucket.schoolId);
      return {
        schoolId: bucket.schoolId,
        schoolName: bucket.schoolName,
        wardName: bucket.wardName,
        provinceName: bucket.provinceName,
        matchLevel: bucket.matchLevel,
        matchedIngredients: [...bucket.ingredients].sort(),
        matchedLots: [...bucket.lots].sort(),
        matchedSuppliers: [...bucket.suppliers].sort(),
        matchedSourceFacilities: [...bucket.sourceFacilities].sort(),
        alertCount: stat?.alertCount ?? 0,
        lastAlertedAt: stat?.lastAlertedAt?.toISOString() ?? null,
      };
    });
}

/** Tạo nội dung email cảnh báo trường liên đới (D13): TUYỆT ĐỐI không nêu tên trường nguồn, mã phiếu sự cố hay học sinh. */
export function renderSchoolAlertEmail(input: {
  recipientName: string;
  alertCode: string;
  matchLevel: RelatedSchoolMatchLevelDTO;
  matchedIngredients: readonly string[];
  matchedLots: readonly string[];
  matchedSuppliers: readonly string[];
  matchedSourceFacilities: readonly string[];
  message: string;
}): { subject: string; html: string; text: string } {
  const subject = `[FoodPrint] Cảnh báo an toàn thực phẩm khẩn (${input.alertCode})`;
  const fields: { label: string; value: string; block?: boolean }[] = [
    { label: "Mã cảnh báo", value: input.alertCode },
    { label: "Mức độ liên quan", value: MATCH_LEVEL_LABELS[input.matchLevel] },
  ];
  if (input.matchedIngredients.length) {
    fields.push({
      label: "Nguyên liệu liên quan",
      value: input.matchedIngredients.join(", "),
    });
  }
  if (input.matchedLots.length) {
    fields.push({
      label: "Mã lô liên quan",
      value: input.matchedLots.join(", "),
    });
  }
  if (input.matchedSuppliers.length) {
    fields.push({
      label: "Nhà cung cấp liên quan",
      value: input.matchedSuppliers.join(", "),
    });
  }
  if (input.matchedSourceFacilities.length) {
    fields.push({
      label: "Cơ sở nguồn cung liên quan",
      value: input.matchedSourceFacilities.join(", "),
    });
  }
  fields.push({
    label: "Nội dung cảnh báo từ cơ quan ATTP",
    value: input.message,
    block: true,
  });

  const { html, text } = renderLetterEmail(
    {
      title: subject,
      preheader: `Cảnh báo ATTP ${input.alertCode}: ${MATCH_LEVEL_LABELS[input.matchLevel]}`,
      greeting: `Kính gửi ${input.recipientName},`,
      intro: [
        "Cơ quan quản lý An toàn thực phẩm vừa phát hành cảnh báo liên quan tới nguồn cung nguyên liệu đang có trong hệ thống của nhà trường. Đề nghị Ban Giám hiệu khẩn trương kiểm tra kho, tạm ngưng sử dụng các lô liên quan (nếu còn tồn) và phối hợp xử lý theo hướng dẫn.",
      ],
      fields,
      // BGH xem cảnh báo ở tab "Cảnh báo từ ATTP" của trang sự cố trường (BUG-17).
      action: appAction(
        "Xem danh sách cảnh báo",
        "/school/incidents?tab=alerts",
      ),
      outro: [
        "Đây là thông báo cảnh báo phòng ngừa nhằm bảo đảm an toàn bữa ăn học đường.",
      ],
    },
    { logoUrl: readEmailLogoUrl() },
  );

  return { subject, html, text };
}

// ---- Mappers ----

function mapCulprit(row: IncidentCulpritRow): FoodSafetyIncidentCulpritDTO {
  return {
    id: row.id,
    nodeType: row.nodeType,
    ingredientLotId: row.ingredientLotId,
    supplierId: row.supplierId,
    sourceFacilityId: row.sourceFacilityId,
    note: row.note,
    markedAt: row.markedAt.toISOString(),
  };
}

function resolveClasses(row: {
  classes?: readonly { Class: { id: string; name: string } }[];
  ReportedClass?: { id: string; name: string } | null;
}): FoodSafetyIncidentClassDTO[] {
  if (row.classes && row.classes.length > 0) {
    return row.classes.map((item) => ({
      id: item.Class.id,
      name: item.Class.name,
    }));
  }
  if (row.ReportedClass) {
    return [{ id: row.ReportedClass.id, name: row.ReportedClass.name }];
  }
  return [];
}

function resolveExposedPortionCount(
  allocations?: readonly {
    MealAllocation: {
      DailyMealPortion: { totalPortions: number };
      mealAllocationBatches?: readonly {
        dishId: string;
        allocatedPortions: string | number | { toString(): string };
      }[];
    };
  }[],
): number {
  if (!allocations || !allocations.length) return 0;
  let total = 0;
  for (const link of allocations) {
    total += computeAllocationExposedPortions(
      link.MealAllocation.mealAllocationBatches ?? [],
      link.MealAllocation.DailyMealPortion.totalPortions,
    );
  }
  return Math.round(total * 100) / 100;
}

function resolveActorOrgType(
  actorUser: {
    schoolId?: string | null;
    supplierId?: string | null;
    communeFoodSafetyUnitId?: string | null;
  } | null,
): string | null {
  if (!actorUser) return null;
  if (actorUser.schoolId) return "SCHOOL";
  if (actorUser.supplierId) return "SUPPLIER";
  if (actorUser.communeFoodSafetyUnitId) return "AUTHORITY";
  return "SYSTEM";
}

function mapSnapshotSummary(
  row: Omit<TraceSnapshotRow, "incidentId" | "payload">,
): FoodSafetyIncidentTraceSnapshotSummaryDTO {
  return {
    id: row.id,
    version: row.version,
    completeness: row.completeness,
    missingReasons: row.missingReasons as TraceMissingReasonDTO[],
    payloadVersion: row.payloadVersion,
    hashAlgorithm: row.hashAlgorithm,
    payloadHash: row.payloadHash,
    createdAt: row.createdAt.toISOString(),
    createdBy: row.createdByUser,
  };
}

function mapSnapshot(
  row: IncidentTraceSnapshotRow,
  payload: TracePayloadV1DTO | TracePayloadV2DTO,
  names: ReadonlyMap<string, string>,
): FoodSafetyIncidentTraceSnapshotDTO {
  const withName = <T extends { mealType: string }>(meal: T) => ({
    ...meal,
    mealName:
      names.get(mealNameKey(payload.incident.schoolId, meal.mealType)) ?? null,
  });
  // specs/update-tree-map (FR-003): chỉ nêu NCC, nguồn cung đã được kết luận là nguyên nhân.
  const culprits = hasInspectionResult(row.Incident.status)
    ? row.Incident.culprits
    : [];
  return {
    ...mapSnapshotSummary(row),
    incidentId: row.incidentId,
    payload: {
      ...payload,
      suppliers: payload.suppliers.filter((item) =>
        culprits.some((culprit) => culprit.supplierId === item.id),
      ),
      sourceFacilities: payload.sourceFacilities.filter((item) =>
        culprits.some((culprit) => culprit.sourceFacilityId === item.id),
      ),
      allocations: payload.allocations.map(withName),
      cookingBatches: payload.cookingBatches.map(withName),
    },
    hashMatches: hashTracePayload(row.payload) === row.payloadHash,
  };
}

function mapListItem(
  row: FoodSafetyIncidentListRow,
): FoodSafetyIncidentListItemDTO {
  const visible = hasInspectionResult(row.status);
  return {
    id: row.id,
    code: row.code,
    schoolId: row.schoolId,
    reportedByUserId: row.reportedByUserId,
    title: row.title,
    description: row.description,
    status: row.status,
    source: row.source,
    reportedSymptomaticCount: row.reportedSymptomaticCount,
    exposedPortionCount: resolveExposedPortionCount(
      row.foodSafetyIncidentAllocations,
    ),
    classes: resolveClasses(row),
    culprits: visible ? (row.culprits ?? []).map(mapCulprit) : [],
    recipientCommuneFoodSafetyUnitId: row.recipientCommuneFoodSafetyUnitId,
    occurredAt: iso(row.occurredAt),
    resolvedAt: iso(row.resolvedAt),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function mapAttachment(
  row: IncidentAttachmentRow,
  storage: Pick<EvidenceStorage, "url">,
): FoodSafetyIncidentAttachmentDTO {
  return {
    id: row.id,
    stage: row.stage,
    fileName: row.originalFilename,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    createdAt: row.createdAt.toISOString(),
    url: signedEvidenceUrl(storage, row.storagePublicId),
  };
}

/** File cấp hồ sơ theo projection: người báo chỉ REPORT (chốt 2026-11-25), đầy đủ thêm SCHOOL_REVIEW. */
function mapIncidentAttachments(
  rows: readonly IncidentAttachmentRow[],
  stages: readonly IncidentAttachmentRow["stage"][],
  storage: Pick<EvidenceStorage, "url">,
): FoodSafetyIncidentAttachmentDTO[] {
  return rows
    .filter((row) => stages.includes(row.stage))
    .map((row) => mapAttachment(row, storage));
}

function mapInspectionCore(
  inspection: FoodSafetyIncidentDetailRow["inspections"][number],
  attachments: readonly IncidentAttachmentRow[],
  storage: Pick<EvidenceStorage, "url">,
  hasResult: boolean,
) {
  return {
    id: inspection.id,
    status: inspection.status,
    scheduledAt: inspection.scheduledAt.toISOString(),
    completedAt: iso(inspection.completedAt),
    resultSummary: inspection.resultSummary,
    overallConclusion: inspection.overallConclusion,
    findings: hasResult
      ? inspection.findings.map((finding) => ({
          supplier: finding.Supplier,
          finding: finding.finding,
          evidenceNote: finding.evidenceNote,
        }))
      : [],
    attachments: attachments
      .filter(
        (file) =>
          file.stage === "INSPECTION_RESULT" &&
          file.inspectionId === inspection.id,
      )
      .map((file) => mapAttachment(file, storage)),
  };
}

function mapReporterDetail(
  row: FoodSafetyIncidentDetailRow,
  storage: Pick<EvidenceStorage, "url">,
): FoodSafetyIncidentReporterDetailDTO {
  const visible = hasInspectionResult(row.status);
  return {
    view: "REPORTER",
    id: row.id,
    code: row.code,
    title: row.title,
    description: row.description,
    status: row.status,
    source: row.source,
    reportedSymptomaticCount: row.reportedSymptomaticCount,
    exposedPortionCount: resolveExposedPortionCount(
      row.foodSafetyIncidentAllocations,
    ),
    symptomDescription: row.symptomDescription,
    occurredAt: iso(row.occurredAt),
    reportedClass: row.ReportedClass,
    classes: resolveClasses(row),
    culprits: visible ? (row.culprits ?? []).map(mapCulprit) : [],
    cancellationReason: row.cancellationReason,
    cancellationNote: row.cancellationNote,
    histories: row.statusHistories.map((history) => ({
      fromStatus: history.fromStatus,
      toStatus: history.toStatus,
      actorName: history.actorUser?.fullName ?? null,
      actorOrgType: resolveActorOrgType(history.actorUser),
      createdAt: history.createdAt.toISOString(),
    })),
    inspections: row.inspections.map((inspection) => ({
      ...mapInspectionCore(
        inspection,
        row.attachments,
        storage,
        hasInspectionResult(row.status),
      ),
      recordedBy: inspection.recordedByUser
        ? {
            fullName: inspection.recordedByUser.fullName,
            roleCode: inspection.recordedByUser.roleCode,
          }
        : null,
    })),
    attachments: mapIncidentAttachments(row.attachments, ["REPORT"], storage),
    allowedActions: [],
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function mapFullDetail(
  row: FoodSafetyIncidentDetailRow,
  principal: AuthPrincipal,
  storage: Pick<EvidenceStorage, "url">,
): FoodSafetyIncidentFullDetailDTO {
  const base = mapReporterDetail(row, storage);
  return {
    ...base,
    view: "FULL",
    attachments: mapIncidentAttachments(
      row.attachments,
      ["REPORT", "SCHOOL_REVIEW"],
      storage,
    ),
    school: row.School,
    reportedBy: row.User,
    reportedRoleCode: row.reportedRoleCode,
    preliminaryAssessment: row.schoolPreliminaryAssessment,
    preliminaryNote: row.schoolPreliminaryNote,
    reviewedBy: row.SchoolReviewedBy,
    reviewedAt: iso(row.schoolReviewedAt),
    recipientUnit: row.RecipientUnit,
    resolvedAt: iso(row.resolvedAt),
    forwardings: row.foodSafetyReportForwardings.map((forwarding) => ({
      id: forwarding.id,
      recipientCommuneFoodSafetyUnitId:
        forwarding.recipientCommuneFoodSafetyUnitId,
      recipientOrganization: forwarding.recipientOrganization,
      status: forwarding.status,
      forwardedAt: iso(forwarding.forwardedAt),
      receivedAt: iso(forwarding.receivedAt),
      createdAt: forwarding.createdAt.toISOString(),
      traceSnapshotVersion: forwarding.TraceSnapshot?.version ?? null,
    })),
    traceCompleteness: row.traceCompleteness,
    traceSnapshots: row.traceSnapshots.map(mapSnapshotSummary),
    allocations: row.foodSafetyIncidentAllocations.map((link) => ({
      mealAllocationId: link.mealAllocationId,
      mealDate: isoDate(link.MealAllocation.DailyMealPortion.mealDate),
      mealType: mealCodeOf(link.MealAllocation.DailyMealPortion),
      mealName: link.MealAllocation.DailyMealPortion.schoolMeal.name ?? null,
      classId: link.MealAllocation.DailyMealPortion.Class.id,
      className: link.MealAllocation.DailyMealPortion.Class.name,
    })),
    histories: row.statusHistories.map((history) => ({
      fromStatus: history.fromStatus,
      toStatus: history.toStatus,
      actorName: history.actorUser?.fullName ?? null,
      actorOrgType: resolveActorOrgType(history.actorUser),
      createdAt: history.createdAt.toISOString(),
      note: history.note,
      actor:
        history.actorUser && history.actorRoleCode
          ? {
              id: history.actorUser.id,
              fullName: history.actorUser.fullName,
              roleCode: history.actorRoleCode,
            }
          : null,
    })),
    inspections: row.inspections.map((inspection) => ({
      ...mapInspectionCore(
        inspection,
        row.attachments,
        storage,
        hasInspectionResult(row.status),
      ),
      ...parseInspectionTeam(inspection.teamDescription),
      createdAt: inspection.createdAt.toISOString(),
      createdBy: inspection.createdByUser,
      recordedBy: inspection.recordedByUser,
    })),
    allowedActions: allowedIncidentActions(
      principal,
      row.status,
      row.recipientCommuneFoodSafetyUnitId,
    ),
  };
}

function mapDetail(
  row: FoodSafetyIncidentDetailRow,
  principal: AuthPrincipal,
  storage: Pick<EvidenceStorage, "url">,
): FoodSafetyIncidentDetailResponseDTO {
  return isReporterView(principal)
    ? mapReporterDetail(row, storage)
    : mapFullDetail(row, principal, storage);
}

function mapMealOption(
  row: MealOptionCandidateRow,
): FoodSafetyIncidentMealOptionDTO {
  return {
    mealAllocationId: row.id,
    dailyMealPortionId: row.dailyMealPortionId,
    classId: row.DailyMealPortion.Class.id,
    className: row.DailyMealPortion.Class.name,
    mealDate: isoDate(row.DailyMealPortion.mealDate),
    mealType: row.DailyMealPortion.schoolMeal.code,
    mealName: row.DailyMealPortion.schoolMeal.name ?? null,
    allocationStatus: row.status as "DISTRIBUTED" | "FINALIZED",
    distributedAt: iso(row.distributedAt),
    totalPortions: row.DailyMealPortion.totalPortions,
    dishes: row.mealAllocationBatches.map((batch) => ({
      dishId: batch.dishId,
      dishName: batch.CookingBatchDish.Dish.name,
      cookingBatchId: batch.cookingBatchId,
      allocatedPortions: toPortionNumber(batch.allocatedPortions.toString()),
    })),
  };
}

const actorOf = (actor: AuthPrincipal): IncidentActor => ({
  id: actor.id,
  roleCode: actor.role,
});

const hashEmail = (email: string) =>
  createHash("sha256")
    .update(email.trim().toLowerCase())
    .digest("hex")
    .slice(0, 16);

export function createFoodSafetyIncidentService(
  repository: FoodSafetyIncidentRepository = createFoodSafetyIncidentRepository(),
  connect: () => Promise<PrismaClient> = getPrisma,
  now = () => new Date(),
  storage: EvidenceStorage = cloudinaryEvidenceStorage,
) {
  const database = () => databaseOperation(() => connect());

  /** PR-G: upload trước transaction (transaction có thể thử lại), lỗi sau upload ⇒ xóa file. */
  const withEvidence = <T>(
    files: Parameters<typeof withStoredEvidence>[1],
    principal: AuthPrincipal,
    run: Parameters<typeof withStoredEvidence<T>>[3],
  ) =>
    withStoredEvidence(
      storage,
      files,
      principal.id,
      run,
      "food-safety-incidents",
    );

  async function readDetail(
    tx: Tx,
    id: string,
  ): Promise<FoodSafetyIncidentDetailRow> {
    const row = await repository.findDetail(tx, id, {});
    if (!row)
      throw new HttpError(503, "Chưa tải được hồ sơ. Vui lòng thử lại.");
    return row;
  }

  function assertOccurredAt(occurredAt: Date, at: Date) {
    if (occurredAt.getTime() > at.getTime() + MAX_FUTURE_OCCURRED_AT_MS)
      throw new RequestValidationError([
        {
          field: "occurredAt",
          message: "Thời điểm xảy ra không được ở tương lai quá 5 phút",
        },
      ]);
  }

  /** FR-004/FR-006: đơn vị ATTP nhận suy ra từ phường/xã của trường; thiếu → 409, không đổi gì. */
  async function resolveRecipient(
    tx: Tx,
    schoolId: string,
  ): Promise<IncidentRecipient> {
    const locationId = await repository.findSchoolLocationId(tx, schoolId);
    if (!locationId) throw new HttpError(409, "Trường chưa được gắn phường/xã");
    const unit = await repository.findRecipientUnit(tx, locationId);
    if (!unit)
      throw new HttpError(
        409,
        "Phường/xã của trường chưa có đơn vị ATTP đang hoạt động",
      );
    const officer = await repository.findUnitOfficer(tx, unit.id);
    if (!officer)
      throw new HttpError(409, "Đơn vị ATTP chưa có cán bộ đang hoạt động");
    return { unitId: unit.id, unitName: unit.name, officerId: officer.id };
  }

  /** GĐ1 (Q2): xác thực tập lớp active thuộc trường; GVCN chỉ được chọn lớp mình đang chủ nhiệm. */
  async function validateClasses(
    db: Pick<Tx, "class" | "classHomeroomAssignment">,
    actor: AuthPrincipal,
    schoolId: string,
    classIds: readonly string[],
    at: Date,
  ): Promise<void> {
    const activeClasses = await repository.findActiveClasses(
      db,
      classIds,
      schoolId,
    );
    if (activeClasses.length !== classIds.length) {
      throw new HttpError(
        404,
        "Không tìm thấy lớp đang hoạt động trong trường",
      );
    }
    if (actor.role === ROLES.HOMEROOM_TEACHER) {
      const homeroomIds = await repository.findCurrentHomeroomClassIds(
        db,
        classIds,
        actor.id,
        at,
      );
      if (homeroomIds.length !== classIds.length) {
        throw new HttpError(403, "GVCN chỉ báo cáo cho lớp mình chủ nhiệm");
      }
    }
  }

  /** GĐ1 (D3): xác thực tập `mealSelections` hợp lệ cho `classIds` trong 24 giờ trước `occurredAt`. */
  async function validateMealSelections(
    tx: Tx,
    schoolId: string,
    classIds: readonly string[],
    mealSelections: readonly string[],
    occurredAt: Date,
  ): Promise<void> {
    const { fromMealDate, toMealDate } = mealDateQueryBounds(occurredAt);
    const candidates = await repository.findMealAllocationCandidates(tx, {
      schoolId,
      classIds,
      fromMealDate,
      toMealDate,
      mealAllocationIds: mealSelections,
    });
    const validIds = new Set(
      candidates
        .filter((row) =>
          isMealWithin24HoursBefore(
            resolveMealEventTime({
              distributedAt: row.distributedAt,
              mealDate: row.DailyMealPortion.mealDate,
              servingStart: row.DailyMealPortion.schoolMeal.servingStart,
              servingEnd: row.DailyMealPortion.schoolMeal.servingEnd,
              createdAt: row.createdAt,
            }),
            occurredAt,
          ),
        )
        .map((row) => row.id),
    );
    if (mealSelections.some((id) => !validIds.has(id))) {
      throw new HttpError(
        400,
        "Danh sách bữa ăn nghi ngờ chứa bữa không hợp lệ, chưa phân bổ hoặc nằm ngoài cửa sổ 24 giờ trước thời điểm xảy ra",
      );
    }
  }

  /** Thao tác của BGH trên một hồ sơ: nạp lại actor, khóa dòng, kiểm tra phạm vi trường. */
  async function boardAction<T>(
    id: string,
    principal: AuthPrincipal,
    permission: string,
    run: (
      tx: Tx,
      actor: AuthPrincipal,
      target: FoodSafetyIncidentTarget,
      schoolId: string,
      at: Date,
    ) => Promise<T>,
  ): Promise<T> {
    if (!isBoard(principal)) throw new HttpError(403, ONLY_BOARD);
    return withSchoolTransaction(
      await database(),
      principal,
      permission,
      async (tx, actor, schoolId) => {
        if (!isBoard(actor)) throw new HttpError(403, ONLY_BOARD);
        await repository.lockIncident(tx, id);
        const target = await repository.findTarget(tx, id, schoolId);
        if (!target) throw new HttpError(404, NOT_FOUND);
        return run(tx, actor, target, schoolId, now());
      },
    );
  }

  /** FR-004: snapshot phiên bản kế tiếp trong transaction đang khóa dòng hồ sơ. */
  async function takeSnapshot(
    tx: Tx,
    incident: { id: string; code: string | null; schoolId: string },
    actorId: string,
    at: Date,
    syncIncidentCompleteness = true,
  ): Promise<{ id: string; version: number }> {
    const draft = buildTraceSnapshot(
      incident,
      await repository.findTraceSource(tx, incident.id),
      await repository.findSnapshotEvidence(tx, incident.id),
    );
    const version = await repository.nextSnapshotVersion(tx, incident.id);
    const snapshotId = await repository.createSnapshot(tx, version, {
      incidentId: incident.id,
      completeness: draft.completeness,
      missingReasons: draft.missingReasons,
      payload: draft.payload,
      payloadVersion: TRACE_PAYLOAD_VERSION,
      payloadHash: hashTracePayload(draft.payload),
      createdByUserId: actorId,
      at,
      syncIncidentCompleteness,
    });
    return { id: snapshotId, version };
  }

  /** Số tham chiếu bản chuyển ATTP: mã hồ sơ + lần chuyển (phiên bản snapshot gửi kèm). */
  function forwardingReference(
    code: string | null,
    version: number,
  ): string | null {
    return code ? `${code}/${version}` : null;
  }

  /** Tính danh sách trường liên đới từ lô nguyên nhân trong snapshot mới nhất (hồ sơ đã có kết quả). */
  async function computeRelatedSchools(
    db: Tx,
    incidentId: string,
    incidentSchoolId: string,
  ): Promise<RelatedSchoolItemDTO[]> {
    const snapshot = await repository.findLatestSnapshot(db, incidentId);
    if (!snapshot) return [];
    const payload = snapshot.payload as unknown as
      TracePayloadV1DTO | TracePayloadV2DTO;
    if (!payload?.ingredientLots?.length) return [];
    const causalLots = selectCausalLots(
      payload.ingredientLots,
      await repository.findIncidentCulprits(db, incidentId),
    );
    if (!causalLots.length) return [];

    const deliveryIds = [
      ...new Set(causalLots.map((lot) => lot.deliveryId).filter(Boolean)),
    ];
    const deliveries = await repository.findDeliveryDates(db, deliveryIds);
    const dateByDelivery = new Map<string, { day: string; instant: Date }>();
    for (const delivery of deliveries) {
      const instant =
        delivery.receivedAt ?? delivery.arrivedAt ?? delivery.createdAt;
      dateByDelivery.set(delivery.id, {
        day: vietnamDateKey(instant),
        instant,
      });
    }

    const incidentLots: SnapshotIncidentLotSeed[] = causalLots.map((lot) => ({
      lotCode: lot.lotCode,
      ingredientId: lot.ingredientId,
      supplierId: lot.supplierId,
      sourceFacilityId: lot.sourceFacilityId,
      deliveryDate: dateByDelivery.get(lot.deliveryId)?.day ?? null,
    }));

    const supplierIds = [
      ...new Set(incidentLots.map((lot) => lot.supplierId).filter(Boolean)),
    ];
    const sourceFacilityIds = [
      ...new Set(
        incidentLots
          .map((lot) => lot.sourceFacilityId)
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    const lotCodes = [
      ...new Set(incidentLots.map((lot) => lot.lotCode).filter(Boolean)),
    ];

    const deliveryDays = [...dateByDelivery.values()]
      .map((entry) => entry.day)
      .sort();
    const minDate = deliveryDays.length
      ? new Date(`${deliveryDays[0]}T00:00:00+07:00`)
      : null;
    const maxDate = deliveryDays.length
      ? new Date(`${deliveryDays[deliveryDays.length - 1]}T23:59:59.999+07:00`)
      : null;

    const candidates = await repository.findRelatedSchoolDeliveryItems(db, {
      excludeSchoolId: incidentSchoolId,
      supplierIds,
      sourceFacilityIds,
      lotCodes,
      minDate,
      maxDate,
    });
    const stats = await repository.findIncidentAlertStats(db, incidentId);
    return classifyRelatedSchools(
      incidentSchoolId,
      incidentLots,
      candidates,
      stats,
    );
  }

  return {
    async getAll(
      query: FoodSafetyIncidentListRequestDTO,
      principal: AuthPrincipal,
    ): Promise<FoodSafetyIncidentListResponseDTO> {
      const scope = listScopes["food-safety-incident"](principal);
      const where: Prisma.FoodSafetyIncidentWhereInput = query.status
        ? { AND: [scope, { status: query.status }] }
        : scope;
      const page = await readListPage(
        () => repository.list(query, where),
        query,
      );
      return {
        items: page.items.map(mapListItem),
        pagination: {
          page: page.pagination.page,
          limit: page.pagination.limit,
          hasNext: page.pagination.hasNext,
        },
      };
    },

    /** GĐ1: Truy vấn các bữa đã phân bổ (DISTRIBUTED/FINALIZED) của các lớp trong 24 giờ trước `occurredAt`. */
    async getMealOptions(
      query: FoodSafetyIncidentMealOptionsRequestDTO,
      principal: AuthPrincipal,
    ): Promise<FoodSafetyIncidentMealOptionsResponseDTO> {
      assertPermission(
        principal,
        "food_safety_incident.report",
        "food_safety_incident.create",
      );
      if (
        principal.orgType !== "SCHOOL" ||
        !principal.schoolId ||
        !MEAL_OPTION_ROLES.has(principal.role)
      ) {
        throw new HttpError(
          403,
          "Chỉ BGH, GVCN hoặc Ban đại diện phụ huynh trong trường được xem danh sách bữa ăn nghi ngờ",
        );
      }
      const db = await database();
      const at = now();
      await validateClasses(
        db,
        principal,
        principal.schoolId,
        query.classIds,
        at,
      );
      const { fromMealDate, toMealDate } = mealDateQueryBounds(
        query.occurredAt,
      );
      const candidates = await repository.findMealAllocationCandidates(db, {
        schoolId: principal.schoolId,
        classIds: query.classIds,
        fromMealDate,
        toMealDate,
      });
      const items = candidates
        .filter((row) =>
          isMealWithin24HoursBefore(
            resolveMealEventTime({
              distributedAt: row.distributedAt,
              mealDate: row.DailyMealPortion.mealDate,
              servingStart: row.DailyMealPortion.schoolMeal.servingStart,
              servingEnd: row.DailyMealPortion.schoolMeal.servingEnd,
              createdAt: row.createdAt,
            }),
            query.occurredAt,
          ),
        )
        .map(mapMealOption);
      return { items };
    },

    async getOne(
      id: string,
      principal: AuthPrincipal,
    ): Promise<FoodSafetyIncidentDetailResponseDTO> {
      const scope = listScopes["food-safety-incident"](principal);
      const row = await repository.findDetail(await database(), id, scope);
      if (!row) throw new HttpError(404, NOT_FOUND);
      return mapDetail(row, principal, storage);
    },

    /**
     * specs/incident-trace-after-publish: từ snapshot mới nhất. Chưa có kết quả: một cây điều tra
     * (ATTP, System Admin); có kết quả: hai cây gốc mẫu lưu.
     */
    async getTraceTree(
      id: string,
      principal: AuthPrincipal,
    ): Promise<FoodSafetyIncidentTraceTreeResponseDTO> {
      const scope = listScopes["food-safety-incident"](principal);
      const db = await database();
      const incident = await repository.findIncidentForTraceTree(db, id, scope);
      if (!incident) throw new HttpError(404, NOT_FOUND);
      assertTraceVisible(principal, incident.status);

      const latestSnapshot = incident.traceSnapshots[0] ?? null;
      const payload = latestSnapshot
        ? (latestSnapshot.payload as unknown as TracePayload)
        : null;
      const hasResult = hasInspectionResult(incident.status);
      const assessments = incident.sampleAssessments.map((row) => ({
        cookingBatchId: row.cookingBatchId,
        dishId: row.dishId,
        status: row.status,
        description: row.description,
        ingredientLotIds: row.lots.map((lot) => lot.ingredientLotId),
      }));
      const roots = hasResult
        ? selectSampleRoots(payload, {
            assessments,
            culprits: incident.culprits,
          })
        : [];
      const causalLots = roots.flatMap((root) => root.lots);
      const supplierIds = [...new Set(causalLots.map((lot) => lot.supplierId))];
      const sourceFacilityIds = [
        ...new Set(
          causalLots.flatMap((lot) =>
            lot.sourceFacilityId ? [lot.sourceFacilityId] : [],
          ),
        ),
      ];
      const [servingRows, suspendedSupplierIds, suspendedSourceFacilityIds] =
        await Promise.all([
          roots.length
            ? repository.findBatchDishServings(db, incident.schoolId, roots)
            : [],
          repository.findSuspendedSupplierIds(db, supplierIds),
          repository.findSuspendedSourceFacilityIds(db, sourceFacilityIds),
        ]);
      const servings = servingRows.map((row): TraceTreeServingInput => {
        const portion = row.MealAllocation.DailyMealPortion;
        return {
          mealAllocationId: row.mealAllocationId,
          cookingBatchId: row.cookingBatchId,
          dishId: row.dishId,
          allocatedPortions: row.allocatedPortions,
          classId: portion.Class.id,
          className: portion.Class.name,
          mealDate: isoDate(portion.mealDate),
          mealType: mealCodeOf(portion),
        };
      });

      const mealCodes = new Set(
        [...(payload?.allocations ?? []), ...servings].map(
          (meal) => meal.mealType,
        ),
      );
      const mealNames =
        payload && mealCodes.size
          ? await repository.findSchoolMealNames(
              db,
              new Map([[payload.incident.schoolId, mealCodes]]),
            )
          : new Map<string, string>();

      return {
        incidentId: incident.id,
        incidentCode: incident.code,
        incidentStatus: incident.status,
        snapshotVersion: latestSnapshot?.version ?? null,
        snapshotCreatedAt: latestSnapshot?.createdAt.toISOString() ?? null,
        reportedSymptomaticCount: incident.reportedSymptomaticCount,
        exposedPortionCount: snapshotExposedPortions(payload),
        culpritsVisible: hasResult,
        culprits: hasResult ? incident.culprits.map(mapCulprit) : [],
        investigationTree: hasResult
          ? []
          : buildInvestigationTree(payload, mealNames),
        affectedClassTree: buildAffectedClassTree(
          payload,
          roots,
          servings,
          mealNames,
        ),
        violatingLotTree: buildViolatingLotTree(payload, roots, {
          culprits: incident.culprits,
          hasAssessments: assessments.length > 0,
          suspendedSupplierIds,
          suspendedSourceFacilityIds,
        }),
      };
    },

    /** GĐ2 (FR-208): Cán bộ ATTP xem danh sách trường liên đới 3 mức trên toàn hệ thống. */
    async getRelatedSchools(
      id: string,
      principal: AuthPrincipal,
    ): Promise<FoodSafetyIncidentRelatedSchoolsResponseDTO> {
      if (!isAuthorityOfficer(principal)) {
        throw new HttpError(403, ONLY_OFFICER);
      }
      assertPermission(principal, "food_safety_incident.view_related_schools");
      const db = await database();
      const target = await repository.findOfficerTarget(
        db,
        id,
        principal.communeFoodSafetyUnitId,
      );
      if (!target) throw new HttpError(404, NOT_FOUND);
      if (!hasInspectionResult(target.status))
        throw new HttpError(409, NO_RESULT);
      const items = await computeRelatedSchools(db, target.id, target.schoolId);
      return { incidentId: target.id, items };
    },

    /** GĐ2 (FR-209): Cán bộ ATTP gửi cảnh báo (mã FP-SA-NNNNN + email ẩn danh) tới các trường liên đới. */
    async sendSchoolAlerts(
      id: string,
      body: SendFoodSafetyIncidentSchoolAlertsRequestDTO,
      principal: AuthPrincipal,
    ): Promise<FoodSafetyIncidentSchoolAlertsResponseDTO> {
      if (!isAuthorityOfficer(principal)) {
        throw new HttpError(403, ONLY_OFFICER);
      }
      assertPermission(principal, "food_safety_incident.alert_schools");
      return authorizationTransaction(await database(), async (tx) => {
        const actor = await loadPrincipal(principal.id, tx);
        if (!isAuthorityOfficer(actor)) {
          throw new HttpError(403, ONLY_OFFICER);
        }
        assertPermission(actor, "food_safety_incident.alert_schools");
        if (
          actor.communeFoodSafetyUnitId !== principal.communeFoodSafetyUnitId
        ) {
          throw new HttpError(403, "Phạm vi tài khoản đã thay đổi");
        }
        await repository.lockIncident(tx, id);
        const target = await repository.findOfficerTarget(
          tx,
          id,
          actor.communeFoodSafetyUnitId,
        );
        if (!target) throw new HttpError(404, NOT_FOUND);
        if (!hasInspectionResult(target.status))
          throw new HttpError(409, NO_RESULT);

        const related = await computeRelatedSchools(
          tx,
          target.id,
          target.schoolId,
        );
        const relatedBySchool = new Map(
          related.map((item) => [item.schoolId, item]),
        );
        const invalidIssues = body.schoolIds.flatMap((schoolId, index) =>
          relatedBySchool.has(schoolId)
            ? []
            : [
                {
                  field: `schoolIds.${index}`,
                  message:
                    "Trường không nằm trong danh sách trường liên đới của sự cố",
                },
              ],
        );
        if (invalidIssues.length) {
          throw new RequestValidationError(invalidIssues);
        }

        const at = now();
        const boardUsers = await repository.findActiveSchoolBoardRecipients(
          tx,
          body.schoolIds,
        );
        const recipientsBySchool = new Map<
          string,
          { fullName: string; email: string }[]
        >();
        for (const user of boardUsers) {
          if (!user.schoolId || !user.email?.trim()) continue;
          const list = recipientsBySchool.get(user.schoolId) ?? [];
          const normalized = user.email.trim().toLowerCase();
          if (!list.some((item) => item.email.toLowerCase() === normalized)) {
            list.push({ fullName: user.fullName, email: user.email.trim() });
          }
          recipientsBySchool.set(user.schoolId, list);
        }

        const createdItems: CreatedIncidentSchoolAlertDTO[] = [];
        const emailRows: {
          menuEventKey: string;
          recipientEmail: string;
          subject: string;
          text: string;
          html: string;
        }[] = [];

        for (const schoolId of body.schoolIds) {
          const info = relatedBySchool.get(schoolId)!;
          const alertCode = await repository.allocateSchoolAlertCode(tx);
          const contextSummary = {
            matchLevel: info.matchLevel,
            matchedIngredients: info.matchedIngredients,
            matchedLots: info.matchedLots,
            matchedSuppliers: info.matchedSuppliers,
            matchedSourceFacilities: info.matchedSourceFacilities,
          };
          const recipients = recipientsBySchool.get(schoolId) ?? [];
          const status = recipients.length > 0 ? "SENT" : "PENDING";

          const alert = await repository.createSchoolAlert(tx, {
            code: alertCode,
            incidentId: target.id,
            targetSchoolId: schoolId,
            sentByUserId: actor.id,
            matchLevel: info.matchLevel,
            contextSummary,
            message: body.message,
            status,
            attemptedAt: at,
            sentAt: status === "SENT" ? at : null,
            createdAt: at,
          });

          for (const recipient of recipients) {
            const email = renderSchoolAlertEmail({
              recipientName: recipient.fullName,
              alertCode,
              matchLevel: info.matchLevel,
              matchedIngredients: info.matchedIngredients,
              matchedLots: info.matchedLots,
              matchedSuppliers: info.matchedSuppliers,
              matchedSourceFacilities: info.matchedSourceFacilities,
              message: body.message,
            });
            emailRows.push({
              menuEventKey: `school-alert/${alert.id}/${hashEmail(recipient.email)}`,
              recipientEmail: recipient.email,
              subject: email.subject,
              text: email.text,
              html: email.html,
            });
          }

          createdItems.push({
            id: alert.id,
            code: alert.code,
            incidentId: alert.incidentId,
            targetSchoolId: alert.targetSchoolId,
            targetSchoolName: info.schoolName,
            matchLevel: info.matchLevel,
            contextSummary,
            message: alert.message,
            status: alert.status,
            recipientCount: recipients.length,
            createdAt: alert.createdAt.toISOString(),
          });
        }

        await repository.enqueueEmails(tx, emailRows);
        return { incidentId: target.id, items: createdItems };
      });
    },

    /** FR-008: payload snapshot cho BGH/ATTP/SYSTEM; người báo không xem (Q23), BGH chỉ xem sau khi có kết quả. */
    async getTraceSnapshot(
      id: string,
      version: number,
      principal: AuthPrincipal,
    ): Promise<FoodSafetyIncidentTraceSnapshotDTO> {
      const scope = listScopes["food-safety-incident"](principal);
      if (isReporterView(principal))
        throw new HttpError(403, "Người báo không xem được dữ liệu truy xuất.");
      const db = await database();
      const row = await repository.findSnapshot(db, id, version, scope);
      if (!row) throw new HttpError(404, "Không tìm thấy dữ liệu truy xuất.");
      assertTraceVisible(principal, row.Incident.status);
      const payload = row.payload as unknown as
        TracePayloadV1DTO | TracePayloadV2DTO;
      const codes = new Set(
        [...payload.allocations, ...payload.cookingBatches].map(
          (meal) => meal.mealType,
        ),
      );
      const names = codes.size
        ? await repository.findSchoolMealNames(
            db,
            new Map([[payload.incident.schoolId, codes]]),
          )
        : new Map<string, string>();
      return mapSnapshot(row, payload, names);
    },

    /** GĐ1 (US1): PH/GVCN báo cáo → PENDING_SCHOOL_REVIEW + lưu lớp, bữa nghi ngờ & snapshot v1 ngay lúc tạo. */
    async report(
      body: ReportFoodSafetyIncidentRequestDTO,
      principal: AuthPrincipal,
    ): Promise<FoodSafetyIncidentReporterDetailDTO> {
      if (!reporterSource(principal.role))
        throw new HttpError(403, ONLY_REPORTER);
      assertPermission(principal, "food_safety_incident.report");
      const db = await database();
      return withEvidence(body.files, principal, (files) =>
        withSchoolTransaction(
          db,
          principal,
          "food_safety_incident.report",
          async (tx, actor, schoolId) => {
            const source = reporterSource(actor.role);
            if (!source) throw new HttpError(403, ONLY_REPORTER);
            const at = now();
            assertOccurredAt(body.occurredAt, at);
            await validateClasses(tx, actor, schoolId, body.classIds, at);
            await validateMealSelections(
              tx,
              schoolId,
              body.classIds,
              body.mealSelections,
              body.occurredAt,
            );
            const code = await repository.allocateCode(tx);
            const id = await repository.create(tx, {
              code,
              schoolId,
              source,
              status: "PENDING_SCHOOL_REVIEW",
              reportedByUserId: actor.id,
              reportedRoleCode: actor.role,
              reportedClassId: body.classIds[0],
              reportedSymptomaticCount: body.reportedSymptomaticCount,
              symptomDescription: body.symptomDescription ?? null,
              title: body.title,
              description: body.description,
              occurredAt: body.occurredAt,
              createdAt: at,
            });
            await repository.addClasses(tx, id, body.classIds);
            await repository.addAllocations(tx, id, body.mealSelections);
            await repository.recordHistory(tx, {
              incidentId: id,
              fromStatus: null,
              toStatus: "PENDING_SCHOOL_REVIEW",
              actor: actorOf(actor),
              at,
            });
            await repository.addAttachments(tx, {
              incidentId: id,
              stage: "REPORT",
              uploaderUserId: actor.id,
              files,
              at,
            });
            await takeSnapshot(tx, { id, code, schoolId }, actor.id, at, false);
            return mapReporterDetail(await readDetail(tx, id), storage);
          },
        ),
      );
    },

    /** GĐ1 (US3): BGH tự lập hồ sơ (SCHOOL_DIRECT) gửi thẳng ATTP + snapshot v1 ngay lúc tạo. */
    async createDirect(
      body: DirectFoodSafetyIncidentRequestDTO,
      principal: AuthPrincipal,
    ): Promise<FoodSafetyIncidentFullDetailDTO> {
      if (!isBoard(principal)) throw new HttpError(403, ONLY_BOARD);
      assertPermission(principal, "food_safety_incident.forward");
      assertPermission(principal, "food_safety_incident.create");
      const db = await database();
      return withEvidence(body.files, principal, (files) =>
        withSchoolTransaction(
          db,
          principal,
          "food_safety_incident.create",
          async (tx, actor, schoolId) => {
            if (!isBoard(actor)) throw new HttpError(403, ONLY_BOARD);
            assertPermission(actor, "food_safety_incident.forward");
            const at = now();
            assertOccurredAt(body.occurredAt, at);
            await validateClasses(tx, actor, schoolId, body.classIds, at);
            await validateMealSelections(
              tx,
              schoolId,
              body.classIds,
              body.mealSelections,
              body.occurredAt,
            );
            const recipient = await resolveRecipient(tx, schoolId);
            const code = await repository.allocateCode(tx);
            const id = await repository.create(tx, {
              code,
              schoolId,
              source: "SCHOOL_DIRECT",
              status: "SUBMITTED_TO_AUTHORITY",
              reportedByUserId: actor.id,
              reportedRoleCode: actor.role,
              reportedClassId: body.classIds[0],
              reportedSymptomaticCount: body.reportedSymptomaticCount,
              symptomDescription: body.symptomDescription ?? null,
              title: body.title,
              description: body.description,
              occurredAt: body.occurredAt,
              schoolPreliminaryAssessment: body.preliminaryAssessment,
              schoolPreliminaryNote: body.preliminaryNote ?? null,
              schoolReviewedByUserId: actor.id,
              schoolReviewedAt: at,
              recipientCommuneFoodSafetyUnitId: recipient.unitId,
              createdAt: at,
            });
            await repository.addClasses(tx, id, body.classIds);
            await repository.addAllocations(tx, id, body.mealSelections);
            await repository.recordHistory(tx, {
              incidentId: id,
              fromStatus: null,
              toStatus: "SUBMITTED_TO_AUTHORITY",
              actor: actorOf(actor),
              at,
            });
            await repository.addAttachments(tx, {
              incidentId: id,
              stage: "REPORT",
              uploaderUserId: actor.id,
              files,
              at,
            });
            const snapshot = await takeSnapshot(
              tx,
              { id, code, schoolId },
              actor.id,
              at,
            );
            await repository.createForwarding(tx, {
              incidentId: id,
              recipient,
              forwardedByUserId: actor.id,
              traceSnapshotId: snapshot.id,
              referenceNumber: forwardingReference(code, snapshot.version),
              at,
            });
            return mapFullDetail(await readDetail(tx, id), actor, storage);
          },
        ),
      );
    },

    /** GĐ1 (D6): BGH ghi nhận định sơ bộ và chuyển ATTP (JSON only, dùng snapshot đã lập). */
    async forward(
      id: string,
      body: ForwardFoodSafetyIncidentRequestDTO,
      principal: AuthPrincipal,
    ): Promise<FoodSafetyIncidentFullDetailDTO> {
      if (!isBoard(principal)) throw new HttpError(403, ONLY_BOARD);
      assertPermission(principal, "food_safety_incident.forward");
      return boardAction(
        id,
        principal,
        "food_safety_incident.forward",
        async (tx, actor, target, schoolId, at) => {
          if (target.status !== "PENDING_SCHOOL_REVIEW")
            throw new HttpError(409, NOT_PENDING);
          const recipient = await resolveRecipient(tx, schoolId);
          const changed = await repository.markForwarded(tx, id, {
            assessment: body.preliminaryAssessment,
            note: body.preliminaryNote ?? null,
            reviewerId: actor.id,
            unitId: recipient.unitId,
            at,
          });
          if (changed !== 1) throw new HttpError(409, NOT_PENDING);
          await repository.recordHistory(tx, {
            incidentId: id,
            fromStatus: "PENDING_SCHOOL_REVIEW",
            toStatus: "SUBMITTED_TO_AUTHORITY",
            actor: actorOf(actor),
            at,
          });
          const existingSnapshot = await repository.findLatestSnapshot(tx, id);
          let snapshot: { id: string; version: number };
          if (existingSnapshot) {
            await repository.setTraceCompleteness(
              tx,
              id,
              existingSnapshot.completeness,
            );
            snapshot = {
              id: existingSnapshot.id,
              version: existingSnapshot.version,
            };
          } else {
            snapshot = await takeSnapshot(tx, target, actor.id, at, true);
          }
          await repository.createForwarding(tx, {
            incidentId: id,
            recipient,
            forwardedByUserId: actor.id,
            traceSnapshotId: snapshot.id,
            referenceNumber: forwardingReference(target.code, snapshot.version),
            at,
          });
          return mapFullDetail(await readDetail(tx, id), actor, storage);
        },
      );
    },

    /** US2: BGH hủy chỉ khi trùng/nhập sai (Q4). */
    async cancel(
      id: string,
      body: CancelFoodSafetyIncidentRequestDTO,
      principal: AuthPrincipal,
    ): Promise<FoodSafetyIncidentFullDetailDTO> {
      return boardAction(
        id,
        principal,
        "food_safety_incident.manage",
        async (tx, actor, target, _schoolId, at) => {
          if (target.status !== "PENDING_SCHOOL_REVIEW")
            throw new HttpError(409, NOT_PENDING);
          const changed = await repository.markCancelled(tx, id, body);
          if (changed !== 1) throw new HttpError(409, NOT_PENDING);
          await repository.recordHistory(tx, {
            incidentId: id,
            fromStatus: "PENDING_SCHOOL_REVIEW",
            toStatus: "CANCELLED_BY_SCHOOL",
            actor: actorOf(actor),
            note: body.note,
            at,
          });
          return mapFullDetail(await readDetail(tx, id), actor, storage);
        },
      );
    },
  };
}

export const foodSafetyIncidentService = createFoodSafetyIncidentService();
export type FoodSafetyIncidentService = ReturnType<
  typeof createFoodSafetyIncidentService
>;
