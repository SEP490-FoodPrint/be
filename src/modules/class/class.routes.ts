import { Router } from "express";
import type { RequestHandler } from "express";
import { authenticate } from "../../middlewares/auth.middleware";
import {
  requirePermission,
  requireResource,
} from "../../middlewares/permission.middleware";
import { createClassController } from "./class.controller";
import { classService, type ClassService } from "./class.service";

export function createClassRouter(
  service: ClassService = classService,
  authHandler: RequestHandler = authenticate,
) {
  const router = Router();
  const controller = createClassController(service);
  router.get(
    "/academic-years",
    authHandler,
    requireResource("class"),
    controller.getAcademicYears,
  );
  router.get(
    "/meal-portion-lock",
    authHandler,
    requirePermission("class.manage"),
    controller.getMealPortionLock,
  );
  router.get(
    "/eligible-teachers",
    authHandler,
    requirePermission("class_assignment.manage"),
    controller.getEligibleTeachers,
  );
  router.put(
    "/:classId/homeroom-teacher",
    authHandler,
    requirePermission("class_assignment.manage"),
    controller.assignHomeroomTeacher,
  );
  router.delete(
    "/:classId/homeroom-teacher",
    authHandler,
    requirePermission("class_assignment.manage"),
    controller.removeHomeroomTeacher,
  );
  router.post(
    "/import",
    authHandler,
    requirePermission("class.manage"),
    controller.importClasses,
  );
  router.post(
    "/copy",
    authHandler,
    requirePermission("class.manage"),
    controller.copyClasses,
  );
  router.patch(
    "/:classId/status",
    authHandler,
    requirePermission("class.manage"),
    controller.changeStatus,
  );
  router.patch(
    "/:classId",
    authHandler,
    requirePermission("class.manage"),
    controller.updateClass,
  );
  router.post(
    "/",
    authHandler,
    requirePermission("class.manage"),
    controller.createClass,
  );
  router.get("/", authHandler, requireResource("class"), controller.getAll);
  return router;
}

export default createClassRouter();

export function createClassSchoolRouter(
  authHandler: RequestHandler = authenticate,
  service: ClassService = classService,
) {
  const router = Router({ mergeParams: true });
  router.get(
    "/",
    authHandler,
    requireResource("class"),
    createClassController(service).getBySchool,
  );
  return router;
}
