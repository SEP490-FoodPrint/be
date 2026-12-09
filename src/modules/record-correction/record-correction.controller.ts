import { asyncHandler } from "../../utils/async-handler";
import { requirePrincipal } from "../../utils/authorization";
import { sendSuccess } from "../../utils/response";
import {
  recordCorrectionService,
  type RecordCorrectionService,
} from "./record-correction.service";
import {
  validateCorrectionCreate,
  validateCorrectionListQuery,
  validateCorrectionParams,
  validateCorrectionRecordParams,
  validateCorrectionReject,
} from "./record-correction.validation";

export function createRecordCorrectionController(
  service: RecordCorrectionService = recordCorrectionService,
) {
  return {
    list: asyncHandler(async (req, res) => {
      const query = validateCorrectionListQuery(req.query);
      sendSuccess(res, await service.list(query, requirePrincipal(req)));
    }),
    summary: asyncHandler(async (req, res) => {
      sendSuccess(res, await service.summary(requirePrincipal(req)));
    }),
    get: asyncHandler(async (req, res) => {
      const { id } = validateCorrectionParams(req.params);
      sendSuccess(res, await service.get(id, requirePrincipal(req)));
    }),
    history: asyncHandler(async (req, res) => {
      const params = validateCorrectionRecordParams(req.params);
      sendSuccess(res, await service.history(params, requirePrincipal(req)));
    }),
    create: asyncHandler(async (req, res) => {
      const input = validateCorrectionCreate(req.body);
      sendSuccess(
        res,
        await service.create(input, requirePrincipal(req)),
        "Đã gửi yêu cầu điều chỉnh",
        201,
      );
    }),
    approve: asyncHandler(async (req, res) => {
      const { id } = validateCorrectionParams(req.params);
      sendSuccess(
        res,
        await service.approve(id, requirePrincipal(req)),
        "Đã duyệt điều chỉnh",
      );
    }),
    reject: asyncHandler(async (req, res) => {
      const { id } = validateCorrectionParams(req.params);
      const { note } = validateCorrectionReject(req.body);
      sendSuccess(
        res,
        await service.reject(id, note, requirePrincipal(req)),
        "Đã từ chối yêu cầu điều chỉnh",
      );
    }),
    withdraw: asyncHandler(async (req, res) => {
      const { id } = validateCorrectionParams(req.params);
      sendSuccess(
        res,
        await service.withdraw(id, requirePrincipal(req)),
        "Đã rút yêu cầu điều chỉnh",
      );
    }),
  };
}
