import { createHash } from "node:crypto";
import type { Prisma, PrismaClient } from "../../generated/prisma/client";
import type { AuthPrincipal } from "../../types/auth";
import { ROLES } from "../../constants/roles";
import {
  assertPermission,
  authorizationTransaction,
  databaseOperation,
  loadPrincipal,
} from "../../utils/authorization";
import {
  appAction,
  readEmailLogoUrl,
  renderLetterEmail,
} from "../../utils/branded-email";
import { getPrisma } from "../../utils/database";
import { HttpError } from "../../utils/http-error";
import { RequestValidationError } from "../../utils/request-validation";
import { listScopes } from "../../utils/resource-access";
import type { TracePayloadV1DTO } from "../food-safety-incident/food-safety-incident.response.dto";
import {
  createIncidentSampleAssessmentRepository,
  type AssessmentIncidentRow,
  type DeliveryInfoRow,
  type IncidentSampleAssessmentRepository,
  type IncidentSanctionRows,
  type SchoolMealRow,
  type StoredAssessments,
} from "./incident-sample-assessment.repository";
import type {
  MealAssessmentItemRequestDTO,
  SampleAssessmentItemRequestDTO,
  UpdateIncidentSampleAssessmentsRequestDTO,
} from "./incident-sample-assessment.request.dto";
import type {
  FoodTraceItemDTO,
  FoodTraceResponseDTO,
  RetainedSampleStatusDTO,
  SampleAssessmentOptionsResponseDTO,
  SampleAssessmentStatusDTO,
} from "./incident-sample-assessment.response.dto";

type Tx = Prisma.TransactionClient;
type Payload = TracePayloadV1DTO;

export const SAMPLE_ASSESSMENT_PERMISSION = "food_safety_inspection.manage";
const NOT_FOUND = "Không tìm thấy hồ sơ sự cố";
const ONLY_OFFICER = "Chỉ cán bộ ATTP được thực hiện thao tác này";
/** E14: "đã có kết quả" theo trạng thái phiếu (cùng quy tắc ẩn/hiện với v2). */
const RESULT_STATUSES = new Set(["INSPECTION_COMPLETED", "CLOSED"]);
const EDITABLE_STATUSES = new Set(["UNDER_INSPECTION", "INSPECTION_COMPLETED"]);
const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const MAX_MISSING_LISTED = 5;

const hashEmail = (email: string) =>
  createHash("sha256")
    .update(email.trim().toLowerCase())
    .digest("hex")
    .slice(0, 16);

const isoDay = (value: Date) => value.toISOString().slice(0, 10);
const vietnamDay = (value: Date) =>
  new Date(value.getTime() + VN_OFFSET_MS).toISOString().slice(0, 10);
const displayDay = (day: string) => {
  const [year, month, date] = day.split("-");
  return `${date}/${month}/${year}`;
};

/** So sánh theo mã ký tự (không phụ thuộc locale) để thứ tự cố định. */
function byKeys<T>(...keys: ((item: T) => string | number)[]) {
  return (left: T, right: T): number => {
    for (const key of keys) {
      const a = key(left);
      const b = key(right);
      if (a !== b) return a < b ? -1 : 1;
    }
    return 0;
  };
}

// ---- Phạm vi xác nhận (E1) ----

export interface AssessmentScopeLot {
  ingredientLotId: string;
  ingredientName: string;
  lotCode: string;
  deliveryId: string;
  deliveryNo: string;
  supplier: { id: string; name: string };
  sourceFacility: {
    id: string;
    name: string;
    facilityCode: string | null;
  } | null;
}

export interface AssessmentScopeItem {
  key: string;
  mealKey: string;
  cookingBatchId: string;
  cookingBatchCode: string | null;
  dishId: string;
  dishName: string;
  retainedSample: { id: string; status: RetainedSampleStatusDTO } | null;
  lots: AssessmentScopeLot[];
}

export interface AssessmentScopeMeal {
  /** `<mealDate>:<schoolMealId>` */
  key: string;
  mealDate: string;
  mealCode: string;
  schoolMealId: string;
  mealName: string;
  sortOrder: number;
  items: AssessmentScopeItem[];
}

export interface AssessmentScope {
  meals: AssessmentScopeMeal[];
  items: Map<string, AssessmentScopeItem>;
}

export const itemKey = (cookingBatchId: string, dishId: string) =>
  `${cookingBatchId}:${dishId}`;
export const mealKey = (mealDate: string, schoolMealId: string) =>
  `${mealDate}:${schoolMealId}`;

/** Payload snapshot đúng dạng v1/v2; dữ liệu hỏng coi như không có snapshot. */
export function asTracePayload(value: unknown): Payload | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const lists = [
    "allocations",
    "cookingBatches",
    "allocationBatches",
    "lotUsages",
    "ingredientLots",
    "suppliers",
    "sourceFacilities",
    "retainedSamples",
  ];
  return lists.every((name) => Array.isArray(record[name]))
    ? (value as Payload)
    : null;
}

/**
 * E1: mọi cặp (mẻ nấu, món) đã phục vụ các lớp của phiếu theo snapshot mới nhất; mỗi cặp
 * thuộc bữa của suất ăn gắn với nó (sớm nhất theo ngày rồi mã bữa nếu có nhiều).
 * Mọi bữa của các suất ăn trong snapshot là bữa của phiếu, kể cả bữa không có món.
 */
