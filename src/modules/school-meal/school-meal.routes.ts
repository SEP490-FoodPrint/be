import { Router, type RequestHandler } from "express";
import { authenticate } from "../../middlewares/auth.middleware";
import { requirePermission } from "../../middlewares/permission.middleware";
import { createSchoolMealController } from "./school-meal.controller";
import {
  SCHOOL_MEAL_MANAGE_PERMISSION,
  schoolMealService,
  type SchoolMealService,
} from "./school-meal.service";

export function createSchoolMealRouter(
  service: SchoolMealService = schoolMealService,
  authHandler: RequestHandler = authenticate,
) {
  const router = Router();
  const controller = createSchoolMealController(service);
  const canManage = requirePermission(SCHOOL_MEAL_MANAGE_PERMISSION);
  router.use(authHandler);
  router.get("/", controller.list);
  router.get("/overdue", controller.overdue);
  router.post("/", canManage, controller.create);
  router.patch("/:id", canManage, controller.update);
  router.delete("/:id", canManage, controller.remove);
  return router;
}
