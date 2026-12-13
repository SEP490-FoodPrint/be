import { Router } from "express";
import type { RequestHandler } from "express";
import { authenticate } from "../../middlewares/auth.middleware";
import { requirePermission } from "../../middlewares/permission.middleware";
import { receivePhoto } from "../../utils/record-photo";
import { createRecordCorrectionController } from "./record-correction.controller";
import {
  APPROVE_PERMISSION,
  REQUEST_PERMISSION,
  SUPPLIER_APPROVE_PERMISSION,
  SUPPLIER_REQUEST_PERMISSION,
  recordCorrectionService,
  type RecordCorrectionService,
} from "./record-correction.service";

/**
 * Điều chỉnh dữ liệu đã niêm phong cho 4 quy trình (giao hàng NCC, kiểm nhận, mẫu lưu, phân bổ).
 */
export function createRecordCorrectionRouter(
  service: RecordCorrectionService = recordCorrectionService,
  authHandler: RequestHandler = authenticate,
) {
  const router = Router();
  const controller = createRecordCorrectionController(service);
  const anyRole = requirePermission(
    APPROVE_PERMISSION,
    SUPPLIER_APPROVE_PERMISSION,
    SUPPLIER_REQUEST_PERMISSION,
    ...Object.values(REQUEST_PERMISSION),
  );
  const approver = requirePermission(
    APPROVE_PERMISSION,
    SUPPLIER_APPROVE_PERMISSION,
  );

  router.get("/", authHandler, anyRole, controller.list);
  router.post("/", authHandler, anyRole, receivePhoto, controller.create);
  router.get(
    "/records/:kind/:recordId",
    authHandler,
    anyRole,
    controller.history,
  );
  router.get("/summary", authHandler, anyRole, controller.summary);
  router.get("/:id", authHandler, anyRole, controller.get);
  router.post("/:id/approve", authHandler, approver, controller.approve);
  router.post("/:id/reject", authHandler, approver, controller.reject);
  router.post("/:id/withdraw", authHandler, anyRole, controller.withdraw);
  return router;
}
