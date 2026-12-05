/**
 * TASK-08 — Tính lượng nguyên liệu tươi (DIRECT_USE) cần đặt theo khối cho Đợt 1 / Đợt 2.
 *
 * - Chọn thực đơn đã duyệt có ngày khớp; toàn trường áp cho mọi khối, thực đơn tách khối áp đúng khối gán.
 * - Định lượng theo (dish, grade) = công thức mốc chuẩn × khẩu phần khối / mốc chuẩn (đơn vị đếm giữ nguyên); thiếu khẩu phần thì báo lỗi.
 * - Đợt 1 = floor(suất kế hoạch / 2) từng khối, lưu mốc khi tạo đơn. Đợt 2 = max(0, thực tế − mốc Đợt 1).
 * - Suất kế hoạch của khối áp cho các bữa trong thực đơn. Suất thực tế tính theo từng bữa.
 * - TASK-09: định lượng công thức là thành phẩm; lượng đặt là lượng sống = thành phẩm / (1 − tỷ lệ hao hụt).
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
import {
  currentMidMealCodes,
  midMealPortionsFor,
  savedMidMealPortions,
  saveMidMealPortions,
  type MidMealPortions,
} from "./mid-meal";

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
  /** Lượng đặt: Đợt 1 = floor(quantity); Đợt 2 = quantity + carryOverQuantity + sampleCompensationQuantity. */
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

/** Bữa giữa Đợt 1 và Đợt 2 (specs/batch1-mid-meal): đặt đủ 100% ở Đợt 1. */
export type MidMealDemand = {
  mealType: string;
  mealName: string;
  grades: { gradeId: string; gradeName: string; portions: number }[];
};

