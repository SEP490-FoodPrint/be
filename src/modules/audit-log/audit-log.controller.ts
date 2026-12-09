import { asyncHandler } from "../../utils/async-handler";
import { requirePrincipal } from "../../utils/authorization";
import { sendSuccess } from "../../utils/response";
import { auditLogService, type AuditLogService } from "./audit-log.service";
import {
  validateAuditLogListQuery,
  validateAuditLogParams,
} from "./audit-log.validation";

export function createAuditLogController(
  service: AuditLogService = auditLogService,
) {
  return {
    list: asyncHandler(async (req, res) => {
      const query = validateAuditLogListQuery(req.query);
      sendSuccess(res, await service.list(query, requirePrincipal(req)));
    }),
    filters: asyncHandler(async (req, res) => {
      sendSuccess(res, await service.filters(requirePrincipal(req)));
    }),
    get: asyncHandler(async (req, res) => {
      const { id } = validateAuditLogParams(req.params);
      sendSuccess(res, await service.get(id, requirePrincipal(req)));
    }),
  };
}
