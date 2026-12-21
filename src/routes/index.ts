import { createMeasurementUnitRouter } from "../modules/measurement-unit/measurement-unit.routes";
import { createSupplyRoundRouter } from "../modules/supply-round/supply-round.routes";
import { createSupplierStaffRouter } from "../modules/supplier-staff/supplier-staff.routes";
import { createSupplierSchoolRouter } from "../modules/supplier-school/supplier-school.routes";
import { createContractTerminationRouter } from "../modules/contract-termination/contract-termination.routes";
import { createContractSourceRequestRouter } from "../modules/contract-source-request/contract-source-request.routes";
import { createMealPauseRouter } from "../modules/meal-pause/meal-pause.routes";
import { createClassSchoolRouter } from "../modules/class/class.routes";
import { createSchoolSupplierSchoolRouter } from "../modules/school-supplier/school-supplier.routes";
import { createUserSchoolRouter } from "../modules/user/user.routes";
import { createSupplierCertificationsChildRouter } from "../modules/supplier-certification/supplier-certification.routes";
import { createPermissionRouter } from "../modules/permission/permission.routes";
import type { RequestHandler } from "express";
import { authenticate } from "../middlewares/auth.middleware";
import { Router } from "express";
import { createAuthRouter } from "../modules/auth/auth.routes";
import type { AuthServices } from "../modules/auth/auth.routes";
import { createUserRouter } from "../modules/user/user.routes";
import { createAccountLifecycleRouter } from "../modules/account-lifecycle/account-lifecycle.routes";
import { createOrganizationRouter } from "../modules/organization/organization.routes";
import { createIngredientRouter } from "../modules/ingredient/ingredient.routes";
import { createMenuRouter } from "../modules/menu/menu.routes";
import { createSupplyOrderRouter } from "../modules/supply-order/supply-order.routes";
import { createSupplyWeekRouter } from "../modules/supply-week/supply-week.routes";
import { createWarehouseRouter } from "../modules/warehouse/warehouse.routes";
import { createKitchenRouter } from "../modules/kitchen/kitchen.routes";
import { createMealAttendanceRouter } from "../modules/meal-attendance/meal-attendance.routes";
import { createFeedbackRouter } from "../modules/feedback/feedback.routes";
import { createAuthorityComplaintRouter } from "../modules/authority-complaint/authority-complaint.routes";
import { createAuthorityOfficerRouter } from "../modules/authority-officer/authority-officer.routes";
import { createFoodSafetyIncidentRouter } from "../modules/food-safety-incident/food-safety-incident.routes";
import { createFoodSafetyInspectionRouter } from "../modules/food-safety-inspection/food-safety-inspection.routes";
import { createIncidentSampleAssessmentRouter } from "../modules/incident-sample-assessment/incident-sample-assessment.routes";
import {
  createIncidentEnforcementRouter,
  createSupplierEnforcementRouter,
} from "../modules/supplier-enforcement/supplier-enforcement.routes";
import { createSupplierRouter } from "../modules/supplier/supplier.routes";
import {
  createAuthorityRouter,
  createOrganizationLocationRouter,
} from "../modules/authority/authority.routes";
import { createClassRouter } from "../modules/class/class.routes";
import { createSchoolGradeRouter } from "../modules/school-grade/school-grade.routes";
import { createSourceFacilityRouter } from "../modules/source-facility/source-facility.routes";
import { createSupplierCertificationRouter } from "../modules/supplier-certification/supplier-certification.routes";
import { createRegistrationRouter } from "../modules/registration/registration.routes";
import { createSchoolSupplierRouter } from "../modules/school-supplier/school-supplier.routes";
import { createIngredientEntryRouter } from "../modules/ingredient-entry/ingredient-entry.routes";
import { createAllergyRouter } from "../modules/allergy/allergy.routes";
import { createSupplierOrderRouter } from "../modules/supplier-order/supplier-order.routes";
import { createSupplierSupplyForecastRouter } from "../modules/supplier-supply-forecast/supplier-supply-forecast.routes";
import { createDeliveryRouter } from "../modules/delivery/delivery.routes";
import { createDishRouter } from "../modules/dish/dish.routes";
import { createInventoryRouter } from "../modules/inventory/inventory.routes";
import { createRetainedSampleRouter } from "../modules/retained-sample/retained-sample.routes";
import { createMealAllocationRouter } from "../modules/meal-allocation/meal-allocation.routes";
import { createIngredientQualityFeedbackRouter } from "../modules/ingredient-quality-feedback/ingredient-quality-feedback.routes";
import { createReportingRouter } from "../modules/reporting/reporting.routes";
import { createFoodAnalysisRouter } from "../modules/food-analysis/food-analysis.routes";
import { createSchoolAlertRouter } from "../modules/school-alert/school-alert.routes";
import { createBlockchainProofRouter } from "../modules/blockchain-proof/blockchain-proof.routes";
import { createRecordCorrectionRouter } from "../modules/record-correction/record-correction.routes";
import { createAuditLogRouter } from "../modules/audit-log/audit-log.routes";
import { createWasteRateRequestRouter } from "../modules/waste-rate-request/waste-rate-request.routes";
import { createSchoolBlockchainPolicyRouter } from "../modules/school-blockchain-policy/school-blockchain-policy.routes";
import { createMenuReviewRouter } from "../modules/menu-review/menu-review.routes";
import { createSchoolOverviewRouter } from "../modules/school-overview/school-overview.routes";
import { createSupplierOnboardingRouter } from "../modules/supplier-onboarding/supplier-onboarding.routes";
import { createSchoolAcademicYearRouter } from "../modules/school-academic-year/school-academic-year.routes";
import {
  createProcessReminderRouter,
  createSchoolTimeWindowRouter,
} from "../modules/school-time-window/school-time-window.routes";
import { createSchoolMealRouter } from "../modules/school-meal/school-meal.routes";
import { createSampleStorageRouter } from "../modules/sample-storage/sample-storage.routes";
import { createDeliveryTraceRouter } from "../modules/delivery-trace/delivery-trace.routes";
import { createMealTraceabilityRouter } from "../modules/meal-traceability/meal-traceability.routes";
import type { DeliveryTraceService } from "../modules/delivery-trace/delivery-trace.service";