export function buildAssessmentScope(
  payload: Payload | null,
  schoolMeals: readonly SchoolMealRow[],
): AssessmentScope {
  if (!payload) return { meals: [], items: new Map() };
  const mealsByCode = new Map(schoolMeals.map((meal) => [meal.code, meal]));
  const meals = new Map<string, AssessmentScopeMeal>();
  const mealOfAllocation = new Map<string, AssessmentScopeMeal>();
  for (const allocation of payload.allocations) {
    const schoolMeal = mealsByCode.get(allocation.mealType);
    if (!schoolMeal)
      throw new HttpError(
        503,
        "Chưa tải được bữa ăn của trường. Vui lòng thử lại.",
      );
    const key = mealKey(allocation.mealDate, schoolMeal.id);
    const meal = meals.get(key) ?? {
      key,
      mealDate: allocation.mealDate,
      mealCode: schoolMeal.code,
      schoolMealId: schoolMeal.id,
      mealName: schoolMeal.name,
      sortOrder: schoolMeal.sortOrder,
      items: [],
    };
    meals.set(key, meal);
    mealOfAllocation.set(allocation.id, meal);
  }

  const batches = new Map(payload.cookingBatches.map((row) => [row.id, row]));
  const suppliers = new Map(payload.suppliers.map((row) => [row.id, row]));
  const sources = new Map(payload.sourceFacilities.map((row) => [row.id, row]));
  const lots = new Map(payload.ingredientLots.map((row) => [row.id, row]));
  const samples = new Map(
    payload.retainedSamples.map((row) => [
      itemKey(row.cookingBatchId, row.dishId),
      row,
    ]),
  );
  const usages = new Map<string, string[]>();
  for (const usage of payload.lotUsages) {
    const key = itemKey(usage.cookingBatchId, usage.dishId);
    usages.set(key, [...(usages.get(key) ?? []), usage.ingredientLotId]);
  }

  const items = new Map<string, AssessmentScopeItem>();
  const mealOfItem = new Map<string, AssessmentScopeMeal>();
  for (const link of payload.allocationBatches) {
    const meal = mealOfAllocation.get(link.mealAllocationId);
    if (!meal) continue;
    const key = itemKey(link.cookingBatchId, link.dishId);
    const current = mealOfItem.get(key);
    if (
      current &&
      `${current.mealDate}|${current.mealCode}` <=
        `${meal.mealDate}|${meal.mealCode}`
    )
      continue;
    mealOfItem.set(key, meal);
    if (items.has(key)) continue;
    const sample = samples.get(key);
    const itemLots = [...new Set(usages.get(key) ?? [])].flatMap((lotId) => {
      const lot = lots.get(lotId);
      if (!lot) return [];
      const source = lot.sourceFacilityId
        ? sources.get(lot.sourceFacilityId)
        : undefined;
      return [
        {
          ingredientLotId: lot.id,
          ingredientName: lot.ingredientName,
          lotCode: lot.lotCode,
          deliveryId: lot.deliveryId,
          deliveryNo: lot.deliveryNo,
          supplier: {
            id: lot.supplierId,
            name: suppliers.get(lot.supplierId)?.name ?? "",
          },
          sourceFacility: source
            ? {
                id: source.id,
                name: source.name,
                facilityCode: source.facilityCode,
              }
            : null,
        },
      ];
    });
    items.set(key, {
      key,
      mealKey: "",
      cookingBatchId: link.cookingBatchId,
      cookingBatchCode: batches.get(link.cookingBatchId)?.batchCode ?? null,
      dishId: link.dishId,
      dishName: link.dishName,
      retainedSample: sample
        ? {
            id: sample.id,
            status: sample.status === "DISPOSED" ? "DISPOSED" : "STORED",
          }
        : null,
      lots: itemLots.sort(
        byKeys(
          (lot) => lot.ingredientName,
          (lot) => lot.lotCode,
          (lot) => lot.ingredientLotId,
        ),
      ),
    });
  }
  for (const [key, item] of items) {
    const meal = mealOfItem.get(key);
    if (!meal) continue;
    item.mealKey = meal.key;
    meal.items.push(item);
  }
  for (const meal of meals.values())
    meal.items.sort(
      byKeys(
        (item) => item.dishName,
        (item) => item.cookingBatchCode ?? "",
        (item) => item.key,
      ),
    );
  return {
    meals: [...meals.values()].sort(
      byKeys(
        (meal) => meal.mealDate,
        (meal) => meal.sortOrder,
        (meal) => meal.mealCode,
      ),
    ),
    items,
  };
}

// ---- Tập xác nhận chuẩn hóa ----

export interface NormalizedSampleAssessment {
  status: SampleAssessmentStatusDTO;
  description: string | null;
  ingredientLotIds: string[];
}

export interface NormalizedAssessments {
  /** `false` khi phiếu chưa có dòng xác nhận nào (phiếu cũ). */
  recorded: boolean;
  samples: Map<string, NormalizedSampleAssessment>;
  /** Bữa có lỗi tại bếp → mô tả. */
  kitchenFaults: Map<string, string>;
}

export function normalizeInput(input: {
  sampleAssessments: readonly SampleAssessmentItemRequestDTO[];
  mealAssessments: readonly MealAssessmentItemRequestDTO[];
}): NormalizedAssessments {
  return {
    recorded: true,
    samples: new Map(
      input.sampleAssessments.map((item) => [
        itemKey(item.cookingBatchId, item.dishId),
        {
          status: item.status,
          description: item.description,
          ingredientLotIds: [...item.ingredientLotIds],
        },
      ]),
    ),
    kitchenFaults: new Map(
      input.mealAssessments.map((meal) => [
        mealKey(meal.mealDate, meal.schoolMealId),
        meal.kitchenFaultDescription,
      ]),
    ),
  };
}

