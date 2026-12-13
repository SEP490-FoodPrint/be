import { z } from "zod";
import {
  parseRequest,
  requestUuidSchema,
  requiredText,
} from "../../utils/request-validation";
import { evidenceFilesSchema } from "../../utils/evidence-files";

/** Trường văn bản trong multipart: chuỗi rỗng coi như không gửi. */
const blankAsUndefined = (value: unknown) =>
  typeof value === "string" && !value.trim() ? undefined : value;

/** multipart gửi số dưới dạng chuỗi; chỉ nhận chuỗi chữ số, còn lại để Zod báo lỗi. */
const digitsAsNumber = (value: unknown) =>
  typeof value === "string" && /^\d+$/.test(value.trim())
    ? Number(value.trim())
    : value;

/**
 * Chuẩn hóa danh sách UUID từ query param (`a,b` hoặc `["a","b"]`) hoặc multipart/JSON
 * (`'["a","b"]'`, `"a,b"`, hoặc `["a","b"]`).
 */
function parseUuidListInput(value: unknown): unknown {
  if (value === undefined || value === null) return undefined;
  if (Array.isArray(value)) {
    const items: unknown[] = [];
    for (const item of value) {
      if (typeof item === "string") {
        const trimmed = item.trim();
        if (!trimmed) continue;
        if (trimmed.includes(",")) {
          for (const part of trimmed.split(",")) {
            const p = part.trim();
            if (p) items.push(p);
          }
        } else {
          items.push(trimmed);
        }
      } else {
        items.push(item);
      }
    }
    return items;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    if (trimmed.startsWith("[")) {
      try {
        return JSON.parse(trimmed) as unknown;
      } catch {
        return value;
      }
    }
    return trimmed
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);
  }
  return value;
}

const uniqueUuidArray = (label: string, max = 100) =>
  z.preprocess(
    parseUuidListInput,
    z
      .array(requestUuidSchema, { error: `${label} không hợp lệ` })
      .min(1, { error: `Cần chọn ít nhất một ${label.toLowerCase()}` })
      .max(max, { error: `${label} tối đa ${max} mục` })
      .transform((ids) => [...new Set(ids)]),
  );

export const FOOD_SAFETY_INCIDENT_STATUSES = [
  "PENDING_SCHOOL_REVIEW",
  "SUBMITTED_TO_AUTHORITY",
  "AUTHORITY_ACKNOWLEDGED",
  "UNDER_INSPECTION",
  "INSPECTION_COMPLETED",
  "CLOSED",
  "CANCELLED_BY_SCHOOL",
] as const;

export const PRELIMINARY_ASSESSMENTS = [
  "SCHOOL_MEAL_SUSPECTED",
  "OUTSIDE_MEAL",
  "UNDETERMINED",
] as const;

export const CANCELLATION_REASONS = [
  "DUPLICATE_REPORT",
  "DATA_ENTRY_ERROR",
] as const;

export const CULPRIT_NODE_TYPES = [
  "INGREDIENT_LOT",
  "SUPPLIER",
  "SOURCE_FACILITY",
] as const;

const optionalText = (maximum: number) =>
  z
    .string({ error: "Trường phải là văn bản" })
    .trim()
    .max(maximum, { error: `Trường chỉ nhận tối đa ${maximum} ký tự` })
    .transform((value) => (value ? value : undefined))
    .optional();

const requiredIsoDateTime = z.preprocess(
  blankAsUndefined,
  z.iso
    .datetime({
      offset: true,
      error: "Thời điểm xảy ra không hợp lệ.",
    })
    .transform((value) => new Date(value)),
);

export const foodSafetyIncidentListQuerySchema = z.strictObject({
  page: z.coerce
    .number({ error: "page phải là số nguyên dương" })
    .int({ error: "page phải là số nguyên dương" })
    .positive({ error: "page phải là số nguyên dương" })
    .max(1_000_000, { error: "page vượt giới hạn phân trang" })
    .default(1),
  limit: z.coerce
    .number({ error: "limit phải là số nguyên dương" })
    .int({ error: "limit phải là số nguyên dương" })
    .min(1, { error: "limit phải là số nguyên dương" })
    .max(100, { error: "limit tối đa 100" })
    .default(20),
  status: z
    .enum(FOOD_SAFETY_INCIDENT_STATUSES, {
      error: "Trạng thái sự cố không hợp lệ",
    })
    .optional(),
});

/** GĐ1: `GET /food-safety-incidents/meal-options?classIds=...&occurredAt=...`. */
export const foodSafetyIncidentMealOptionsQuerySchema = z.strictObject({
  classIds: uniqueUuidArray("Lớp học", 100),
  occurredAt: requiredIsoDateTime,
});

export const foodSafetyIncidentParamsSchema = z.strictObject({
  id: requestUuidSchema,
});

/** PR5b: `GET /:id/trace-snapshots/:version`. */
export const foodSafetyIncidentSnapshotParamsSchema = z.strictObject({
  id: requestUuidSchema,
  version: z.coerce
    .number({ error: "version phải là số nguyên dương" })
    .int({ error: "version phải là số nguyên dương" })
    .positive({ error: "version phải là số nguyên dương" })
    .max(1_000_000, { error: "version vượt giới hạn" }),
});

