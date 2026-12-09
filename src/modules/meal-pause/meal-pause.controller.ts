import { asyncHandler } from "../../utils/async-handler";
import { requirePrincipal } from "../../utils/authorization";
import { uuid } from "../../utils/auth-validation";
import { sendSuccess } from "../../utils/response";
import { resumePayload } from "./meal-pause.validation";
import type { MealPauseService } from "./meal-pause.service";

export function createMealPauseController(service: MealPauseService) {
  return {
    list: asyncHandler(async (req, res) => {
      sendSuccess(res, await service.list(requirePrincipal(req)));
    }),
    sendNotice: asyncHandler(async (req, res) => {
      sendSuccess(
        res,
        await service.sendNotice(requirePrincipal(req), uuid(req.params.id)),
        "Đã gửi thông báo tạm dừng bán trú",
      );
    }),
    sendResume: asyncHandler(async (req, res) => {
      sendSuccess(
        res,
        await service.sendResume(
          requirePrincipal(req),
          uuid(req.params.id),
          resumePayload(req.body as unknown).resumeOn,
        ),
        "Đã gửi thông báo ăn bán trú trở lại",
      );
    }),
  };
}
