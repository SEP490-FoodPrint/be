import { z } from "zod";
import {
  parseRequest,
  requestUuidSchema,
} from "../../utils/request-validation";
import { requiredEvidenceFilesSchema } from "../../utils/evidence-files";

/**
 * multipart chỉ gửi chuỗi: `atFaultSupplierIds` là chuỗi JSON mảng; chuỗi rỗng = không có;
 * JSON sai để Zod báo lỗi danh sách.
 */
const jsonStringAsValue = (value: unknown) => {
  if (typeof value !== "string") return value;
  if (!value.trim()) return undefined;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
};

export const INSPECTION_CONCLUSIONS = [
  "SUPPLIER_AT_FAULT",
  "SCHOOL_AT_FAULT",
  "MIXED_FAULT",
  "NOT_FOOD_RELATED",
  "INCONCLUSIVE",
] as const;
export const SUPPLIER_FINDINGS = [
  "AT_FAULT",
  "CLEARED",
  "INCONCLUSIVE",
] as const;
export const INSPECTION_CULPRIT_NODE_TYPES = [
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

export const foodSafetyInspectionIncidentParamsSchema = z.strictObject({
  id: requestUuidSchema,
});

export const foodSafetyInspectionParamsSchema = z.strictObject({
  id: requestUuidSchema,
  inspectionId: requestUuidSchema,
});

export const MAX_INSPECTION_MEMBERS = 20;

const memberText = (label: string) =>
  z
    .string({ error: `${label} phải là văn bản` })
    .trim()
    .min(1, { error: `Nhập ${label.toLowerCase()}` })
    .max(150, { error: `${label} chỉ nhận tối đa 150 ký tự` });

/**
 * US1: ATTP lập đoàn kiểm tra — specs/simplified-inspection-result: danh sách thành viên
 * (họ tên, chức vụ) theo thứ tự nhập; không nhận thời điểm kiểm tra (`scheduled_at` = lúc lập).
 * Sửa đoàn dùng cùng body.
 */
export const planFoodSafetyInspectionSchema = z.strictObject({
  members: z
    .array(
      z.strictObject({
        fullName: memberText("Họ và tên"),
        jobTitle: memberText("Chức vụ"),
      }),
      { error: "Danh sách thành viên đoàn kiểm tra không hợp lệ" },
    )
    .min(1, { error: "Đoàn kiểm tra cần ít nhất 1 người" })
    .max(MAX_INSPECTION_MEMBERS, {
      error: `Đoàn kiểm tra tối đa ${MAX_INSPECTION_MEMBERS} người`,
    }),
});

/**
 * US2: ATTP ghi kết quả một lần (Q26) — specs/simplified-inspection-result: file kết quả
 * bắt buộc, tóm tắt kết luận và NCC vi phạm (nếu có). `INSPECTION_CONCLUSIONS` /
 * `SUPPLIER_FINDINGS` chỉ còn mô tả dữ liệu kết quả cũ trong response.
 */
export const recordFoodSafetyInspectionResultSchema = z.strictObject({
  resultSummary: z
    .string({ error: "Tóm tắt kết luận phải là văn bản" })
    .trim()
    .min(10, { error: "Tóm tắt kết luận cần ít nhất 10 ký tự" })
    .max(4000, { error: "Tóm tắt kết luận chỉ nhận tối đa 4000 ký tự" }),
  atFaultSupplierIds: z.preprocess(
    jsonStringAsValue,
    z
      .array(requestUuidSchema, {
        error: "Danh sách NCC vi phạm không hợp lệ",
      })
      .max(50, { error: "Tối đa 50 NCC vi phạm mỗi đợt" })
      .refine((ids) => new Set(ids).size === ids.length, {
        error: "Mỗi NCC chỉ được chọn một lần",
      })
      .default([]),
  ),
  culprits: z.preprocess(
    jsonStringAsValue,
    z
      .array(
        z.strictObject({
          nodeType: z.enum(INSPECTION_CULPRIT_NODE_TYPES, {
            error: "Loại đối tượng nguyên nhân không hợp lệ",
          }),
          targetId: requestUuidSchema,
          note: optionalText(1000),
        }),
        { error: "Danh sách nguyên nhân không hợp lệ" },
      )
      .max(100, { error: "Tối đa 100 nguyên nhân mỗi lần ghi nhận" })
      .refine(
        (items) =>
          new Set(items.map((item) => `${item.nodeType}:${item.targetId}`))
            .size === items.length,
        { error: "Mỗi nguyên nhân chỉ được chọn một lần" },
      )
      .optional(),
  ),
  files: requiredEvidenceFilesSchema(
    "Cần đính kèm ít nhất 1 tệp kết quả kiểm tra",
  ),
});

/** US3: ATTP đóng hồ sơ. */
export const closeFoodSafetyIncidentSchema = z.strictObject({
  note: optionalText(2000),
});

export const validateFoodSafetyInspectionIncidentParams = (value: unknown) =>
  parseRequest(foodSafetyInspectionIncidentParamsSchema, value);
export const validateFoodSafetyInspectionParams = (value: unknown) =>
  parseRequest(foodSafetyInspectionParamsSchema, value);
export const validatePlanFoodSafetyInspection = (value: unknown) =>
  parseRequest(planFoodSafetyInspectionSchema, value);
export const updateFoodSafetyInspectionTeamSchema =
  planFoodSafetyInspectionSchema;
export const validateUpdateFoodSafetyInspectionTeam = (value: unknown) =>
  parseRequest(updateFoodSafetyInspectionTeamSchema, value);
export const validateRecordFoodSafetyInspectionResult = (value: unknown) =>
  parseRequest(recordFoodSafetyInspectionResultSchema, value);
export const validateCloseFoodSafetyIncident = (value: unknown) =>
  parseRequest(closeFoodSafetyIncidentSchema, value ?? {});