export function normalizeStored(
  stored: StoredAssessments,
): NormalizedAssessments {
  return {
    recorded: stored.samples.length > 0 || stored.meals.length > 0,
    samples: new Map(
      stored.samples.map((row) => [
        itemKey(row.cookingBatchId, row.dishId),
        {
          status: row.status,
          description: row.description,
          ingredientLotIds: [...row.ingredientLotIds].sort(),
        },
      ]),
    ),
    kitchenFaults: new Map(
      stored.meals.flatMap((row) =>
        row.kitchenFault
          ? [
              [
                mealKey(isoDay(row.mealDate), row.schoolMealId),
                row.kitchenFaultDescription ?? "",
              ] as const,
            ]
          : [],
      ),
    ),
  };
}

/**
 * E1/E4/E6: đối chiếu tập gửi lên với phạm vi: thiếu, thừa mục; lô không thuộc món trong mẻ nấu;
 * bữa không thuộc phiếu. Trả danh sách lỗi theo đường dẫn trường.
 */
export function checkAssessmentsAgainstScope(
  scope: AssessmentScope,
  input: {
    sampleAssessments: readonly SampleAssessmentItemRequestDTO[];
    mealAssessments: readonly MealAssessmentItemRequestDTO[];
  },
): { field: string; message: string }[] {
  const issues: { field: string; message: string }[] = [];
  const covered = new Set<string>();
  input.sampleAssessments.forEach((assessment, index) => {
    const key = itemKey(assessment.cookingBatchId, assessment.dishId);
    const item = scope.items.get(key);
    if (!item) {
      issues.push({
        field: `sampleAssessments.${index}`,
        message: "Món trong mẻ nấu không thuộc phạm vi xác nhận của hồ sơ",
      });
      return;
    }
    covered.add(key);
    const lotIds = new Set(item.lots.map((lot) => lot.ingredientLotId));
    assessment.ingredientLotIds.forEach((lotId, lotIndex) => {
      if (!lotIds.has(lotId))
        issues.push({
          field: `sampleAssessments.${index}.ingredientLotIds.${lotIndex}`,
          message: "Lô nguyên liệu không được dùng cho món này trong mẻ nấu",
        });
    });
  });
  const missing = [...scope.items.values()].filter(
    (item) => !covered.has(item.key),
  );
  if (missing.length) {
    const listed = missing
      .slice(0, MAX_MISSING_LISTED)
      .map(
        (item) =>
          `${item.dishName} (mẻ ${item.cookingBatchCode ?? item.cookingBatchId})`,
      )
      .join(", ");
    const more =
      missing.length > MAX_MISSING_LISTED
        ? ` và ${missing.length - MAX_MISSING_LISTED} mục khác`
        : "";
    issues.push({
      field: "sampleAssessments",
      message: `Chưa xác nhận mẫu lưu của: ${listed}${more}`,
    });
  }
  const meals = new Set(scope.meals.map((meal) => meal.key));
  input.mealAssessments.forEach((meal, index) => {
    if (!meals.has(mealKey(meal.mealDate, meal.schoolMealId)))
      issues.push({
        field: `mealAssessments.${index}`,
        message: "Bữa ăn không thuộc hồ sơ sự cố",
      });
  });
  return issues;
}

/**
 * E7: kết luận theo bữa: "Có vấn đề" khi có ít nhất một mẫu "Có vấn đề" hoặc lỗi tại bếp.
 * Phiếu chưa có dòng xác nhận → `null` cho mọi bữa.
 */
export function computeMealConclusions(
  scope: AssessmentScope,
  assessments: NormalizedAssessments,
): Map<string, SampleAssessmentStatusDTO | null> {
  return new Map(
    scope.meals.map((meal) => {
      if (!assessments.recorded) return [meal.key, null];
      const hasIssue =
        assessments.kitchenFaults.has(meal.key) ||
        meal.items.some(
          (item) => assessments.samples.get(item.key)?.status === "HAS_ISSUE",
        );
      return [meal.key, hasIssue ? "HAS_ISSUE" : "NO_ISSUE"];
    }),
  );
}

export interface IssueTargets {
  lotIds: string[];
  supplierIds: string[];
  sourceFacilityIds: string[];
}

/** Lô bị chọn ở mục "Có vấn đề" và NCC, nguồn cung của các lô đó (theo snapshot). */
export function deriveIssueTargets(
  scope: AssessmentScope,
  assessments: NormalizedAssessments,
): IssueTargets {
  const lotIds = new Set<string>();
  const supplierIds = new Set<string>();
  const sourceFacilityIds = new Set<string>();
  for (const item of scope.items.values()) {
    const assessment = assessments.samples.get(item.key);
    if (assessment?.status !== "HAS_ISSUE") continue;
    const selected = new Set(assessment.ingredientLotIds);
    for (const lot of item.lots) {
      if (!selected.has(lot.ingredientLotId)) continue;
      lotIds.add(lot.ingredientLotId);
      supplierIds.add(lot.supplier.id);
      if (lot.sourceFacility) sourceFacilityIds.add(lot.sourceFacility.id);
    }
  }
  return {
    lotIds: [...lotIds].sort(),
    supplierIds: [...supplierIds].sort(),
    sourceFacilityIds: [...sourceFacilityIds].sort(),
  };
}

