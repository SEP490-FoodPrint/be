import type { Request, Response } from "express";
import { asyncHandler } from "../../utils/async-handler";
import { evidenceFilesOf } from "../../utils/evidence-files";
import { requirePrincipal } from "../../utils/authorization";
import { sendSuccess } from "../../utils/response";
import {
  foodSafetyIncidentService,
  type FoodSafetyIncidentService,
} from "./food-safety-incident.service";
import {
  validateCancelFoodSafetyIncident,
  validateDirectFoodSafetyIncident,
  validateFoodSafetyIncidentListQuery,
  validateFoodSafetyIncidentMealOptionsQuery,
  validateFoodSafetyIncidentParams,
  validateFoodSafetyIncidentSnapshotParams,
  validateForwardFoodSafetyIncident,
  validateReportFoodSafetyIncident,
  validateSendFoodSafetyIncidentSchoolAlerts,
  validateUpdateFoodSafetyIncidentCulprits,
} from "./food-safety-incident.validation";

/** PR-G: thêm file multipart (trường `files`) vào body trước khi validate. */
const withFiles = (req: Request) => ({
  ...(req.body as Record<string, unknown>),
  files: evidenceFilesOf(req.files),
});

function privateResult(
  res: Response,
  result: unknown,
  message: string,
  status = 200,
) {
  res.setHeader("Cache-Control", "private, no-store");
  sendSuccess(res, result, message, status);
}

export function createFoodSafetyIncidentController(
  service: FoodSafetyIncidentService = foodSafetyIncidentService,
) {
  return {
    getAll: asyncHandler(async (req, res) => {
      privateResult(
        res,
        await service.getAll(
          validateFoodSafetyIncidentListQuery(req.query),
          requirePrincipal(req),
        ),
        "Lấy danh sách sự cố an toàn thực phẩm thành công",
      );
    }),
    getMealOptions: asyncHandler(async (req, res) => {
      privateResult(
        res,
        await service.getMealOptions(
          validateFoodSafetyIncidentMealOptionsQuery(req.query),
          requirePrincipal(req),
        ),
        "Lấy danh sách bữa ăn nghi ngờ thành công",
      );
    }),
    getOne: asyncHandler(async (req, res) => {
      const { id } = validateFoodSafetyIncidentParams(req.params);
      privateResult(
        res,
        await service.getOne(id, requirePrincipal(req)),
        "Lấy chi tiết sự cố an toàn thực phẩm thành công",
      );
    }),
    getTraceTree: asyncHandler(async (req, res) => {
      const { id } = validateFoodSafetyIncidentParams(req.params);
      privateResult(
        res,
        await service.getTraceTree(id, requirePrincipal(req)),
        "Lấy cây truy xuất sự cố thành công",
      );
    }),
    getTraceSnapshot: asyncHandler(async (req, res) => {
      const { id, version } = validateFoodSafetyIncidentSnapshotParams(
        req.params,
      );
      privateResult(
        res,
        await service.getTraceSnapshot(id, version, requirePrincipal(req)),
        "Lấy snapshot truy xuất thành công",
      );
    }),
    updateCulprits: asyncHandler(async (req, res) => {
      const { id } = validateFoodSafetyIncidentParams(req.params);
      privateResult(
        res,
        await service.updateCulprits(
          id,
          validateUpdateFoodSafetyIncidentCulprits(req.body),
          requirePrincipal(req),
        ),
        "Đã cập nhật danh sách đối tượng nguyên nhân",
      );
    }),
    getRelatedSchools: asyncHandler(async (req, res) => {
      const { id } = validateFoodSafetyIncidentParams(req.params);
      privateResult(
        res,
        await service.getRelatedSchools(id, requirePrincipal(req)),
        "Lấy danh sách trường liên đới thành công",
      );
    }),
    sendSchoolAlerts: asyncHandler(async (req, res) => {
      const { id } = validateFoodSafetyIncidentParams(req.params);
      privateResult(
        res,
        await service.sendSchoolAlerts(
          id,
          validateSendFoodSafetyIncidentSchoolAlerts(req.body),
          requirePrincipal(req),
        ),
        "Đã gửi cảnh báo tới các trường liên đới",
        201,
      );
    }),
    report: asyncHandler(async (req, res) => {
      privateResult(
        res,
        await service.report(
          validateReportFoodSafetyIncident(withFiles(req)),
          requirePrincipal(req),
        ),
        "Đã gửi báo cáo sự cố tới Ban Giám hiệu",
        201,
      );
    }),
    createDirect: asyncHandler(async (req, res) => {
      privateResult(
        res,
        await service.createDirect(
          validateDirectFoodSafetyIncident(withFiles(req)),
          requirePrincipal(req),
        ),
        "Đã lập hồ sơ sự cố và gửi ATTP",
        201,
      );
    }),
    forward: asyncHandler(async (req, res) => {
      const { id } = validateFoodSafetyIncidentParams(req.params);
      privateResult(
        res,
        await service.forward(
          id,
          validateForwardFoodSafetyIncident(req.body),
          requirePrincipal(req),
        ),
        "Đã chuyển hồ sơ sự cố lên ATTP",
      );
    }),
    cancel: asyncHandler(async (req, res) => {
      const { id } = validateFoodSafetyIncidentParams(req.params);
      privateResult(
        res,
        await service.cancel(
          id,
          validateCancelFoodSafetyIncident(req.body),
          requirePrincipal(req),
        ),
        "Đã hủy hồ sơ sự cố",
      );
    }),
  };
}
