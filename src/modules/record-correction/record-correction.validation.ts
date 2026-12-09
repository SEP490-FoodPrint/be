import { z } from "zod";
import {
  parseRequest,
  requestUuidSchema,
  requiredText,
} from "../../utils/request-validation";

/** Số lượng dương, tối đa 3 chữ số thập phân, gửi dạng chuỗi để không mất độ chính xác. */
const quantity = z
  .string({ error: "Số lượng phải là chuỗi số" })
  .trim()
  .regex(/^\d{1,11}(\.\d{1,3})?$/, {
    error: "Số lượng phải là số dương, tối đa 3 chữ số thập phân",
  })
  .refine((value) => Number(value) > 0, {
    error: "Số lượng phải lớn hơn 0",
  });

const isoDay = z
  .string({ error: "Ngày phải có dạng YYYY-MM-DD" })
  .regex(/^\d{4}-\d{2}-\d{2}$/, { error: "Ngày phải có dạng YYYY-MM-DD" })
  .refine(
    (value) =>
      !Number.isNaN(Date.parse(`${value}T00:00:00.000Z`)) &&
      new Date(`${value}T00:00:00.000Z`).toISOString().startsWith(value),
    { error: "Ngày không hợp lệ" },
  );

const inspectionChange = z
  .strictObject({
    lotId: requestUuidSchema,
    receivedQuantity: quantity.optional(),
    manufactureDate: isoDay.nullable().optional(),
    expiryDate: isoDay.nullable().optional(),
  })
  .refine(
    (change) =>
      change.receivedQuantity !== undefined ||
      change.manufactureDate !== undefined ||
      change.expiryDate !== undefined,
    { error: "Mỗi lô cần ít nhất một giá trị điều chỉnh" },
  );

const cookingChange = z.strictObject({
  ingredientLotId: requestUuidSchema,
  dishId: requestUuidSchema,
  quantityUsed: quantity,
});

const reason = requiredText(255);

export const correctionCreateSchema = z.discriminatedUnion(
  "kind",
  [
    z.strictObject({
      kind: z.literal("DELIVERY_INSPECTION"),
      recordId: requestUuidSchema,
      reason,
      changes: z
        .array(inspectionChange, { error: "Danh sách điều chỉnh không hợp lệ" })
        .min(1, { error: "Cần ít nhất một điều chỉnh" })
        .max(50, { error: "Tối đa 50 lô trong một yêu cầu" }),
    }),
    z.strictObject({
      kind: z.literal("COOKING_BATCH"),
      recordId: requestUuidSchema,
      reason,
      changes: z
        .array(cookingChange, { error: "Danh sách điều chỉnh không hợp lệ" })
        .min(1, { error: "Cần ít nhất một điều chỉnh" })
        .max(50, { error: "Tối đa 50 lô trong một yêu cầu" }),
    }),
  ],
  { error: "Loại bản ghi điều chỉnh không hợp lệ" },
);

export const correctionParamsSchema = z.strictObject({
  id: requestUuidSchema,
});

export const correctionRecordParamsSchema = z.strictObject({
  kind: z.enum(["DELIVERY_INSPECTION", "COOKING_BATCH"], {
    error: "Loại bản ghi điều chỉnh không hợp lệ",
  }),
  recordId: requestUuidSchema,
});

export const correctionListQuerySchema = z.strictObject({
  status: z
    .enum(["PENDING", "APPROVED", "REJECTED", "WITHDRAWN"], {
      error: "Trạng thái không hợp lệ",
    })
    .optional(),
  kind: z
    .enum(["DELIVERY_INSPECTION", "COOKING_BATCH"], {
      error: "Loại bản ghi điều chỉnh không hợp lệ",
    })
    .optional(),
  q: z
    .string()
    .trim()
    .min(1, { error: "Từ khóa tìm kiếm không được để trống" })
    .max(100, { error: "Từ khóa tìm kiếm tối đa 100 ký tự" })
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

export const correctionRejectSchema = z.strictObject({
  note: requiredText(255),
});

export const validateCorrectionCreate = (value: unknown) =>
  parseRequest(correctionCreateSchema, value);
export const validateCorrectionParams = (value: unknown) =>
  parseRequest(correctionParamsSchema, value);
export const validateCorrectionRecordParams = (value: unknown) =>
  parseRequest(correctionRecordParamsSchema, value);
export const validateCorrectionListQuery = (value: unknown) =>
  parseRequest(correctionListQuerySchema, value);
export const validateCorrectionReject = (value: unknown) =>
  parseRequest(correctionRejectSchema, value);
