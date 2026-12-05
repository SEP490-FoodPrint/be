import { Router } from "express";
import type { ErrorRequestHandler, RequestHandler } from "express";
import { authenticate } from "../../middlewares/auth.middleware";
import {
  requirePermission,
  requireResource,
} from "../../middlewares/permission.middleware";
import { sendError } from "../../utils/response";
import { createOrganizationController } from "./organization.controller";
import {
  organizationService,
  type OrganizationService,
} from "./organization.service";
import { OrganizationValidationError } from "./organization.validation";

const organizationValidationErrorHandler: ErrorRequestHandler = (
  error: unknown,
  _req,
  res,
  next,
) => {
  if (!(error instanceof OrganizationValidationError)) return next(error);
  return sendError(res, error.message, error.statusCode, {
    fields: error.fields,
  });
};

export function createOrganizationRouter(
  service: OrganizationService = organizationService,
  authHandler: RequestHandler = authenticate,
) {
  const router = Router();
  const controller = createOrganizationController(service);

  // Public endpoints (Không yêu cầu đăng nhập)
  router.get("/public", controller.getPublicSchools);
  router.get("/public/locations", controller.getPublicLocations);
  router.get("/public/code/:code", controller.getPublicSchoolByCode);
  router.get("/public/:schoolCode/grades", controller.getPublicSchoolGrades);
  router.get("/public/:schoolCode/daily-menu", controller.getPublicDailyMenu);
  router.get("/public/:schoolCode/weekly-menu", controller.getPublicWeeklyMenu);
  router.get(
    "/public/:schoolCode/suppliers",
    controller.getPublicSchoolSuppliers,
  );
  router.get("/public/:id", controller.getPublicSchoolById);

  // Internal admin endpoint
  router.get(
    "/",
    authHandler,
    requireResource("organization"),
    controller.getAll,
  );

  // schoolId luôn lấy từ phiên, client không truyền trường
  router.get(
    "/me/cooking-mode",
    authHandler,
    requirePermission("school_cooking_mode.manage"),
    controller.getCookingMode,
  );
  router.patch(
    "/me/cooking-mode",
    authHandler,
    requirePermission("school_cooking_mode.manage"),
    controller.updateCookingMode,
  );
  router.get(
    "/me/batch1-order-mode",
    authHandler,
    requirePermission(
      "school_batch1_order_mode.manage",
      "supply_request.create",
    ),
    controller.getBatch1OrderMode,
  );
  router.patch(
    "/me/batch1-order-mode",
    authHandler,
    requirePermission("school_batch1_order_mode.manage"),
    controller.updateBatch1OrderMode,
  );
  router.get(
    "/me/meal-times",
    authHandler,
    requirePermission("school_meal_times.manage"),
    controller.getMealTimes,
  );
  router.patch(
    "/me/meal-times",
    authHandler,
    requirePermission("school_meal_times.manage"),
    controller.updateMealTimes,
  );
  router.get(
    "/me/sample-policy",
    authHandler,
    requirePermission("school_sample_policy.manage"),
    controller.getSamplePolicy,
  );
  router.patch(
    "/me/sample-policy",
    authHandler,
    requirePermission("school_sample_policy.manage"),
    controller.updateSamplePolicy,
  );
  router.get(
    "/me/delivery-inspection-roles",
    authHandler,
    requirePermission("school_delivery_inspection.manage"),
    controller.getDeliveryInspectionRoles,
  );
  router.put(
    "/me/delivery-inspection-roles",
    authHandler,
    requirePermission("school_delivery_inspection.manage"),
    controller.updateDeliveryInspectionRoles,
  );
  router.get(
    "/summary",
    authHandler,
    requireResource("organization"),
    controller.getSummary,
  );
  router.get(
    "/:id",
    authHandler,
    requireResource("organization"),
    controller.getById,
  );
  router.use(organizationValidationErrorHandler);
  return router;
}

export default createOrganizationRouter();
