import { Router } from "express";
import type { RequestHandler } from "express";
import { authenticate } from "../../middlewares/auth.middleware";
import { requirePermission } from "../../middlewares/permission.middleware";
import { createSchoolBlockchainPolicyController } from "./school-blockchain-policy.controller";
import {
  POLICY_MANAGE_PERMISSION,
  POLICY_VIEW_PERMISSION,
  schoolBlockchainPolicyService,
  type SchoolBlockchainPolicyService,
} from "./school-blockchain-policy.service";

/**
 * Mount tại `/api/school-blockchain-policy` (specs/school-blockchain-policy, BC-08).
 * Quản trị trường đặt hoặc huỷ lịch bật/tắt; BGH chỉ xem.
 */
export function createSchoolBlockchainPolicyRouter(
  service: SchoolBlockchainPolicyService = schoolBlockchainPolicyService,
  authHandler: RequestHandler = authenticate,
) {
  const router = Router();
  const controller = createSchoolBlockchainPolicyController(service);
  const manager = requirePermission(POLICY_MANAGE_PERMISSION);
  const privateResponse: RequestHandler = (_req, res, next) => {
    res.setHeader("Cache-Control", "private, no-store");
    next();
  };
  router.get(
    "/me",
    authHandler,
    requirePermission(POLICY_VIEW_PERMISSION, POLICY_MANAGE_PERMISSION),
    privateResponse,
    controller.getMine,
  );
  router.post(
    "/me/changes",
    authHandler,
    manager,
    privateResponse,
    controller.requestChange,
  );
  router.delete(
    "/me/changes/:id",
    authHandler,
    manager,
    privateResponse,
    controller.cancelChange,
  );
  return router;
}
