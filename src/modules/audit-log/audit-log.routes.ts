import { Router } from "express";
import type { RequestHandler } from "express";
import { authenticate } from "../../middlewares/auth.middleware";
import { requirePermission } from "../../middlewares/permission.middleware";
import { createAuditLogController } from "./audit-log.controller";
import {
  AUDIT_LOG_VIEW_PERMISSION,
  auditLogService,
  type AuditLogService,
} from "./audit-log.service";

/**
 * Nhật ký thao tác của trường (specs/audit-log-management, BC-07). Chỉ có route đọc:
 * không có API sửa hay xoá nhật ký.
 */
export function createAuditLogRouter(
  service: AuditLogService = auditLogService,
  authHandler: RequestHandler = authenticate,
) {
  const router = Router();
  const controller = createAuditLogController(service);
  const viewer = requirePermission(AUDIT_LOG_VIEW_PERMISSION);
  const privateResponse: RequestHandler = (_req, res, next) => {
    res.setHeader("Cache-Control", "private, no-store");
    next();
  };
  router.get("/", authHandler, viewer, privateResponse, controller.list);
  router.get(
    "/filters",
    authHandler,
    viewer,
    privateResponse,
    controller.filters,
  );
  router.get("/:id", authHandler, viewer, privateResponse, controller.get);
  return router;
}
