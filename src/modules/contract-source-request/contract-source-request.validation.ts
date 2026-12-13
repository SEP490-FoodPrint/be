import { z } from "zod";
import {
  parseRequest,
  requestUuidSchema,
  requiredText,
} from "../../utils/request-validation";

const positiveInteger = (fallback: number) =>
  z
    .string({ error: "Phải là số nguyên dương" })
    .regex(/^[1-9]\d*$/, { error: "Phải là số nguyên dương" })
    .transform(Number)
    .refine(Number.isSafeInteger, { error: "Số vượt giới hạn cho phép" })
    .default(fallback);

const optionalTrimmedText = (maximum: number, label: string) =>
  z
    .union([
      z
        .string({ error: `${label} phải là văn bản` })
        .trim()
        .max(maximum, { error: `${label} chỉ nhận tối đa ${maximum} ký tự` }),
      z.null(),
    ])
    .optional()
    .transform((value) => (value && value.length > 0 ? value : null));

const optionalQueryString = (maximum: number) =>
  z
    .string({ error: "Giá trị truy vấn phải là chuỗi văn bản" })
    .trim()
    .max(maximum, { error: `Giá trị truy vấn tối đa ${maximum} ký tự` })
    .optional()
    .transform((value) => (value && value.length > 0 ? value : undefined));

export const contractSourceRequestStatusSchema = z.enum(
  ["PENDING", "APPROVED", "REJECTED", "CANCELLED"],
  { error: "Trạng thái yêu cầu nguồn cung không hợp lệ" },
);

export const contractSourceRequestListQuerySchema = z
  .strictObject({
    page: positiveInteger(1),
    limit: positiveInteger(20).refine((value) => value <= 100, {
      error: "limit tối đa 100",
    }),
    status: z
      .union([contractSourceRequestStatusSchema, z.literal("")])
      .optional()
      .transform((value) => (value ? value : undefined)),
    contractId: z
      .union([requestUuidSchema, z.literal("")])
      .optional()
      .transform((value) => (value ? value : undefined)),
    search: optionalQueryString(120),
  })
  .refine((value) => (value.page - 1) * value.limit <= 2_147_483_647, {
    path: ["page"],
    error: "page vượt giới hạn phân trang",
  });

export const createContractSourceRequestBodySchema = z.strictObject({
  contractId: requestUuidSchema,
  ingredientId: requestUuidSchema,
  sourceFacilityId: requestUuidSchema,
  note: optionalTrimmedText(1000, "Ghi chú"),
});

export const contractSourceRequestParamsSchema = z.strictObject({
  id: requestUuidSchema,
});

export const approveContractSourceRequestBodySchema = z.strictObject({
  decisionNote: optionalTrimmedText(1000, "Ghi chú phê duyệt"),
});

export const rejectContractSourceRequestBodySchema = z.strictObject({
  decisionNote: requiredText(1000),
});

export function validateContractSourceRequestListQuery(value: unknown) {
  return parseRequest(contractSourceRequestListQuerySchema, value);
}

export function validateCreateContractSourceRequestBody(value: unknown) {
  return parseRequest(createContractSourceRequestBodySchema, value);
}

export function validateContractSourceRequestParams(value: unknown) {
  return parseRequest(contractSourceRequestParamsSchema, value);
}

export function validateApproveContractSourceRequestBody(value: unknown) {
  return parseRequest(
    approveContractSourceRequestBodySchema,
    value === undefined ? {} : value,
  );
}

export function validateRejectContractSourceRequestBody(value: unknown) {
  return parseRequest(rejectContractSourceRequestBodySchema, value);
}
