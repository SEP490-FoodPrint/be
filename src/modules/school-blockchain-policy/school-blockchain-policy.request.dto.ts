import type { z } from "zod";
import type {
  policyChangeParamsSchema,
  policyChangeSchema,
} from "./school-blockchain-policy.validation";

export type PolicyChangeRequestDTO = z.infer<typeof policyChangeSchema>;
export type PolicyChangeParamsRequestDTO = z.infer<
  typeof policyChangeParamsSchema
>;
