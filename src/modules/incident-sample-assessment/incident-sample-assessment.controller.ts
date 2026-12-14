import type { Response } from "express";
import { asyncHandler } from "../../utils/async-handler";
import { requirePrincipal } from "../../utils/authorization";
import { sendSuccess } from "../../utils/response";
import {
  incidentSampleAssessmentService,
  type IncidentSampleAssessmentService,
} from "./incident-sample-assessment.service";
import {
  validateIncidentSampleAssessmentParams,
  validateUpdateIncidentSampleAssessments,
} from "./incident-sample-assessment.validation";

function privateResult(res: Response, result: unknown, message: string) {
  res.setHeader("Cache-Control", "private, no-store");
  sendSuccess(res, result, message);
}

export function createIncidentSampleAssessmentController(
  service: IncidentSampleAssessmentService = incidentSampleAssessmentService,
) {
  return {
    getOptions: asyncHandler(async (req, res) => {
      const { id } = validateIncidentSampleAssessmentParams(req.params);
      privateResult(
        res,
        await service.getOptions(id, requirePrincipal(req)),
        "Lấy danh sách mẫu lưu cần xác nhận thành công",
      );
    }),
    update: asyncHandler(async (req, res) => {
      const { id } = validateIncidentSampleAssessmentParams(req.params);
      privateResult(
        res,
        await service.update(
          id,
          validateUpdateIncidentSampleAssessments(req.body),
          requirePrincipal(req),
        ),
        "Đã cập nhật xác nhận mẫu lưu",
      );
    }),
    getFoodTrace: asyncHandler(async (req, res) => {
      const { id } = validateIncidentSampleAssessmentParams(req.params);
      privateResult(
        res,
        await service.getFoodTrace(id, requirePrincipal(req)),
        "Lấy thông tin truy xuất thực phẩm thành công",
      );
    }),
  };
}
