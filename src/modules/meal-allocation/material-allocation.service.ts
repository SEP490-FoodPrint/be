import { servesMenu } from "./batch-menus";
import { createHash, randomBytes } from "node:crypto";
import type {
  MaterialPlanResponseDTO,
  PublicMaterialPlanDTO,
} from "./material-allocation.response.dto";
import { z } from "zod";
import { readMealPortionDemand } from "../kitchen/kitchen.service";
import { materialDishDemand } from "./material-allocation-history";
import { Prisma } from "../../generated/prisma/client";
import { getPrisma } from "../../utils/database";
import { withReadTransaction } from "../../utils/read-transaction";
import {
  assertPermission,
  withSchoolTransaction,
} from "../../utils/authorization";
import { HttpError } from "../../utils/http-error";
import { mealCodeOf, schoolMealForWrite } from "../../utils/school-meal-code";
import { allocationDayForRevision } from "./allocation-day-meals";
import { directUseWasteRate, netFromGross } from "../../utils/waste-rate";
import { solveInWorker } from "./material-allocation-solver";
import {
  projectAllocationDay,
  buildGradeAllocationGroups,
} from "./meal-allocation.service";
import type { AuthPrincipal } from "../../types/auth";
import type {
  MaterialPlanRequest,
  AllocationDraftRequest,
} from "./meal-allocation.request.dto";
import {
  readAllocationDay,
  readMaterialAllocationData,
  writeMaterialAllocation,
  type AllocationDay,
} from "./meal-allocation.repository";
import {
  deleteDraftForMeal,
  findDraftForMeal,
  findDraftSchoolMealId,
  listUnappliedDrafts,
  retryDraftForMeal,
  saveDraft,
} from "./material-allocation-draft.repository";
import {
  planMaterialAllocation,
  canonicalAmount,
  chargeRoundingShortfall,
  roundingTolerances,
  type MaterialDemand,
  type MaterialSource,
  type MaterialEntry,
} from "./material-allocation";
import { gradeDishLines } from "../../utils/dish-portion";
import { normalizedUnitText } from "../measurement-unit/measurement-unit.validation";

const line = z.object({
  ingredientId: z.string(),
  quantityPerPortion: z
    .string()
    .max(80)
    .regex(/^\d+(?:\.\d+)?$/)
    .refine((value) => new Prisma.Decimal(value).gt(0)),
  unit: z.string().trim().min(1).max(30),
});
const snapshot = z.object({
  version: z.literal(1),
  profiles: z.array(
    z.object({ gradeId: z.string(), lines: z.array(line).min(1) }),
  ),
  fallback: z.array(line).min(1),
});

export async function draftSchoolMealForWrite(
  tx: Prisma.TransactionClient,
  schoolId: string,
  code: string,
) {
  return schoolMealForWrite(
    code,
    await findDraftSchoolMealId(tx, schoolId, code),
  );
}

export async function readValidatedMaterialData(
  tx: Prisma.TransactionClient,
  schoolId: string,
  date: Date,
  mealType: string,
) {
  const data = await readMaterialAllocationData(tx, schoolId, date, mealType);
  for (const menu of data.day.menus) {
    if (menu.menuDayDishes.length)
      await readMealPortionDemand(
        tx,
        { menuDayId: menu.id, mealType },
        schoolId,
        date,
      );
  }
  return data;
}
export const allocationDateFormat = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Ho_Chi_Minh",
});
type AllocationRevisionData = {
  day: AllocationDay;
  batches: {
    dishes: { dishId: string; Dish?: { standardUnit?: string } }[];
  }[];
  allocations: unknown;
  countStandardUnits?: string[];
};

