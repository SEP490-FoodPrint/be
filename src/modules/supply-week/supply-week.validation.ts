import { z } from "zod";
import {
  parseRequest,
  requestUuidSchema,
} from "../../utils/request-validation";

const isoDateSchema = z
  .string({ error: "Ngày không hợp lệ" })
  .regex(/^\d{4}-\d{2}-\d{2}$/, { error: "Ngày không hợp lệ" })
  .refine((value) => {
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return (
      !Number.isNaN(parsed.getTime()) &&
      parsed.toISOString().slice(0, 10) === value
    );
  }, "Ngày không hợp lệ");

/** Thứ Hai của tuần (YYYY-MM-DD). */
const weekStartSchema = isoDateSchema.refine(
  (value) => new Date(`${value}T00:00:00.000Z`).getUTCDay() === 1,
  "Ngày đầu tuần phải là Thứ Hai",
);

/** Giờ giao HH:mm (giờ Việt Nam). */
const deliveryTimeSchema = z
  .string({ error: "Giờ giao không hợp lệ" })
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, {
    error: "Giờ giao phải có dạng HH:mm",
  });

const noteSchema = z
  .string({ error: "Ghi chú không hợp lệ" })
  .trim()
  .max(2000, { error: "Ghi chú tối đa 2000 ký tự" })
  .nullable()
  .optional()
  .transform((value) => (value === undefined ? undefined : value || null));

export const supplyWeekQuerySchema = z.strictObject({
  weekStart: weekStartSchema,
});

export const supplyWeekListQuerySchema = z.strictObject({
  weekStart: weekStartSchema.optional(),
});

export const supplyWeekCreateBodySchema = z.strictObject({
  weekStart: weekStartSchema,
  note: noteSchema,
  days: z
    .array(
      z.strictObject({
        date: isoDateSchema,
        deliveryTime: deliveryTimeSchema,
      }),
      { error: "Danh sách ngày giao phải là mảng" },
    )
    .min(1, { error: "Chọn ít nhất 1 ngày giao" })
    .max(7, { error: "Một tuần tối đa 7 ngày" })
    .refine(
      (days) => new Set(days.map((day) => day.date)).size === days.length,
      "Ngày giao bị trùng",
    ),
});

export const supplyWeekParamsSchema = z.strictObject({
  id: requestUuidSchema,
});

export const supplyWeekDayParamsSchema = z.strictObject({
  id: requestUuidSchema,
  date: isoDateSchema,
});

export const supplyWeekDayUpdateBodySchema = z
  .strictObject({
    deliveryTime: deliveryTimeSchema.optional(),
    note: noteSchema,
  })
  .refine(
    (value) => value.deliveryTime !== undefined || value.note !== undefined,
    "Không có thông tin cần sửa",
  );

/** Tên người: chữ cái (có dấu), khoảng trắng, dấu chấm, gạch nối, nháy đơn; bắt đầu bằng chữ cái. */
export const DRIVER_NAME_PATTERN = /^\p{L}[\p{L}\p{M} .'-]*$/u;
/** Di động Việt Nam sau khi chuẩn hóa: 0 + đầu số 3/5/7/8/9 + 8 số. */
export const DRIVER_PHONE_PATTERN = /^0[35789]\d{8}$/;
/** Bỏ khoảng trắng, dấu chấm, gạch nối, ngoặc; đầu +84 / 84 đổi thành 0. */
export function normalizeDriverPhone(value: string) {
  const digits = value.replace(/[\s.()-]/g, "");
  if (digits.startsWith("+84")) return `0${digits.slice(3)}`;
  if (/^84\d{9}$/.test(digits)) return `0${digits.slice(2)}`;
  return digits;
}

export const supplyWeekAcceptBodySchema = z.strictObject({
  vehiclePlate: z
    .string({ error: "Biển số xe là bắt buộc" })
    .trim()
    .min(1, { error: "Biển số xe không được để trống" })
    .max(40, { error: "Biển số xe chỉ nhận tối đa 40 ký tự" }),
  driverName: z
    .string({ error: "Tên tài xế là bắt buộc" })
    .trim()
    .transform((value) => value.replace(/\s+/g, " "))
    .pipe(
      z
        .string()
        .min(2, { error: "Tên tài xế phải có ít nhất 2 ký tự" })
        .max(100, { error: "Tên tài xế chỉ nhận tối đa 100 ký tự" })
        .regex(DRIVER_NAME_PATTERN, {
          error: "Tên tài xế chỉ gồm chữ cái và khoảng trắng",
        }),
    ),
  driverPhone: z
    .string({ error: "Số điện thoại tài xế là bắt buộc" })
    .trim()
    .transform(normalizeDriverPhone)
    .pipe(
      z.string().regex(DRIVER_PHONE_PATTERN, {
        error:
          "Số điện thoại tài xế không hợp lệ (di động Việt Nam 10 số, ví dụ 0912345678)",
      }),
    ),
  sources: z
    .array(
      z.strictObject({
        ingredientEntryId: requestUuidSchema,
        sourceFacilityId: requestUuidSchema,
      }),
      { error: "Danh sách nguồn cung ứng phải là mảng" },
    )
    .min(1, { error: "Chọn cơ sở cung ứng cho từng nguyên liệu" })
    .max(200, { error: "Tối đa 200 nguyên liệu" })
    .refine(
      (sources) =>
        new Set(sources.map((source) => source.ingredientEntryId)).size ===
        sources.length,
      "Mỗi nguyên liệu chỉ chọn một cơ sở cung ứng",
    ),
});

export const supplyWeekEmptySchema = z.strictObject({});

export const validateSupplyWeekQuery = (value: unknown) =>
  parseRequest(supplyWeekQuerySchema, value);
export const validateSupplyWeekListQuery = (value: unknown) =>
  parseRequest(supplyWeekListQuerySchema, value);
export const validateSupplyWeekCreateBody = (value: unknown) =>
  parseRequest(supplyWeekCreateBodySchema, value);
export const validateSupplyWeekParams = (value: unknown) =>
  parseRequest(supplyWeekParamsSchema, value);
export const validateSupplyWeekDayParams = (value: unknown) =>
  parseRequest(supplyWeekDayParamsSchema, value);
export const validateSupplyWeekDayUpdateBody = (value: unknown) =>
  parseRequest(supplyWeekDayUpdateBodySchema, value);
export const validateSupplyWeekAcceptBody = (value: unknown) =>
  parseRequest(supplyWeekAcceptBodySchema, value);
export const validateSupplyWeekEmptyQuery = (value: unknown) =>
  parseRequest(supplyWeekEmptySchema, value);
