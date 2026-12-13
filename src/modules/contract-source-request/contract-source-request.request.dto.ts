import type { z } from "zod";
import type {
  approveContractSourceRequestBodySchema,
  contractSourceRequestListQuerySchema,
  contractSourceRequestParamsSchema,
  createContractSourceRequestBodySchema,
  rejectContractSourceRequestBodySchema,
} from "./contract-source-request.validation";

export type ContractSourceRequestListQueryDTO = z.infer<
  typeof contractSourceRequestListQuerySchema
>;
export type CreateContractSourceRequestBodyDTO = z.infer<
  typeof createContractSourceRequestBodySchema
>;
export type ContractSourceRequestParamsDTO = z.infer<
  typeof contractSourceRequestParamsSchema
>;
export type ApproveContractSourceRequestBodyDTO = z.infer<
  typeof approveContractSourceRequestBodySchema
>;
export type RejectContractSourceRequestBodyDTO = z.infer<
  typeof rejectContractSourceRequestBodySchema
>;
