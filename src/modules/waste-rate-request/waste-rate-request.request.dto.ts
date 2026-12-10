import type { z } from "zod";
import type {
  wasteRateRequestCreateSchema,
  wasteRateRequestListQuerySchema,
} from "./waste-rate-request.validation";

export type WasteRateRequestCreateRequestDTO = z.infer<
  typeof wasteRateRequestCreateSchema
>;
export type WasteRateRequestListQueryRequestDTO = z.infer<
  typeof wasteRateRequestListQuerySchema
>;
