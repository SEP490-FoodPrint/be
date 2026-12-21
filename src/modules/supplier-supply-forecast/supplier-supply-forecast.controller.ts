import { asyncHandler } from "../../utils/async-handler";
import { requirePrincipal } from "../../utils/authorization";
import { sendSuccess } from "../../utils/response";
import type { SupplierSupplyForecastService } from "./supplier-supply-forecast.service";
import {
  validateSupplierForecastSchoolsQuery,
  validateSupplierForecastSchoolWeek,
} from "./supplier-supply-forecast.validation";

export function createSupplierSupplyForecastController(
  service: SupplierSupplyForecastService,
) {
  return {
    listSchools: asyncHandler(async (req, res) => {
      const data = await service.listSchools(
        validateSupplierForecastSchoolsQuery(req.query),
        requirePrincipal(req),
      );
      sendSuccess(res, data);
    }),
    getSchoolWeek: asyncHandler(async (req, res) => {
      const data = await service.getSchoolWeek(
        validateSupplierForecastSchoolWeek(req.params, req.query),
        requirePrincipal(req),
      );
      sendSuccess(res, data);
    }),
  };
}
