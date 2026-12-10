import { asyncHandler } from "../../utils/async-handler";
import { requirePrincipal } from "../../utils/authorization";
import { sendSuccess } from "../../utils/response";
import {
  schoolBlockchainPolicyService,
  type SchoolBlockchainPolicyService,
} from "./school-blockchain-policy.service";
import {
  validatePolicyChange,
  validatePolicyChangeParams,
} from "./school-blockchain-policy.validation";

export function createSchoolBlockchainPolicyController(
  service: SchoolBlockchainPolicyService = schoolBlockchainPolicyService,
) {
  return {
    getMine: asyncHandler(async (req, res) => {
      sendSuccess(res, await service.getMine(requirePrincipal(req)));
    }),
    requestChange: asyncHandler(async (req, res) => {
      const input = validatePolicyChange(req.body);
      sendSuccess(
        res,
        await service.requestChange(input, requirePrincipal(req)),
        "Đã đặt lịch đổi chính sách blockchain",
        201,
      );
    }),
    cancelChange: asyncHandler(async (req, res) => {
      const { id } = validatePolicyChangeParams(req.params);
      sendSuccess(
        res,
        await service.cancelChange(id, requirePrincipal(req)),
        "Đã huỷ lịch đổi chính sách blockchain",
      );
    }),
  };
}
