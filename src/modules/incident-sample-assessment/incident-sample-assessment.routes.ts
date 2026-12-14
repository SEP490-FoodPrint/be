import { Router } from "express";
import type { RequestHandler } from "express";
import { authenticate } from "../../middlewares/auth.middleware";
import {
  requirePermission,
  requireResource,
} from "../../middlewares/permission.middleware";
import { createIncidentSampleAssessmentController } from "./incident-sample-assessment.controller";
import {
  incidentSampleAssessmentService,
  SAMPLE_ASSESSMENT_PERMISSION,
  type IncidentSampleAssessmentService,
} from "./incident-sample-assessment.service";

/** specs/incident-sample-assessment: gắn cùng mount `/api/food-safety-incidents`. */
export function createIncidentSampleAssessmentRouter(
  service: IncidentSampleAssessmentService = incidentSampleAssessmentService,
  authHandler: RequestHandler = authenticate,
) {
  const router = Router();
  const controller = createIncidentSampleAssessmentController(service);
  const manage = requirePermission(SAMPLE_ASSESSMENT_PERMISSION);
  router.get(
    "/:id/sample-assessment-options",
    authHandler,
    manage,
    controller.getOptions,
  );
  router.put("/:id/sample-assessments", authHandler, manage, controller.update);
  router.get(
    "/:id/food-trace",
    authHandler,
    requireResource("food-safety-incident"),
    controller.getFoodTrace,
  );
  return router;
}

export default createIncidentSampleAssessmentRouter();