export type ApiRouterServices = {
  deliveryTraceService?: DeliveryTraceService;
};

export function createApiRouter(
  authHandler: RequestHandler = authenticate,
  authServices?: AuthServices,
  apiServices?: ApiRouterServices,
) {
  const router = Router();
  router.use("/measurement-units", createMeasurementUnitRouter(authHandler));

  // Health check endpoint
  router.get("/health", (req, res) => {
    res.json({
      status: "ok",
      service: "FoodPrint Backend API",
      architecture: "Modular Architecture",
      database: "PostgreSQL (Prisma)",
      timestamp: new Date().toISOString(),
    });
  });

  router.use(
    "/public/delivery-items",
    createDeliveryTraceRouter(apiServices?.deliveryTraceService),
  );

  router.use(createPermissionRouter(authHandler));
  router.use(createSupplierOnboardingRouter(authHandler));
  router.use("/school-overview", createSchoolOverviewRouter(authHandler));
  router.use("/auth", createAuthRouter(undefined, authHandler, authServices));
  router.use(
    "/supplier-staff",
    createSupplierStaffRouter(undefined, authHandler),
  );
  router.use(
    "/supplier-schools",
    createSupplierSchoolRouter(undefined, authHandler),
  );
  // specs/supplier-contract-termination
  router.use(
    "/contract-terminations",
    createContractTerminationRouter(undefined, authHandler),
  );
  // specs/food-safety-incident-v2
  router.use(
    "/contract-source-requests",
    createContractSourceRequestRouter(undefined, authHandler),
  );
  // specs/meal-pause-on-urgent-termination
  router.use("/meal-pauses", createMealPauseRouter(undefined, authHandler));
  router.use("/users", createUserRouter(undefined, authHandler));
  router.use("/users", createAccountLifecycleRouter(undefined, authHandler));
  router.use(
    "/schools/:schoolId/classes",
    createClassSchoolRouter(authHandler),
  );
  router.use(
    "/schools/:schoolId/suppliers",
    createSchoolSupplierSchoolRouter(authHandler),
  );
  router.use(
    "/schools/:schoolId/accounts",
    createUserSchoolRouter(authHandler),
  );
  router.use(
    "/suppliers/:supplierId/certifications",
    createSupplierCertificationsChildRouter(undefined, authHandler),
  );
  router.use(
    "/schools",
    createOrganizationLocationRouter("school", undefined, authHandler),
  );
  router.use("/schools", createOrganizationRouter(undefined, authHandler));
  router.use(
    "/schools/me/academic-years",
    createSchoolAcademicYearRouter(undefined, authHandler),
  );
  router.use(
    "/school-time-windows",
    createSchoolTimeWindowRouter(undefined, authHandler),
  );
  router.use("/school-meals", createSchoolMealRouter(undefined, authHandler));
  router.use(
    "/process-reminders",
    createProcessReminderRouter(undefined, authHandler),
  );
  router.use("/ingredients", createIngredientRouter(undefined, authHandler));
  router.use("/menus", createMenuRouter(undefined, authHandler));
  router.use(
    "/supply-requests",
    createSupplyOrderRouter(undefined, authHandler),
  );
  router.use(
    "/supply-request-weeks",
    createSupplyWeekRouter(undefined, authHandler),
  );
  router.use("/ingredient-lots", createWarehouseRouter(undefined, authHandler));
  router.use("/cooking-batches", createKitchenRouter(undefined, authHandler));
  router.use("/supply-rounds", createSupplyRoundRouter(authHandler));
  router.use(
    "/meal-portions",
    createMealAttendanceRouter(undefined, authHandler),
  );
  router.use("/meal-complaints", createFeedbackRouter(undefined, authHandler));
  router.use(
    "/authority-complaints",
    createAuthorityComplaintRouter(undefined, authHandler),
  );
  router.use(
    "/food-safety-incidents",
    createFoodSafetyIncidentRouter(undefined, authHandler),
  );
  router.use(
    "/food-safety-incidents",
    createFoodSafetyInspectionRouter(undefined, authHandler),
  );
  router.use(
    "/food-safety-incidents",
    createIncidentSampleAssessmentRouter(undefined, authHandler),
  );
  router.use(
    "/food-safety-incidents",
    createIncidentEnforcementRouter(undefined, authHandler),
  );
  router.use(
    "/supplier-enforcement-actions",
    createSupplierEnforcementRouter(undefined, authHandler),
  );
  router.use(
    "/suppliers",
    createOrganizationLocationRouter("supplier", undefined, authHandler),
  );
  router.use("/suppliers", createSupplierRouter(undefined, authHandler));
  router.use(
    "/commune-food-safety-units",
    createAuthorityRouter(undefined, authHandler),
  );
  router.use(
    "/authority-officers",
    createAuthorityOfficerRouter(undefined, authHandler),
  );
  router.use("/classes", createClassRouter(undefined, authHandler));
  router.use("/school-grades", createSchoolGradeRouter(undefined, authHandler));
  router.use(
    "/source-facilities",
    createSourceFacilityRouter(undefined, authHandler),
  );
  router.use(
    "/supplier-certifications",
    createSupplierCertificationRouter(undefined, authHandler),
  );
  router.use(
    "/registration-requests",
    createRegistrationRouter(undefined, authHandler, authServices?.onboarding),
  );
  router.use(
    "/school-supplier-relationships",
    createSchoolSupplierRouter(undefined, authHandler),
  );
  router.use(
    "/ingredient-entries",
    createIngredientEntryRouter(undefined, authHandler),
  );
  router.use("/class-allergies", createAllergyRouter(undefined, authHandler));
  router.use(
    "/deliveries/management",
    createSupplierOrderRouter(undefined, authHandler),
  );
  router.use("/deliveries", createDeliveryRouter(undefined, authHandler));
  router.use(
    "/supplier-supply-forecast",
    createSupplierSupplyForecastRouter(undefined, authHandler),
  );
  router.use("/dishes", createDishRouter(undefined, authHandler));
  router.use(
    "/inventory-transactions",
    createInventoryRouter(undefined, authHandler),
  );
  router.use(
    "/retained-food-samples",
    createRetainedSampleRouter(undefined, authHandler),
  );
  router.use(
    "/meal-allocations",
    createMealAllocationRouter(undefined, authHandler),
  );
  router.use(
    "/ingredient-quality-feedback",
    createIngredientQualityFeedbackRouter(undefined, authHandler),
  );
  router.use(
    "/food-safety-reports",
    createReportingRouter(undefined, authHandler),
  );
  router.use(
    "/food-analysis-results",
    createFoodAnalysisRouter(undefined, authHandler),
  );
  router.use(
    "/incident-school-alerts",
    createSchoolAlertRouter(undefined, authHandler),
  );
  router.use(
    "/blockchain-proofs",
    createBlockchainProofRouter(undefined, authHandler),
  );
  router.use(
    "/record-corrections",
    createRecordCorrectionRouter(undefined, authHandler),
  );
  router.use("/audit-logs", createAuditLogRouter(undefined, authHandler));
  router.use(
    "/waste-rate-requests",
    createWasteRateRequestRouter(undefined, authHandler),
  );
  router.use(
    "/school-blockchain-policy",
    createSchoolBlockchainPolicyRouter(undefined, authHandler),
  );
  router.use("/meal-traceability", createMealTraceabilityRouter());
  router.use("/menu-reviews", createMenuReviewRouter(undefined, authHandler));

  router.use("/v1/menus", createMenuRouter(undefined, authHandler, true));
  router.use("/v1/kitchen", createKitchenRouter(undefined, authHandler, true));
  router.use(
    "/v1/daily-meal-portions",
    createMealAttendanceRouter(undefined, authHandler, true),
  );
  router.use(
    "/v1/food-samples",
    createRetainedSampleRouter(undefined, authHandler),
  );
  router.use(
    "/v1/retained-samples",
    createRetainedSampleRouter(undefined, authHandler),
  );
  router.use(
    "/v1/kitchen/sample-storage-units",
    createSampleStorageRouter(undefined, authHandler),
  );
  router.use(
    "/v1/sample-storage-units",
    createSampleStorageRouter(undefined, authHandler),
  );
  router.use(
    "/sample-storage-units",
    createSampleStorageRouter(undefined, authHandler),
  );

  return router;
}
export default createApiRouter;
