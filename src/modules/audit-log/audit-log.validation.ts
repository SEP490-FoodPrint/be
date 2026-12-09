import { z } from "zod";
import {
  parseRequest,
  requestUuidSchema,
} from "../../utils/request-validation";
import { AUDIT_ACTIONS, AUDIT_ENTITY_TYPES } from "./audit-log.catalog";

const isoDay = z
  .string({ error: "Ngày phải có dạng YYYY-MM-DD" })
  .regex(/^\d{4}-\d{2}-\d{2}$/, { error: "Ngày phải có dạng YYYY-MM-DD" })
  .refine(
    (value) =>
      !Number.isNaN(Date.parse(`${value}T00:00:00.000Z`)) &&
      new Date(`${value}T00:00:00.000Z`).toISOString().startsWith(value),
    { error: "Ngày không hợp lệ" },
  );

export const auditLogListQuerySchema = z
  .strictObject({
    action: z
      .enum(AUDIT_ACTIONS, { error: "Hành động không hợp lệ" })
      .optional(),
    entityType: z
      .enum(AUDIT_ENTITY_TYPES, { error: "Loại đối tượng không hợp lệ" })
      .optional(),
    actorUserId: requestUuidSchema.optional(),
    entityId: requestUuidSchema.optional(),
    q: z
      .string()
      .trim()
      .min(1, { error: "Từ khóa tìm kiếm không được để trống" })
      .max(100, { error: "Từ khóa tìm kiếm tối đa 100 ký tự" })
      .optional(),
    /** Ngày theo giờ Việt Nam, bao gồm cả hai đầu. */
    from: isoDay.optional(),
    to: isoDay.optional(),
    page: z
      .string()
      .regex(/^[1-9]\d{0,5}$/, { error: "Trang không hợp lệ" })
      .transform(Number)
      .optional(),
    limit: z
      .string()
      .regex(/^[1-9]\d{0,2}$/, { error: "Số dòng không hợp lệ" })
      .transform(Number)
      .refine((value) => value <= 100, { error: "Tối đa 100 dòng mỗi trang" })
      .optional(),
  })
  .refine((query) => !query.from || !query.to || query.from <= query.to, {
    error: "Ngày bắt đầu phải trước hoặc bằng ngày kết thúc",
    path: ["from"],
  });

export const auditLogParamsSchema = z.strictObject({
  id: requestUuidSchema,
});

export const validateAuditLogListQuery = (value: unknown) =>
  parseRequest(auditLogListQuerySchema, value);
export const validateAuditLogParams = (value: unknown) =>
  parseRequest(auditLogParamsSchema, value);
