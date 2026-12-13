import { asyncHandler } from "../../utils/async-handler";
import { requirePrincipal } from "../../utils/authorization";
import { sendSuccess } from "../../utils/response";
import {
  wasteRateRequestService,
  type WasteRateRequestService,
} from "./waste-rate-request.service";
import {
  validateWasteRateRequestCreate,
  validateWasteRateRequestListQuery,
  validateWasteRateRequestParams,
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
        "Đã lưu tỷ lệ hao hụt",
        201,
      );
    }),
  };
}
