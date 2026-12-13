import { asyncHandler } from "../../utils/async-handler";
import { requirePrincipal } from "../../utils/authorization";
import { HttpError } from "../../utils/http-error";
import { removeRecordPhoto, uploadRecordPhoto } from "../../utils/record-photo";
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

function parseCreateBody(reqBody: unknown): unknown {
  if (
    reqBody &&
    typeof reqBody === "object" &&
    "payload" in reqBody &&
    typeof (reqBody as { payload?: unknown }).payload === "string"
  ) {
    try {
      return JSON.parse((reqBody as { payload: string }).payload);
    } catch {
      throw new HttpError(400, "Dữ liệu yêu cầu điều chỉnh không hợp lệ.");
    }
  }
  return reqBody;
}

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
      const principal = requirePrincipal(req);
      const input = validateCorrectionCreate(parseCreateBody(req.body));
      const upload = req.file
        ? await uploadRecordPhoto(principal.id, req.file)
        : null;
      let created;
      try {
        created = await service.create(input, principal, upload?.photo ?? null);
      } catch (error) {
        if (upload) await removeRecordPhoto(upload.document);
        throw error;
      }
      sendSuccess(
        res,
        created,
        created.status === "APPROVED"
          ? "Đã cập nhật điều chỉnh"
          : "Đã gửi yêu cầu điều chỉnh",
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
