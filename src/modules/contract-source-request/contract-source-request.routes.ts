import { Router, type RequestHandler } from "express";
import { authenticate } from "../../middlewares/auth.middleware";
import {
  requirePermission,
  requireResource,
} from "../../middlewares/permission.middleware";
import { createContractSourceRequestController } from "./contract-source-request.controller";
import {
  contractSourceRequestService,
  type ContractSourceRequestService,
} from "./contract-source-request.service";

export function createContractSourceRequestRouter(
  service: ContractSourceRequestService = contractSourceRequestService,
  authHandler: RequestHandler = authenticate,
) {
  const router = Router();
  const controller = createContractSourceRequestController(service);

  router.get(
    "/",
    authHandler,
    requireResource("contract-source-request"),
    controller.list,
  );
  router.post(
    "/",
    authHandler,
    requirePermission("contract_source.request"),
    controller.create,
  );
  router.post(
    "/:id/approve",
    authHandler,
    requirePermission("contract_source.approve"),
    controller.approve,
  );
  router.post(
    "/:id/reject",
    authHandler,
    requirePermission("contract_source.approve"),
    controller.reject,
  );
  router.post(
    "/:id/cancel",
    authHandler,
    requirePermission("contract_source.request"),
    controller.cancel,
  );

  return router;
}

export default createContractSourceRequestRouter();
