import { asyncHandler } from "../../utils/async-handler";
import { requirePrincipal } from "../../utils/authorization";
import { uuid } from "../../utils/auth-validation";
import { sendSuccess } from "../../utils/response";
import type { ContractTerminationService } from "./contract-termination.service";
import {
  opportunitiesQuery,
  replacementsPayload,
  requestPayload,
  statusQuery,
} from "./contract-termination.validation";

export function createContractTerminationController(
  service: ContractTerminationService,
) {
  return {
    list: asyncHandler(async (req, res) => {
      sendSuccess(
        res,
        await service.list(requirePrincipal(req), statusQuery(req.query)),
      );
    }),
    detail: asyncHandler(async (req, res) => {
      sendSuccess(
        res,
        await service.detail(requirePrincipal(req), uuid(req.params.id)),
      );
    }),
    request: asyncHandler(async (req, res) => {
      sendSuccess(
        res,
        await service.request(
          requirePrincipal(req),
          requestPayload(req.body as unknown),
        ),
        "Đã gửi yêu cầu chấm dứt hợp đồng",
        201,
      );
    }),
    withdraw: asyncHandler(async (req, res) => {
      sendSuccess(
        res,
        await service.withdraw(requirePrincipal(req), uuid(req.params.id)),
      );
    }),
    acknowledge: asyncHandler(async (req, res) => {
      sendSuccess(
        res,
        await service.acknowledge(requirePrincipal(req), uuid(req.params.id)),
      );
    }),
    notices: asyncHandler(async (req, res) => {
      sendSuccess(res, await service.notices(requirePrincipal(req)));
    }),
    opportunities: asyncHandler(async (req, res) => {
      sendSuccess(
        res,
        await service.opportunitiesForSupplier(
          requirePrincipal(req),
          opportunitiesQuery(req.query),
        ),
      );
    }),
    dismiss: asyncHandler(async (req, res) => {
      sendSuccess(
        res,
        await service.dismissNotice(requirePrincipal(req), uuid(req.params.id)),
      );
    }),
    replacements: asyncHandler(async (req, res) => {
      sendSuccess(
        res,
        await service.saveReplacements(
          requirePrincipal(req),
          uuid(req.params.id),
          replacementsPayload(req.body as unknown),
        ),
      );
    }),
  };
}
