import { z } from "zod";
import {
  driverNameSchema,
  driverPhoneSchema,
} from "../supply-week/supply-week.validation";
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

/** Số suất phân bổ dương, tối đa 2 chữ số thập phân. */
const portionCount = z
  .number({ error: "Số suất phải là số" })
  .positive({ error: "Số suất phải lớn hơn 0" })
  // So sánh có sai số: số thực IEEE-754 làm 10.05 * 100 = 1005.0000000000001 (BUG-11).
  .refine((value) => Math.abs(Math.round(value * 100) - value * 100) < 1e-6, {
    error: "Số suất tối đa 2 chữ số thập phân",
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

const isoDatetime = z
  .string({ error: "Thời điểm phải theo định dạng ISO" })
  .datetime({ offset: true, message: "Thời điểm không hợp lệ" });

const declarationLotChange = z
  .strictObject({
    lotId: requestUuidSchema,
    lotCode: requiredText(80).optional(),
    manufactureDate: isoDay.nullable().optional(),
    expiryDate: isoDay.nullable().optional(),
  })
  .refine(
    (lot) =>
      lot.lotCode !== undefined ||
      lot.manufactureDate !== undefined ||
      lot.expiryDate !== undefined,
    { error: "Mỗi lô cần ít nhất một giá trị điều chỉnh" },
  );

const declarationItemChange = z
  .strictObject({
    deliveryItemId: requestUuidSchema,
    sourceFacilityId: requestUuidSchema.optional(),
    lots: z
      .array(declarationLotChange, { error: "Danh sách lô không hợp lệ" })
      .min(1)
      .max(50)
      .optional(),
  })
  .refine(
    (item) => item.sourceFacilityId !== undefined || item.lots !== undefined,
    { error: "Mỗi dòng hàng cần ít nhất một thông tin điều chỉnh" },
  );

const allocationBatchEntry = z.strictObject({
  cookingBatchId: requestUuidSchema,
  dishId: requestUuidSchema,
  allocatedPortions: portionCount,
});

const allocationClassEntry = z.strictObject({
  mealAllocationId: requestUuidSchema,
  batches: z
    .array(allocationBatchEntry, { error: "Danh sách mẻ phân bổ không hợp lệ" })
    .min(1, { error: "Mỗi lớp cần ít nhất một mẻ phân bổ" })
    .max(50, { error: "Tối đa 50 dòng mẻ mỗi lớp" }),
});

const reason = requiredText(255);

export const correctionCreateSchema = z.discriminatedUnion(
  "kind",
  [
    z
      .strictObject({
        kind: z.literal("DELIVERY_DECLARATION"),
        recordId: requestUuidSchema,
        reason,
        vehiclePlate: requiredText(40).optional(),
        driverName: driverNameSchema.nullable().optional(),
        driverPhone: driverPhoneSchema.nullable().optional(),
        items: z
          .array(declarationItemChange, {
            error: "Danh sách dòng hàng không hợp lệ",
          })
          .min(1)
          .max(50)
          .optional(),
      })
      .refine(
        (v) =>
          v.vehiclePlate !== undefined ||
          v.driverName !== undefined ||
          v.driverPhone !== undefined ||
          v.items !== undefined,
        { error: "Cần ít nhất một thông tin khai báo thay đổi" },
      ),
    z
      .strictObject({
        kind: z.literal("DELIVERY_INSPECTION"),
        recordId: requestUuidSchema,
        reason,
        decision: z.enum(["APPROVE", "REJECT"], {
          error: "Quyết định phải là APPROVE hoặc REJECT",
        }),
        inspectionNote: z
          .string({ error: "Ghi chú kiểm nhận phải là chuỗi" })
          .trim()
          .max(500, { error: "Ghi chú kiểm nhận tối đa 500 ký tự" })
          .nullable()
          .optional(),
        keepExistingPhoto: z.boolean().optional(),
      })
      .refine(
        (v) =>
          v.decision !== "REJECT" ||
          (typeof v.inspectionNote === "string" &&
            v.inspectionNote.trim().length > 0),
        {
          error: "Khi đổi sang Không đạt cần nhập ghi chú/lý do kiểm nhận.",
          path: ["inspectionNote"],
        },
      ),
    z.strictObject({
      kind: z.literal("RETAINED_SAMPLE"),
      recordId: requestUuidSchema,
      reason,
      storageUnitId: requestUuidSchema.optional(),
      storageLocation: z
        .string({ error: "Vị trí ngăn lưu không hợp lệ" })
        .trim()
        .regex(/^Ngăn [1-9]\d{0,2}$/, {
          error: "Vị trí ngăn lưu phải có dạng 'Ngăn <số>'",
        })
        .optional(),
      quantity: quantity.optional(),
      sampledAt: isoDatetime.optional(),
    }),
    z.strictObject({
      kind: z.literal("MEAL_DISTRIBUTION"),
      subjectDate: isoDay,
      mealType: requiredText(30),
      reason,
      allocations: z
        .array(allocationClassEntry, {
          error: "Danh sách lớp phân bổ không hợp lệ",
        })
        .min(1, { error: "Cần ít nhất một lớp cần điều chỉnh phân bổ" })
        .max(100, { error: "Tối đa 100 lớp trong một yêu cầu" }),
    }),
  ],
  { error: "Loại bản ghi điều chỉnh không hợp lệ" },
);

export const correctionParamsSchema = z.strictObject({
  id: requestUuidSchema,
});

export const correctionRecordParamsSchema = z.strictObject({
  kind: z.enum(
    [
      "DELIVERY_DECLARATION",
      "DELIVERY_INSPECTION",
      "RETAINED_SAMPLE",
      "MEAL_DISTRIBUTION",
    ],
    {
      error: "Loại bản ghi điều chỉnh không hợp lệ",
    },
  ),
  recordId: z
    .string({ error: "Mã bản ghi không hợp lệ" })
    .trim()
    .min(1, { error: "Mã bản ghi không được để trống" })
    .max(120, { error: "Mã bản ghi không hợp lệ" }),
});

export const correctionListQuerySchema = z.strictObject({
  status: z
    .enum(["PENDING", "APPROVED", "REJECTED", "WITHDRAWN"], {
      error: "Trạng thái không hợp lệ",
    })
    .optional(),
  kind: z
    .enum(
      [
        "DELIVERY_DECLARATION",
        "DELIVERY_INSPECTION",
        "RETAINED_SAMPLE",
        "MEAL_DISTRIBUTION",
      ],
      {
        error: "Loại bản ghi điều chỉnh không hợp lệ",
      },
    )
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
