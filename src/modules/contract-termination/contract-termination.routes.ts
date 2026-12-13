import { Router, type RequestHandler } from "express";
import { authenticate } from "../../middlewares/auth.middleware";
import { createContractTerminationController } from "./contract-termination.controller";
import {
  contractTerminationService,
  type ContractTerminationService,
} from "./contract-termination.service";

/** specs/supplier-contract-termination: trường và quản trị NCC dùng chung; service kiểm tra bên. */
export function createContractTerminationRouter(
  service: ContractTerminationService = contractTerminationService,
  authHandler: RequestHandler = authenticate,
) {
  const router = Router();
  const controller = createContractTerminationController(service);
  router.use(authHandler);
  router.get("/", controller.list);
  router.post("/", controller.request);
  router.get("/notices", controller.notices);
  router.get("/replacement-opportunities", controller.opportunities);
  router.get("/:id", controller.detail);
  router.post("/:id/dismiss", controller.dismiss);
  router.post("/:id/withdraw", controller.withdraw);
  router.post("/:id/acknowledge", controller.acknowledge);
  router.put("/:id/replacements", controller.replacements);
  return router;
}
