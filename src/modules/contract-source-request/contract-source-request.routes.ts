import { Router, type RequestHandler } from "express";
import { authenticate } from "../../middlewares/auth.middleware";
import {
  requirePermission,
  requireResource,
} from "../../middlewares/permission.middleware";
import { requirePrincipal } from "../../utils/authorization";
import { createContractSourceRequestController } from "./contract-source-request.controller";
import {
  assertSupplierRequester,
  contractSourceRequestService,
  type ContractSourceRequestService,
} from "./contract-source-request.service";

const requireSupplierAdminRequester: RequestHandler = (req, _res, next) => {
  try {
    assertSupplierRequester(requirePrincipal(req));
    next();
  } catch (error) {
    next(error);
  }
};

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
    requireSupplierAdminRequester,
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
    requireSupplierAdminRequester,
    controller.cancel,
  );

  return router;
}

export default createContractSourceRequestRouter();
