import { z } from "zod";
import {
  parseRequest,
  requestUuidSchema,
  requiredText,
} from "../../utils/request-validation";

export const MAX_SCHOOL_MEAL_SORT_ORDER = 32767;

const mealTime = z
  .string({ error: "Giờ phải có định dạng HH:mm" })
  .regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, {
    error: "Giờ phải có định dạng HH:mm từ 00:00 đến 23:59",
  })
  .nullable()
  .optional();

export const schoolMealCreateSchema = z.strictObject({
  name: requiredText(100),
  servingStart: mealTime,
  servingEnd: mealTime,
  // Deprecated (TASK-22): đã bỏ hạn nấu xong; chỉ nhận để client cũ không lỗi, máy chủ bỏ qua.
  cookCutoff: mealTime,
  // Deprecated: chỉ giữ tương thích với client cũ, thứ tự do máy chủ tính.
  sortOrder: z
    .number({ error: "Thứ tự phải là số nguyên từ 1 đến 32767" })
    .int({ error: "Thứ tự phải là số nguyên" })
    .min(1, { error: "Thứ tự tối thiểu là 1" })
    .max(MAX_SCHOOL_MEAL_SORT_ORDER, { error: "Thứ tự tối đa là 32767" })
    .optional(),
});

export const schoolMealUpdateSchema = schoolMealCreateSchema.partial().extend({
  isActive: z
    .boolean({ error: "Trạng thái phải là true hoặc false" })
    .optional(),
});

const schoolMealParamsSchema = z.strictObject({ id: requestUuidSchema });
/** `includeDeleted=true`: trả cả bữa đã xóa (cờ `isDeleted`) để hiển thị tên bữa của dữ liệu cũ. */
export const schoolMealListQuerySchema = z.strictObject({
  includeDeleted: z
    .enum(["true", "false"], {
      error: "includeDeleted chỉ nhận true hoặc false",
    })
    .optional()
    .transform((value) => value === "true"),
});
const dateMessage = "Ngày phải hợp lệ và có định dạng YYYY-MM-DD";

export const schoolMealOverdueQuerySchema = z.strictObject({
  date: z.iso
    .date({ error: dateMessage })
    .refine((value) => !value.startsWith("0000-"), { error: dateMessage })
    .optional(),
});

export const validateSchoolMealCreate = (body: unknown) =>
  parseRequest(schoolMealCreateSchema, body);
export const validateSchoolMealUpdate = (body: unknown) =>
  parseRequest(schoolMealUpdateSchema, body);
export const validateSchoolMealParams = (params: unknown) =>
  parseRequest(schoolMealParamsSchema, params);
export const validateSchoolMealQuery = (query: unknown) =>
  parseRequest(schoolMealListQuerySchema, query);
export const validateSchoolMealOverdueQuery = (query: unknown) =>
  parseRequest(schoolMealOverdueQuerySchema, query);
