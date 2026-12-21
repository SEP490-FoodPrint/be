import type { z } from "zod";
import type {
  supplierForecastSchoolsQuerySchema,
  supplierForecastSchoolWeekParamsSchema,
  supplierForecastSchoolWeekQuerySchema,
} from "./supplier-supply-forecast.validation";

export type SupplierForecastSchoolsQuery = z.infer<
  typeof supplierForecastSchoolsQuerySchema
>;

export type SupplierForecastSchoolWeekRequest = z.infer<
  typeof supplierForecastSchoolWeekParamsSchema
> &
  z.infer<typeof supplierForecastSchoolWeekQuerySchema>;
