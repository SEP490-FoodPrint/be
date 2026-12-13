import { Router } from "express";
import type { RequestHandler } from "express";
import { authenticate } from "../../middlewares/auth.middleware";
import {
  requirePermission,
  requireResource,
} from "../../middlewares/permission.middleware";
import { receiveEvidenceFiles } from "../../utils/evidence-files";
import { createFoodSafetyIncidentController } from "./food-safety-incident.controller";
import {
  foodSafetyIncidentService,
  type FoodSafetyIncidentService,
} from "./food-safety-incident.service";

export function createFoodSafetyIncidentRouter(
  service: FoodSafetyIncidentService = foodSafetyIncidentService,
  authHandler: RequestHandler = authenticate,
) {
  const router = Router();
  const controller = createFoodSafetyIncidentController(service);
  const resource = requireResource("food-safety-incident");
  const manage = requirePermission("food_safety_incident.manage");
  router.get("/", authHandler, resource, controller.getAll);
  router.get(
    "/meal-options",
    authHandler,
    requirePermission(
      "food_safety_incident.report",
      "food_safety_incident.create",
    ),
    controller.getMealOptions,
  );
  router.post(
    "/",
    authHandler,
    requirePermission("food_safety_incident.report"),
    receiveEvidenceFiles,
    controller.report,
  );
  router.post(
    "/direct",
    authHandler,
    requirePermission("food_safety_incident.create"),
    receiveEvidenceFiles,
    controller.createDirect,
  );
  router.get("/:id", authHandler, resource, controller.getOne);
  router.get("/:id/trace-tree", authHandler, resource, controller.getTraceTree);
  router.get(
    "/:id/trace-snapshots/:version",
    authHandler,
    resource,
    controller.getTraceSnapshot,
  );
  router.put(
    "/:id/culprits",
    authHandler,
    requirePermission("food_safety_inspection.manage"),
    controller.updateCulprits,
  );
  router.get(
    "/:id/related-schools",
    authHandler,
    requirePermission("food_safety_incident.view_related_schools"),
    controller.getRelatedSchools,
  );
  router.post(
    "/:id/school-alerts",
    authHandler,
    requirePermission("food_safety_incident.alert_schools"),
    controller.sendSchoolAlerts,
  );
  router.post(
    "/:id/forward",
    authHandler,
    requirePermission("food_safety_incident.forward"),
    controller.forward,
  );
  router.post("/:id/cancel", authHandler, manage, controller.cancel);
  return router;
}

export default createFoodSafetyIncidentRouter();