/**
 * Q1: NCC/nguồn cung đang có chế tài theo phiếu (hạn chế còn hiệu lực hoặc yêu cầu
 * PAUSE_INTAKE/LOCK_ACCOUNT đang chờ duyệt) mà tập suy ra mới không còn chứa.
 */
export function findBlockedSanctionTargets(
  sanctions: IncidentSanctionRows,
  derived: Pick<IssueTargets, "supplierIds" | "sourceFacilityIds">,
): { supplierIds: string[]; sourceFacilityIds: string[] } {
  const keptSuppliers = new Set(derived.supplierIds);
  const keptSources = new Set(derived.sourceFacilityIds);
  const suppliers = new Set<string>();
  const sources = new Set<string>();
  for (const row of sanctions.restrictions) {
    if (
      row.restrictionType === "SOURCE_SUSPENDED" &&
      row.sourceFacilityId &&
      !keptSources.has(row.sourceFacilityId)
    )
      sources.add(row.sourceFacilityId);
    if (
      (row.restrictionType === "PAUSE_INTAKE" ||
        row.restrictionType === "ACCOUNT_LOCKED") &&
      !keptSuppliers.has(row.supplierId)
    )
      suppliers.add(row.supplierId);
  }
  for (const row of sanctions.pendingActions)
    if (!keptSuppliers.has(row.supplierId)) suppliers.add(row.supplierId);
  return {
    supplierIds: [...suppliers].sort(),
    sourceFacilityIds: [...sources].sort(),
  };
}

/** Q2: NCC có tập lô bị chọn thay đổi; `lotIds` rỗng = không còn lô nào bị chọn. */
export function diffSupplierLots(
  scope: AssessmentScope,
  previous: NormalizedAssessments,
  next: NormalizedAssessments,
): { supplierId: string; lotIds: string[] }[] {
  const lotsBySupplier = (assessments: NormalizedAssessments) => {
    const result = new Map<string, Set<string>>();
    for (const item of scope.items.values()) {
      const assessment = assessments.samples.get(item.key);
      if (assessment?.status !== "HAS_ISSUE") continue;
      const selected = new Set(assessment.ingredientLotIds);
      for (const lot of item.lots) {
        if (!selected.has(lot.ingredientLotId)) continue;
        const set = result.get(lot.supplier.id) ?? new Set<string>();
        set.add(lot.ingredientLotId);
        result.set(lot.supplier.id, set);
      }
    }
    return result;
  };
  const before = lotsBySupplier(previous);
  const after = lotsBySupplier(next);
  const supplierIds = [...new Set([...before.keys(), ...after.keys()])].sort();
  return supplierIds.flatMap((supplierId) => {
    const was = [...(before.get(supplierId) ?? [])].sort();
    const now = [...(after.get(supplierId) ?? [])].sort();
    return was.join(",") === now.join(",") ? [] : [{ supplierId, lotIds: now }];
  });
}

/** E16-E19: phần truy xuất ở trang chi tiết; quy tắc lọc như nhau cho mọi vai trò. */
export function buildFoodTrace(
  scope: AssessmentScope,
  assessments: NormalizedAssessments,
  hasResult: boolean,
  deliveries: ReadonlyMap<
    string,
    Pick<DeliveryInfoRow, "receivedAt" | "arrivedAt" | "createdAt">
  >,
): FoodTraceResponseDTO {
  const filtered = hasResult && assessments.recorded;
  const conclusions = computeMealConclusions(scope, assessments);
  const toItems = (item: AssessmentScopeItem, lots: AssessmentScopeLot[]) =>
    lots.map((lot): FoodTraceItemDTO => {
      const delivery = deliveries.get(lot.deliveryId);
      return {
        ingredientName: lot.ingredientName,
        lotCode: lot.lotCode,
        dishName: item.dishName,
        cookingBatchCode: item.cookingBatchCode,
        delivery: delivery
          ? {
              code: lot.deliveryNo,
              deliveredAt: (
                delivery.receivedAt ??
                delivery.arrivedAt ??
                delivery.createdAt
              ).toISOString(),
            }
          : null,
        supplier: lot.supplier,
        sourceFacility: lot.sourceFacility,
      };
    });
  return {
    hasResult,
    meals: scope.meals.map((meal) => {
      const conclusion = filtered ? (conclusions.get(meal.key) ?? null) : null;
      const kitchenFault = filtered
        ? assessments.kitchenFaults.get(meal.key)
        : undefined;
      const items = meal.items.flatMap((item) => {
        if (!filtered) return toItems(item, item.lots);
        if (conclusion !== "HAS_ISSUE") return [];
        const assessment = assessments.samples.get(item.key);
        if (assessment?.status !== "HAS_ISSUE") return [];
        const selected = new Set(assessment.ingredientLotIds);
        return toItems(
          item,
          item.lots.filter((lot) => selected.has(lot.ingredientLotId)),
        );
      });
      return {
        mealDate: meal.mealDate,
        schoolMealId: meal.schoolMealId,
        mealName: meal.mealName,
        conclusion,
        kitchenFault:
          kitchenFault !== undefined ? { description: kitchenFault } : null,
        items: items.sort(
          byKeys(
            (row) => row.dishName,
            (row) => row.cookingBatchCode ?? "",
            (row) => row.ingredientName,
            (row) => row.lotCode,
          ),
        ),
      };
    }),
  };
}

