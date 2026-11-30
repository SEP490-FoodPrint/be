import { asyncHandler } from "../../utils/async-handler";
import { requirePrincipal } from "../../utils/authorization";
import { sendSuccess } from "../../utils/response";
import type { SchoolTimeWindowService } from "./school-time-window.service";
import {
  validateEmptyQuery,
  validateProcessReminder,
  validateSchoolTimeWindows,
} from "./school-time-window.validation";

export function createSchoolTimeWindowController(
  service: SchoolTimeWindowService,
) {
  return {
    getMine: asyncHandler(async (req, res) => {
      validateEmptyQuery(req.query);
      sendSuccess(
        res,
        await service.getMine(requirePrincipal(req)),
        "Lấy mốc thời gian quy trình thành công",
      );
    }),
    replaceMine: asyncHandler(async (req, res) => {
      const input = validateSchoolTimeWindows(req.body);
      sendSuccess(
        res,
        await service.replaceMine(input, requirePrincipal(req)),
        "Đã lưu mốc thời gian quy trình",
      );
    }),
    listReminders: asyncHandler(async (req, res) => {
      validateEmptyQuery(req.query);
      sendSuccess(
        res,
        await service.listReminders(requirePrincipal(req)),
        "Lấy cấu hình cảnh báo quy trình thành công",
      );
    }),
    replaceReminders: asyncHandler(async (req, res) => {
      const input = validateProcessReminder(req.body);
      sendSuccess(
        res,
        await service.replaceReminders(input, requirePrincipal(req)),
        "Đã lưu cấu hình cảnh báo quy trình",
      );
    }),
  };
}
