/**
 * Phần mẫu của một mẻ theo món (specs/weekly-delivery-day-edit FR-C011): dùng chung cho đặt hàng Đợt 1
 * và chia lô khi lập mẻ, để món có mẻ quá nhỏ được đặt thêm và giữ đủ phần mẫu.
 */
import type { Prisma } from "../../generated/prisma/client";
import { measurementUnitGroups } from "../measurement-unit/measurement-unit.service";
import { normalizedUnitText } from "../measurement-unit/measurement-unit.validation";
import { organizationRepository } from "../organization/organization.repository";
import { sampleAmountFor, sampleLines, sampleRatio } from "./sample-planner";

type Tx = Prisma.TransactionClient;

export type DishSampleLine = {
  ingredientEntryId: string;
  /** Lượng sống cần cho mẫu của một mẻ, theo đơn vị công thức. */
  gross: number;
  unit: string;
};

/**
 * Lượng sống phần mẫu của một mẻ theo món (đồ tươi), cùng công thức với lúc lập mẻ:
 * M theo chính sách mẫu của trường, r = M / mốc chuẩn, mỗi dòng = định lượng mốc chuẩn × r (+ hao hụt).
 */
export async function loadDishSamples(
  tx: Tx,
  schoolId: string,
  dishIds: readonly string[],
): Promise<Map<string, DishSampleLine[]>> {
  const result = new Map<string, DishSampleLine[]>();
  if (!dishIds.length || !tx.dish?.findMany) return result;
  const dishes = await tx.dish.findMany({
    where: { id: { in: [...dishIds] } },
    select: {
      id: true,
      standardQuantity: true,
      standardUnit: true,
      dishIngredientEntries: {
        select: {
          ingredientEntryId: true,
          ingredientRole: true,
          requiredQuantity: true,
          unit: true,
          IngredientEntry: { select: { handlingType: true, wasteRate: true } },
        },
      },
    },
  });
  const policy = await organizationRepository.findSamplePolicy(schoolId, tx);
  const unitGroups = await measurementUnitGroups(
    tx,
    dishes.map((dish) => dish.standardUnit),
  );
  for (const dish of dishes) {
    const lines = dish.dishIngredientEntries.map((line) => ({
      ingredientEntryId: line.ingredientEntryId,
      ingredientRole: line.ingredientRole,
      requiredQuantity: line.requiredQuantity,
      unit: line.unit,
      handlingType: line.IngredientEntry.handlingType,
      wasteRate: line.IngredientEntry.wasteRate,
    }));
    if (!lines.length) continue;
    try {
      const group = unitGroups.get(normalizedUnitText(dish.standardUnit));
      const { amount } = sampleAmountFor(dish.standardUnit, group, policy);
      const ratio = sampleRatio(dish.standardQuantity, amount, lines, group);
      result.set(
        dish.id,
        sampleLines(lines, ratio.ratio, group)
          .filter(
            (line) =>
              lines.find((l) => l.ingredientEntryId === line.ingredientEntryId)
                ?.handlingType === "DIRECT_USE",
          )
          .map((line) => ({
            ingredientEntryId: line.ingredientEntryId,
            gross: line.gross.toNumber(),
            unit: line.unit,
          })),
      );
    } catch {
      // Món thiếu mốc chuẩn/chính sách mẫu không hợp lệ: lập mẻ sẽ báo lỗi riêng, đặt hàng không cộng mẫu.
    }
  }
  return result;
}
