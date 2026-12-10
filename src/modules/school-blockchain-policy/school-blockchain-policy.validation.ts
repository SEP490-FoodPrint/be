import { z } from "zod";
import {
  parseRequest,
  requestUuidSchema,
} from "../../utils/request-validation";

export const policyChangeSchema = z.strictObject({
  enabled: z.boolean({ error: "Chọn bật hoặc tắt blockchain" }),
  reason: z
    .string({ error: "Lý do là bắt buộc" })
    .trim()
    .min(10, { error: "Lý do tối thiểu 10 ký tự" })
    .max(500, { error: "Lý do tối đa 500 ký tự" }),
});

export const policyChangeParamsSchema = z.strictObject({
  id: requestUuidSchema,
});

export const validatePolicyChange = (value: unknown) =>
  parseRequest(policyChangeSchema, value);
export const validatePolicyChangeParams = (value: unknown) =>
  parseRequest(policyChangeParamsSchema, value);
