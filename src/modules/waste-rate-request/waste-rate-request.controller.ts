import { asyncHandler } from "../../utils/async-handler";
import { requirePrincipal } from "../../utils/authorization";
import { sendSuccess } from "../../utils/response";
import {
  wasteRateRequestService,
  type WasteRateRequestService,
} from "./waste-rate-request.service";
import {
  validateWasteRateRequestApprove,
  validateWasteRateRequestCreate,
  validateWasteRateRequestListQuery,
  validateWasteRateRequestParams,
  validateWasteRateRequestReject,
} from "./waste-rate-request.validation";

export function createWasteRateRequestController(
  service: WasteRateRequestService = wasteRateRequestService,
) {
  return {
    list: asyncHandler(async (req, res) => {
      const query = validateWasteRateRequestListQuery(req.query);
      sendSuccess(res, await service.list(query, requirePrincipal(req)));
    }),
    get: asyncHandler(async (req, res) => {
      const { id } = validateWasteRateRequestParams(req.params);
      sendSuccess(res, await service.get(id, requirePrincipal(req)));
    }),
    create: asyncHandler(async (req, res) => {
      const input = validateWasteRateRequestCreate(req.body);
      sendSuccess(
        res,
        await service.create(input, requirePrincipal(req)),
        "Đã gửi đề xuất tỷ lệ hao hụt",
        201,
      );
    }),
    cancel: asyncHandler(async (req, res) => {
      const { id } = validateWasteRateRequestParams(req.params);
      sendSuccess(
        res,
        await service.cancel(id, requirePrincipal(req)),
        "Đã huỷ đề xuất",
      );
    }),
    approve: asyncHandler(async (req, res) => {
      const { id } = validateWasteRateRequestParams(req.params);
      const input = validateWasteRateRequestApprove(req.body);
      sendSuccess(
        res,
        await service.approve(id, input, requirePrincipal(req)),
        "Đã duyệt đề xuất",
      );
    }),
    reject: asyncHandler(async (req, res) => {
      const { id } = validateWasteRateRequestParams(req.params);
      const input = validateWasteRateRequestReject(req.body);
      sendSuccess(
        res,
        await service.reject(id, input, requirePrincipal(req)),
        "Đã từ chối đề xuất",
      );
    }),
  };
}