export type FreshDemandResult = {
  date: string;
  batchNo: 1 | 2;
  batch1Saved: boolean;
  /** Đợt 1: bữa giữa đặt đủ suất; Đợt 2: bữa giữa đã chốt (không có phần Đợt 2). */
  midMeals?: MidMealDemand[];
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
  /** Suất bữa giữa đã chốt khi tạo Đợt 1 (mã bữa → khối → suất); null nếu chưa chốt. */
  savedMidMeals?: MidMealPortions | null;
  /** Bữa giữa theo cấu hình hiện tại; chỉ dùng cho Đợt 1 khi ngày chưa có mốc. */
  midMealCodes?: ReadonlySet<string>;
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

  // 2a. Bữa giữa Đợt 1 và Đợt 2 (specs/batch1-mid-meal): Đợt 1 đặt đủ 100% suất kế hoạch,
  // không có phần ở Đợt 2. Ngày đã có mốc Đợt 1 thì dùng đúng mốc bữa giữa đã chốt.
  const midMeals: MidMealPortions =
    input.savedMidMeals ??
    (input.batchNo === 1 && !input.savedBatch1?.size
      ? midMealPortionsFor(
          input.midMealCodes ?? new Set(),
          new Map(
            activeGrades.map((g) => [g.id, input.planned.get(g.id) ?? 0]),
          ),
          (gradeId) =>
            new Set(
              mealCodes.filter((mealType) =>
                assigned.has(`${gradeId}:${mealType}`),
              ),
            ),
        )
      : new Map<string, Map<string, number>>());

  // 2. Số suất của đợt theo khối; Đợt 2 tính riêng từng bữa (UC 22, BR-IMD-06).
  const actualFor = (gradeId: string, mealType: string) =>
    input.actualByMeal?.get(mealType)?.get(gradeId) ??
    input.actual?.get(gradeId) ??
    0;
  const mealPortions = new Map<string, number>();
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
        .filter(
          (mealType) =>
            assigned.has(`${g.id}:${mealType}`) && !midMeals.has(mealType),
        )
        .map((mealType) => {
          const mealActual = actualFor(g.id, mealType);
          const portions = Math.max(0, mealActual - batch1);
          mealPortions.set(`${g.id}:${mealType}`, portions);
          return {
            mealType,
            actualPortions: mealActual,
            batchPortions: portions,
          };
        });
      actual = Math.max(0, ...meals.map((meal) => meal.actualPortions));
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
          const portions =
            input.batchNo === 2
              ? (mealPortions.get(`${g.gradeId}:${mealType}`) ?? 0)
              : midMeals.has(mealType)
                ? (midMeals.get(mealType)?.get(g.gradeId) ?? 0)
                : g.batchPortions;
          const quantity = mul(perPortion, portions);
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

  for (const item of items.values()) {
    if (input.batchNo === 1) {
      // Đợt 1 làm tròn xuống số nguyên của đơn vị đặt; phần lẻ để dành cho Đợt 2.
      const whole = Math.floor(item.quantity + 1e-9);
      item.orderQuantity = whole;
      item.carryOverQuantity = Math.max(
        0,
        Number((item.quantity - whole).toFixed(3)),
      );
    } else {
      item.orderQuantity = item.quantity;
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
    midMeals: mealCodes
      .filter((mealType) => midMeals.has(mealType))
      .map((mealType) => ({
        mealType,
        mealName: mealNames.get(mealType) ?? mealType,
        grades: [...(midMeals.get(mealType) ?? [])].map(
          ([gradeId, portions]) => ({
            gradeId,
            gradeName: gradeName.get(gradeId) ?? gradeId,
            portions,
          }),
        ),
      })),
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

/** Đợt 2: cộng phần bù lưu mẫu của Đợt 1 (V5) vào lượng đặt; đơn vị đổi về đơn vị đặt. */
export function applySampleCompensation(
  items: DemandItem[],
  rows: (CarryOverRow & { sourceUnit: string })[],
): DemandItem[] {
  const byEntry = new Map(items.map((i) => [i.ingredientEntryId, i]));
  for (const row of rows) {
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

export async function loadFreshDemand(
  tx: Tx,
  schoolId: string,
  date: string,
  batchNo: 1 | 2,
): Promise<FreshDemandResult> {
  const day = dateOnly(date);
  const [schoolMeals, classes, gradeRows, menus, saved] = await Promise.all([
    kitchenRepository.findSchoolMeals(tx, schoolId),
    tx.class.findMany({
      where: { schoolId, status: "ACTIVE", registeredMealPortions: { gt: 0 } },
      select: {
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

  const noGrade = classes.filter((c) => !c.gradeId);
  if (noGrade.length)
    throw new HttpError(
      422,
      `Còn ${noGrade.length} lớp chưa xếp khối: ${shortList(noGrade.map((c) => c.name))}`,
    );
  if (menus.length === 0)
    throw new HttpError(
      422,
      `Chưa có thực đơn duyệt ngày ${date.split("-").reverse().join("/")}.`,
    );

  const planned = new Map<string, number>();
  for (const c of classes) {
    const g = c.gradeId!;
    planned.set(g, (planned.get(g) ?? 0) + c.registeredMealPortions);
  }
  // Đợt 2: mỗi lớp chốt mọi bữa có thực đơn cho khối; sĩ số tính riêng từng bữa (UC 22).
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

  // Bữa giữa (specs/batch1-mid-meal): ngày đã có mốc Đợt 1 dùng đúng mốc; chưa có thì theo giờ hiện tại.
  const savedMidMeals = saved.length
    ? await savedMidMealPortions(tx, schoolId, day)
    : null;
  const result = computeFreshDemand({
    batchNo,
    grades: gradeRows,
    planned,
    savedBatch1: saved.length
      ? new Map(saved.map((s) => [s.gradeId, s.portions]))
      : null,
    legacyBatch1,
    actual: null,
    actualByMeal: attendance?.actualByMeal ?? null,
    menus: menuInputs,
    schoolMeals,
    savedMidMeals,
    midMealCodes:
      batchNo === 1 && !savedMidMeals
        ? await currentMidMealCodes(tx, schoolId)
        : undefined,
    recipes,
  });
  if (batchNo === 2) {
    const [carryRows, round2, decision] = await Promise.all([
      tx.supplyBatch1Carryover.findMany({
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
      }),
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
        savedMidMeals ?? new Map<string, Map<string, number>>(),
      ),
    ]);
    result.items = applyCarryOver(
      result.items,
      carryRows.map((r) => ({
        ingredientEntryId: r.ingredientEntryId,
        ingredientId: r.entry.Ingredient.id,
        name: r.entry.Ingredient.name,
        unit: r.unit,
        supplierId: r.entry.Ingredient.supplierId,
        supplierName: r.entry.Ingredient.Supplier.name,
        quantity: Number(r.quantity),
      })),
    );
    result.items = applySampleCompensation(
      result.items,
      (await freshCompensations(tx, schoolId, day)).map((row) => ({
        ingredientEntryId: row.ingredientEntryId,
        ingredientId: row.ingredientEntry.Ingredient.id,
        name: row.ingredientEntry.Ingredient.name,
        unit:
          result.items.find(
            (i) => i.ingredientEntryId === row.ingredientEntryId,
          )?.unit ?? row.ingredientEntry.Ingredient.defaultUnit,
        sourceUnit: row.unit,
        supplierId: row.ingredientEntry.Ingredient.supplierId,
        supplierName: row.ingredientEntry.Ingredient.Supplier.name,
        quantity: Number(row.sampleQuantity),
      })),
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

async function evaluateBatch2DecisionFromLoaded(
  tx: Tx,
  schoolId: string,
  day: Date,
  grades: GradePortion[],
  menus: CalcInput["menus"],
  recipes: CalcInput["recipes"],
  actualByMeal: Map<string, Map<string, number>> | null,
  schoolMeals: readonly SchoolMealOrder[],
  midMeals: MidMealPortions,
) {
  const mealCodes = orderedMealCodes(
    menus.flatMap((menu) => menu.dishes.map((dish) => dish.mealType)),
    schoolMeals,
  );
  const needed = new Map<
    string,
    { ingredientEntryId: string; name: string; unit: string; needed: number }
  >();
  // Lượng Đợt 1 đã đặt riêng cho bữa giữa: trừ khỏi lượng đã đặt khi xét Đợt 2 (specs/batch1-mid-meal).
  const midOrdered = new Map<string, number>();
  for (const g of grades) {
    for (const mealType of mealCodes) {
      const mid = midMeals.has(mealType);
      // Mỗi bữa cần đủ cho sĩ số đã chốt của chính bữa đó (UC 22); bữa giữa đã đặt đủ ở Đợt 1.
      const actualPortions = mid
        ? (midMeals.get(mealType)?.get(g.gradeId) ?? 0)
        : (actualByMeal?.get(mealType)?.get(g.gradeId) ??
          g.actualPortions ??
          0);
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
          if (mid) {
            midOrdered.set(
              line.ingredientEntryId,
              add(midOrdered.get(line.ingredientEntryId) ?? 0, qty),
            );
            continue;
          }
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
  for (const [entryId, quantity] of midOrdered)
    if (orderedByEntry.has(entryId))
      orderedByEntry.set(
        entryId,
        Math.max(0, add(orderedByEntry.get(entryId)!, -quantity)),
      );
  // TASK-10 v8 (V13, V19): phần mẫu đã cắt (nấu riêng) hoặc cần lấy (nấu chung) trừ vào lượng đã đặt.
  for (const row of await freshCompensations(tx, schoolId, day)) {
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
  const grades: GradePortion[] = activeGrades.map((g) => {
    const b1 = savedMap.get(g.id) ?? 0;
    const act = Math.max(
      0,
      ...[...attendance.actualByMeal.values()].map(
        (byGrade) => byGrade.get(g.id) ?? 0,
      ),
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
    await savedMidMealPortions(tx, schoolId, day),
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
  midMeals: MidMealDemand[] = [],
) {
  // Bữa giữa chỉ lưu cùng lần lưu mốc khối đầu tiên của ngày (mốc đã có thì giữ nguyên).
  const firstSnapshot =
    midMeals.length > 0 &&
    (await tx.supplyBatch1GradePortion.count({
      where: { schoolId, deliveryDate: dateOnly(date) },
    })) === 0;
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
  if (!firstSnapshot) return;
  const meals = await tx.schoolMeal.findMany({
    where: { schoolId, code: { in: midMeals.map((meal) => meal.mealType) } },
    select: { id: true, code: true },
  });
  await saveMidMealPortions(
    tx,
    schoolId,
    dateOnly(date),
    new Map(
      midMeals.map((meal) => [
        meal.mealType,
        new Map(meal.grades.map((g) => [g.gradeId, g.portions])),
      ]),
    ),
    new Map(meals.map((meal) => [meal.code, meal.id])),
  );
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
