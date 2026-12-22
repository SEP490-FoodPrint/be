import { asyncHandler } from "../../utils/async-handler";
import { requirePrincipal } from "../../utils/authorization";
import { sendSuccess } from "../../utils/response";
import type { SchoolMealService } from "./school-meal.service";
import {
  validateSchoolMealCreate,
  validateSchoolMealOverdueQuery,
  validateSchoolMealParams,
  validateSchoolMealQuery,
  validateSchoolMealUpdate,
} from "./school-meal.validation";

export function createSchoolMealController(service: SchoolMealService) {
  return {
    overdue: asyncHandler(async (req, res) => {
      const input = validateSchoolMealOverdueQuery(req.query);
      const meals = await service.overdue(input, requirePrincipal(req));
      sendSuccess(res, meals, "Lấy danh sách bữa ăn quá giờ thành công.");
    }),
    list: asyncHandler(async (req, res) => {
      const query = validateSchoolMealQuery(req.query);
      const meals = await service.list(requirePrincipal(req), query);
      sendSuccess(res, meals, "Lấy danh sách bữa ăn thành công.");
    }),
    create: asyncHandler(async (req, res) => {
      const input = validateSchoolMealCreate(req.body);
      const meal = await service.create(input, requirePrincipal(req));
      sendSuccess(res, meal, "Đã thêm bữa ăn.", 201);
    }),
    update: asyncHandler(async (req, res) => {
      const { id } = validateSchoolMealParams(req.params);
      const input = validateSchoolMealUpdate(req.body);
      const meal = await service.update(id, input, requirePrincipal(req));
      sendSuccess(res, meal, "Đã cập nhật bữa ăn.");
    }),
    remove: asyncHandler(async (req, res) => {
      const { id } = validateSchoolMealParams(req.params);
      await service.remove(id, requirePrincipal(req));
      sendSuccess(res, null, "Đã xóa bữa ăn.");
    }),
  };
}
