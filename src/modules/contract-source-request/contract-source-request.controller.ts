import { asyncHandler } from "../../utils/async-handler";
import { requirePrincipal } from "../../utils/authorization";
import { sendSuccess } from "../../utils/response";
import {
  contractSourceRequestService,
  type ContractSourceRequestService,
} from "./contract-source-request.service";
import {
  validateApproveContractSourceRequestBody,
  validateContractSourceRequestListQuery,
  validateContractSourceRequestParams,
  validateCreateContractSourceRequestBody,
  validateRejectContractSourceRequestBody,
} from "./contract-source-request.validation";

export function createContractSourceRequestController(
  service: ContractSourceRequestService = contractSourceRequestService,
) {
  return {
    list: asyncHandler(async (req, res) => {
      const query = validateContractSourceRequestListQuery(req.query);
      const data = await service.list(query, requirePrincipal(req));
      sendSuccess(
        res,
        data,
        "Lấy danh sách yêu cầu bổ sung nguồn cung thành công",
      );
    }),

    create: asyncHandler(async (req, res) => {
      const body = validateCreateContractSourceRequestBody(req.body);
      const data = await service.create(body, requirePrincipal(req));
      sendSuccess(res, data, "Gửi yêu cầu bổ sung nguồn cung thành công", 201);
    }),

    approve: asyncHandler(async (req, res) => {
      const params = validateContractSourceRequestParams(req.params);
      const body = validateApproveContractSourceRequestBody(req.body);
      const data = await service.approve(params, body, requirePrincipal(req));
      sendSuccess(res, data, "Đã phê duyệt yêu cầu bổ sung nguồn cung");
    }),

    reject: asyncHandler(async (req, res) => {
      const params = validateContractSourceRequestParams(req.params);
      const body = validateRejectContractSourceRequestBody(req.body);
      const data = await service.reject(params, body, requirePrincipal(req));
      sendSuccess(res, data, "Đã từ chối yêu cầu bổ sung nguồn cung");
    }),

    cancel: asyncHandler(async (req, res) => {
      const params = validateContractSourceRequestParams(req.params);
      const data = await service.cancel(params, requirePrincipal(req));
      sendSuccess(res, data, "Đã hủy yêu cầu bổ sung nguồn cung");
    }),
  };
}
