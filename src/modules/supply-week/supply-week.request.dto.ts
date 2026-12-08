import type { z } from "zod";
import type {
  supplyWeekAcceptBodySchema,
  supplyWeekCreateBodySchema,
  supplyWeekDayParamsSchema,
  supplyWeekDayUpdateBodySchema,
  supplyWeekDeliveryParamsSchema,
  supplyWeekDeliveryUpdateBodySchema,
  supplyWeekListQuerySchema,
  supplyWeekParamsSchema,
  supplyWeekQuerySchema,
} from "./supply-week.validation";

export type SupplyWeekQueryRequestDTO = z.infer<typeof supplyWeekQuerySchema>;
export type SupplyWeekListQueryRequestDTO = z.infer<
  typeof supplyWeekListQuerySchema
>;
export type SupplyWeekCreateRequestDTO = z.infer<
  typeof supplyWeekCreateBodySchema
>;
export type SupplyWeekParamsRequestDTO = z.infer<typeof supplyWeekParamsSchema>;
export type SupplyWeekDayParamsRequestDTO = z.infer<
  typeof supplyWeekDayParamsSchema
>;
export type SupplyWeekDayUpdateRequestDTO = z.infer<
  typeof supplyWeekDayUpdateBodySchema
>;
export type SupplyWeekAcceptRequestDTO = z.infer<
  typeof supplyWeekAcceptBodySchema
>;
export type SupplyWeekDeliveryParamsRequestDTO = z.infer<
  typeof supplyWeekDeliveryParamsSchema
>;
export type SupplyWeekDeliveryUpdateRequestDTO = z.infer<
  typeof supplyWeekDeliveryUpdateBodySchema
>;