export function allocationHash(
  value:
    | { date: string; input: MaterialPlanRequest; data: AllocationRevisionData }
    | { draft: string; source: string | null },
) {
  if ("data" in value) {
    // Giữ mã phiên bản nguồn của bản nháp cũ khi thêm đơn vị hiển thị.
    const batches = value.data.batches.map((batch) => ({
      ...batch,
      dishes: batch.dishes.map((dish) =>
        dish.Dish
          ? { ...dish, Dish: { ...dish.Dish, standardUnit: undefined } }
          : dish,
      ),
    }));
    value = {
      ...value,
      data: {
        ...value.data,
        day: allocationDayForRevision(value.data.day),
        batches,
        countStandardUnits: undefined,
      },
    };
  }
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function scope(principal: AuthPrincipal) {
  if (principal.orgType !== "SCHOOL" || !principal.schoolId)
    throw new HttpError(403, "Yêu cầu tài khoản trường");
  return principal.schoolId;
}

export interface AllocationEditRow {
  demandId: string;
  dishId: string;
  batchId: string;
  allocatedPortions: string;
}

function allocateEditedRows(
  demands: MaterialDemand[],
  sources: MaterialSource[],
  edit: {
    rows: AllocationEditRow[];
    previous: MaterialEntry[];
    complete: boolean;
  },
  dishId: string,
) {
  const D = Prisma.Decimal;
  const remaining = sources.map((s) => ({ ...s, quantity: new D(s.quantity) }));
  const tolerances = roundingTolerances(sources);
  const totals = new Map<string, Prisma.Decimal>();
  const seen = new Set<string>();
  const prepared = edit.rows
    .filter((row) => row.dishId === dishId)
    .map((row) => {
      const demand = demands.find((item) => item.id === row.demandId);
      const recipe = demand?.recipes.find(
        (item) => item.batchId === row.batchId,
      );
      const key = row.demandId + ":" + row.batchId;
      if (!demand || !recipe || seen.has(key))
        throw new HttpError(409, "Lớp, món hoặc lô không hợp lệ hay bị trùng");
      seen.add(key);
      const portions = new D(row.allocatedPortions);
      totals.set(
        row.demandId,
        (totals.get(row.demandId) ?? new D(0)).add(portions),
      );
      const previous = edit.previous.find(
        (item) =>
          item.dishId === dishId &&
          item.demandId === row.demandId &&
          item.batchId === row.batchId &&
          portions.eq(item.allocatedPortions),
      );
      return { row, recipe, portions, previous };
    });
  for (const demand of demands) {
    const total = totals.get(demand.id) ?? new D(0);
    if (
      total.gt(demand.portions) ||
      (edit.complete && !total.eq(demand.portions))
    )
      throw new HttpError(
        409,
        "Số suất món chưa khớp nhu cầu của lớp " + demand.className,
      );
  }

  // Reserve the original exact quantities before distributing changed rows.
  const entries: MaterialEntry[] = [];
  for (const { previous } of prepared) {
    if (!previous) continue;
    for (const material of previous.materials) {
      const source = remaining.find(
        (item) =>
          item.batchId === previous.batchId &&
          item.ingredientLotId === material.ingredientLotId &&
          item.ingredientId === material.ingredientId,
      );
      const quantity = new D(material.quantity);
      if (
        !source ||
        source.unit !== material.unit ||
        source.quantity.lt(quantity)
      )
        throw new HttpError(409, "Lượng nguyên liệu của phương án đã thay đổi");
      source.quantity = source.quantity.sub(quantity);
    }
    entries.push(previous);
  }

  for (const { row, recipe, portions, previous } of prepared) {
    if (previous) continue;
    if (!portions.gt(0)) throw new HttpError(409, "Số suất phải lớn hơn 0");
    // Lô hụt chỉ do làm tròn: suất lý thuyết giảm theo lượng còn, phần hụt trong mức cho phép.
    const theoretical = recipe.lines.reduce((value, line) => {
      const standard = canonicalAmount(line.quantityPerPortion, line.unit);
      if (!standard.quantity.gt(0)) return value;
      const available = remaining
        .filter(
          (source) =>
            source.batchId === row.batchId &&
            source.ingredientId === line.ingredientId &&
            source.unit === standard.unit,
        )
        .reduce((sum, source) => sum.add(source.quantity), new D(0));
      return D.min(
        value,
        available.div(standard.quantity).toDecimalPlaces(12, D.ROUND_DOWN),
      );
    }, portions);
    if (!theoretical.gt(0))
      throw new HttpError(409, "Lô không đủ nguyên liệu cho số suất đã chỉnh");
    try {
      chargeRoundingShortfall(
        tolerances,
        recipe.lines,
        portions.sub(theoretical),
      );
    } catch {
      throw new HttpError(409, "Lô không đủ nguyên liệu cho số suất đã chỉnh");
    }
    const materials: MaterialEntry["materials"] = [];
    for (const line of recipe.lines) {
      const standard = canonicalAmount(line.quantityPerPortion, line.unit);
      const available = remaining
        .filter(
          (source) =>
            source.batchId === row.batchId &&
            source.ingredientId === line.ingredientId &&
            source.unit === standard.unit,
        )
        .reduce((sum, source) => sum.add(source.quantity), new D(0));
      // Làm tròn 9 chữ số có thể nhích hơn lượng còn 1e-9.
      let required = D.min(
        standard.quantity.mul(theoretical).toDecimalPlaces(9),
        available,
      );
      for (const source of remaining) {
        if (
          source.batchId !== row.batchId ||
          source.ingredientId !== line.ingredientId ||
          source.unit !== standard.unit ||
          source.quantity.lte(0) ||
          required.lte(0)
        )
          continue;
        const used = D.min(source.quantity, required);
        materials.push({
          ingredientLotId: source.ingredientLotId,
          ingredientId: source.ingredientId,
          quantity: used.toFixed(9),
          quantityPerPortion: standard.quantity.toFixed(9),
          unit: standard.unit,
        });
        source.quantity = source.quantity.sub(used);
        required = required.sub(used);
      }
      if (required.gt(0))
        throw new HttpError(
          409,
          "Lô không đủ nguyên liệu cho số suất đã chỉnh",
        );
    }
    if (!materials.length)
      throw new HttpError(409, "Lượng cấp quá nhỏ. Kiểm tra lại.");
    entries.push({
      ...row,
      allocatedPortions: portions.toFixed(2),
      theoreticalPortions: theoretical.toFixed(12),
      materials,
    });
  }

  return {
    entries,
    optimal: false,
    remaining: remaining.map((item) => ({
      ...item,
      quantity: item.quantity.toFixed(9),
    })),
  };
}

function standardUnitsByDish(
  batches: Awaited<ReturnType<typeof readMaterialAllocationData>>["batches"],
) {
  const units = new Map<string, string>();
  for (const batch of batches)
    for (const { dishId, Dish } of batch.dishes)
      if (Dish?.standardUnit) units.set(dishId, Dish.standardUnit);
  return units;
}

export function buildMaterialPlan(
  data: Awaited<ReturnType<typeof readMaterialAllocationData>>,
  date: string,
  input: MaterialPlanRequest,
  edit?: {
    rows: AllocationEditRow[];
    previous: MaterialEntry[];
    complete: boolean;
  },
): MaterialPlanResponseDTO {
  const { day, batches, allocations } = data;
  const revision = allocationHash({ date, input, data });
  if (day.demands.some((d) => d.status !== "FINALIZED"))
    throw new HttpError(409, "Các lớp chưa chốt đủ suất ăn");
  if (
    batches.some(
      (batch) =>
        batch.status !== "COMPLETED" ||
        batch.dishes.some((dish) => !dish.retainedFoodSamples.length),
    )
  )
    throw new HttpError(
      409,
      "Hoàn tất nấu và lưu mẫu cho bữa trước khi phân bổ",
    );
  if (
    new Set(input.priorityClassIds).size !== input.priorityClassIds.length ||
    input.priorityClassIds.some(
      (id) => !day.demands.some((d) => d.Class.id === id),
    )
  )
    throw new HttpError(400, "Thứ tự lớp không hợp lệ");
  const locked = allocations.filter((a) =>
    ["DISTRIBUTED", "FINALIZED"].includes(a.status),
  );
  if (
    locked.some((a) =>
      a.mealAllocationBatches.some(
        (row) => row.allocationVersion !== 2 || !row.materials.length,
      ),
    )
  )
    throw new HttpError(
      409,
      "Phân bổ đã khóa thiếu dữ liệu nguyên liệu. Liên hệ quản trị.",
    );
  const lockedIds = new Set(
    allocations
      .filter((a) => a.status !== "ALLOCATED")
      .map((a) => a.dailyMealPortionId),
  );
  // Thực đơn của lớp (đúng một thực đơn theo khối); dùng để giới hạn phần lô nấu chung theo khối.
  const menuOfDemand = (demand: (typeof day.demands)[number]) =>
    day.menus.find(
      (menu) =>
        menu.menuDayDishes.some((d) => mealCodeOf(d) === mealCodeOf(demand)) &&
        (menu.WeeklyMenu?.isSchoolWide !== false ||
          menu.WeeklyMenu.grades.some(
            (g) => g.gradeId === demand.Class.gradeId,
          )),
    )?.id ?? null;
  const lockedMenu = new Map(
    locked.map((a) => {
      const demand = day.demands.find((d) => d.id === a.dailyMealPortionId);
      return [a.id, demand ? menuOfDemand(demand) : null] as const;
    }),
  );
  const sources: (MaterialSource & { menuDayId: string })[] = batches.flatMap(
    (batch) =>
      batch.cookingBatchLots
        .filter((lot) => new Prisma.Decimal(lot.quantityUsed).gt(0))
        .flatMap((lot) => {
          const ingredientId =
            lot.IngredientLot.DeliveryItem.IngredientEntry?.ingredientId ??
            lot.IngredientLot.DeliveryItem.SupplyRequestItem?.IngredientEntry
              ?.ingredientId;
          if (!ingredientId)
            throw new HttpError(
              409,
              "Nguồn nguyên liệu chưa xác định được danh mục",
            );
          // Lô trừ kho theo lượng sống; phân bổ cho lớp theo thành phẩm = sống × (1 − tỷ lệ hao hụt hiện tại).
          const deliveryItem = lot.IngredientLot.DeliveryItem;
          const wasteRate = directUseWasteRate(
            deliveryItem.IngredientEntry ??
              deliveryItem.SupplyRequestItem?.IngredientEntry,
          );
          const normalized = canonicalAmount(
            netFromGross(lot.quantityUsed, wasteRate).toString(),
            lot.unit,
          );
          const used = locked
            .flatMap((a) => a.mealAllocationBatches)
            .flatMap((row) => row.materials)
            .filter(
              (m) =>
                m.cookingBatchId === batch.id &&
                m.dishId === lot.dishId &&
                m.ingredientLotId === lot.ingredientLotId,
            )
            .reduce(
              (sum, m) =>
                sum.add(
                  canonicalAmount(m.quantity.toString(), m.unit).quantity,
                ),
              new Prisma.Decimal(0),
            );
          // Lượng đã cấp không thể vượt lượng sống của lô. Nếu trường tăng tỷ lệ hao hụt sau khi đã
          // khóa phân bổ, thành phẩm còn lại chỉ về 0 chứ không coi là lỗi lịch sử.
          if (
            canonicalAmount(lot.quantityUsed.toString(), lot.unit).quantity.lt(
              used,
            )
          )
            throw new HttpError(
              409,
              "Lượng đã cấp nhiều hơn nguyên liệu. Kiểm tra lại.",
            );
          const source = {
            batchId: batch.id,
            ingredientName: lot.IngredientLot.DeliveryItem.Ingredient?.name,
            dishId: lot.dishId,
            ingredientLotId: lot.ingredientLotId,
            ingredientId,
            unit: normalized.unit,
          };
          const links =
            batch.dishes.find((dish) => dish.dishId === lot.dishId)
              ?.menuDishes ?? [];
          const linkTotal = links.reduce(
            (sum, link) => sum.add(link.plannedPortions),
            new Prisma.Decimal(0),
          );
          if (links.length <= 1 || !linkTotal.gt(0)) {
            const remaining = Prisma.Decimal.max(
              0,
              normalized.quantity.sub(used),
            );
            return [
              {
                ...source,
                menuDayId: links[0]?.menuDayId ?? batch.menuDayId,
                quantity: remaining.toString(),
              },
            ];
          }
          // Lô nấu chung nhiều thực đơn: mỗi thực đơn chỉ dùng phần của mình, trừ phần lớp của thực đơn đó
          // đã khóa (cooking-batch-shared-planning, giới hạn theo khối). Phần nguyên liệu theo suất × định lượng
          // của thực đơn (khẩu phần khác nhau giữa khối); thiếu định lượng thì theo tỉ lệ suất.
          const perPortion = links.map((link) => {
            const line = link.MenuDayDish?.ingredients.find(
              (row) => row.ingredientId === ingredientId,
            );
            if (!line) return null;
            const amount = canonicalAmount(
              line.quantityPerPortion.toString(),
              line.unit,
            );
            return amount.unit === normalized.unit && amount.quantity.gt(0)
              ? amount.quantity
              : null;
          });
          const weights = links.map((link, index) => {
            const portion = perPortion[index];
            return perPortion.every((value) => value !== null) && portion
              ? new Prisma.Decimal(link.plannedPortions).mul(portion)
              : new Prisma.Decimal(link.plannedPortions);
          });
          const weightTotal = weights.reduce(
            (sum, value) => sum.add(value),
            new Prisma.Decimal(0),
          );
          return links.map((link, index) => {
            const usedByMenu = locked
              .filter((a) => lockedMenu.get(a.id) === link.menuDayId)
              .flatMap((a) => a.mealAllocationBatches)
              .flatMap((row) => row.materials)
              .filter(
                (m) =>
                  m.cookingBatchId === batch.id &&
                  m.dishId === lot.dishId &&
                  m.ingredientLotId === lot.ingredientLotId,
              )
              .reduce(
                (sum, m) =>
                  sum.add(
                    canonicalAmount(m.quantity.toString(), m.unit).quantity,
                  ),
                new Prisma.Decimal(0),
              );
            const share = normalized.quantity
              .mul(weights[index])
              .div(weightTotal)
              .toDecimalPlaces(9, Prisma.Decimal.ROUND_DOWN);
            return {
              ...source,
              menuDayId: link.menuDayId,
              quantity: Prisma.Decimal.max(0, share.sub(usedByMenu)).toString(),
            };
          });
        }),
  );
  const demandMenus = new Map<string, string>();
  const demands: MaterialDemand[] = [];
  const ordered = [...day.demands].sort((a, b) => {
    const ai = input.priorityClassIds.indexOf(a.Class.id),
      bi = input.priorityClassIds.indexOf(b.Class.id);
    return (
      (ai < 0 ? 100000 : ai) - (bi < 0 ? 100000 : bi) ||
      a.id.localeCompare(b.id)
    );
  });
  for (const demand of ordered) {
    if (demand.totalPortions <= 0 || lockedIds.has(demand.id)) continue;
    const menus = day.menus.filter(
      (menu) =>
        menu.menuDayDishes.some((d) => mealCodeOf(d) === mealCodeOf(demand)) &&
        (menu.WeeklyMenu?.isSchoolWide !== false ||
          menu.WeeklyMenu.grades.some(
            (g) => g.gradeId === demand.Class.gradeId,
          )),
    );
    if (menus.length !== 1 || !demand.Class.gradeId)
      throw new HttpError(
        409,
        "Dữ liệu chưa khớp. Kiểm tra thực đơn, khối và nhóm dị ứng.",
      );
    const dishDemands = menus[0].menuDayDishes
      .filter((dish) => mealCodeOf(dish) === mealCodeOf(demand))
      .map((dish) => ({
        dish,
        portions: materialDishDemand(menus[0], demand, dish.dishId, day),
      }));
    if (!dishDemands.some(({ portions }) => portions > 0))
      throw new HttpError(
        409,
        "Lớp " + demand.Class.name + " không còn món có thể phục vụ.",
      );
    const sharedSeasoningIds = new Set(
      (menus[0].mealSeasonings ?? [])
        .filter((seasoning) => mealCodeOf(seasoning) === mealCodeOf(demand))
        .map((seasoning) => seasoning.ingredientEntry.ingredientId),
    );
    for (const { dish, portions } of dishDemands) {
      if (portions <= 0) continue;
      const recipes = batches
        .filter((b) => servesMenu(b, menus[0].id))
        .flatMap((batch) => {
          const batchDish = batch.dishes.find((d) => d.dishId === dish.dishId);
          if (!batchDish) return [];
          const parsed = snapshot.safeParse(batchDish.allocationRecipeSnapshot);
          // Định mức dự phòng lấy theo thực đơn của lớp (lô nấu chung), thiếu thì theo thực đơn chính.
          const fallback =
            (
              batchDish.menuDishes?.find(
                (link) => link.menuDayId === menus[0].id,
              )?.MenuDayDish?.ingredients ??
              batch.MenuDay?.menuDayDishes.find(
                (menuDish) => menuDish.dishId === dish.dishId,
              )?.ingredients
            )?.map((ingredient) => ({
              ingredientId: ingredient.ingredientId,
              quantityPerPortion: ingredient.quantityPerPortion.toString(),
              unit: ingredient.unit,
            })) ?? [];
          const gradeLines =
            menus[0].WeeklyMenu?.isSchoolWide !== false &&
            batchDish.Dish &&
            demand.Class.gradeId
              ? gradeDishLines(
                  batchDish.Dish,
                  demand.Class.gradeId,
                  batchDish.Dish.dishIngredientEntries,
                )?.map((recipeLine) => ({
                  ingredientId: recipeLine.IngredientEntry.ingredientId,
                  quantityPerPortion: recipeLine.requiredQuantity.toString(),
                  unit: recipeLine.unit,
                }))
              : undefined;
          const recipeLines = parsed.success
            ? (parsed.data.profiles.find(
                (profile) => profile.gradeId === demand.Class.gradeId,
              )?.lines ?? parsed.data.fallback)
            : gradeLines?.length
              ? gradeLines
              : fallback;
          // Older round snapshots include shared seasonings held outside the batch.
          const lines =
            batch.supplyBatchNo == null
              ? recipeLines
              : recipeLines.filter(
                  ({ ingredientId }) =>
                    !sharedSeasoningIds.has(ingredientId) ||
                    sources.some(
                      (source) =>
                        source.batchId === batch.id &&
                        source.dishId === dish.dishId &&
                        source.ingredientId === ingredientId,
                    ),
                );
          if (!lines.length || !z.array(line).min(1).safeParse(lines).success)
            throw new HttpError(
              409,
              "Chưa có định lượng nguyên liệu hợp lệ cho món và khối",
            );
          return [{ batchId: batch.id, lines }];
        });
      const standards = recipes.map((recipe) =>
        JSON.stringify(
          recipe.lines
            .map((l) => {
              const n = canonicalAmount(l.quantityPerPortion, l.unit);
              return {
                id: l.ingredientId,
                quantity: n.quantity.toString(),
                unit: n.unit,
              };
            })
            .sort((a, b) => a.id.localeCompare(b.id)),
        ),
      );
      if (!recipes.length || standards.some((value) => value !== standards[0]))
        throw new HttpError(
          409,
          "Định lượng giữa các lô khác nhau. Kiểm tra lại.",
        );
      demandMenus.set(demand.id, menus[0].id);
      demands.push({
        id: demand.id,
        className: demand.Class.name,
        gradeId: demand.Class.gradeId,
        gradeName: demand.Class.grade?.name ?? "Khối",
        dishId: dish.dishId,
        mealType: mealCodeOf(demand),
        portions,
        recipes,
      });
    }
  }
  if (!demands.length)
    throw new HttpError(409, "Không còn nhu cầu có thể chỉnh để phân bổ");
  if (
    edit?.rows.some(
      (row) =>
        !demands.some((d) => d.dishId === row.dishId && d.id === row.demandId),
    )
  )
    throw new HttpError(409, "Món hoặc lớp không có nhu cầu phân bổ");
  const deadline = Date.now() + 10000;
  // Mỗi món tính riêng theo từng thực đơn: lớp chỉ dùng phần lô của thực đơn mình (giới hạn theo khối).
  const partitions = [
    ...new Set(demands.map((d) => d.dishId + "|" + demandMenus.get(d.id))),
  ].map((key) => {
    const [dishId, menuDayId] = key.split("|");
    return {
      dishId,
      demands: demands.filter(
        (d) => d.dishId === dishId && demandMenus.get(d.id) === menuDayId,
      ),
      sources: sources
        .filter((s) => s.dishId === dishId && s.menuDayId === menuDayId)
        .map(({ menuDayId: _menu, ...source }) => source),
    };
  });
  const results = partitions.map(({ dishId, demands: part, sources: own }) => {
    if (edit)
      return allocateEditedRows(
        part,
        own,
        {
          ...edit,
          rows: edit.rows.filter((row) =>
            part.some((d) => d.id === row.demandId),
          ),
        },
        dishId,
      );
    if (Date.now() >= deadline)
      throw new HttpError(409, "Tính quá lâu. Vui lòng thử lại.");
    return planMaterialAllocation(part, own, deadline);
  });
  const entries = results.flatMap((result) => result.entries);
  const dishUnits = standardUnitsByDish(batches);
  const countUnits = new Set(data.countStandardUnits);
  const isCount = (unit: string | null) =>
    unit !== null && countUnits.has(normalizedUnitText(unit));
  const rows = entries.map((entry) => {
    const demand = demands.find(
      (d) => d.id === entry.demandId && d.dishId === entry.dishId,
    )!;
    const standardUnit = dishUnits.get(entry.dishId) ?? null;
    return {
      ...entry,
      materials: entry.materials.map((material) => ({
        ...material,
        ingredientName:
          sources.find(
            (source) => source.ingredientLotId === material.ingredientLotId,
          )?.ingredientName ?? "Nguyên liệu",
      })),
      className: demand.className,
      gradeId: demand.gradeId,
      gradeName: demand.gradeName,
      dishName:
        day.menus
          .flatMap((menu) => menu.menuDayDishes)
          .find((d) => d.dishId === entry.dishId)?.Dish.name ?? "Món ăn",
      batchNumber:
        batches.find((b) => b.id === entry.batchId)?.batchNumber ?? null,
      standardUnit,
      massKg: isCount(standardUnit)
        ? null
        : entry.materials
            .reduce((sum, material) => {
              const amount = canonicalAmount(material.quantity, material.unit);
              return amount.unit === "g" ? sum.add(amount.quantity) : sum;
            }, new Prisma.Decimal(0))
            .div(1000)
            .toFixed(9),
    };
  });
  const totals = demands.map((demand) => ({
    demandId: demand.id,
    dishId: demand.dishId,
    className: demand.className,
    gradeId: demand.gradeId,
    requiredPortions: new Prisma.Decimal(demand.portions).toFixed(2),
    allocatedPortions: entries
      .filter((e) => e.demandId === demand.id && e.dishId === demand.dishId)
      .reduce((sum, e) => sum.add(e.allocatedPortions), new Prisma.Decimal(0))
      .toFixed(2),
  }));
  const remaining = results.flatMap((result) => result.remaining);
  const groups = [
    ...new Set(demands.map((d) => d.gradeId + ":" + d.dishId)),
  ].map((key) => {
    const members = demands.filter((d) => d.gradeId + ":" + d.dishId === key);
    const matching = rows.filter(
      (row) => row.gradeId + ":" + row.dishId === key,
    );
    const first = members[0];
    const standardUnit = dishUnits.get(first.dishId) ?? null;
    const countBased = isCount(standardUnit);
    return {
      gradeId: first.gradeId,
      dishId: first.dishId,
      gradeName: first.gradeName,
      dishName: matching[0]?.dishName ?? "Món",
      standardUnit,
      requiredPortions: new Prisma.Decimal(
        members.reduce((sum, d) => sum + d.portions, 0),
      ).toFixed(2),
      allocatedPortions: matching
        .reduce(
          (sum, row) => sum.add(row.allocatedPortions),
          new Prisma.Decimal(0),
        )
        .toFixed(2),
      requiredMassKg: countBased
        ? null
        : members
            .reduce(
              (sum, demand) =>
                demand.recipes[0].lines.reduce((mass, line) => {
                  const amount = canonicalAmount(
                    line.quantityPerPortion,
                    line.unit,
                  );
                  return amount.unit === "g"
                    ? mass.add(amount.quantity.mul(demand.portions))
                    : mass;
                }, sum),
              new Prisma.Decimal(0),
            )
            .div(1000)
            .toFixed(9),
      allocatedMassKg: countBased
        ? null
        : matching
            .reduce(
              (sum, row) => sum.add(row.massKg ?? 0),
              new Prisma.Decimal(0),
            )
            .toFixed(9),
      availability: first.recipes.map((recipe) => {
        const capacities = recipe.lines.map((l) => {
          const standard = canonicalAmount(l.quantityPerPortion, l.unit);
          const available = remaining
            .filter(
              (r) =>
                r.batchId === recipe.batchId &&
                r.dishId === first.dishId &&
                r.ingredientId === l.ingredientId,
            )
            .reduce((sum, r) => sum.add(r.quantity), new Prisma.Decimal(0));
          return available.div(standard.quantity);
        });
        return {
          batchId: recipe.batchId,
          batchNumber:
            batches.find((batch) => batch.id === recipe.batchId)?.batchNumber ??
            null,
          availablePortions: Prisma.Decimal.min(...capacities)
            .toDecimalPlaces(2, Prisma.Decimal.ROUND_DOWN)
            .toFixed(2),
        };
      }),
    };
  });
  return {
    date,
    mealType: input.mealType,
    revision,
    algorithmVersion: 2,
    status: "READY",
    optimal: results.every((r) => r.optimal),
    origin: edit ? "MANUAL" : "GLPK",
    entries: rows,
    totals,
    groups,
    remaining,
  };
}

function assertSuggestible(
  data: Awaited<ReturnType<typeof readMaterialAllocationData>>,
  date: string,
  mealType: string,
) {
  if (
    data.allocations.some(
      (item) => item.status === "DISTRIBUTED" || item.status === "FINALIZED",
    )
  )
    throw new HttpError(409, "Bữa đã xác nhận giao hoặc đã khóa");
  const day = projectAllocationDay(data.day, date, mealType);
  if (day.status !== "READY") throw new HttpError(409, day.message, day.status);
}

type StoredMaterialPlan = Omit<
  MaterialPlanResponseDTO,
  "entries" | "groups"
> & {
  entries: (Omit<MaterialPlanResponseDTO["entries"][number], "standardUnit"> & {
    standardUnit?: string | null;
  })[];
  groups: (Omit<MaterialPlanResponseDTO["groups"][number], "standardUnit"> & {
    standardUnit?: string | null;
  })[];
};

/**
 * Trang phân bổ không hiển thị nguyên liệu cấp: bỏ lượng nguyên liệu, khối lượng
 * và số dư nguồn khỏi phản hồi. Bản lưu trong DB vẫn giữ để áp dụng đúng lượng cấp.
 */
export function publicMaterialPlan(
  { remaining: _remaining, ...plan }: StoredMaterialPlan,
  dishUnits?: ReadonlyMap<string, string>,
): PublicMaterialPlanDTO {
  return {
    ...plan,
    entries: plan.entries.map(
      ({ materials: _materials, massKg: _massKg, ...entry }) => ({
        ...entry,
        standardUnit:
          entry.standardUnit ?? dishUnits?.get(entry.dishId) ?? null,
      }),
    ),
    groups: plan.groups.map(
      ({
        requiredMassKg: _required,
        allocatedMassKg: _allocated,
        ...group
      }) => ({
        ...group,
        standardUnit:
          group.standardUnit ?? dishUnits?.get(group.dishId) ?? null,
      }),
    ),
  };
}

export const draftRevision = () => randomBytes(32).toString("hex");

function persistedEntries(
  data: Awaited<ReturnType<typeof readMaterialAllocationData>>,
): MaterialEntry[] {
  return data.allocations
    .filter((item) => item.status === "ALLOCATED")
    .flatMap((item) =>
      item.mealAllocationBatches
        .filter((row) => row.allocationVersion === 2)
        .map((row) => ({
          demandId: item.dailyMealPortionId,
          dishId: row.dishId,
          batchId: row.cookingBatchId,
          allocatedPortions: row.allocatedPortions.toString(),
          theoreticalPortions: row.theoreticalPortions!.toString(),
          materials: row.materials.map((line) => ({
            ingredientLotId: line.ingredientLotId,
            ingredientId: line.ingredientId,
            quantity: line.quantity.toString(),
            quantityPerPortion: line.quantityPerPortion.toString(),
            unit: line.unit,
          })),
        })),
    );
}

export function createMaterialAllocationService(
  connect = getPrisma,
  now = () => new Date(),
  solve: typeof solveInWorker = solveInWorker,
) {
  return {
    async getToday(
      principal: AuthPrincipal,
      query: import("./meal-allocation.request.dto").AllocationQueryRequest,
      service: import("./meal-allocation.service").MealAllocationService,
    ): Promise<import("./meal-allocation.response.dto").AllocationDayResponse> {
      const day = await service.getToday(principal, query);
      if (!query.mealType) {
        if (!day.mealDistribution.some((meal) => meal.status === "READY"))
          return day;
        const schoolId = scope(principal);
        return withReadTransaction(async (tx) => {
          const drafts = await listUnappliedDrafts(
            tx,
            schoolId,
            new Date(day.date),
          );
          const draftCodes = new Set(drafts.map(mealCodeOf));
          return {
            ...day,
            hasUnappliedDrafts: drafts.length > 0,
            mealDistribution: day.mealDistribution.map((meal) => ({
              ...meal,
              hasUnappliedDrafts: draftCodes.has(meal.mealType),
            })),
          };
        }, connect);
      }
      if (day.status !== "READY") return day;
      const mealType = query.mealType;
      const schoolId = scope(principal);
      return withReadTransaction(async (tx) => {
        const mealDate = new Date(day.date);
        const draft = await findDraftForMeal(tx, schoolId, mealDate, mealType);
        const current = await readMaterialAllocationData(
          tx,
          schoolId,
          mealDate,
          mealType,
        );
        const locked = current.allocations.some(
          (item) =>
            item.status === "DISTRIBUTED" || item.status === "FINALIZED",
        );
        if (locked) return { ...day, materialEditing: false };
        if (
          !day.supportsMaterialAllocation &&
          !draft &&
          !current.batches.some((batch) => batch.cookingBatchLots.length)
        )
          return day;
        const editorGrades = buildGradeAllocationGroups(current.day, true);
        const revision = allocationHash({
          date: day.date,
          input: { mealType, priorityClassIds: [] },
          data: current,
        });
        if (draft?.state === "DRAFT")
          return {
            ...day,
            supportsMaterialAllocation: true,
            materialEditing: true,
            editorGrades,
            materialPlan: publicMaterialPlan(
              draft.plan as unknown as StoredMaterialPlan,
              standardUnitsByDish(current.batches),
            ),
            draftRevision: allocationHash({
              draft: draft.revision,
              source: revision,
            }),
            ...(draft.sourceRevision !== revision && {
              materialDraftStale: true,
            }),
          };
        if (current.allocations.some((item) => item.status === "ALLOCATED"))
          return {
            ...day,
            materialEditing: true,
            editorGrades,
            draftRevision: revision,
          };
        // Chưa có đề xuất: vẫn cho nhân viên tự phân bổ từ bảng trống.
        return {
          ...day,
          supportsMaterialAllocation: true,
          materialEditing: true,
          editorGrades,
          draftRevision: revision,
          materialPlanPending:
            draft?.state === "PENDING" || draft?.state === "RUNNING",
          ...(draft?.state === "FAILED" && {
            materialPlanError: draft.error ?? "Không thể tạo đề xuất phân bổ",
          }),
        };
      }, connect);
    },
    async writeDraft(
      input: AllocationDraftRequest,
      principal: AuthPrincipal,
      apply: boolean,
    ) {
      assertPermission(principal, "meal_allocation.update");
      scope(principal);
      const mealType = input.mealType;
      return withSchoolTransaction(
        await connect(),
        principal,
        "meal_allocation.update",
        async (tx, actor, schoolId) => {
          const date = allocationDateFormat.format(now());
          const mealDate = new Date(date);
          const draft = await findDraftForMeal(
            tx,
            schoolId,
            mealDate,
            mealType,
          );
          const data = await readValidatedMaterialData(
            tx,
            schoolId,
            mealDate,
            mealType,
          );
          if (
            data.allocations.some(
              (item) =>
                item.status === "DISTRIBUTED" || item.status === "FINALIZED",
            )
          )
            throw new HttpError(409, "Bữa đã xác nhận giao hoặc đã khóa");
          const day = projectAllocationDay(data.day, date, mealType);
          if (day.status !== "READY")
            throw new HttpError(409, day.message, day.status);
          const parameters = { mealType, priorityClassIds: [] };
          const sourceRevision = allocationHash({
            date,
            input: parameters,
            data,
          });
          const working = draft?.state === "DRAFT" ? draft : null;
          const staleSource =
            working !== null && working.sourceRevision !== sourceRevision;
          const revisionToken = working
            ? allocationHash({
                draft: working.revision,
                source: sourceRevision,
              })
            : sourceRevision;
          if (input.revision !== revisionToken || (staleSource && !input.rows))
            throw new HttpError(
              409,
              "Dữ liệu đã thay đổi. Tải lại để đối chiếu bản nháp.",
              "ALLOCATION_STALE",
            );
          const previous = working
            ? (working.plan as unknown as StoredMaterialPlan).entries
            : persistedEntries(data);
          const changed = input.rows === undefined ? previous : input.rows;
          if (!apply && !input.rows)
            throw new HttpError(400, "Cần gửi các dòng phân bổ đã chỉnh");
          const plan = buildMaterialPlan(data, date, parameters, {
            rows: changed,
            previous: staleSource ? [] : previous,
            complete: apply,
          });
          if (apply) {
            if (
              plan.entries.some(
                (entry) =>
                  !data.allocations.some(
                    (item) => item.dailyMealPortionId === entry.demandId,
                  ),
              )
            )
              assertPermission(actor, "meal_allocation.create");
            await writeMaterialAllocation(
              tx,
              schoolId,
              mealDate,
              actor.id,
              plan.entries,
              data.allocations,
            );
            await deleteDraftForMeal(tx, schoolId, mealDate, mealType);
            return { date, mealType, applied: true };
          }
          const revision = draftRevision();
          const write = await draftSchoolMealForWrite(tx, schoolId, mealType);
          await saveDraft(
            tx,
            { schoolId, mealDate, schoolMealId: write.schoolMealId },
            {
              mealType: write.mealType,
              revision,
              sourceRevision,
              plan: JSON.parse(JSON.stringify(plan)) as Prisma.InputJsonValue,
            },
          );
          return {
            date,
            mealType,
            draftRevision: allocationHash({
              draft: revision,
              source: sourceRevision,
            }),
            materialPlan: publicMaterialPlan(plan),
          };
        },
      );
    },
    /**
     * Chạy GLPK theo yêu cầu và ghi đè bản nháp hiện có bằng đề xuất mới.
     * Không chạy solver trong giao dịch ghi: tính trên bản đọc, rồi kiểm tra lại
     * phiên bản nguồn trước khi ghi.
     */
    async suggest(input: { mealType: string }, principal: AuthPrincipal) {
      assertPermission(principal, "meal_allocation.update");
      const schoolId = scope(principal);
      const mealType = input.mealType;
      const date = allocationDateFormat.format(now());
      const mealDate = new Date(date);
      const parameters = { mealType, priorityClassIds: [] };
      const data = await withReadTransaction(
        (tx) => readValidatedMaterialData(tx, schoolId, mealDate, mealType),
        connect,
      );
      const sourceRevision = allocationHash({ date, input: parameters, data });
      assertSuggestible(data, date, mealType);
      const plan = await solve(data, date, mealType);
      return withSchoolTransaction(
        await connect(),
        principal,
        "meal_allocation.update",
        async (tx, _actor, id) => {
          const latest = await readValidatedMaterialData(
            tx,
            id,
            mealDate,
            mealType,
          );
          assertSuggestible(latest, date, mealType);
          if (
            sourceRevision !==
            allocationHash({ date, input: parameters, data: latest })
          )
            throw new HttpError(
              409,
              "Dữ liệu đã thay đổi trong lúc tính. Hãy đề xuất lại.",
              "ALLOCATION_STALE",
            );
          const revision = draftRevision();
          const write = await draftSchoolMealForWrite(tx, id, mealType);
          await saveDraft(
            tx,
            { schoolId: id, mealDate, schoolMealId: write.schoolMealId },
            {
              mealType: write.mealType,
              revision,
              sourceRevision,
              plan: JSON.parse(
                JSON.stringify({ ...plan, revision: sourceRevision }),
              ) as Prisma.InputJsonValue,
            },
          );
          return {
            date,
            mealType,
            draftRevision: allocationHash({
              draft: revision,
              source: sourceRevision,
            }),
            materialPlan: publicMaterialPlan({
              ...plan,
              revision: sourceRevision,
            }),
          };
        },
      );
    },
    async retry(mealType: string, principal: AuthPrincipal) {
      assertPermission(principal, "meal_allocation.update");
      scope(principal);
      return withSchoolTransaction(
        await connect(),
        principal,
        "meal_allocation.update",
        async (tx, _actor, schoolId) => {
          const date = allocationDateFormat.format(now());
          const mealDate = new Date(date);
          const view = projectAllocationDay(
            await readAllocationDay(tx, schoolId, mealDate, mealType),
            date,
            mealType,
          );
          if (view.status !== "READY") throw new HttpError(409, view.message);
          await retryDraftForMeal(
            tx,
            schoolId,
            mealDate,
            mealType,
            draftRevision(),
          );
          return { mealType, queued: true };
        },
      );
    },
  };
}
export const materialAllocationService = createMaterialAllocationService();
export type MaterialAllocationService = ReturnType<
  typeof createMaterialAllocationService
>;
