/**
 * TASK-08 — Tính lượng nguyên liệu tươi (DIRECT_USE) cần đặt theo khối cho Đợt 1 / Đợt 2.
 *
 * - Chọn thực đơn đã duyệt có ngày khớp; toàn trường áp cho mọi khối, thực đơn tách khối áp đúng khối gán.
 * - Định lượng theo (dish, grade) = công thức mốc chuẩn × khẩu phần khối / mốc chuẩn (đơn vị đếm giữ nguyên); thiếu khẩu phần thì báo lỗi.
 * - Đợt 1 = floor(suất kế hoạch / 2) từng khối, lưu mốc khi tạo đơn. Đợt 2 = max(0, thực tế − mốc Đợt 1).
 * - Suất kế hoạch của khối áp cho các bữa trong thực đơn. Suất thực tế tính theo từng bữa.
 * - TASK-09: định lượng công thức là thành phẩm; lượng đặt là lượng sống = thành phẩm / (1 − tỷ lệ hao hụt).
 * - specs/batch1-meal-full-order: bữa giữa Đợt 1 và Đợt 2 ("bữa sáng") nấu bằng hàng Đợt 1 nên Đợt 1 đặt đủ
 *   (lớp đã chốt theo sĩ số chốt, lớp chưa chốt theo sĩ số bán trú), không làm tròn xuống; Đợt 2 không đặt bữa này.
 */
import { shortList } from "../../utils/short-list";
import type { Prisma } from "../../generated/prisma/client";
import type { AuthPrincipal } from "../../types/auth";
import { grossFromNet } from "../../utils/waste-rate";
import {
  assertPermission,
  authorizationTransaction,
  databaseOperation,
} from "../../utils/authorization";
import { getPrisma } from "../../utils/database";
import { HttpError } from "../../utils/http-error";
import { scaleDishLines } from "../../utils/dish-portion";
import { batch2Decision } from "../kitchen/sample-planner";
import {
  loadDishSamples,
  type DishSampleLine,
} from "../kitchen/dish-sample-lines";
import {
  dishPortionsOf,
  loadMealGroupSplit,
  type MealGroupSplit,
} from "../kitchen/dish-portion-split";
// Vòng import với supply-round: chỉ dùng lúc gọi hàm, không dùng khi nạp module.
import { supplyRoundService } from "../supply-round/supply-round.service";
import { roundSampleRepository } from "../supply-round/supply-round.repository";

import {
  mealCodeOf,
  mealCodeSelect,
  orderedMealCodes,
  type SchoolMealOrder,
} from "../../utils/school-meal-code";
import { kitchenRepository } from "../kitchen/kitchen.repository";
import { batch1OnlyIngredientIds } from "../school-time-window/batch1-meal";
import { loadFullBatch1Meals } from "./batch1-full-meals";

type Tx = Prisma.TransactionClient;

export type GradePortion = {
  gradeId: string;
  gradeName: string;
  plannedPortions: number;
  batch1Portions: number;
  /** Đợt 2: sĩ số đã chốt lớn nhất trong các bữa của khối (dùng cho điều kiện thừa suất). */
  actualPortions: number | null;
  /** Đợt 2: suất cần thêm lớn nhất trong các bữa của khối (chi tiết theo bữa ở `meals`). */
  batchPortions: number;
  /** Đợt 2: sĩ số đã chốt và suất Đợt 2 riêng từng bữa có thực đơn cho khối (UC 22). */
  meals?: {
    mealType: string;
    actualPortions: number;
    batchPortions: number;
  }[];
};

export type DemandDetail = {
  dishId: string;
  dishName: string;
  mealType: string;
  gradeId: string;
  gradeName: string;
  quantityPerPortion: number;
  recipeUnit: string;
  portions: number;
  quantity: number;
};

export type DemandItem = {
  ingredientEntryId: string;
  ingredientId: string;
  name: string;
  unit: string;
  supplierId: string;
  supplierName: string;
  /** Lượng tính theo suất của đợt (chưa làm tròn). */
  quantity: number;
  /**
   * Đợt 1: phần lẻ sau khi làm tròn xuống, chuyển sang Đợt 2.
   * Đợt 2: phần lẻ Đợt 1 đã lưu, cộng vào lượng đặt.
   */
  carryOverQuantity: number;
  /**
   * Đợt 2 (TASK-10 v8): phần bù lưu mẫu — nấu riêng: phần đã cắt khỏi mẻ Đợt 1;
   * nấu chung: phần mẫu của mẻ (mỗi món mỗi bữa một mẫu). Chỉ để kho xem, NCC thấy tổng.
   */
  sampleCompensationQuantity?: number;
  /**
   * Đợt 1: phần mẫu đặt thêm cho món có mẻ quá nhỏ để cắt mẫu (vd. món riêng dị ứng vài suất),
   * đã gồm trong orderQuantity; khi lập mẻ, mẫu lấy từ phần này (specs/weekly-delivery-day-edit FR-011).
   */
  sampleExtraQuantity?: number;
  /**
   * Đợt 1: phần đặt dư khi làm tròn lên tối thiểu 1 đơn vị (nhu cầu Đợt 1 dưới 1 đơn vị đặt), để mẻ Đợt 1 có lô
   * của mọi nguyên liệu tươi; Đợt 2 trừ lại phần này (specs/batch1-min-unit-allergy-plan FR-001).
   */
  batch1ExcessQuantity?: number;
  /** Lượng đặt: Đợt 1 = floor(quantity) + sampleExtraQuantity; Đợt 2 = quantity + carryOverQuantity + sampleCompensationQuantity. */
  orderQuantity: number;
  /** True nếu đơn vị đặt thuộc nhóm đếm được (cái, quả, gói...). */
  isCountUnit?: boolean;
  /** Lượng đặt đã làm tròn trần (Math.ceil) nếu là đơn vị đếm ở Đợt 2; ngược lại bằng orderQuantity. */
  roundedOrderQuantity?: number;
  details: DemandDetail[];
};

export type CarryOverRow = {
  ingredientEntryId: string;
  ingredientId: string;
  name: string;
  unit: string;
  supplierId: string;
  supplierName: string;
  quantity: number;
};

export type FreshDemandResult = {
  date: string;
  batchNo: 1 | 2;
  batch1Saved: boolean;
  /** Mọi thực đơn áp dụng trong ngày đều là toàn trường. */
  schoolWide: boolean;
  batch2NotNeeded?: boolean;
  surplusByGrade?: { gradeId: string; gradeName: string; surplus: number }[];
  shortages?: {
    ingredientEntryId: string;
    name: string;
    unit: string;
    missing: number;
  }[];
  grades: GradePortion[];
  items: DemandItem[];
};

export type ForecastDemandResult =
  | ({ status: "OK" } & FreshDemandResult)
  | { status: "NO_MENU" }
  | { status: "PARTIAL_MENU"; approvedGrades: number; totalGrades: number }
  | { status: "DATA_INCOMPLETE" };

// ---------- Thuần tính toán (test được không cần DB) ----------

