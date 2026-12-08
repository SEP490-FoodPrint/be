import { requirePrincipal } from "../../utils/authorization";
import { asyncHandler } from "../../utils/async-handler";
import { sendSuccess } from "../../utils/response";
import {
  supplyWeekService,
  type SupplyWeekService,
} from "./supply-week.service";
import {
  validateSupplyWeekAcceptBody,
  validateSupplyWeekCreateBody,
  validateSupplyWeekDayParams,
  validateSupplyWeekDayUpdateBody,
  validateSupplyWeekDeliveryParams,
  validateSupplyWeekDeliveryUpdateBody,
  validateSupplyWeekEmptyQuery,
  validateSupplyWeekListQuery,
  validateSupplyWeekParams,
  validateSupplyWeekQuery,
} from "./supply-week.validation";

export function createSupplyWeekController(
  service: SupplyWeekService = supplyWeekService,
) {
  return {
    demand: asyncHandler(async (req, res) => {
      const query = validateSupplyWeekQuery(req.query);
      sendSuccess(
        res,
        await service.demand(requirePrincipal(req), query),
        "Tính nhu cầu Đợt 1 của tuần thành công",
      );
    }),
    list: asyncHandler(async (req, res) => {
      const query = validateSupplyWeekListQuery(req.query);
      sendSuccess(
        res,
        await service.list(requirePrincipal(req), query),
        "Lấy danh sách yêu cầu nhập hàng tuần thành công",
      );
    }),
    detail: asyncHandler(async (req, res) => {
      const params = validateSupplyWeekParams(req.params);
      validateSupplyWeekEmptyQuery(req.query);
      sendSuccess(
        res,
        await service.detail(requirePrincipal(req), params),
        "Lấy chi tiết yêu cầu nhập hàng tuần thành công",
      );
    }),
    create: asyncHandler(async (req, res) => {
      validateSupplyWeekEmptyQuery(req.query);
      const body = validateSupplyWeekCreateBody(req.body);
      sendSuccess(
        res,
        await service.create(requirePrincipal(req), body),
        "Đã tạo và gửi yêu cầu nhập hàng Đợt 1 cho cả tuần",
        201,
      );
    }),
    updateDay: asyncHandler(async (req, res) => {
      const params = validateSupplyWeekDayParams(req.params);
      validateSupplyWeekEmptyQuery(req.query);
      const body = validateSupplyWeekDayUpdateBody(req.body);
      sendSuccess(
        res,
        await service.updateDay(requirePrincipal(req), params, body),
        "Đã cập nhật ngày giao",
      );
    }),
    accept: asyncHandler(async (req, res) => {
      const params = validateSupplyWeekParams(req.params);
      validateSupplyWeekEmptyQuery(req.query);
      const body = validateSupplyWeekAcceptBody(req.body);
      sendSuccess(
        res,
        await service.accept(requirePrincipal(req), params, body),
        "Đã tiếp nhận yêu cầu nhập hàng tuần",
      );
    }),
    updateDelivery: asyncHandler(async (req, res) => {
      const params = validateSupplyWeekDeliveryParams(req.params);
      validateSupplyWeekEmptyQuery(req.query);
      const body = validateSupplyWeekDeliveryUpdateBody(req.body);
      sendSuccess(
        res,
        await service.updateDelivery(requirePrincipal(req), params, body),
        "Đã cập nhật chuyến giao",
      );
    }),
  };
}
