import type { z } from "zod";
import type {
  correctionCreateSchema,
  correctionListQuerySchema,
  correctionParamsSchema,
  correctionRecordParamsSchema,
  correctionRejectSchema,
} from "./record-correction.validation";

export type RecordCorrectionCreateRequestDTO = z.infer<
  typeof correctionCreateSchema
>;
export type RecordCorrectionParamsRequestDTO = z.infer<
  typeof correctionParamsSchema
>;
export type RecordCorrectionRecordParamsRequestDTO = z.infer<
  typeof correctionRecordParamsSchema
>;
export type RecordCorrectionListQueryRequestDTO = z.infer<
  typeof correctionListQuerySchema
>;
export type RecordCorrectionRejectRequestDTO = z.infer<
  typeof correctionRejectSchema
>;