export type CalcInput = {
  batchNo: 1 | 2;
  grades: { id: string; name: string }[];
  planned: Map<string, number>;
  /** Mốc Đợt 1 đã lưu theo khối (null nếu chưa lưu). */
  savedBatch1: Map<string, number> | null;
  /** Ngày đã có đơn Đợt 1 tạo trước khi có bảng mốc: dùng mốc bù floor(kế hoạch / 2). */
  legacyBatch1?: boolean;
  /** Suất thực tế đã chốt theo khối (chỉ cần cho Đợt 2; dùng khi không có số theo bữa). */
  actual: Map<string, number> | null;
  /** Suất thực tế đã chốt theo bữa → khối (Đợt 2, mỗi bữa tính riêng). */
  actualByMeal?: Map<string, Map<string, number>> | null;
  schoolMeals?: readonly (SchoolMealOrder & { name: string })[];
  /** Bữa giữa Đợt 1 và Đợt 2: Đợt 1 đặt đủ, Đợt 2 không đặt (specs/batch1-meal-full-order). */
  fullBatch1Meals?: ReadonlySet<string>;
  /** Đợt 1: suất đặt đủ của bữa giữa Đợt 1 và Đợt 2 theo bữa → khối; thiếu thì lấy suất kế hoạch. */
  fullMealPortions?: Map<string, Map<string, number>> | null;
  /** Nhóm suất riêng theo thực đơn × khối × bữa (khóa groupSplitKey); thiếu = mọi món đủ suất. */
  groupSplits?: ReadonlyMap<string, MealGroupSplit>;
  /** Đợt 1: lượng sống của phần mẫu theo món (đơn vị công thức), chỉ dòng đồ tươi; thiếu = không đặt thêm mẫu. */
  dishSamples?: ReadonlyMap<string, readonly DishSampleLine[]>;
  /**
   * Đợt 1: bữa không đặt thêm mẫu cho mẻ nhỏ — bữa giữa Đợt 1 và Đợt 2 của trường nấu riêng theo lô,
   * NCC đã lấy thêm phần mẫu trên từng lô (TOP_UP, specs/batch1-meal-sample-topup).
   */
  noSampleExtraMeals?: ReadonlySet<string>;
  /**
   * Đợt 2 nấu chung: món không có suất Đợt 1 (món riêng cho nhóm dị ứng) chỉ có mẻ Đợt 2, mẻ quá nhỏ để cắt mẫu
   * thì Đợt 2 đặt thêm phần mẫu (specs/batch1-min-unit-allergy-plan FR-003). Nấu riêng có TOP_UP nên không cần.
   */
  batch2SampleExtras?: boolean;
  menus: {
    id: string;
    title: string | null;
    isSchoolWide: boolean;
    gradeIds: string[];
    dishes: { dishId: string; dishName: string; mealType: string }[];
  }[];
  recipes: Map<
    string,
    {
      ingredientEntryId: string;
      ingredientId: string;
      name: string;
      handlingType: string;
      active: boolean;
      /** Định lượng thành phẩm cho 1 suất, chưa làm tròn (required × khẩu phần / mốc chuẩn). */
      requiredQuantity: number;
      /** Tỷ lệ hao hụt của nguyên liệu trong danh mục trường (0 <= r < 1). */
      wasteRate?: number;
      unit: string;
      orderUnit: string;
      supplierId: string;
      supplierName: string;
    }[]
  >;
};

const recipeKey = (dishId: string, gradeId: string) => `${dishId}:${gradeId}`;

/** Đợt 1 bỏ qua dị ứng (specs/allergy-batch2-only): món riêng 0 suất, món thường đủ suất. */
const NO_ALLERGY_COUNTS: ReadonlyMap<string, number> = new Map();

export type { DishSampleLine };

/**
 * Phần mẫu đặt thêm theo nguyên liệu (đơn vị đặt): mẻ của món × bữa chỉ cắt được mẫu khi lượng của
 * nguyên liệu trong mẻ lớn hơn phần mẫu; không thì đặt thêm đủ phần mẫu.
 */
export function smallBatchSampleExtras(
  dishTotals: ReadonlyMap<
    string,
    {
      dishId: string;
      ingredientEntryId: string;
      orderUnit: string;
      quantity: number;
    }
  >,
  dishSamples: ReadonlyMap<string, readonly DishSampleLine[]> | undefined,
): Map<string, number> {
  const extras = new Map<string, number>();
  if (!dishSamples) return extras;
  for (const total of dishTotals.values()) {
    if (!(total.quantity > 0)) continue;
    const line = dishSamples
      .get(total.dishId)
      ?.find((row) => row.ingredientEntryId === total.ingredientEntryId);
    if (!line || !(line.gross > 0)) continue;
    const factor = unitFactor(line.unit, total.orderUnit);
    if (factor === null) continue;
    const sample = line.gross * factor;
    if (total.quantity > sample + 1e-9) continue;
    extras.set(
      total.ingredientEntryId,
      add(extras.get(total.ingredientEntryId) ?? 0, sample),
    );
  }
  return extras;
}
const norm = (u: string) => u.trim().toLowerCase();
const UNIT_FACTORS: Record<string, [string, number]> = {
  g: ["kg", 1 / 1000],
  gram: ["kg", 1 / 1000],
  gam: ["kg", 1 / 1000],
  mg: ["kg", 1 / 1_000_000],
  ml: ["l", 1 / 1000],
  mililit: ["l", 1 / 1000],
};
const UNIT_ALIASES: Record<string, string> = {
  kilogram: "kg",
  kí: "kg",
  lít: "l",
  lit: "l",
  liter: "l",
};
const canon = (u: string) => UNIT_ALIASES[norm(u)] ?? norm(u);

const NON_COUNT_UNITS = new Set([
  "kg",
  "g",
  "gam",
  "gram",
  "mg",
  "lạng",
  "l",
  "ml",
  "lít",
  "lit",
  "liter",
  "mililit",
  "cc",
]);

export const isCountUnit = (unit: string): boolean => {
  const c = canon(unit);
  return Boolean(c) && !NON_COUNT_UNITS.has(c);
};

export const applyCountRounding = (
  items: DemandItem[],
  batchNo: 1 | 2,
): DemandItem[] =>
  items.map((item) => {
    const count = item.isCountUnit ?? isCountUnit(item.unit);
    const rounded =
      batchNo === 2 && count
        ? Math.ceil(Math.max(0, item.orderQuantity - 1e-9))
        : item.orderQuantity;
    return {
      ...item,
      isCountUnit: count,
      roundedOrderQuantity: rounded,
    };
  });

/** Hệ số quy đổi từ đơn vị công thức sang đơn vị đặt hàng; null nếu không quy đổi được. */
export function unitFactor(from: string, to: string): number | null {
  const f = canon(from);
  const t = canon(to);
  if (f === t) return 1;
  const conv = UNIT_FACTORS[f];
  if (conv && conv[0] === t) return conv[1];
  const back = UNIT_FACTORS[t];
  if (back && back[0] === f) return 1 / back[1];
  return null;
}

/** Cộng số thập phân tránh sai số dấu phẩy động (giữ 6 chữ số, không làm tròn nghiệp vụ). */
const add = (a: number, b: number) => Number((a + b).toFixed(6));
const mul = (a: number, b: number) => Number((a * b).toFixed(6));

export const groupSplitKey = (
  menuId: string,
  gradeId: string,
  mealType: string,
) => `${menuId}|${gradeId}:${mealType}`;

