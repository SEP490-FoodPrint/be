import { Router, type RequestHandler } from "express";
import { authenticate } from "../../middlewares/auth.middleware";
import { requirePermission } from "../../middlewares/permission.middleware";
import { createSchoolTimeWindowController } from "./school-time-window.controller";
import {
  PROCESS_REMINDER_MANAGE_PERMISSION,
  SCHOOL_TIME_WINDOWS_MANAGE_PERMISSION,
  SCHOOL_TIME_WINDOWS_VIEW_PERMISSION,
  schoolTimeWindowService,
  type SchoolTimeWindowService,
} from "./school-time-window.service";

/** Mount tại `/api/school-time-windows`: mốc thời gian quy trình của trường trong phiên (BGH ghi). */
export function createSchoolTimeWindowRouter(
  service: SchoolTimeWindowService = schoolTimeWindowService,
  authHandler: RequestHandler = authenticate,
) {
  const router = Router();
  const controller = createSchoolTimeWindowController(service);
  router.get(
    "/me",
    authHandler,
    requirePermission(
      SCHOOL_TIME_WINDOWS_VIEW_PERMISSION,
      SCHOOL_TIME_WINDOWS_MANAGE_PERMISSION,
    ),
    controller.getMine,
  );
  router.put(
    "/me",
    authHandler,
    requirePermission(SCHOOL_TIME_WINDOWS_MANAGE_PERMISSION),
    controller.replaceMine,
  );
  return router;
}

/** Mount tại `/api/process-reminders`: cấu hình cảnh báo theo quy trình (System Admin). */
export function createProcessReminderRouter(
  service: SchoolTimeWindowService = schoolTimeWindowService,
  authHandler: RequestHandler = authenticate,
) {
  const router = Router();
  const controller = createSchoolTimeWindowController(service);
  router.get(
    "/",
    authHandler,
    requirePermission(PROCESS_REMINDER_MANAGE_PERMISSION),
    controller.listReminders,
  );
  router.put(
    "/",
    authHandler,
    requirePermission(PROCESS_REMINDER_MANAGE_PERMISSION),
    controller.replaceReminders,
  );
  return router;
}
