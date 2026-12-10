import { Router } from "express";
import type { RequestHandler } from "express";
import { authenticate } from "../../middlewares/auth.middleware";
import { requirePermission } from "../../middlewares/permission.middleware";
import { createWasteRateRequestController } from "./waste-rate-request.controller";
import {
  WASTE_RATE_MANAGE_PERMISSION,
  wasteRateRequestService,
  type WasteRateRequestService,
} from "./waste-rate-request.service";

/**
 * Tỷ lệ hao hụt do Bếp tự quản lý: Bếp lưu thay đổi (áp dụng ngay hoặc chờ mở khoá) và xem lịch sử.
 * Service kiểm tra lại quyền và phạm vi trường trong giao dịch.
 */
export function createWasteRateRequestRouter(
  service: WasteRateRequestService = wasteRateRequestService,
  authHandler: RequestHandler = authenticate,
) {
  const router = Router();
  const controller = createWasteRateRequestController(service);
  const kitchen = requirePermission(WASTE_RATE_MANAGE_PERMISSION);
  router.get("/", authHandler, kitchen, controller.list);
  router.post("/", authHandler, kitchen, controller.create);
  router.get("/:id", authHandler, kitchen, controller.get);
  return router;
}
