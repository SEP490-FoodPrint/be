import { Router, type RequestHandler } from "express";
import { authenticate } from "../../middlewares/auth.middleware";
import { createMealPauseController } from "./meal-pause.controller";
import { mealPauseService, type MealPauseService } from "./meal-pause.service";

/** specs/meal-pause-on-urgent-termination: danh sách tạm dừng bán trú và nút gửi thông báo của BGH. */
export function createMealPauseRouter(
  service: MealPauseService = mealPauseService,
  authHandler: RequestHandler = authenticate,
) {
  const router = Router();
  const controller = createMealPauseController(service);
  router.use(authHandler);
  router.get("/", controller.list);
  router.post("/:id/notice", controller.sendNotice);
  router.post("/:id/resume", controller.sendResume);
  return router;
}
