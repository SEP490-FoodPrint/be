import type { z } from "zod";
import type {
  auditLogListQuerySchema,
  auditLogParamsSchema,
} from "./audit-log.validation";

export type AuditLogListQueryRequestDTO = z.infer<
  typeof auditLogListQuerySchema
>;
export type AuditLogParamsRequestDTO = z.infer<typeof auditLogParamsSchema>;
