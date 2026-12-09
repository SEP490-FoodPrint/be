import { Router } from "express";
import type { RequestHandler } from "express";
import { authenticate } from "../../middlewares/auth.middleware";
import { requirePermission } from "../../middlewares/permission.middleware";
import { createWasteRateRequestController } from "./waste-rate-request.controller";
import {
  WASTE_RATE_APPROVE_PERMISSION,
  WASTE_RATE_MANAGE_PERMISSION,
  wasteRateRequestService,
  type WasteRateRequestService,
} from "./waste-rate-request.service";

/**
 * Đề xuất đổi tỷ lệ hao hụt (TASK-30 phần A): bếp gửi / huỷ, BGH duyệt / từ chối; cả hai xem lịch sử.
 * Service kiểm tra lại quyền và phạm vi trường trong giao dịch.
 */
export function createWasteRateRequestRouter(
  service: WasteRateRequestService = wasteRateRequestService,
  authHandler: RequestHandler = authenticate,
) {
  const router = Router();
  const controller = createWasteRateRequestController(service);
  const viewer = requirePermission(
    WASTE_RATE_MANAGE_PERMISSION,
    WASTE_RATE_APPROVE_PERMISSION,
  );
  const kitchen = requirePermission(WASTE_RATE_MANAGE_PERMISSION);
  const board = requirePermission(WASTE_RATE_APPROVE_PERMISSION);
  router.get("/", authHandler, viewer, controller.list);
  router.post("/", authHandler, kitchen, controller.create);
  router.get("/:id", authHandler, viewer, controller.get);
  router.post("/:id/cancel", authHandler, kitchen, controller.cancel);
  router.post("/:id/approve", authHandler, board, controller.approve);
  router.post("/:id/reject", authHandler, board, controller.reject);
  return router;
}
