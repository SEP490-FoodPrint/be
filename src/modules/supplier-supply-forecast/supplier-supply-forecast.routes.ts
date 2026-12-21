import { Router, type RequestHandler } from "express";
import { authenticate } from "../../middlewares/auth.middleware";
import { createSupplierSupplyForecastController } from "./supplier-supply-forecast.controller";
import {
  supplierSupplyForecastService,
  type SupplierSupplyForecastService,
} from "./supplier-supply-forecast.service";

export function createSupplierSupplyForecastRouter(
  service: SupplierSupplyForecastService = supplierSupplyForecastService,
  authHandler: RequestHandler = authenticate,
) {
  const router = Router();
  const controller = createSupplierSupplyForecastController(service);
  router.get("/schools", authHandler, controller.listSchools);
  router.get("/schools/:schoolId/week", authHandler, controller.getSchoolWeek);
  return router;
}