export function computeFreshDemand(
  input: CalcInput,
): Omit<FreshDemandResult, "date" | "schoolWide"> {
  const errors: string[] = [];
  const gradeName = new Map(input.grades.map((g) => [g.id, g.name]));
  const activeGrades = input.grades.filter(
    (g) => (input.planned.get(g.id) ?? 0) > 0,
  );

  // 1. Xác định thực đơn áp dụng cho từng (khối, buổi); chồng nhau thì báo lỗi.
  const mealCodes = orderedMealCodes(
    input.menus.flatMap((menu) => menu.dishes.map((dish) => dish.mealType)),
    input.schoolMeals ?? [],
  );
  const mealNames = new Map(
    input.schoolMeals?.map(({ code, name }) => [code, name]),
  );
  const assigned = new Map<string, (typeof input.menus)[number]>();
  for (const grade of activeGrades) {
    for (const mealType of mealCodes) {
      const covering = input.menus.filter(
        (m) =>
          (m.isSchoolWide || m.gradeIds.includes(grade.id)) &&
          m.dishes.some((d) => d.mealType === mealType),
      );
      if (covering.length > 1)
        errors.push(
          `${grade.name} (${mealNames.get(mealType) ?? mealType}) có ${covering.length} thực đơn đã duyệt chồng nhau: ${covering.map((m) => m.title ?? m.id).join(", ")}`,
        );
      else if (covering.length === 1)
        assigned.set(`${grade.id}:${mealType}`, covering[0]);
    }
    if (
      !mealCodes.some((mealType) => assigned.has(`${grade.id}:${mealType}`)) &&
      !errors.some((e) => e.startsWith(grade.name))
    )
      errors.push(`${grade.name} chưa có thực đơn đã duyệt cho ngày này`);
  }

  // 2. Số suất của đợt theo khối; Đợt 2 tính riêng từng bữa (UC 22, BR-IMD-06).
  const actualFor = (gradeId: string, mealType: string) =>
    input.actualByMeal?.get(mealType)?.get(gradeId) ??
    input.actual?.get(gradeId) ??
    0;
  const mealPortions = new Map<string, number>();
  const isFull = (mealType: string) =>
    input.fullBatch1Meals?.has(mealType) ?? false;
  const grades: GradePortion[] = activeGrades.map((g) => {
    const planned = input.planned.get(g.id) ?? 0;
    const batch1 = input.savedBatch1?.get(g.id) ?? Math.floor(planned / 2);
    let actual: number | null = null;
    let batchPortions = batch1;
    let meals: GradePortion["meals"];
    if (input.batchNo === 2) {
      if (!input.savedBatch1?.has(g.id) && !input.legacyBatch1)
        errors.push(`${g.name} chưa có mốc suất Đợt 1 đã lưu`);
      meals = mealCodes
        .filter((mealType) => assigned.has(`${g.id}:${mealType}`))
        .map((mealType) => {
          const mealActual = actualFor(g.id, mealType);
          const portions = isFull(mealType)
            ? 0
            : Math.max(0, mealActual - batch1);
          mealPortions.set(`${g.id}:${mealType}`, portions);
          return {
            mealType,
            actualPortions: mealActual,
            batchPortions: portions,
          };
        });
      actual = Math.max(
        0,
        ...meals
          .filter((meal) => !isFull(meal.mealType))
          .map((meal) => meal.actualPortions),
      );
      batchPortions = Math.max(0, ...meals.map((meal) => meal.batchPortions));
    }
    return {
      gradeId: g.id,
      gradeName: g.name,
      plannedPortions: planned,
      batch1Portions: batch1,
      actualPortions: actual,
      batchPortions,
      ...(meals ? { meals } : {}),
    };
  });

  // 3. Nhân định lượng × suất, quy đổi đơn vị, cộng theo ingredient_entry_id.
  const items = new Map<string, DemandItem>();
  /** Đợt 1: phần lượng của bữa đặt đủ theo nguyên liệu (không làm tròn xuống). */
  const fullQuantity = new Map<string, number>();
  /** Đợt 1: lượng theo món × bữa × nguyên liệu, để xét mẻ có cắt được mẫu không. */
  const dishTotals = new Map<
    string,
    {
      dishId: string;
      ingredientEntryId: string;
      orderUnit: string;
      quantity: number;
    }
  >();
  const missingRecipes = new Set<string>();
  for (const g of grades) {
    for (const mealType of mealCodes) {
      const menu = assigned.get(`${g.gradeId}:${mealType}`);
      if (!menu) continue;
      for (const dish of menu.dishes.filter((d) => d.mealType === mealType)) {
        const lines = input.recipes.get(recipeKey(dish.dishId, g.gradeId));
        if (!lines || lines.length === 0) {
          missingRecipes.add(`${dish.dishName} — ${g.gradeName}`);
          continue;
        }
        for (const line of lines) {
          if (line.handlingType !== "DIRECT_USE") continue;
          if (!line.active) {
            errors.push(
              `Nguyên liệu ${line.name} (món ${dish.dishName}) không còn hoạt động trong danh mục trường`,
            );
            continue;
          }
          const factor = unitFactor(line.unit, line.orderUnit);
          if (factor === null) {
            errors.push(
              `Không quy đổi được ${line.unit} sang ${line.orderUnit} cho ${line.name} (món ${dish.dishName}, ${g.gradeName})`,
            );
            continue;
          }
          // Kho đặt theo lượng sống: thành phẩm / (1 − tỷ lệ hao hụt).
          // Không làm tròn định lượng 1 suất: chỉ làm tròn ở lượng của dòng (6 chữ số đơn vị đặt).
          const perPortion =
            grossFromNet(
              line.requiredQuantity,
              line.wasteRate ?? 0,
            ).toNumber() * factor;
          const mealTotal =
            input.batchNo === 2
              ? (mealPortions.get(`${g.gradeId}:${mealType}`) ?? 0)
              : isFull(mealType)
                ? (input.fullMealPortions?.get(mealType)?.get(g.gradeId) ??
                  g.plannedPortions)
                : g.batchPortions;
          // Bữa có suất riêng: mỗi món chỉ tính suất của nhóm có món đó (món riêng dị ứng không nhân cả khối).
          const split = input.groupSplits?.get(
            groupSplitKey(menu.id, g.gradeId, mealType),
          );
          const portions = !split
            ? mealTotal
            : input.batchNo === 2
              ? mealTotal <= 0
                ? 0
                : Math.max(
                    0,
                    dishPortionsOf(
                      split,
                      dish.dishId,
                      actualFor(g.gradeId, mealType),
                      split.actual ?? split.planned,
                    ) -
                      dishPortionsOf(
                        split,
                        dish.dishId,
                        g.batch1Portions,
                        NO_ALLERGY_COUNTS,
                      ),
                  )
              : isFull(mealType)
                ? // Bữa sáng không có Đợt 2: tính dị ứng theo điểm danh (dự trù chưa điểm danh dùng số khai).
                  dishPortionsOf(
                    split,
                    dish.dishId,
                    mealTotal,
                    split.actual ?? split.planned,
                  )
                : // Đợt 1 không tính dị ứng: dị ứng chỉ lấy từ điểm danh, đặt ở Đợt 2.
                  dishPortionsOf(
                    split,
                    dish.dishId,
                    mealTotal,
                    NO_ALLERGY_COUNTS,
                  );
          const quantity = mul(perPortion, portions);
          const onlyBatch2 =
            input.batchNo === 2 &&
            input.batch2SampleExtras === true &&
            !isFull(mealType) &&
            (split
              ? dishPortionsOf(
                  split,
                  dish.dishId,
                  g.batch1Portions,
                  NO_ALLERGY_COUNTS,
                )
              : g.batch1Portions) <= 0;
          if (
            (input.batchNo === 1 && !input.noSampleExtraMeals?.has(mealType)) ||
            onlyBatch2
          ) {
            const key = `${dish.dishId}|${mealType}|${line.ingredientEntryId}`;
            const total = dishTotals.get(key) ?? {
              dishId: dish.dishId,
              ingredientEntryId: line.ingredientEntryId,
              orderUnit: line.orderUnit,
              quantity: 0,
            };
            total.quantity = add(total.quantity, quantity);
            dishTotals.set(key, total);
          }
          if (input.batchNo === 1 && isFull(mealType))
            fullQuantity.set(
              line.ingredientEntryId,
              add(fullQuantity.get(line.ingredientEntryId) ?? 0, quantity),
            );
          const item = items.get(line.ingredientEntryId) ?? {
            ingredientEntryId: line.ingredientEntryId,
            ingredientId: line.ingredientId,
            name: line.name,
            unit: line.orderUnit,
            supplierId: line.supplierId,
            supplierName: line.supplierName,
            quantity: 0,
            carryOverQuantity: 0,
            sampleCompensationQuantity: 0,
            orderQuantity: 0,
            details: [],
          };
          item.quantity = add(item.quantity, quantity);
          item.details.push({
            dishId: dish.dishId,
            dishName: dish.dishName,
            mealType,
            gradeId: g.gradeId,
            gradeName: gradeName.get(g.gradeId) ?? g.gradeName,
            quantityPerPortion: Number(line.requiredQuantity.toFixed(3)),
            recipeUnit: line.unit,
            portions,
            quantity,
          });
          items.set(line.ingredientEntryId, item);
        }
      }
    }
  }
  if (missingRecipes.size)
    errors.push(`Thiếu công thức theo khối: ${[...missingRecipes].join("; ")}`);
  if (errors.length) throw new HttpError(422, errors.join(". "));

  const sampleExtras =
    input.batchNo === 1 || input.batch2SampleExtras
      ? smallBatchSampleExtras(dishTotals, input.dishSamples)
      : new Map<string, number>();
  for (const item of items.values()) {
    if (input.batchNo === 1) {
      // Đợt 1 làm tròn xuống số nguyên của đơn vị đặt; phần lẻ để dành cho Đợt 2.
      // Phần bữa đặt đủ giữ nguyên (đơn vị đếm làm tròn lên) vì nấu trước khi hàng Đợt 2 về.
      const full = fullQuantity.get(item.ingredientEntryId) ?? 0;
      const half = Math.max(0, add(item.quantity, -full));
      const fullOrder = isCountUnit(item.unit)
        ? Math.ceil(Math.max(0, full - 1e-9))
        : full;
      const floored = Math.floor(half + 1e-9);
      item.orderQuantity = add(floored, fullOrder);
      item.carryOverQuantity = Math.max(0, Number((half - floored).toFixed(3)));
      const extra = sampleExtras.get(item.ingredientEntryId) ?? 0;
      let rounded = 0;
      if (extra > 0) {
        // Đơn vị đếm làm tròn lên nguyên đơn vị; đơn vị cân đo làm tròn lên 3 chữ số.
        rounded = isCountUnit(item.unit)
          ? Math.ceil(extra - 1e-9)
          : Math.ceil(extra * 1000 - 1e-6) / 1000;
        item.sampleExtraQuantity = rounded;
        item.orderQuantity = add(item.orderQuantity, rounded);
      }
      // Tối thiểu 1 đơn vị khi Đợt 1 có nhu cầu mà làm tròn xuống thành 0 (vd. 0,8 kg thịt viên) để mẻ Đợt 1
      // luôn có lô của nguyên liệu; 1 đơn vị đã bao phần mẫu đặt thêm. Phần dư Đợt 2 trừ lại
      // (specs/batch1-min-unit-allergy-plan FR-001).
      if (floored === 0 && half > 1e-6 && fullOrder <= 0) {
        const needed = add(half, rounded);
        const order = needed <= 1 + 1e-9 ? 1 : add(rounded, 1);
        item.orderQuantity = order;
        item.carryOverQuantity = 0;
        const excess = Number((order - needed).toFixed(3));
        if (excess > 0) item.batch1ExcessQuantity = excess;
      }
    } else {
      item.orderQuantity = item.quantity;
      const extra = sampleExtras.get(item.ingredientEntryId) ?? 0;
      if (extra > 0) {
        const rounded = isCountUnit(item.unit)
          ? Math.ceil(extra - 1e-9)
          : Math.ceil(extra * 1000 - 1e-6) / 1000;
        item.sampleExtraQuantity = rounded;
        item.orderQuantity = add(item.orderQuantity, rounded);
      }
    }
    const count = isCountUnit(item.unit);
    item.isCountUnit = count;
    item.roundedOrderQuantity =
      input.batchNo === 2 && count
        ? Math.ceil(Math.max(0, item.orderQuantity - 1e-9))
        : item.orderQuantity;
  }

  return {
    batchNo: input.batchNo,
    batch1Saved: input.savedBatch1 !== null && input.savedBatch1.size > 0,
    grades,
    items: [...items.values()].sort((a, b) => a.name.localeCompare(b.name)),
  };
}

