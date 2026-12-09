import type { z } from "zod";
import type {
  wasteRateRequestApproveSchema,
  wasteRateRequestCreateSchema,
  wasteRateRequestListQuerySchema,
  wasteRateRequestRejectSchema,
} from "./waste-rate-request.validation";

export type WasteRateRequestCreateRequestDTO = z.infer<
  typeof wasteRateRequestCreateSchema
>;
export type WasteRateRequestApproveRequestDTO = z.infer<
  typeof wasteRateRequestApproveSchema
>;
export type WasteRateRequestRejectRequestDTO = z.infer<
  typeof wasteRateRequestRejectSchema
>;
export type WasteRateRequestListQueryRequestDTO = z.infer<
  typeof wasteRateRequestListQuerySchema
>;
