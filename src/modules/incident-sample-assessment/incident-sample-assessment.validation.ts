import { z } from "zod";
import {
  parseRequest,
  requestUuidSchema,
} from "../../utils/request-validation";

/** E2: hai trạng thái xác nhận mẫu lưu của một món trong mẻ nấu. */
export const SAMPLE_ASSESSMENT_STATUSES = ["NO_ISSUE", "HAS_ISSUE"] as const;
export const MAX_SAMPLE_ASSESSMENTS = 500;
export const MAX_MEAL_ASSESSMENTS = 100;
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

const mealDateSchema = z
  .string({ error: "Ngày bữa ăn không hợp lệ" })
  .regex(/^\d{4}-\d{2}-\d{2}$/, {
    error: "Ngày bữa ăn phải có dạng YYYY-MM-DD",
  })
  .refine(
    (value) => {
      const date = new Date(`${value}T00:00:00.000Z`);
      return (
        !Number.isNaN(date.getTime()) &&
        date.toISOString().slice(0, 10) === value
      );
    },
    { error: "Ngày bữa ăn không hợp lệ" },
  );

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

/** E6: bữa có lỗi chế biến hoặc bảo quản tại bếp (có mặt trong mảng = có lỗi bếp). */
export const mealAssessmentItemSchema = z.strictObject({
  mealDate: mealDateSchema,
  schoolMealId: requestUuidSchema,
  kitchenFaultDescription: z
    .string({ error: "Mô tả lỗi tại bếp phải là văn bản" })
    .trim()
    .min(ISSUE_TEXT_MIN, {
      error: `Mô tả lỗi tại bếp cần ít nhất ${ISSUE_TEXT_MIN} ký tự`,
    })
    .max(ISSUE_TEXT_MAX, {
      error: `Mô tả lỗi tại bếp chỉ nhận tối đa ${ISSUE_TEXT_MAX} ký tự`,
    }),
});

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

export const mealAssessmentListSchema = z
  .array(mealAssessmentItemSchema, {
    error: "Danh sách lỗi tại bếp theo bữa không hợp lệ",
  })
  .max(MAX_MEAL_ASSESSMENTS, {
    error: `Tối đa ${MAX_MEAL_ASSESSMENTS} bữa có lỗi tại bếp`,
  })
  .superRefine((items, context) => {
    const seen = new Set<string>();
    items.forEach((item, index) => {
      const key = `${item.mealDate}:${item.schoolMealId}`;
      if (seen.has(key))
        context.addIssue({
          code: "custom",
          path: [index],
          message: "Bữa ăn này đã được khai báo lỗi tại bếp ở mục khác",
        });
      seen.add(key);
    });
  });

/** Trường multipart của form ghi kết quả (chuỗi JSON mảng; rỗng/không gửi = `[]`). */
export const multipartSampleAssessmentsField = z.preprocess(
  jsonArrayString,
  sampleAssessmentListSchema.default([]),
);
export const multipartMealAssessmentsField = z.preprocess(
  jsonArrayString,
  mealAssessmentListSchema.default([]),
);

export const incidentSampleAssessmentParamsSchema = z.strictObject({
  id: requestUuidSchema,
});

/** `PUT /:id/sample-assessments`: thay toàn bộ tập xác nhận (E13). */
export const updateIncidentSampleAssessmentsSchema = z.strictObject({
  sampleAssessments: sampleAssessmentListSchema,
  mealAssessments: mealAssessmentListSchema,
});

export const validateIncidentSampleAssessmentParams = (value: unknown) =>
  parseRequest(incidentSampleAssessmentParamsSchema, value);
export const validateUpdateIncidentSampleAssessments = (value: unknown) =>
  parseRequest(updateIncidentSampleAssessmentsSchema, value);