export function mapAssessmentOptions(
  scope: AssessmentScope,
  assessments: NormalizedAssessments,
  flags: { editable: boolean; hasResult: boolean },
): SampleAssessmentOptionsResponseDTO {
  return {
    editable: flags.editable,
    hasResult: flags.hasResult,
    meals: scope.meals.map((meal) => {
      const kitchenFault = assessments.kitchenFaults.get(meal.key);
      return {
        mealDate: meal.mealDate,
        schoolMealId: meal.schoolMealId,
        mealName: meal.mealName,
        kitchenFault:
          kitchenFault !== undefined ? { description: kitchenFault } : null,
        items: meal.items.map((item) => {
          const assessment = assessments.samples.get(item.key);
          return {
            cookingBatchId: item.cookingBatchId,
            cookingBatchCode: item.cookingBatchCode,
            dishId: item.dishId,
            dishName: item.dishName,
            retainedSample: item.retainedSample,
            lots: item.lots.map((lot) => ({
              ingredientLotId: lot.ingredientLotId,
              ingredientName: lot.ingredientName,
              lotCode: lot.lotCode,
            })),
            assessment: assessment
              ? {
                  status: assessment.status,
                  ingredientLotIds: [...assessment.ingredientLotIds],
                  description: assessment.description,
                }
              : null,
          };
        }),
      };
    }),
  };
}

// ---- Email ----

const conclusionLabel = (value: SampleAssessmentStatusDTO | null) =>
  value === "HAS_ISSUE" ? "Có vấn đề" : "Không có vấn đề";

/** Email kết quả cho BGH và người tạo phiếu: có kết luận từng bữa (E7). */
export function renderIncidentResultEmail(input: {
  recipientName: string;
  incidentId: string;
  incidentCode: string | null;
  incidentTitle: string;
  schoolName: string;
  resultSummary: string | null;
  meals: readonly {
    mealName: string;
    mealDate: string;
    conclusion: SampleAssessmentStatusDTO | null;
    kitchenFault: boolean;
  }[];
  adjusted: boolean;
}): { subject: string; html: string; text: string } {
  const codeLabel = input.incidentCode ?? input.incidentId;
  const subject = (
    input.adjusted
      ? `[FoodPrint] Kết quả kiểm tra sự cố ATTP đã được điều chỉnh (${codeLabel})`
      : `[FoodPrint] Kết quả kiểm tra sự cố ATTP (${codeLabel})`
  ).slice(0, 255);
  const fields: { label: string; value: string; block?: boolean }[] = [
    { label: "Trường học", value: input.schoolName },
    { label: "Mã hồ sơ sự cố", value: codeLabel },
    { label: "Tiêu đề sự cố", value: input.incidentTitle },
  ];
  if (input.resultSummary)
    fields.push({
      label: "Tóm tắt kết quả kiểm tra",
      value: input.resultSummary,
      block: true,
    });
  const { html, text } = renderLetterEmail(
    {
      title: subject,
      preheader: input.adjusted
        ? `Cơ quan ATTP đã điều chỉnh kết quả kiểm tra hồ sơ ${codeLabel}`
        : `Cơ quan ATTP đã ghi nhận kết quả kiểm tra cho hồ sơ ${codeLabel}`,
      greeting: `Kính gửi ${input.recipientName},`,
      intro: [
        input.adjusted
          ? "Cơ quan quản lý An toàn thực phẩm vừa điều chỉnh kết quả xác nhận mẫu lưu của hồ sơ sự cố an toàn thực phẩm liên quan đến nhà trường. Kết luận mới của các bữa thay đổi như sau:"
          : "Cơ quan quản lý An toàn thực phẩm vừa hoàn tất ghi nhận kết quả kiểm tra đối với hồ sơ sự cố an toàn thực phẩm liên quan đến nhà trường. Kết luận theo từng bữa:",
      ],
      fields,
      bullets: input.meals.map(
        (meal) =>
          `${meal.mealName} ngày ${displayDay(meal.mealDate)}: ${conclusionLabel(meal.conclusion)}${meal.kitchenFault ? " (có lỗi chế biến hoặc bảo quản tại bếp)" : ""}`,
      ),
      action: appAction(
        "Xem chi tiết hồ sơ và cây truy xuất",
        `/food-safety-incidents/${input.incidentId}`,
      ),
      outro: [
        "Vui lòng đăng nhập FoodPrint để xem đầy đủ biên bản kết quả và nhánh truy xuất liên quan.",
      ],
    },
    { logoUrl: readEmailLogoUrl() },
  );
  return { subject, html, text };
}

/**
 * E22: email cho NCC có lô bị chọn. Chỉ nêu tên nguyên liệu, mã lô, ngày giao, trường nhận,
 * mô tả vấn đề của mẫu; không có mã phiếu, số học sinh, triệu chứng, tên người báo.
 * `lots` rỗng = kết quả đã được điều chỉnh, không còn lô nào của NCC bị chọn (Q2).
 */
