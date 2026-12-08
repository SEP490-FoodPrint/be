import { Router } from "express";
import type { RequestHandler } from "express";
import { authenticate } from "../../middlewares/auth.middleware";
import { requireResource } from "../../middlewares/permission.middleware";
import { createSupplyWeekController } from "./supply-week.controller";
import {
  supplyWeekService,
  type SupplyWeekService,
} from "./supply-week.service";

/** Mount tại `/api/supply-request-weeks` (specs/weekly-batch1-order). */
export function createSupplyWeekRouter(
  service: SupplyWeekService = supplyWeekService,
  authHandler: RequestHandler = authenticate,
) {
  const router = Router();
  const controller = createSupplyWeekController(service);
  router.get("/demand", authHandler, controller.demand);
  router.get("/", authHandler, requireResource("supply-week"), controller.list);
  router.post("/", authHandler, controller.create);
  router.get("/:id", authHandler, controller.detail);
  router.patch("/:id/days/:date", authHandler, controller.updateDay);
  router.post("/:id/accept", authHandler, controller.accept);
  router.patch(
    "/:id/deliveries/:deliveryId",
    authHandler,
    controller.updateDelivery,
  );
  return router;
}

export default createSupplyWeekRouter();
