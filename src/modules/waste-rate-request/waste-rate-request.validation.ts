import { z } from "zod";
import {
  parseRequest,
  requestUuidSchema,
} from "../../utils/request-validation";

export const WASTE_RATE_REQUEST_STATUSES = [
  "PENDING",
  "APPROVED",
  "REJECTED",
  "CANCELLED",
] as const;

/** Tỷ lệ hao hụt dạng thập phân (20% = 0.2): 0 <= r < 1, tối đa 4 chữ số thập phân (2 chữ số theo %). */
const wasteRateSchema = z
  .number({ error: "Tỷ lệ hao hụt phải là số" })
  .refine(Number.isFinite, { error: "Tỷ lệ hao hụt phải là số" })
  .refine((value) => value >= 0 && value < 1, {
    error: "Tỷ lệ hao hụt phải từ 0% đến dưới 100%",
  })
  .refine(
    (value) => Math.abs(value * 10000 - Math.round(value * 10000)) < 1e-6,
    { error: "Tỷ lệ hao hụt chỉ nhận tối đa 2 chữ số thập phân theo %" },
  )
  .transform((value) => (Math.round(value * 10000) / 10000).toFixed(4));

const note = (label: string) =>
  z
    .string({ error: `${label} phải là chuỗi` })
    .trim()
    .max(500, { error: `${label} tối đa 500 ký tự` });

export const wasteRateRequestCreateSchema = z.strictObject({
  reason: note("Lý do").min(1, { error: "Vui lòng nhập lý do đề xuất" }),
  items: z
    .array(
      z.strictObject({
        ingredientEntryId: requestUuidSchema,
        wasteRate: wasteRateSchema,
      }),
      { error: "Danh sách nguyên liệu không hợp lệ" },
    )
    .min(1, { error: "Đề xuất cần ít nhất một nguyên liệu" })
    .max(500, { error: "Đề xuất tối đa 500 nguyên liệu" })
    .refine(
      (items) =>
        new Set(items.map((item) => item.ingredientEntryId)).size ===
        items.length,
      { error: "Mỗi nguyên liệu chỉ xuất hiện một lần trong đề xuất" },
    ),
});

export const wasteRateRequestApproveSchema = z.strictObject({
  note: note("Ghi chú").optional(),
});

export const wasteRateRequestRejectSchema = z.strictObject({
  note: note("Lý do từ chối").min(1, {
    error: "Vui lòng nhập lý do từ chối",
  }),
});

export const wasteRateRequestParamsSchema = z.strictObject({
  id: requestUuidSchema,
});

export const wasteRateRequestListQuerySchema = z.strictObject({
  status: z
    .enum(WASTE_RATE_REQUEST_STATUSES, { error: "Trạng thái không hợp lệ" })
    .optional(),
  page: z
    .string()
    .regex(/^[1-9]\d{0,5}$/, { error: "Trang không hợp lệ" })
    .transform(Number)
    .optional(),
  limit: z
    .string()
    .regex(/^[1-9]\d{0,2}$/, { error: "Số dòng không hợp lệ" })
    .transform(Number)
    .refine((value) => value <= 100, { error: "Tối đa 100 dòng mỗi trang" })
    .optional(),
});

export const validateWasteRateRequestCreate = (value: unknown) =>
  parseRequest(wasteRateRequestCreateSchema, value);
export const validateWasteRateRequestApprove = (value: unknown) =>
  parseRequest(wasteRateRequestApproveSchema, value ?? {});
export const validateWasteRateRequestReject = (value: unknown) =>
  parseRequest(wasteRateRequestRejectSchema, value);
export const validateWasteRateRequestParams = (value: unknown) =>
  parseRequest(wasteRateRequestParamsSchema, value);
export const validateWasteRateRequestListQuery = (value: unknown) =>
  parseRequest(wasteRateRequestListQuerySchema, value);