export function renderSupplierInspectionResultEmail(input: {
  recipientName: string;
  lots: readonly {
    ingredientName: string;
    lotCode: string;
    deliveryDate: string | null;
    schoolName: string | null;
    issueDescriptions: readonly string[];
  }[];
  adjusted: boolean;
}): { subject: string; html: string; text: string } {
  const cleared = input.lots.length === 0;
  const subject = cleared
    ? "[FoodPrint] Kết quả kiểm tra ATTP liên quan đến Quý đơn vị đã được điều chỉnh"
    : input.adjusted
      ? "[FoodPrint] Cập nhật kết quả kiểm tra ATTP đối với lô nguyên liệu của Quý đơn vị"
      : "[FoodPrint] Kết quả kiểm tra ATTP đối với lô nguyên liệu của Quý đơn vị";
  const intro = cleared
    ? [
        "Cơ quan quản lý An toàn thực phẩm đã điều chỉnh kết quả kiểm tra mẫu lưu. Hiện không còn lô nguyên liệu nào do Quý đơn vị cung cấp được xác định có vấn đề; thông báo trước đó về kết quả này không còn hiệu lực.",
      ]
    : [
        "Cơ quan quản lý An toàn thực phẩm đã ghi nhận kết quả kiểm tra mẫu lưu, trong đó các lô nguyên liệu dưới đây do Quý đơn vị cung cấp được xác định có vấn đề.",
        ...(input.adjusted
          ? [
              "Danh sách này thay cho thông báo trước đó về cùng kết quả kiểm tra.",
            ]
          : []),
      ];
  const { html, text } = renderLetterEmail(
    {
      title: subject,
      preheader: cleared
        ? "Kết quả kiểm tra mẫu lưu đã được điều chỉnh"
        : "Lô nguyên liệu của Quý đơn vị được xác định có vấn đề",
      greeting: `Kính gửi ${input.recipientName},`,
      intro,
      bullets: input.lots.map(
        (lot) =>
          `${lot.ingredientName}, lô ${lot.lotCode}; ngày giao: ${lot.deliveryDate ? displayDay(lot.deliveryDate) : "không rõ"}; trường nhận: ${lot.schoolName ?? "không rõ"}; vấn đề của mẫu: ${lot.issueDescriptions.join("; ")}`,
      ),
      outro: [
        "Nếu cần làm rõ, Quý đơn vị vui lòng liên hệ cơ quan quản lý An toàn thực phẩm địa phương.",
      ],
    },
    { logoUrl: readEmailLogoUrl() },
  );
  return { subject: subject.slice(0, 255), html, text };
}

// ---- Service ----

export type AssessmentSaveMode = "RESULT" | "EDIT";

export interface AssessmentSaveInput {
  incidentId: string;
  /** RESULT: đợt vừa ghi kết quả; EDIT: đợt COMPLETED mới nhất. */
  inspectionId: string;
  actorId: string;
  at: Date;
  mode: AssessmentSaveMode;
  resultSummary: string | null;
  sampleAssessments: readonly SampleAssessmentItemRequestDTO[];
  mealAssessments: readonly MealAssessmentItemRequestDTO[];
}

function isOfficer(p: AuthPrincipal): p is AuthPrincipal & {
  communeFoodSafetyUnitId: string;
} {
  return (
    p.orgType === "AUTHORITY" &&
    p.role === ROLES.COMMUNE_FOOD_SAFETY_OFFICER &&
    Boolean(p.communeFoodSafetyUnitId)
  );
}

function assertOfficer(p: AuthPrincipal): string {
  if (!isOfficer(p)) throw new HttpError(403, ONLY_OFFICER);
  assertPermission(p, SAMPLE_ASSESSMENT_PERMISSION);
  return p.communeFoodSafetyUnitId;
}

