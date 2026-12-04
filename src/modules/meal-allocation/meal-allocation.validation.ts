import { z } from "zod";
import {
  parseRequest,
  requestUuidSchema,
} from "../../utils/request-validation";

const mealTypeSchema = z
  .string()
  .regex(/^[A-Z][A-Z0-9_]{1,39}$/, "Mã bữa ăn không hợp lệ");
export const allocationQuerySchema = z.strictObject({
  mealType: mealTypeSchema.optional(),
});
const allocationRevisionSchema = z.strictObject({
  revision: z
    .string()
    .regex(/^[a-f0-9]{64}$/, "Phiên bản phân bổ không hợp lệ"),
});
export const confirmDistributionSchema = allocationRevisionSchema.extend({
  mealType: mealTypeSchema,
});
export const allocationApplySchema = z.strictObject({
  ...allocationRevisionSchema.shape,
  ...allocationQuerySchema.shape,
  batches: z.array(
    z.strictObject({
      cookingBatchId: requestUuidSchema,
      dishId: requestUuidSchema.optional(),
      entries: z.array(
        z.strictObject({
          dailyMealPortionId: requestUuidSchema,
          allocatedPortions: z
            .union([z.string(), z.number()])
            .transform(String)
            .refine(
              (value) =>
                /^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(value) &&
                Number(value) > 0 &&
                Number(value) <= 2147483647,
              "Số suất phải dương, tối đa hai chữ số thập phân",
            )
            .transform(Number),
        }),
      ),
    }),
  ),
});

export const validateAllocationQuery = (value: unknown) =>
  parseRequest(allocationQuerySchema, value);
export const validateAllocationApply = (value: unknown) =>
  parseRequest(allocationApplySchema, value);
export const validateConfirmDistribution = (value: unknown) =>
  parseRequest(confirmDistributionSchema, value);

export const materialPlanSchema = z.strictObject({
  mealType: mealTypeSchema,
  priorityClassIds: z.array(requestUuidSchema).max(1000).default([]),
});
export const allocationDraftSchema = confirmDistributionSchema.extend({
  rows: z
    .array(
      z.strictObject({
        demandId: requestUuidSchema,
        dishId: requestUuidSchema,
        batchId: requestUuidSchema,
        allocatedPortions: z
          .string()
          .regex(/^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/)
          .refine((value) => Number(value) <= 2147483647),
      }),
    )
    .max(20000)
    .optional(),
});
export const validateAllocationDraft = (value: unknown) =>
  parseRequest(allocationDraftSchema, value);
export const validateMaterialPlan = (value: unknown) =>
  parseRequest(materialPlanSchema, value);
