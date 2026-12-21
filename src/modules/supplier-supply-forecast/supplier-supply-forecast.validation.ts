import { z } from "zod";
import {
  parseRequest,
  requestUuidSchema,
} from "../../utils/request-validation";

const mondaySchema = z.iso
  .date({ error: "Ngày phải có định dạng YYYY-MM-DD" })
  .transform((value) => new Date(value))
  .refine((date) => date.getUTCDay() === 1, {
    error: "Ngày bắt đầu tuần phải là Thứ Hai",
  })
  .optional();

export const supplierForecastSchoolsQuerySchema = z.strictObject({
  weekStart: z.preprocess(
    (value) => (value === "" ? undefined : value),
    mondaySchema,
  ),
});

export const supplierForecastSchoolWeekParamsSchema = z.strictObject({
  schoolId: requestUuidSchema,
});

export const supplierForecastSchoolWeekQuerySchema = z.strictObject({
  weekStart: mondaySchema,
});

export function validateSupplierForecastSchoolsQuery(query: unknown) {
  return parseRequest(supplierForecastSchoolsQuerySchema, query);
}

export function validateSupplierForecastSchoolWeek(
  params: unknown,
  query: unknown,
) {
  return {
    ...parseRequest(supplierForecastSchoolWeekParamsSchema, params),
    ...parseRequest(supplierForecastSchoolWeekQuerySchema, query),
  };
}