/** Đợt 2: cộng phần lẻ Đợt 1 đã lưu vào lượng đặt; nguyên liệu chỉ có phần lẻ vẫn được thêm dòng. */
export function applyCarryOver(
  items: DemandItem[],
  carry: CarryOverRow[],
): DemandItem[] {
  const byEntry = new Map(items.map((i) => [i.ingredientEntryId, i]));
  for (const c of carry) {
    const item = byEntry.get(c.ingredientEntryId) ?? {
      ingredientEntryId: c.ingredientEntryId,
      ingredientId: c.ingredientId,
      name: c.name,
      unit: c.unit,
      supplierId: c.supplierId,
      supplierName: c.supplierName,
      quantity: 0,
      carryOverQuantity: 0,
      sampleCompensationQuantity: 0,
      orderQuantity: 0,
      details: [],
    };
    item.carryOverQuantity = add(item.carryOverQuantity, c.quantity);
    item.orderQuantity = add(
      add(item.quantity, item.carryOverQuantity),
      item.sampleCompensationQuantity ?? 0,
    );
    byEntry.set(c.ingredientEntryId, item);
  }
  return [...byEntry.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Đợt 2: trừ phần Đợt 1 đã đặt dư do làm tròn lên tối thiểu 1 đơn vị; lượng đặt không âm. */
export function applyBatch1Excess(
  items: DemandItem[],
  excess: ReadonlyMap<string, number>,
): DemandItem[] {
  return items.map((item) => {
    const value = excess.get(item.ingredientEntryId) ?? 0;
    if (!(value > 0)) return item;
    const applied = Math.min(value, item.orderQuantity);
    return {
      ...item,
      batch1ExcessQuantity: Number(applied.toFixed(3)),
      orderQuantity: Number((item.orderQuantity - applied).toFixed(3)),
    };
  });
}

/**
 * Phần dư Đợt 1 theo nguyên liệu: tính lại Đợt 1 với mốc suất đã lưu. `ordered` = lượng Đợt 1 đã đặt thật;
 * chỉ trừ khi Đợt 1 đã đặt đủ phần làm tròn lên (đơn cũ làm tròn xuống 0 thì không trừ nhầm).
 */
export function batch1ExcessByEntry(
  input: CalcInput,
  ordered: ReadonlyMap<string, number> | null,
): Map<string, number> {
  const recomputed = computeFreshDemand({
    ...input,
    batchNo: 1,
    actual: null,
    actualByMeal: null,
  }).items;
  const excess = new Map<string, number>();
  for (const item of recomputed) {
    if (!(item.batch1ExcessQuantity && item.batch1ExcessQuantity > 0)) continue;
    if (
      ordered &&
      (ordered.get(item.ingredientEntryId) ?? 0) < item.orderQuantity - 0.0005
    )
      continue;
    excess.set(item.ingredientEntryId, item.batch1ExcessQuantity);
  }
  return excess;
}

async function batch1OrderedByEntry(
  tx: Tx,
  schoolId: string,
  day: Date,
): Promise<Map<string, number> | null> {
  if (!tx.supplyRequestItem?.findMany) return null;
  const rows = await tx.supplyRequestItem.findMany({
    where: {
      SupplyRequest: {
        schoolId,
        requestedDeliveryDate: day,
        orderType: "DIRECT_USE",
        batchNo: 1,
        status: { notIn: ["DRAFT", "CANCELLED"] },
      },
    },
    select: { ingredientEntryId: true, requestedQuantity: true },
  });
  if (!rows.length) return null;
  const ordered = new Map<string, number>();
  for (const row of rows)
    ordered.set(
      row.ingredientEntryId,
      add(
        ordered.get(row.ingredientEntryId) ?? 0,
        Number(row.requestedQuantity),
      ),
    );
  return ordered;
}

/** Đợt 2: cộng phần bù lưu mẫu của Đợt 1 (V5) vào lượng đặt; đơn vị đổi về đơn vị đặt. */
export function applySampleCompensation(
  items: DemandItem[],
  rows: (CarryOverRow & { sourceUnit: string })[],
  excludedIngredientEntryIds?: ReadonlySet<string>,
): DemandItem[] {
  const byEntry = new Map(items.map((i) => [i.ingredientEntryId, i]));
  for (const row of rows) {
    if (excludedIngredientEntryIds?.has(row.ingredientEntryId)) continue;
    const factor = unitFactor(row.sourceUnit, row.unit);
    if (factor === null) continue;
    const quantity = Number(mul(row.quantity, factor).toFixed(3));
    if (!(quantity > 0)) continue;
    const item = byEntry.get(row.ingredientEntryId) ?? {
      ingredientEntryId: row.ingredientEntryId,
      ingredientId: row.ingredientId,
      name: row.name,
      unit: row.unit,
      supplierId: row.supplierId,
      supplierName: row.supplierName,
      quantity: 0,
      carryOverQuantity: 0,
      sampleCompensationQuantity: 0,
      orderQuantity: 0,
      details: [],
    };
    item.sampleCompensationQuantity = add(
      item.sampleCompensationQuantity ?? 0,
      quantity,
    );
    item.orderQuantity = add(
      add(item.quantity, item.carryOverQuantity),
      item.sampleCompensationQuantity,
    );
    byEntry.set(row.ingredientEntryId, item);
  }
  return [...byEntry.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function batch1OnlyFreshIngredients(
  menus: CalcInput["menus"],
  recipes: CalcInput["recipes"],
  fullBatch1Meals: ReadonlySet<string>,
): Set<string> {
  if (!fullBatch1Meals.size) return new Set();
  const occurrences: { mealType: string; ingredientEntryIds: string[] }[] = [];
  for (const menu of menus) {
    for (const dish of menu.dishes) {
      const entryIds = new Set<string>();
      for (const [key, lines] of recipes) {
        if (!key.startsWith(`${dish.dishId}:`)) continue;
        for (const line of lines) {
          if (line.handlingType === "DIRECT_USE")
            entryIds.add(line.ingredientEntryId);
        }
      }
      occurrences.push({
        mealType: dish.mealType,
        ingredientEntryIds: [...entryIds],
      });
    }
  }
  return batch1OnlyIngredientIds(occurrences, fullBatch1Meals);
}

/** Phần bù lưu mẫu đồ tươi của Đợt 1 theo nguyên liệu (đơn vị gốc của bảng phần bù). */
async function freshCompensations(tx: Tx, schoolId: string, day: Date) {
  if (!tx.supplyRoundCompensation?.findMany) return [];
  return tx.supplyRoundCompensation.findMany({
    where: {
      kind: "FRESH",
      supplyRound: { schoolId, deliveryDate: day, batchNo: 1 },
    },
    select: {
      ingredientEntryId: true,
      sampleQuantity: true,
      unit: true,
      ingredientEntry: {
        select: {
          Ingredient: {
            select: {
              id: true,
              name: true,
              defaultUnit: true,
              supplierId: true,
              Supplier: { select: { name: true } },
            },
          },
        },
      },
    },
  });
}

// ---------- Nạp dữ liệu ----------

const dateOnly = (date: string) => new Date(`${date}T00:00:00.000Z`);

/**
 * Đợt 1: suất đặt đủ của bữa giữa Đợt 1 và Đợt 2 theo khối = lớp đã chốt lấy số đã chốt,
 * lớp chưa chốt lấy sĩ số bán trú (quá hạn điểm danh mặc định đủ sĩ số).
 */
async function loadFullMealPortions(
  tx: Tx,
  day: Date,
  meals: ReadonlySet<string>,
  classes: readonly {
    id: string;
    gradeId: string | null;
    registeredMealPortions: number;
  }[],
) {
  if (!meals.size) return null;
  const finalized = await tx.dailyMealPortion.findMany({
    where: {
      classId: { in: classes.map((c) => c.id) },
      mealDate: day,
      status: "FINALIZED",
      schoolMeal: { code: { in: [...meals] } },
    },
    select: {
      classId: true,
      totalPortions: true,
      schoolMeal: { select: { code: true } },
    },
  });
  const result = new Map<string, Map<string, number>>();
  for (const meal of meals) {
    const byGrade = new Map<string, number>();
    for (const c of classes) {
      if (!c.gradeId) continue;
      const row = finalized.find(
        (r) => r.classId === c.id && r.schoolMeal.code === meal,
      );
      byGrade.set(
        c.gradeId,
        (byGrade.get(c.gradeId) ?? 0) +
          (row ? row.totalPortions : c.registeredMealPortions),
      );
    }
    result.set(meal, byGrade);
  }
  return result;
}

async function loadDemandContext(tx: Tx, schoolId: string, day: Date) {
  const [schoolMeals, classes, gradeRows, menus, saved] = await Promise.all([
    kitchenRepository.findSchoolMeals(tx, schoolId),
    tx.class.findMany({
      where: { schoolId, status: "ACTIVE", registeredMealPortions: { gt: 0 } },
      select: {
        id: true,
        name: true,
        gradeId: true,
        registeredMealPortions: true,
      },
    }),
    tx.schoolGrade.findMany({
      where: { schoolId },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
    tx.weeklyMenu.findMany({
      where: {
        schoolId,
        status: "APPROVED",
        menuDays: { some: { menuDate: day } },
      },
      select: {
        id: true,
        title: true,
        isSchoolWide: true,
        grades: { select: { gradeId: true } },
        menuDays: {
          where: { menuDate: day },
          select: {
            id: true,
            menuDayDishes: {
              select: {
                dishId: true,
                ...mealCodeSelect,
                Dish: { select: { name: true } },
              },
              orderBy: { displayOrder: "asc" },
            },
          },
        },
      },
    }),
    tx.supplyBatch1GradePortion.findMany({
      where: { schoolId, deliveryDate: day },
      select: { gradeId: true, portions: true },
    }),
  ]);
  return { schoolMeals, classes, gradeRows, menus, saved };
}

type DemandContext = Awaited<ReturnType<typeof loadDemandContext>>;

function assertClassesHaveGrades(classes: DemandContext["classes"]) {
  const noGrade = classes.filter((c) => !c.gradeId);
  if (noGrade.length)
    throw new HttpError(
      422,
      `Còn ${noGrade.length} lớp chưa xếp khối: ${shortList(noGrade.map((c) => c.name))}`,
    );
}

function plannedPortionsByGrade(classes: DemandContext["classes"]) {
  const planned = new Map<string, number>();
  for (const c of classes) {
    const g = c.gradeId!;
    planned.set(g, (planned.get(g) ?? 0) + c.registeredMealPortions);
  }
  return planned;
}

async function loadDemandCalculation(
  tx: Tx,
  schoolId: string,
  day: Date,
  batchNo: 1 | 2,
  { classes, gradeRows, menus, saved, schoolMeals }: DemandContext,
  planned: Map<string, number>,
) {
  const menuInputs = menus.map((m) => ({
    id: m.id,
    title: m.title,
    isSchoolWide: m.isSchoolWide,
    gradeIds: m.grades.map((g) => g.gradeId),
    dishes: m.menuDays.flatMap((d) =>
      d.menuDayDishes.map((x) => ({
        dishId: x.dishId,
        dishName: x.Dish.name,
        mealType: mealCodeOf(x),
      })),
    ),
  }));
  const dishIds = [
    ...new Set(menuInputs.flatMap((m) => m.dishes.map((d) => d.dishId))),
  ];
  // Định lượng 1 suất của khối = công thức mốc chuẩn × khẩu phần khối / mốc chuẩn.
  const gradeRecipes = await tx.dishGradeRecipe.findMany({
    where: {
      dishId: { in: dishIds },
      gradeId: { in: [...planned.keys()] },
      schoolId,
    },
    select: {
      dishId: true,
      gradeId: true,
      portionQuantity: true,
      dish: {
        select: {
          standardQuantity: true,
          dishIngredientEntries: {
            select: {
              ingredientEntryId: true,
              requiredQuantity: true,
              unit: true,
              IngredientEntry: {
                select: {
                  handlingType: true,
                  status: true,
                  wasteRate: true,
                  Ingredient: {
                    select: {
                      id: true,
                      name: true,
                      defaultUnit: true,
                      supplierId: true,
                      Supplier: { select: { name: true } },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  });
  const recipeRows = gradeRecipes.flatMap((recipe) =>
    scaleDishLines(
      recipe.dish.standardQuantity,
      recipe.portionQuantity,
      recipe.dish.dishIngredientEntries,
      { exact: true },
    ).map((line) => ({
      dishId: recipe.dishId,
      gradeId: recipe.gradeId,
      ingredientEntryId: line.ingredientEntryId,
      requiredQuantity: line.requiredQuantity,
      unit: line.unit,
      entry: line.IngredientEntry,
    })),
  );
  const recipes: CalcInput["recipes"] = new Map();
  for (const r of recipeRows) {
    const key = recipeKey(r.dishId, r.gradeId);
    const list = recipes.get(key) ?? [];
    list.push({
      ingredientEntryId: r.ingredientEntryId,
      ingredientId: r.entry.Ingredient.id,
      name: r.entry.Ingredient.name,
      handlingType: r.entry.handlingType,
      active: r.entry.status === "ACTIVE",
      requiredQuantity: Number(r.requiredQuantity),
      wasteRate: Number(r.entry.wasteRate),
      unit: r.unit,
      orderUnit: r.entry.Ingredient.defaultUnit,
      supplierId: r.entry.Ingredient.supplierId,
      supplierName: r.entry.Ingredient.Supplier.name,
    });
    recipes.set(key, list);
  }

  const fullBatch1Meals = await loadFullBatch1Meals(tx, schoolId);
  const fullMealPortions =
    batchNo === 1
      ? await loadFullMealPortions(tx, day, fullBatch1Meals, classes)
      : null;
  const groupSplits = new Map<string, MealGroupSplit>();
  for (const menu of menus)
    for (const menuDay of menu.menuDays) {
      const mealTypes = new Set(
        menuDay.menuDayDishes.map((row) => mealCodeOf(row)),
      );
      const gradeIds = menu.isSchoolWide
        ? [...planned.keys()]
        : menu.grades.map((g) => g.gradeId).filter((id) => planned.has(id));
      for (const mealType of mealTypes)
        for (const gradeId of gradeIds) {
          const split = await loadMealGroupSplit(
            tx,
            schoolId,
            menuDay.id,
            mealType,
            [gradeId],
          );
          if (split)
            groupSplits.set(groupSplitKey(menu.id, gradeId, mealType), split);
        }
    }
  const cookingMode =
    (batchNo === 1 && fullBatch1Meals.size > 0) || batchNo === 2
      ? await tx.school
          ?.findUnique({
            where: { id: schoolId },
            select: { cookingMode: true },
          })
          .then((row) => row?.cookingMode)
      : undefined;
  // Nấu riêng theo lô: bữa giữa Đợt 1 và Đợt 2 lấy mẫu trên lô (TOP_UP), Đợt 1 không đặt thêm mẫu.
  const separate =
    batchNo === 1 &&
    fullBatch1Meals.size > 0 &&
    cookingMode === "SEPARATE_BY_LOT";
  // Nấu chung: Đợt 2 đặt thêm mẫu cho món chỉ có mẻ Đợt 2 (FR-003).
  const batch2SampleExtras = batchNo === 2 && cookingMode === "COMBINE_LOTS";
  const dishSamples =
    batchNo === 1 || batch2SampleExtras
      ? await loadDishSamples(tx, schoolId, dishIds)
      : undefined;
  return {
    batchNo,
    ...(separate ? { noSampleExtraMeals: fullBatch1Meals } : {}),
    ...(batch2SampleExtras ? { batch2SampleExtras } : {}),
    fullBatch1Meals,
    fullMealPortions,
    groupSplits,
    dishSamples,
    grades: gradeRows,
    planned,
    savedBatch1: saved.length
      ? new Map(saved.map((s) => [s.gradeId, s.portions]))
      : null,
    menus: menuInputs,
    schoolMeals,
    recipes,
  };
}

async function loadBatch1Carryover(
  tx: Tx,
  schoolId: string,
  day: Date,
): Promise<CarryOverRow[]> {
  const carryRows = await tx.supplyBatch1Carryover.findMany({
    where: { schoolId, deliveryDate: day },
    select: {
      ingredientEntryId: true,
      quantity: true,
      unit: true,
      entry: {
        select: {
          Ingredient: {
            select: {
              id: true,
              name: true,
              supplierId: true,
              Supplier: { select: { name: true } },
            },
          },
        },
      },
    },
  });
  return carryRows.map((r) => ({
    ingredientEntryId: r.ingredientEntryId,
    ingredientId: r.entry.Ingredient.id,
    name: r.entry.Ingredient.name,
    unit: r.unit,
    supplierId: r.entry.Ingredient.supplierId,
    supplierName: r.entry.Ingredient.Supplier.name,
    quantity: Number(r.quantity),
  }));
}

async function addBatch2SampleCompensation(
  tx: Tx,
  schoolId: string,
  day: Date,
  items: DemandItem[],
  batch1Only: ReadonlySet<string>,
) {
  return applySampleCompensation(
    items,
    (await freshCompensations(tx, schoolId, day)).map((row) => ({
      ingredientEntryId: row.ingredientEntryId,
      ingredientId: row.ingredientEntry.Ingredient.id,
      name: row.ingredientEntry.Ingredient.name,
      unit:
        items.find((i) => i.ingredientEntryId === row.ingredientEntryId)
          ?.unit ?? row.ingredientEntry.Ingredient.defaultUnit,
      sourceUnit: row.unit,
      supplierId: row.ingredientEntry.Ingredient.supplierId,
      supplierName: row.ingredientEntry.Ingredient.Supplier.name,
      quantity: Number(row.sampleQuantity),
    })),
    batch1Only,
  );
}

export async function loadFreshDemand(
  tx: Tx,
  schoolId: string,
  date: string,
  batchNo: 1 | 2,
): Promise<FreshDemandResult> {
  const day = dateOnly(date);
  const context = await loadDemandContext(tx, schoolId, day);
  const { menus, saved, classes, schoolMeals } = context;
  const legacyBatch1 =
    batchNo === 2 &&
    saved.length === 0 &&
    (await tx.supplyRequest.count({
      where: {
        schoolId,
        requestedDeliveryDate: day,
        orderType: "DIRECT_USE",
        batchNo: 1,
        status: { not: "CANCELLED" },
      },
    })) > 0;

  assertClassesHaveGrades(classes);
  if (menus.length === 0)
    throw new HttpError(
      422,
      `Chưa có thực đơn duyệt ngày ${date.split("-").reverse().join("/")}.`,
    );

  const planned = plannedPortionsByGrade(classes);
  const attendance =
    batchNo === 2
      ? await roundSampleRepository.attendanceByMeal(tx, schoolId, day)
      : null;
  const notFinalized = attendance?.pending ?? [];
  if (batchNo === 2 && notFinalized.length)
    throw new HttpError(
      409,
      `Còn ${notFinalized.length} lớp chưa chốt: ${shortList(notFinalized.sort())}`,
    );
  if (batchNo === 2 && tx.supplyRound?.findUnique) {
    // V6: phần bù lưu mẫu chỉ biết khi mẻ Đợt 1 đã tạo (Đợt 1 nhận đủ hàng).
    const round1 = await tx.supplyRound.findUnique({
      where: {
        schoolId_deliveryDate_batchNo: {
          schoolId,
          deliveryDate: day,
          batchNo: 1,
        },
      },
      select: { status: true },
    });
    if (
      (await tx.supplyRequest.count({
        where: {
          schoolId,
          requestedDeliveryDate: day,
          orderType: "DIRECT_USE",
          batchNo: 1,
          status: { notIn: ["DRAFT", "CANCELLED"] },
        },
      })) > 0 &&
      round1?.status !== "READY" &&
      round1?.status !== "CLOSED"
    )
      throw new HttpError(
        409,
        "Đợt 1 chưa nhận đủ hàng và lập mẻ, chưa tạo được đơn Đợt 2",
      );
  }

  const input = await loadDemandCalculation(
    tx,
    schoolId,
    day,
    batchNo,
    context,
    planned,
  );
  const { menus: menuInputs, recipes, fullBatch1Meals } = input;
  const result = computeFreshDemand({
    ...input,
    legacyBatch1,
    actual: null,
    actualByMeal: attendance?.actualByMeal ?? null,
  });
  if (batchNo === 2) {
    const [carryRows, round2, decision] = await Promise.all([
      loadBatch1Carryover(tx, schoolId, day),
      tx.supplyRound.findUnique({
        where: {
          schoolId_deliveryDate_batchNo: {
            schoolId,
            deliveryDate: day,
            batchNo: 2,
          },
        },
        select: { status: true },
      }),
      evaluateBatch2DecisionFromLoaded(
        tx,
        schoolId,
        day,
        result.grades,
        menuInputs,
        recipes,
        attendance?.actualByMeal ?? null,
        schoolMeals,
        fullBatch1Meals,
      ),
    ]);
    const ordered = await batch1OrderedByEntry(tx, schoolId, day);
    result.items = await addBatch2SampleCompensation(
      tx,
      schoolId,
      day,
      applyCarryOver(result.items, carryRows),
      batch1OnlyFreshIngredients(menuInputs, recipes, fullBatch1Meals),
    );
    // Chưa có đơn Đợt 1 (ngày không đồ tươi Đợt 1) thì không có gì để trừ.
    if (ordered)
      result.items = applyBatch1Excess(
        result.items,
        batch1ExcessByEntry({ ...input, legacyBatch1, actual: null }, ordered),
      );
    result.items = applyCountRounding(result.items, 2);
    return {
      date,
      schoolWide: menus.every((m) => m.isSchoolWide),
      batch2NotNeeded: round2?.status === "NOT_NEEDED",
      surplusByGrade: decision.surplusByGrade,
      shortages: decision.shortages.map((s) => ({
        ingredientEntryId: s.ingredientEntryId,
        name: s.name,
        unit: s.unit,
        missing: Number(s.missing.toString()),
      })),
      ...result,
    };
  }
  return {
    date,
    schoolWide: menus.every((m) => m.isSchoolWide),
    ...result,
  };
}

export async function loadForecastDemand(
  tx: Tx,
  schoolId: string,
  date: string,
  batchNo: 1 | 2,
): Promise<ForecastDemandResult> {
  const day = dateOnly(date);
  try {
    const context = await loadDemandContext(tx, schoolId, day);
    if (!context.menus.length) return { status: "NO_MENU" };

    assertClassesHaveGrades(context.classes);
    const planned = plannedPortionsByGrade(context.classes);
    const schoolWide = context.menus.every((menu) => menu.isSchoolWide);
    const totalGrades = planned.size;
    const approvedGrades = [...planned.keys()].filter((gradeId) =>
      context.menus.some(
        (menu) =>
          menu.isSchoolWide || menu.grades.some((g) => g.gradeId === gradeId),
      ),
    ).length;
    if (approvedGrades < totalGrades)
      return { status: "PARTIAL_MENU", approvedGrades, totalGrades };

    const input = await loadDemandCalculation(
      tx,
      schoolId,
      day,
      batchNo,
      context,
      planned,
    );
    if (batchNo === 2)
      for (const [key, split] of input.groupSplits)
        input.groupSplits.set(key, { ...split, actual: null });

    const result = computeFreshDemand({
      ...input,
      actual: batchNo === 2 ? planned : null,
      // Mốc đã lưu vẫn ưu tiên. Dự trù được dùng mốc tính từ sĩ số khi chưa lưu.
      legacyBatch1: batchNo === 2,
    });
    if (batchNo === 2) {
      const batch1Only = batch1OnlyFreshIngredients(
        input.menus,
        input.recipes,
        input.fullBatch1Meals,
      );
      const savedCarry = await loadBatch1Carryover(tx, schoolId, day);
      // Khi chưa có bản chụp, dự trù cả phần lẻ từ phép tính Đợt 1.
      const carry =
        result.batch1Saved || savedCarry.length
          ? savedCarry
          : computeFreshDemand({ ...input, batchNo: 1, actual: null })
              .items.filter((item) => item.carryOverQuantity > 0)
              .map((item) => ({ ...item, quantity: item.carryOverQuantity }));
      const items = result.items
        .filter((item) => !batch1Only.has(item.ingredientEntryId))
        .map((item) => ({
          ...item,
          details: item.details.filter(
            (detail) => !input.fullBatch1Meals.has(detail.mealType),
          ),
        }));
      for (const grade of result.grades)
        grade.meals = grade.meals?.filter(
          (meal) => !input.fullBatch1Meals.has(meal.mealType),
        );
      // Dự trù: đã có đơn Đợt 1 thì đối chiếu lượng đã đặt, chưa có thì giả định Đợt 1 sẽ làm tròn lên.
      const ordered = await batch1OrderedByEntry(tx, schoolId, day);
      result.items = applyCountRounding(
        applyBatch1Excess(
          await addBatch2SampleCompensation(
            tx,
            schoolId,
            day,
            applyCarryOver(
              items,
              carry.filter((row) => !batch1Only.has(row.ingredientEntryId)),
            ),
            batch1Only,
          ),
          batch1ExcessByEntry(
            { ...input, legacyBatch1: true, actual: null },
            ordered,
          ),
        ),
        batchNo,
      );
    }
    return { status: "OK", date, schoolWide, ...result };
  } catch (error) {
    if (!(error instanceof HttpError || error instanceof RangeError))
      throw error;
    console.warn("Không thể tính dự trù nguyên liệu", {
      schoolId,
      date,
      batchNo,
      reason: error.message,
    });
    return { status: "DATA_INCOMPLETE" };
  }
}

async function evaluateBatch2DecisionFromLoaded(
  tx: Tx,
  schoolId: string,
  day: Date,
  grades: GradePortion[],
  menus: CalcInput["menus"],
  recipes: CalcInput["recipes"],
  actualByMeal: Map<string, Map<string, number>> | null,
  schoolMeals: readonly SchoolMealOrder[],
  fullBatch1Meals: ReadonlySet<string>,
) {
  const mealCodes = orderedMealCodes(
    menus.flatMap((menu) => menu.dishes.map((dish) => dish.mealType)),
    schoolMeals,
  );
  const needed = new Map<
    string,
    { ingredientEntryId: string; name: string; unit: string; needed: number }
  >();
  for (const g of grades) {
    for (const mealType of mealCodes) {
      // Mỗi bữa cần đủ cho sĩ số đã chốt của chính bữa đó (UC 22).
      const actualPortions =
        actualByMeal?.get(mealType)?.get(g.gradeId) ?? g.actualPortions ?? 0;
      const covering = menus.filter(
        (m) =>
          (m.isSchoolWide || m.gradeIds.includes(g.gradeId)) &&
          m.dishes.some((d) => d.mealType === mealType),
      );
      if (covering.length !== 1) continue;
      for (const dish of covering[0].dishes.filter(
        (d) => d.mealType === mealType,
      )) {
        const lines = recipes.get(recipeKey(dish.dishId, g.gradeId)) ?? [];
        for (const line of lines) {
          if (line.handlingType !== "DIRECT_USE" || !line.active) continue;
          const factor = unitFactor(line.unit, line.orderUnit);
          if (factor === null) continue;
          const perPortion =
            grossFromNet(
              line.requiredQuantity,
              line.wasteRate ?? 0,
            ).toNumber() * factor;
          const qty = mul(perPortion, actualPortions);
          const cur = needed.get(line.ingredientEntryId) ?? {
            ingredientEntryId: line.ingredientEntryId,
            name: line.name,
            unit: line.orderUnit,
            needed: 0,
          };
          cur.needed = add(cur.needed, qty);
          needed.set(line.ingredientEntryId, cur);
        }
      }
    }
  }
  const orderedRows = await tx.supplyRequestItem.findMany({
    where: {
      SupplyRequest: {
        schoolId,
        requestedDeliveryDate: day,
        orderType: "DIRECT_USE",
        batchNo: 1,
        status: { notIn: ["DRAFT", "CANCELLED"] },
      },
    },
    select: { ingredientEntryId: true, requestedQuantity: true },
  });
  const orderedByEntry = new Map<string, number>();
  for (const row of orderedRows) {
    orderedByEntry.set(
      row.ingredientEntryId,
      add(
        orderedByEntry.get(row.ingredientEntryId) ?? 0,
        Number(row.requestedQuantity),
      ),
    );
  }
  // TASK-10 v8 (V13, V19): phần mẫu đã cắt (nấu riêng) hoặc cần lấy (nấu chung) trừ vào lượng đã đặt.
  // Bỏ qua nguyên liệu chỉ thuộc món bữa Đợt 1 (không cắt mẫu và không bù sang Đợt 2).
  const batch1Only = batch1OnlyFreshIngredients(
    menus,
    recipes,
    fullBatch1Meals,
  );
  for (const row of await freshCompensations(tx, schoolId, day)) {
    if (batch1Only.has(row.ingredientEntryId)) continue;
    const target =
      needed.get(row.ingredientEntryId)?.unit ??
      row.ingredientEntry.Ingredient.defaultUnit;
    const factor = unitFactor(row.unit, target);
    if (factor === null) continue;
    orderedByEntry.set(
      row.ingredientEntryId,
      add(
        orderedByEntry.get(row.ingredientEntryId) ?? 0,
        -mul(Number(row.sampleQuantity), factor),
      ),
    );
  }
  // FR-011: mẫu của mẻ nhỏ lấy từ hàng Đợt 1 ngoài phần của mẻ (dòng lô chỉ có phần mẫu) đã dùng
  // phần đặt thêm/phần dư, không còn cho Đợt 2.
  const outsideSamples = tx.cookingBatchLot?.findMany
    ? await tx.cookingBatchLot.findMany({
        where: {
          quantityUsed: 0,
          sampleQuantity: { gt: 0 },
          CookingBatch: { status: { not: "CANCELLED" } },
          IngredientLot: {
            DeliveryItem: {
              Delivery: {
                SupplyRequest: {
                  schoolId,
                  requestedDeliveryDate: day,
                  orderType: "DIRECT_USE",
                  batchNo: 1,
                },
              },
            },
          },
        },
        select: {
          sampleQuantity: true,
          unit: true,
          IngredientLot: {
            select: {
              DeliveryItem: {
                select: {
                  ingredientEntryId: true,
                  SupplyRequestItem: { select: { ingredientEntryId: true } },
                },
              },
            },
          },
        },
      })
    : [];
  for (const row of outsideSamples) {
    const entryId =
      row.IngredientLot.DeliveryItem.ingredientEntryId ??
      row.IngredientLot.DeliveryItem.SupplyRequestItem?.ingredientEntryId;
    if (!entryId || batch1Only.has(entryId)) continue;
    const target = needed.get(entryId)?.unit;
    if (!target) continue;
    const factor = unitFactor(row.unit, target);
    if (factor === null) continue;
    orderedByEntry.set(
      entryId,
      add(
        orderedByEntry.get(entryId) ?? 0,
        -mul(Number(row.sampleQuantity), factor),
      ),
    );
  }
  return batch2Decision(
    grades.map((g) => ({
      gradeId: g.gradeId,
      gradeName: g.gradeName,
      batch1Portions: g.batch1Portions,
      actualPortions: g.actualPortions ?? 0,
    })),
    [...needed.values()].map((item) => ({
      ...item,
      ordered: orderedByEntry.get(item.ingredientEntryId) ?? 0,
    })),
  );
}

/** Đánh giá tự động bỏ qua Đợt 2 theo sĩ số thực tế (D30). */
export async function evaluateBatch2Skip(
  tx: Tx,
  schoolId: string,
  date: string,
) {
  const day = dateOnly(date);
  const [schoolMeals, classes, gradeRows, menus, saved] = await Promise.all([
    kitchenRepository.findSchoolMeals(tx, schoolId),
    tx.class.findMany({
      where: { schoolId, status: "ACTIVE", registeredMealPortions: { gt: 0 } },
      select: { gradeId: true },
    }),
    tx.schoolGrade.findMany({
      where: { schoolId },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
    tx.weeklyMenu.findMany({
      where: {
        schoolId,
        status: "APPROVED",
        menuDays: { some: { menuDate: day } },
      },
      select: {
        id: true,
        title: true,
        isSchoolWide: true,
        grades: { select: { gradeId: true } },
        menuDays: {
          where: { menuDate: day },
          select: {
            menuDayDishes: {
              select: {
                dishId: true,
                ...mealCodeSelect,
                Dish: { select: { name: true } },
              },
              orderBy: { displayOrder: "asc" },
            },
          },
        },
      },
    }),
    tx.supplyBatch1GradePortion.findMany({
      where: { schoolId, deliveryDate: day },
      select: { gradeId: true, portions: true },
    }),
  ]);
  if (!saved.length || classes.some((c) => !c.gradeId)) return null;
  // Mọi lớp chốt đủ các bữa có thực đơn; sĩ số tính riêng từng bữa (UC 22).
  const attendance = await roundSampleRepository.attendanceByMeal(
    tx,
    schoolId,
    day,
  );
  if (attendance.pending.length) return null;
  const savedMap = new Map(saved.map((s) => [s.gradeId, s.portions]));
  const activeGrades = gradeRows.filter((g) => savedMap.has(g.id));
  const menuInputs: CalcInput["menus"] = menus.map((m) => ({
    id: m.id,
    title: m.title,
    isSchoolWide: m.isSchoolWide,
    gradeIds: m.grades.map((g) => g.gradeId),
    dishes: m.menuDays.flatMap((md) =>
      md.menuDayDishes.map((d) => ({
        dishId: d.dishId,
        dishName: d.Dish.name,
        mealType: mealCodeOf(d),
      })),
    ),
  }));
  const dishIds = [
    ...new Set(menuInputs.flatMap((m) => m.dishes.map((d) => d.dishId))),
  ];
  const gradeRecipes = dishIds.length
    ? await tx.dishGradeRecipe.findMany({
        where: {
          dishId: { in: dishIds },
          gradeId: { in: activeGrades.map((g) => g.id) },
        },
        select: {
          dishId: true,
          gradeId: true,
          portionQuantity: true,
          dish: {
            select: {
              standardQuantity: true,
              dishIngredientEntries: {
                select: {
                  ingredientEntryId: true,
                  ingredientRole: true,
                  requiredQuantity: true,
                  unit: true,
                  IngredientEntry: {
                    select: {
                      handlingType: true,
                      status: true,
                      wasteRate: true,
                      Ingredient: {
                        select: {
                          id: true,
                          name: true,
                          defaultUnit: true,
                          supplierId: true,
                          Supplier: { select: { name: true } },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      })
    : [];
  const recipes: CalcInput["recipes"] = new Map();
  for (const recipe of gradeRecipes) {
    for (const line of scaleDishLines(
      recipe.dish.standardQuantity,
      recipe.portionQuantity,
      recipe.dish.dishIngredientEntries,
      { exact: true },
    )) {
      const key = recipeKey(recipe.dishId, recipe.gradeId);
      const list = recipes.get(key) ?? [];
      list.push({
        ingredientEntryId: line.ingredientEntryId,
        ingredientId: line.IngredientEntry.Ingredient.id,
        name: line.IngredientEntry.Ingredient.name,
        handlingType: line.IngredientEntry.handlingType,
        active: line.IngredientEntry.status === "ACTIVE",
        requiredQuantity: Number(line.requiredQuantity),
        wasteRate: Number(line.IngredientEntry.wasteRate),
        unit: line.unit,
        orderUnit: line.IngredientEntry.Ingredient.defaultUnit,
        supplierId: line.IngredientEntry.Ingredient.supplierId,
        supplierName: line.IngredientEntry.Ingredient.Supplier.name,
      });
      recipes.set(key, list);
    }
  }
  const fullBatch1Meals = await loadFullBatch1Meals(tx, schoolId);
  const grades: GradePortion[] = activeGrades.map((g) => {
    const b1 = savedMap.get(g.id) ?? 0;
    const act = Math.max(
      0,
      ...[...attendance.actualByMeal.entries()]
        .filter(([mealType]) => !fullBatch1Meals.has(mealType))
        .map(([, byGrade]) => byGrade.get(g.id) ?? 0),
    );
    return {
      gradeId: g.id,
      gradeName: g.name,
      plannedPortions: b1,
      batch1Portions: b1,
      actualPortions: act,
      batchPortions: Math.max(0, act - b1),
    };
  });
  return evaluateBatch2DecisionFromLoaded(
    tx,
    schoolId,
    day,
    grades,
    menuInputs,
    recipes,
    attendance.actualByMeal,
    schoolMeals,
    fullBatch1Meals,
  );
}

/**
 * Lưu mốc suất Đợt 1 và phần lẻ chuyển Đợt 2 nếu chưa có;
 * các đơn cùng ngày (nhiều NCC) dùng chung mốc đã lưu đầu tiên.
 */
export async function saveBatch1Snapshot(
  tx: Tx,
  schoolId: string,
  date: string,
  grades: GradePortion[],
  items: DemandItem[] = [],
) {
  const carry = items.filter((i) => i.carryOverQuantity > 0);
  if (carry.length)
    await tx.supplyBatch1Carryover.createMany({
      data: carry.map((i) => ({
        schoolId,
        deliveryDate: dateOnly(date),
        ingredientEntryId: i.ingredientEntryId,
        quantity: i.carryOverQuantity,
        unit: i.unit,
      })),
      skipDuplicates: true,
    });
  await tx.supplyBatch1GradePortion.createMany({
    data: grades.map((g) => ({
      schoolId,
      deliveryDate: dateOnly(date),
      gradeId: g.gradeId,
      portions: g.batch1Portions,
    })),
    skipDuplicates: true,
  });
}

export async function getFreshDemand(
  principal: AuthPrincipal,
  query: { date: string; batchNo: 1 | 2 },
) {
  assertPermission(principal, "supply_request.create");
  if (principal.orgType !== "SCHOOL" || !principal.schoolId)
    throw new HttpError(403, "Tài khoản chưa thuộc phạm vi trường học.");
  const schoolId = principal.schoolId;
  if (query.batchNo === 2)
    // Đợt 1 nhận đủ mà bước tự động lập mẻ bị lỗi: chạy lại trước khi tính Đợt 2.
    await supplyRoundService.ensureRound1Planned(
      schoolId,
      new Date(`${query.date}T00:00:00.000Z`),
      principal.id,
    );
  const db = await databaseOperation(getPrisma);
  return authorizationTransaction(db, (tx) =>
    loadFreshDemand(tx, schoolId, query.date, query.batchNo),
  );
}
