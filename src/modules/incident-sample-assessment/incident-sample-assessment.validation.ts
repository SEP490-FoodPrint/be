import { z } from "zod";
import {
  parseRequest,
  requestUuidSchema,
} from "../../utils/request-validation";

/** E2: hai trạng thái xác nhận mẫu lưu của một món trong mẻ nấu. */
export const SAMPLE_ASSESSMENT_STATUSES = ["NO_ISSUE", "HAS_ISSUE"] as const;
export const MAX_SAMPLE_ASSESSMENTS = 500;
export const MAX_ASSESSMENT_LOTS = 100;
export const ISSUE_TEXT_MIN = 10;
export const ISSUE_TEXT_MAX = 2000;

/**
 * multipart chỉ gửi chuỗi: danh sách là chuỗi JSON mảng; chuỗi rỗng = không gửi;
 * JSON sai để Zod báo lỗi danh sách.
 */
export const jsonArrayString = (value: unknown) => {
  if (typeof value !== "string") return value;
  if (!value.trim()) return undefined;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
};

/** Mô tả tùy chọn: cắt khoảng trắng; `null`/chuỗi rỗng coi như không gửi. */
const optionalIssueText = (label: string) =>
  z
    .string({ error: `${label} phải là văn bản` })
    .trim()
    .max(ISSUE_TEXT_MAX, {
      error: `${label} chỉ nhận tối đa ${ISSUE_TEXT_MAX} ký tự`,
    })
    .nullish()
    .transform((value) => (value ? value : undefined));

/**
 * E2-E5: một mục xác nhận. `HAS_ISSUE` cần 1..n lô không trùng và mô tả 10-2000 ký tự;
 * `NO_ISSUE` không có lô, không có mô tả (`null`, mảng rỗng, chuỗi rỗng coi như không gửi).
 */
export const sampleAssessmentItemSchema = z
  .strictObject({
    cookingBatchId: requestUuidSchema,
    dishId: requestUuidSchema,
    status: z.enum(SAMPLE_ASSESSMENT_STATUSES, {
      error: "Trạng thái xác nhận mẫu lưu không hợp lệ",
    }),
    ingredientLotIds: z
      .array(requestUuidSchema, {
        error: "Danh sách nguyên liệu có vấn đề không hợp lệ",
      })
      .max(MAX_ASSESSMENT_LOTS, {
        error: `Tối đa ${MAX_ASSESSMENT_LOTS} nguyên liệu mỗi mẫu`,
      })
      .nullish(),
    description: optionalIssueText("Mô tả vấn đề"),
  })
  .superRefine((item, context) => {
    const lots = item.ingredientLotIds ?? [];
    if (item.status === "HAS_ISSUE") {
      if (!lots.length)
        context.addIssue({
          code: "custom",
          path: ["ingredientLotIds"],
          message: "Chọn ít nhất một nguyên liệu có vấn đề",
        });
      else if (new Set(lots).size !== lots.length)
        context.addIssue({
          code: "custom",
          path: ["ingredientLotIds"],
          message: "Mỗi lô nguyên liệu chỉ được chọn một lần",
        });
      if (!item.description)
        context.addIssue({
          code: "custom",
          path: ["description"],
          message: "Nhập mô tả vấn đề của mẫu",
        });
      else if (item.description.length < ISSUE_TEXT_MIN)
        context.addIssue({
          code: "custom",
          path: ["description"],
          message: `Mô tả vấn đề cần ít nhất ${ISSUE_TEXT_MIN} ký tự`,
        });
      return;
    }
    if (lots.length)
      context.addIssue({
        code: "custom",
        path: ["ingredientLotIds"],
        message: "Mục không có vấn đề không được chọn nguyên liệu",
      });
    if (item.description)
      context.addIssue({
        code: "custom",
        path: ["description"],
        message: "Mục không có vấn đề không được có mô tả",
      });
  })
  .transform((item) => ({
    cookingBatchId: item.cookingBatchId,
    dishId: item.dishId,
    status: item.status,
    ingredientLotIds:
      item.status === "HAS_ISSUE" ? (item.ingredientLotIds ?? []) : [],
    description:
      item.status === "HAS_ISSUE" ? (item.description ?? null) : null,
  }));

export const sampleAssessmentListSchema = z
  .array(sampleAssessmentItemSchema, {
    error: "Danh sách xác nhận mẫu lưu không hợp lệ",
  })
  .max(MAX_SAMPLE_ASSESSMENTS, {
    error: `Tối đa ${MAX_SAMPLE_ASSESSMENTS} mục xác nhận mẫu lưu`,
  })
  .superRefine((items, context) => {
    const seen = new Set<string>();
    items.forEach((item, index) => {
      const key = `${item.cookingBatchId}:${item.dishId}`;
      if (seen.has(key))
        context.addIssue({
          code: "custom",
          path: [index],
          message: "Món trong mẻ nấu này đã được xác nhận ở mục khác",
        });
      seen.add(key);
    });
  });

/** Trường multipart của form ghi kết quả (chuỗi JSON mảng; rỗng/không gửi = `[]`). */
export const multipartSampleAssessmentsField = z.preprocess(
  jsonArrayString,
  sampleAssessmentListSchema.default([]),
);

export const incidentSampleAssessmentParamsSchema = z.strictObject({
  id: requestUuidSchema,
});

/** `PUT /:id/sample-assessments`: thay toàn bộ tập xác nhận (E13). */
export const updateIncidentSampleAssessmentsSchema = z.strictObject({
  sampleAssessments: sampleAssessmentListSchema,
});

export const validateIncidentSampleAssessmentParams = (value: unknown) =>
  parseRequest(incidentSampleAssessmentParamsSchema, value);
export const validateUpdateIncidentSampleAssessments = (value: unknown) =>
  parseRequest(updateIncidentSampleAssessmentsSchema, value);