export function createIncidentSampleAssessmentService(
  repository: IncidentSampleAssessmentRepository = createIncidentSampleAssessmentRepository(),
  connect: () => Promise<PrismaClient> = getPrisma,
  now = () => new Date(),
) {
  const database = () => databaseOperation(() => connect());

  async function loadScope(
    db: Pick<Tx, "foodSafetyIncidentTraceSnapshot" | "schoolMeal">,
    incident: Pick<AssessmentIncidentRow, "id" | "schoolId">,
  ): Promise<AssessmentScope> {
    const payload = asTracePayload(
      await repository.findLatestSnapshotPayload(db, incident.id),
    );
    const codes = payload
      ? [...new Set(payload.allocations.map((row) => row.mealType))]
      : [];
    const schoolMeals = await repository.findSchoolMeals(
      db,
      incident.schoolId,
      codes,
    );
    return buildAssessmentScope(payload, schoolMeals);
  }

  function blockedMessage(
    scope: AssessmentScope,
    blocked: { supplierIds: string[]; sourceFacilityIds: string[] },
  ): string {
    const supplierNames = new Map<string, string>();
    const sourceNames = new Map<string, string>();
    for (const item of scope.items.values())
      for (const lot of item.lots) {
        supplierNames.set(lot.supplier.id, lot.supplier.name);
        if (lot.sourceFacility)
          sourceNames.set(lot.sourceFacility.id, lot.sourceFacility.name);
      }
    const names = [
      ...blocked.supplierIds.map((id) => `NCC ${supplierNames.get(id) || id}`),
      ...blocked.sourceFacilityIds.map(
        (id) => `nguồn cung ${sourceNames.get(id) || id}`,
      ),
    ];
    return `Cần gỡ chế tài của hồ sơ trước khi bỏ chọn lô nguyên liệu của: ${names.join(", ")}`;
  }

  async function enqueueResultEmails(
    tx: Tx,
    incident: AssessmentIncidentRow,
    scope: AssessmentScope,
    previous: NormalizedAssessments,
    next: NormalizedAssessments,
    input: AssessmentSaveInput,
    keys: { inspectionId: string; revision: number },
  ): Promise<void> {
    const nextConclusions = computeMealConclusions(scope, next);
    const previousConclusions = computeMealConclusions(scope, previous);
    const meals = scope.meals.filter(
      (meal) =>
        input.mode === "RESULT" ||
        previousConclusions.get(meal.key) !== nextConclusions.get(meal.key),
    );
    if (input.mode === "RESULT" || meals.length) {
      const recipients = await repository.findResultRecipients(tx, incident.id);
      await repository.enqueueEmails(
        tx,
        recipients.map((recipient) => {
          const mail = renderIncidentResultEmail({
            recipientName: recipient.fullName,
            incidentId: incident.id,
            incidentCode: incident.code,
            incidentTitle: incident.title,
            schoolName: incident.School.name,
            resultSummary: input.resultSummary,
            meals: meals.map((meal) => ({
              mealName: meal.mealName,
              mealDate: meal.mealDate,
              conclusion: nextConclusions.get(meal.key) ?? null,
              kitchenFault: next.kitchenFaults.has(meal.key),
            })),
            adjusted: input.mode === "EDIT",
          });
          const suffix = input.mode === "EDIT" ? `/${keys.revision}` : "";
          return {
            menuEventKey: `inspection-result/${input.mode === "EDIT" ? keys.inspectionId : input.inspectionId}/${hashEmail(recipient.email)}${suffix}`,
            recipientEmail: recipient.email,
            subject: mail.subject,
            text: mail.text,
            html: mail.html,
          };
        }),
      );
    }

    const changed = diffSupplierLots(scope, previous, next);
    if (!changed.length) return;
    const lotInfo = new Map<
      string,
      { lot: AssessmentScopeLot; descriptions: Set<string> }
    >();
    for (const item of scope.items.values()) {
      const assessment = next.samples.get(item.key);
      if (assessment?.status !== "HAS_ISSUE") continue;
      const selected = new Set(assessment.ingredientLotIds);
      for (const lot of item.lots) {
        if (!selected.has(lot.ingredientLotId)) continue;
        const entry = lotInfo.get(lot.ingredientLotId) ?? {
          lot,
          descriptions: new Set<string>(),
        };
        if (assessment.description)
          entry.descriptions.add(assessment.description);
        lotInfo.set(lot.ingredientLotId, entry);
      }
    }
    const deliveries = new Map(
      (
        await repository.findDeliveryInfo(tx, [
          ...new Set(
            [...lotInfo.values()].map((entry) => entry.lot.deliveryId),
          ),
        ])
      ).map((row) => [row.id, row]),
    );
    const recipients = await repository.findSupplierAdminRecipients(
      tx,
      changed.map((row) => row.supplierId),
    );
    const previouslyNotified = new Set(
      diffSupplierLots(scope, emptyAssessments(), previous).map(
        (row) => row.supplierId,
      ),
    );
    await repository.enqueueEmails(
      tx,
      changed.flatMap((change) => {
        const lots = change.lotIds.flatMap((lotId) => {
          const entry = lotInfo.get(lotId);
          if (!entry) return [];
          const delivery = deliveries.get(entry.lot.deliveryId);
          return [
            {
              ingredientName: entry.lot.ingredientName,
              lotCode: entry.lot.lotCode,
              deliveryDate: delivery
                ? vietnamDay(
                    delivery.receivedAt ??
                      delivery.arrivedAt ??
                      delivery.createdAt,
                  )
                : null,
              schoolName: delivery?.School.name ?? null,
              issueDescriptions: [...entry.descriptions].sort(),
            },
          ];
        });
        lots.sort(
          byKeys(
            (lot) => lot.ingredientName,
            (lot) => lot.lotCode,
          ),
        );
        return recipients
          .filter((recipient) => recipient.supplierId === change.supplierId)
          .map((recipient) => {
            const mail = renderSupplierInspectionResultEmail({
              recipientName: recipient.fullName,
              lots,
              adjusted: previouslyNotified.has(change.supplierId),
            });
            return {
              menuEventKey: `inspection-result-supplier/${keys.inspectionId}/${change.supplierId}/${hashEmail(recipient.email)}/${keys.revision}`,
              recipientEmail: recipient.email,
              subject: mail.subject,
              text: mail.text,
              html: mail.html,
            };
          });
      }),
    );
  }

  /**
   * Bộ ghi dùng chung (E8, E13): kiểm tra theo phạm vi, chặn bỏ chọn đối tượng đang bị chế tài (Q1),
   * thay toàn bộ tập xác nhận, suy ra culprit + finding AT_FAULT và xếp email trong transaction của người gọi.
   */
  async function saveWithinTransaction(
    tx: Tx,
    input: AssessmentSaveInput,
  ): Promise<{ scope: AssessmentScope; assessments: NormalizedAssessments }> {
    const incident = await repository.findIncident(tx, input.incidentId);
    if (!incident) throw new HttpError(404, NOT_FOUND);
    const scope = await loadScope(tx, incident);
    const issues = checkAssessmentsAgainstScope(scope, input);
    if (issues.length) throw new RequestValidationError(issues);

    const stored = await repository.findAssessments(tx, incident.id);
    const previous = normalizeStored(stored);
    const next = normalizeInput(input);
    const derived = deriveIssueTargets(scope, next);
    // Phiếu không có món trong mẻ nấu (phiếu cũ không có snapshot): giữ nguyên culprit/finding cũ.
    const derives = scope.items.size > 0;
    if (derives) {
      const blocked = findBlockedSanctionTargets(
        await repository.findIncidentSanctions(tx, incident.id),
        derived,
      );
      if (blocked.supplierIds.length || blocked.sourceFacilityIds.length)
        throw new HttpError(409, blockedMessage(scope, blocked));
    }

    const revision =
      Math.max(
        0,
        ...stored.samples.map((row) => row.revision),
        ...stored.meals.map((row) => row.revision),
      ) + 1;
    const inspectionId = stored.samples[0]?.inspectionId ?? input.inspectionId;
    await repository.replaceAssessments(tx, {
      incidentId: incident.id,
      inspectionId,
      revision,
      assessedByUserId: input.actorId,
      at: input.at,
      samples: input.sampleAssessments.map((item) => ({
        cookingBatchId: item.cookingBatchId,
        dishId: item.dishId,
        retainedFoodSampleId:
          scope.items.get(itemKey(item.cookingBatchId, item.dishId))
            ?.retainedSample?.id ?? null,
        status: item.status,
        description: item.description,
        ingredientLotIds: item.ingredientLotIds,
      })),
      meals: scope.meals.map((meal) => ({
        mealDate: meal.mealDate,
        schoolMealId: meal.schoolMealId,
        kitchenFaultDescription: next.kitchenFaults.get(meal.key) ?? null,
      })),
    });
    if (derives) {
      await repository.replaceDerivedCulprits(
        tx,
        incident.id,
        derived,
        input.actorId,
        input.at,
      );
      const findingInspectionId =
        await repository.findLatestCompletedInspectionId(tx, incident.id);
      if (findingInspectionId)
        await repository.syncDerivedFindings(
          tx,
          findingInspectionId,
          derived.supplierIds,
        );
    }
    await enqueueResultEmails(tx, incident, scope, previous, next, input, {
      inspectionId,
      revision,
    });
    return { scope, assessments: next };
  }

  return {
    saveWithinTransaction,

    /** FR-002: tùy chọn xác nhận cho cán bộ ATTP đơn vị nhận. */
    async getOptions(
      id: string,
      principal: AuthPrincipal,
    ): Promise<SampleAssessmentOptionsResponseDTO> {
      const unitId = assertOfficer(principal);
      const db = await database();
      const incident = await repository.findOfficerIncident(db, id, unitId);
      if (!incident) throw new HttpError(404, NOT_FOUND);
      const scope = await loadScope(db, incident);
      const stored = await repository.findAssessments(db, incident.id);
      return mapAssessmentOptions(scope, normalizeStored(stored), {
        editable: EDITABLE_STATUSES.has(incident.status),
        hasResult: RESULT_STATUSES.has(incident.status),
      });
    },

    /** FR-006: sửa xác nhận khi phiếu INSPECTION_COMPLETED (thay toàn bộ tập). */
    async update(
      id: string,
      body: UpdateIncidentSampleAssessmentsRequestDTO,
      principal: AuthPrincipal,
    ): Promise<SampleAssessmentOptionsResponseDTO> {
      assertOfficer(principal);
      return authorizationTransaction(await database(), async (tx) => {
        const actor = await loadPrincipal(principal.id, tx);
        const unitId = assertOfficer(actor);
        if (unitId !== principal.communeFoodSafetyUnitId)
          throw new HttpError(403, "Phạm vi tài khoản đã thay đổi");
        await repository.lockIncident(tx, id);
        const incident = await repository.findOfficerIncident(tx, id, unitId);
        if (!incident) throw new HttpError(404, NOT_FOUND);
        if (incident.status !== "INSPECTION_COMPLETED")
          throw new HttpError(
            409,
            "Chỉ sửa xác nhận mẫu lưu khi hồ sơ đã có kết quả kiểm tra và chưa đóng",
          );
        const inspectionId = await repository.findLatestCompletedInspectionId(
          tx,
          id,
        );
        if (!inspectionId)
          throw new HttpError(409, "Hồ sơ chưa có kết quả kiểm tra");
        const saved = await saveWithinTransaction(tx, {
          incidentId: id,
          inspectionId,
          actorId: actor.id,
          at: now(),
          mode: "EDIT",
          resultSummary: null,
          sampleAssessments: body.sampleAssessments,
          mealAssessments: body.mealAssessments,
        });
        return mapAssessmentOptions(saved.scope, saved.assessments, {
          editable: true,
          hasResult: true,
        });
      });
    },

    /** FR-011: phần truy xuất ở trang chi tiết (cùng quyền và phạm vi với cây truy xuất). */
    async getFoodTrace(
      id: string,
      principal: AuthPrincipal,
    ): Promise<FoodTraceResponseDTO> {
      const scopeWhere = listScopes["food-safety-incident"](principal);
      const db = await database();
      const incident = await repository.findScopedIncident(db, id, scopeWhere);
      if (!incident) throw new HttpError(404, NOT_FOUND);
      const scope = await loadScope(db, incident);
      const stored = await repository.findAssessments(db, incident.id);
      const deliveryIds = new Set<string>();
      for (const item of scope.items.values())
        for (const lot of item.lots) deliveryIds.add(lot.deliveryId);
      const deliveries = await repository.findDeliveryInfo(db, [
        ...deliveryIds,
      ]);
      return buildFoodTrace(
        scope,
        normalizeStored(stored),
        RESULT_STATUSES.has(incident.status),
        new Map(deliveries.map((row) => [row.id, row])),
      );
    },
  };
}

function emptyAssessments(): NormalizedAssessments {
  return { recorded: false, samples: new Map(), kitchenFaults: new Map() };
}

export const incidentSampleAssessmentService =
  createIncidentSampleAssessmentService();
export type IncidentSampleAssessmentService = ReturnType<
  typeof createIncidentSampleAssessmentService
>;