const preliminaryFields = {
  preliminaryAssessment: z.enum(PRELIMINARY_ASSESSMENTS, {
    error: "Nhận định sơ bộ không hợp lệ",
  }),
  preliminaryNote: optionalText(2000),
};

/** Báo cáo của phụ huynh / GVCN (GĐ1 v2: bắt buộc occurredAt, classIds, mealSelections). */
export const reportFoodSafetyIncidentSchema = z.strictObject({
  title: requiredText(255),
  description: z
    .string({ error: "Mô tả phải là văn bản" })
    .trim()
    .min(10, { error: "Mô tả cần ít nhất 10 ký tự" })
    .max(2000, { error: "Mô tả chỉ nhận tối đa 2000 ký tự" }),
  reportedSymptomaticCount: z.preprocess(
    digitsAsNumber,
    z
      .number({ error: "Số người có triệu chứng phải là số nguyên" })
      .int({ error: "Số người có triệu chứng phải là số nguyên" })
      .min(1, { error: "Số người có triệu chứng tối thiểu là 1" })
      .max(100_000, { error: "Số người có triệu chứng tối đa 100000" }),
  ),
  symptomDescription: optionalText(2000),
  occurredAt: requiredIsoDateTime,
  classIds: uniqueUuidArray("Lớp học", 100),
  mealSelections: uniqueUuidArray("Bữa ăn nghi ngờ", 100),
  /** v6 (PR-G): file REPORT tùy chọn (Q29–Q31). */
  files: evidenceFilesSchema,
});

/** BGH tự lập hồ sơ gửi thẳng ATTP (GĐ1 v2). */
export const directFoodSafetyIncidentSchema =
  reportFoodSafetyIncidentSchema.extend(preliminaryFields);

/** BGH xác minh sơ bộ và chuyển ATTP (D6: chỉ JSON, bỏ upload file). */
export const forwardFoodSafetyIncidentSchema = z.strictObject({
  ...preliminaryFields,
});

/** BGH hủy khi trùng/nhập sai (Q4). */
export const cancelFoodSafetyIncidentSchema = z.strictObject({
  reason: z.enum(CANCELLATION_REASONS, { error: "Lý do hủy không hợp lệ" }),
  note: requiredText(2000),
});

export const culpritInputSchema = z.strictObject({
  nodeType: z.enum(CULPRIT_NODE_TYPES, {
    error: "Loại đối tượng nguyên nhân không hợp lệ",
  }),
  targetId: requestUuidSchema,
  note: optionalText(1000),
});

/** GĐ2: `PUT /:id/culprits`. */
export const updateFoodSafetyIncidentCulpritsSchema = z.strictObject({
  culprits: z
    .array(culpritInputSchema, { error: "Danh sách nguyên nhân không hợp lệ" })
    .max(100, { error: "Tối đa 100 nguyên nhân mỗi phiếu" })
    .refine(
      (items) =>
        new Set(items.map((item) => `${item.nodeType}:${item.targetId}`))
          .size === items.length,
      { error: "Mỗi nguyên nhân chỉ được chọn một lần" },
    ),
});

/** GĐ2: `POST /:id/school-alerts`. */
export const sendFoodSafetyIncidentSchoolAlertsSchema = z.strictObject({
  schoolIds: z
    .array(requestUuidSchema, { error: "Danh sách trường nhận không hợp lệ" })
    .min(1, { error: "Cần chọn ít nhất một trường để gửi cảnh báo" })
    .max(50, { error: "Tối đa 50 trường mỗi lần gửi cảnh báo" })
    .transform((ids) => [...new Set(ids)]),
  message: requiredText(2000),
});

export const validateFoodSafetyIncidentListQuery = (value: unknown) =>
  parseRequest(foodSafetyIncidentListQuerySchema, value ?? {});
export const validateFoodSafetyIncidentMealOptionsQuery = (value: unknown) =>
  parseRequest(foodSafetyIncidentMealOptionsQuerySchema, value ?? {});
export const validateFoodSafetyIncidentParams = (value: unknown) =>
  parseRequest(foodSafetyIncidentParamsSchema, value);
export const validateFoodSafetyIncidentSnapshotParams = (value: unknown) =>
  parseRequest(foodSafetyIncidentSnapshotParamsSchema, value);
export const validateReportFoodSafetyIncident = (value: unknown) =>
  parseRequest(reportFoodSafetyIncidentSchema, value);
export const validateDirectFoodSafetyIncident = (value: unknown) =>
  parseRequest(directFoodSafetyIncidentSchema, value);
export const validateForwardFoodSafetyIncident = (value: unknown) =>
  parseRequest(forwardFoodSafetyIncidentSchema, value);
export const validateCancelFoodSafetyIncident = (value: unknown) =>
  parseRequest(cancelFoodSafetyIncidentSchema, value);
export const validateUpdateFoodSafetyIncidentCulprits = (value: unknown) =>
  parseRequest(updateFoodSafetyIncidentCulpritsSchema, value);
export const validateSendFoodSafetyIncidentSchoolAlerts = (value: unknown) =>
  parseRequest(sendFoodSafetyIncidentSchoolAlertsSchema, value);
