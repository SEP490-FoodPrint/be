import {
  mealCodeOf,
  mealCodeSelect,
  menuMealCodeWhere,
  schoolMealForWrite,
} from "../../utils/school-meal-code";
import { randomUUID } from "node:crypto";
import { Prisma, type CookingMode } from "../../generated/prisma/client";
import { reserveFpCodes } from "../../utils/fp-code";
import { splitPortionsMatrix } from "../../utils/portion-split";
import { HttpError } from "../../utils/http-error";
import { convertQuantity } from "../../utils/quantity-conversion";
import { directUseWasteRate, grossFromNet } from "../../utils/waste-rate";
import { kitchenRepository } from "../kitchen/kitchen.repository";
import {
  dishPortionsOf,
  loadMealGroupSplit,
  recipeAllergyUnsafe,
  type MealGroupSplit,
} from "../kitchen/dish-portion-split";
import {
  loadFullBatch1MealIds,
  loadFullBatch1Meals,
} from "../supply-order/batch1-full-meals";
import {
  assertNotSealed,
  isCookingBatchSealed,
} from "../blockchain-proof/sealed-record";
import {
  readPlanningStock,
  reservedQuantities,
  reserveMealSeasonings,
} from "../kitchen/kitchen.service";
import {
  planBatchesByLots,
  splitLotByDemand,
  type FreshLine,
  type PlannedLot,
  type StockLine,
  type SupplyLot,
} from "../kitchen/lot-batch-planner";
import {
  ceilToThree,
  sampleAmountFor,
  sampleLines,
  sampleRatio,
  sourceKey,
  splitRound2,
  type SampleLine,
} from "../kitchen/sample-planner";
import { measurementUnitGroups } from "../measurement-unit/measurement-unit.service";
import { normalizedUnitText } from "../measurement-unit/measurement-unit.validation";
import { loadDishSamples } from "../kitchen/dish-sample-lines";
import { organizationRepository } from "../organization/organization.repository";
import {
  roundSampleRepository as samples,
  supplyRoundRepository as repository,
  type RoundKey,
  type RoundMeal,
  type RoundOccurrence,
} from "./supply-round.repository";

/**
 * Lập mẻ theo đợt giao (TASK-10 v8, `.task_specs/TASK-10-v8-sample-cut-batch2-compensation.plan.md`).
 *
 * - ROUND1: sau khi mọi chuyến Đợt 1 đã nhận; nấu riêng cắt mẫu trong mẻ, nấu chung chưa lấy mẫu.
 * - ROUND1_BATCH1: nấu riêng khi NCC khai báo lô đơn Đợt 1 có hàng cho bữa Đợt 1; chỉ lập món bữa Đợt 1 (TOP_UP, chờ kho duyệt).
 * - ROUND1_NO_FRESH: ngày không có đồ tươi; mỗi món mỗi bữa một mẻ, mẫu giữ thẳng từ kho (V34).
 * - ROUND2_SEPARATE: khi đủ NCC của món khai báo lô; trùng mẻ Đợt 1 thì gộp, khác thì mẻ mới + lấy thêm.
 * - ROUND2_COMBINE: sau khi mọi chuyến Đợt 2 đã nhận; gộp vào mẻ Đợt 1, mẫu cắt khi gộp (V14).
 */
export type RoundPhase =
  | "ROUND1"
  | "ROUND1_BATCH1"
  | "ROUND1_NO_FRESH"
  | "ROUND2_SEPARATE"
  | "ROUND2_COMBINE";

type Tx = Prisma.TransactionClient;
type D = Prisma.Decimal;
const Decimal = Prisma.Decimal;

export type SamplePolicy = "CUT" | "TOP_UP" | "STOCK";

function storedSampleUnitGroups(
  tx: Tx,
  dishes: readonly { sampleUnit: string | null }[],
) {
  return measurementUnitGroups(
    tx,
    dishes.flatMap(({ sampleUnit }) => (sampleUnit ? [sampleUnit] : [])),
  );
}

function mealKey(occurrence: RoundOccurrence): RoundMeal {
  return { menuDayId: occurrence.menuDayId, mealType: mealCodeOf(occurrence) };
}

/**
 * Người dùng lô nguyên liệu (cooking-batch-shared-planning): một món trong một bữa, gộp mọi thực đơn khối.
 * Các thực đơn khác tập gia vị dùng chung của món (phòng hờ) là người dùng riêng.
 */
const consumerKey = (
  mealType: RoundMeal["mealType"],
  dishId: string,
  signature: string,
) => `${mealType}|${dishId}|${signature}`;

/** Tập gia vị dùng chung của bữa có trong công thức món, sắp xếp: quyết định thực đơn nào nấu chung lô. */
export function sharedSignature(
  shared: ReadonlySet<string>,
  lines: readonly { ingredientEntryId: string }[],
) {
  return [
    ...new Set(
      lines
        .map(({ ingredientEntryId }) => ingredientEntryId)
        .filter((id) => shared.has(id)),
    ),
  ]
    .sort()
    .join(",");
}

interface DemandContext {
  gradePortions: { gradeId: string; portions: number }[];
  /** Suất đã chốt theo bữa → khối (Đợt 2, hoặc ngày không đồ tươi); mỗi bữa tính riêng. */
  actualByMeal: Map<RoundMeal["mealType"], Map<string, number>> | null;
  /** Ngày không đồ tươi (V34): một đợt duy nhất theo sĩ số thực tế của từng bữa. */
  actualOnly?: boolean;
  /**
   * Bữa giữa Đợt 1 và Đợt 2 kèm suất đã chốt theo khối (specs/batch1-meal-full-order):
   * Đợt 1 lập mẻ đủ suất này, Đợt 2 không lập.
   */
  fullMeals?: FullMeals;
  /**
   * Trọng số chia lô (V27) theo nguyên liệu → người dùng (món × bữa): suất × định lượng sống.
   * Đợt 2 cộng thêm phần còn thiếu thực tế sau Đợt 1 (bù làm tròn + bù mẫu đã cắt) của từng người dùng.
   */
  demands: Map<string, Map<string, D>>;
  /**
   * Đợt 1 (FR-011): món có mẻ quá nhỏ để cắt mẫu được giữ trước đủ suất + phần mẫu đã đặt thêm
   * (nguyên liệu → người dùng → lượng, đơn vị công thức); phần còn lại của lô mới chia theo trọng số.
   */
  reserved?: Map<string, Map<string, { quantity: D; unit: string }>>;
  /** Nhóm suất theo `menuDayId|bữa` đã nạp (null = bữa không có suất riêng). */
  splits?: Map<string, MealGroupSplit | null>;
}

/**
 * Phần còn thiếu sau Đợt 1 của từng người dùng × nguyên liệu (đơn vị dòng công thức).
 * Lô Đợt 2 chứa phần bù chung (V2, V4); nếu chia theo nhu cầu Đợt 2 thì người dùng nhu cầu nhỏ
 * nhận thiếu phần bù của mình và bước phân bổ báo "không đáp ứng đủ nhu cầu".
 */
export function round1Deficit(
  need: D,
  supplied: readonly { quantity: D; unit: string }[],
  unit: string,
): D {
  if (!supplied.length) return new Decimal(0);
  let received = new Decimal(0);
  for (const row of supplied) {
    try {
      received = received.add(convertQuantity(row.quantity, row.unit, unit));
    } catch {
      return new Decimal(0);
    }
  }
  return Decimal.max(0, need.sub(received));
}

type FullMeals = {
  codes: ReadonlySet<string>;
  actualByMeal: Map<string, Map<string, number>> | null;
};

/** Bữa đặt đủ ở Đợt 1 và suất đã chốt (điểm danh đóng trước mốc tạo Đợt 1 của ngày ăn). */
async function fullMealsContext(
  tx: Tx,
  schoolId: string,
  deliveryDate: Date,
  actualByMeal: Map<string, Map<string, number>> | null,
): Promise<FullMeals | undefined> {
  const codes = await loadFullBatch1Meals(tx, schoolId);
  if (!codes.size) return undefined;
  return {
    codes,
    actualByMeal:
      actualByMeal ??
      (await repository.actualMealGradePortions(tx, schoolId, deliveryDate)),
  };
}

type PlanMenu = NonNullable<
  Awaited<ReturnType<typeof kitchenRepository.findPlanMeal>>
>;

function mealPortions(
  batchNo: number,
  menu: PlanMenu,
  context: Pick<
    DemandContext,
    "gradePortions" | "actualByMeal" | "actualOnly" | "fullMeals"
  >,
  mealType: RoundMeal["mealType"],
) {
  const gradeIds = new Set(
    menu.WeeklyMenu?.grades.map(({ gradeId }) => gradeId),
  );
  const covers = (gradeId: string) =>
    Boolean(menu.WeeklyMenu?.isSchoolWide || gradeIds.has(gradeId));
  if (!context.actualOnly && context.fullMeals?.codes.has(mealType)) {
    if (batchNo === 2) return 0;
    const full = context.fullMeals.actualByMeal?.get(mealType);
    // Lớp chưa chốt đã được hệ thống chốt đủ sĩ số khi quá hạn; thiếu số thì lấy mốc Đợt 1.
    if (full)
      return [...full].reduce(
        (sum, [gradeId, portions]) => (covers(gradeId) ? sum + portions : sum),
        0,
      );
  }
  const actual = context.actualByMeal?.get(mealType) ?? null;
  if (context.actualOnly)
    return [...(actual ?? new Map<string, number>())].reduce(
      (sum, [gradeId, portions]) => (covers(gradeId) ? sum + portions : sum),
      0,
    );
  return context.gradePortions.reduce((sum, row) => {
    if (!covers(row.gradeId)) return sum;
    if (batchNo === 2 && actual)
      return sum + Math.max(0, (actual.get(row.gradeId) ?? 0) - row.portions);
    return sum + row.portions;
  }, 0);
}

/** Tổng suất bữa của các khối thực đơn phục vụ: mốc Đợt 1 đã lưu và suất đã chốt. */
function mealTotals(
  menu: PlanMenu,
  context: Pick<DemandContext, "gradePortions" | "actualByMeal">,
  mealType: RoundMeal["mealType"],
) {
  const gradeIds = new Set(
    menu.WeeklyMenu?.grades.map(({ gradeId }) => gradeId),
  );
  const covers = (gradeId: string) =>
    Boolean(menu.WeeklyMenu?.isSchoolWide || gradeIds.has(gradeId));
  const batch1 = context.gradePortions.reduce(
    (sum, row) => (covers(row.gradeId) ? sum + row.portions : sum),
    0,
  );
  const actual = [
    ...(context.actualByMeal?.get(mealType) ?? new Map<string, number>()),
  ].reduce(
    (sum, [gradeId, portions]) => (covers(gradeId) ? sum + portions : sum),
    0,
  );
  return { batch1, actual };
}

/**
 * Suất của một món trong bữa có nhóm suất riêng (specs/013-cooking-batch-groups):
 * món nhóm thường bỏ phần suất riêng, món riêng dị ứng chỉ lấy phần nhóm riêng.
 * `mealTotal` là suất của bữa theo mealPortions; bữa không có nhóm riêng giữ nguyên.
 */
async function dishMealPortions(
  tx: Tx,
  schoolId: string,
  batchNo: number,
  menu: PlanMenu,
  context: Pick<
    DemandContext,
    "gradePortions" | "actualByMeal" | "actualOnly" | "fullMeals" | "splits"
  >,
  meal: RoundMeal,
  dishId: string,
  mealTotal: number,
) {
  if (mealTotal <= 0) return 0;
  const key = `${meal.menuDayId}|${meal.mealType}`;
  let split = context.splits?.get(key);
  if (split === undefined) {
    split = await loadMealGroupSplit(
      tx,
      schoolId,
      meal.menuDayId,
      meal.mealType,
    );
    context.splits?.set(key, split);
  }
  if (!split) return mealTotal;
  const actualCounts = split.actual ?? split.planned;
  if (context.actualOnly)
    return dishPortionsOf(split, dishId, mealTotal, actualCounts);
  // Đợt 1 không tính dị ứng (dị ứng lấy từ điểm danh, nấu ở Đợt 2); riêng Bữa sáng không có Đợt 2
  // nên tính theo điểm danh (specs/allergy-batch2-only).
  const noAllergy: ReadonlyMap<string, number> = new Map();
  if (batchNo === 1)
    return dishPortionsOf(
      split,
      dishId,
      mealTotal,
      context.fullMeals?.codes.has(meal.mealType) ? actualCounts : noAllergy,
    );
  const totals = mealTotals(menu, context, meal.mealType);
  return Math.max(
    0,
    dishPortionsOf(split, dishId, totals.actual, actualCounts) -
      dishPortionsOf(split, dishId, totals.batch1, noAllergy),
  );
}

export function roundDishRecipeLines(
  dish: Pick<PlanMenu["menuDayDishes"][number], "ingredients">,
): {
  ingredientEntryId: string;
  ingredientName: string;
  unit: string;
  quantityPerPortion: D;
}[] {
  return dish.ingredients.map((line) => {
    const [entry] = line.ingredient.ingredientEntries;
    if (!entry || line.ingredient.ingredientEntries.length !== 1)
      throw new HttpError(
        409,
        "Nguyên liệu thực đơn chưa xác định được danh mục kho trường",
      );
    return {
      ingredientEntryId: entry.id,
      ingredientName: line.ingredient.name,
      unit: line.unit,
      quantityPerPortion: grossFromNet(
        line.quantityPerPortion,
        directUseWasteRate(entry),
      ),
    };
  });
}

async function demandContext(
  tx: Tx,
  round: RoundKey,
  schoolId: string,
  useActual = false,
): Promise<DemandContext> {
  const actualByMeal =
    round.batchNo === 2 || useActual
      ? await repository.actualMealGradePortions(
          tx,
          schoolId,
          round.deliveryDate,
        )
      : null;
  // Ngày không đồ tươi (V34): một đợt duy nhất theo sĩ số thực tế của từng bữa.
  const gradePortions = useActual
    ? []
    : await repository.gradePortions(tx, round);
  const context = {
    gradePortions,
    actualByMeal,
    splits: new Map<string, MealGroupSplit | null>(),
    actualOnly: useActual,
    fullMeals: useActual
      ? undefined
      : await fullMealsContext(tx, schoolId, round.deliveryDate, actualByMeal),
  };
  const occurrences = await repository.occurrences(tx, round);
  const round1 =
    round.batchNo === 2
      ? await repository.findByKey(tx, { ...round, batchNo: 1 })
      : null;
  const round1Supply = new Map<string, { quantity: D; unit: string }[]>();
  for (const row of round1 ? await samples.round1Supply(tx, round1.id) : []) {
    const id = `${row.menuDayId}|${row.mealType}|${row.dishId}|${row.ingredientEntryId}`;
    round1Supply.set(id, [...(round1Supply.get(id) ?? []), row]);
  }
  const demands = new Map<string, Map<string, D>>();
  // Phần thiếu sau Đợt 1 tính một lần cho cả nhóm thực đơn: tổng cần và tổng đã nhận của người dùng.
  const round1Need = new Map<
    string,
    {
      entryId: string;
      key: string;
      need: D;
      unit: string;
      supplied: { quantity: D; unit: string }[];
    }
  >();
  const meals = new Map<string, RoundMeal>();
  for (const occurrence of occurrences) {
    const meal = mealKey(occurrence);
    meals.set(`${meal.menuDayId}|${meal.mealType}`, meal);
  }
  const roundDishes = new Set(occurrences.map(({ dishId }) => dishId));
  const consumerDish = new Map<string, string>();
  const consumerMeal = new Map<string, string>();
  // Đợt 2: người dùng (món × bữa) không có suất Đợt 1, vd. món riêng cho nhóm dị ứng (FR-003).
  const onlyBatch2 = new Set<string>();
  const entryUnits = new Map<string, string>();
  for (const meal of meals.values()) {
    const menu = await kitchenRepository.findPlanMeal(
      tx,
      meal.menuDayId,
      meal.mealType,
      schoolId,
    );
    if (!menu) continue;
    const portions = mealPortions(round.batchNo, menu, context, meal.mealType);
    const round1Portions = round1
      ? mealPortions(
          1,
          menu,
          { gradePortions, actualByMeal: null, fullMeals: context.fullMeals },
          meal.mealType,
        )
      : 0;
    const shared = new Set(
      menu.mealSeasonings.map(({ ingredientEntryId }) => ingredientEntryId),
    );
    for (const dish of menu.menuDayDishes) {
      if (!roundDishes.has(dish.dishId)) continue;
      const dishPortions = await dishMealPortions(
        tx,
        schoolId,
        round.batchNo,
        menu,
        context,
        meal,
        dish.dishId,
        portions,
      );
      const dishRound1Portions = round1
        ? await dishMealPortions(
            tx,
            schoolId,
            1,
            menu,
            { ...context, actualByMeal: null },
            meal,
            dish.dishId,
            round1Portions,
          )
        : 0;
      const lines = roundDishRecipeLines(dish);
      const key = consumerKey(
        meal.mealType,
        dish.dishId,
        sharedSignature(shared, lines),
      );
      consumerDish.set(key, dish.dishId);
      consumerMeal.set(key, meal.mealType);
      if (round.batchNo === 2 && dishPortions > 0 && dishRound1Portions <= 0)
        onlyBatch2.add(key);
      for (const line of lines) {
        if (shared.has(line.ingredientEntryId)) continue;
        entryUnits.set(line.ingredientEntryId, line.unit);
        const consumers =
          demands.get(line.ingredientEntryId) ?? new Map<string, D>();
        consumers.set(
          key,
          (consumers.get(key) ?? new Decimal(0)).add(
            line.quantityPerPortion.mul(dishPortions),
          ),
        );
        demands.set(line.ingredientEntryId, consumers);
        if (!round1) continue;
        const needKey = `${key}|${line.ingredientEntryId}`;
        const current = round1Need.get(needKey) ?? {
          entryId: line.ingredientEntryId,
          key,
          need: new Decimal(0),
          unit: line.unit,
          supplied: [],
        };
        current.need = current.need.add(
          convertQuantity(
            line.quantityPerPortion.mul(dishRound1Portions),
            line.unit,
            current.unit,
          ),
        );
        current.supplied.push(
          ...(round1Supply.get(
            `${meal.menuDayId}|${meal.mealType}|${dish.dishId}|${line.ingredientEntryId}`,
          ) ?? []),
        );
        round1Need.set(needKey, current);
      }
    }
  }
  for (const row of round1Need.values()) {
    const deficit = round1Deficit(row.need, row.supplied, row.unit);
    if (!deficit.gt(0)) continue;
    const consumers = demands.get(row.entryId)!;
    consumers.set(
      row.key,
      (consumers.get(row.key) ?? new Decimal(0)).add(deficit),
    );
  }
  // Nấu riêng theo lô: bữa giữa Đợt 1 và Đợt 2 lấy mẫu trên lô (TOP_UP), đơn Đợt 1 không đặt thêm
  // mẫu nên không giữ trước phần mẫu cho mẻ nhỏ của các bữa này.
  const topUpMeals =
    round.batchNo === 1 &&
    !useActual &&
    context.fullMeals?.codes.size &&
    (await samples.cookingMode(tx, schoolId)) === "SEPARATE_BY_LOT"
      ? context.fullMeals.codes
      : null;
  const reserved =
    round.batchNo === 1 && !useActual
      ? await smallBatchReservations(
          tx,
          schoolId,
          demands,
          consumerDish,
          entryUnits,
          new Set(
            [...consumerMeal]
              .filter(([, mealType]) => topUpMeals?.has(mealType))
              .map(([key]) => key),
          ),
        )
      : // Đợt 2 nấu chung: đơn Đợt 2 đã đặt thêm mẫu cho món chỉ có mẻ Đợt 2 (specs/supply-round-qa-fixes phần B
        // FR-003); giữ trước suất + mẫu cho mẻ nhỏ đó, người dùng khác chia theo nhu cầu như cũ.
        round.batchNo === 2 &&
          onlyBatch2.size &&
          (await samples.cookingMode(tx, schoolId)) === "COMBINE_LOTS"
        ? await smallBatchReservations(
            tx,
            schoolId,
            demands,
            consumerDish,
            entryUnits,
            new Set(
              [...consumerDish.keys()].filter((key) => !onlyBatch2.has(key)),
            ),
          )
        : undefined;
  return { ...context, demands, reserved };
}

/**
 * FR-011: người dùng (món × bữa) có lượng nguyên liệu không lớn hơn phần mẫu của mẻ — đơn Đợt 1 đã đặt thêm
 * phần mẫu cho họ — được giữ trước suất + mẫu khi chia lô.
 */
async function smallBatchReservations(
  tx: Tx,
  schoolId: string,
  demands: ReadonlyMap<string, ReadonlyMap<string, D>>,
  consumerDish: ReadonlyMap<string, string>,
  entryUnits: ReadonlyMap<string, string>,
  skipKeys: ReadonlySet<string> = new Set(),
) {
  const reserved = new Map<
    string,
    Map<string, { quantity: D; unit: string }>
  >();
  const samples = await loadDishSamples(tx, schoolId, [
    ...new Set(consumerDish.values()),
  ]);
  if (!samples.size) return reserved;
  for (const [entryId, consumers] of demands) {
    const unit = entryUnits.get(entryId);
    if (!unit || consumers.size < 2) continue;
    for (const [key, demand] of consumers) {
      if (skipKeys.has(key)) continue;
      const line = samples
        .get(consumerDish.get(key) ?? "")
        ?.find((row) => row.ingredientEntryId === entryId);
      if (!line || !(line.gross > 0) || !demand.gt(0)) continue;
      let gross: D;
      try {
        gross = convertQuantity(new Decimal(line.gross), line.unit, unit);
      } catch {
        continue;
      }
      if (demand.gt(gross)) continue;
      const rows =
        reserved.get(entryId) ??
        new Map<string, { quantity: D; unit: string }>();
      rows.set(key, { quantity: demand.add(gross), unit });
      reserved.set(entryId, rows);
    }
  }
  return reserved;
}

/**
 * Chia một lô cho các người dùng: người được giữ trước nhận đủ phần còn giữ (theo thứ tự), phần còn lại
 * chia theo trọng số cho những người khác. `left` (đơn vị lô) giảm dần qua các lô cùng nguyên liệu.
 */
export function splitLotWithReserved(
  quantity: D,
  demands: readonly D[],
  left: (D | null)[],
  unit: string,
): D[] {
  const shares = demands.map(() => new Decimal(0));
  let rest = quantity;
  left.forEach((want, index) => {
    if (!want || !want.gt(0) || !rest.gt(0)) return;
    const take = Decimal.min(want, rest);
    shares[index] = take;
    left[index] = want.sub(take);
    rest = rest.sub(take);
  });
  const others = demands.map((demand, index) =>
    left[index] === null ? demand : null,
  );
  const indexes = others.flatMap((value, index) => (value ? [index] : []));
  if (!indexes.length) {
    if (rest.gt(0) && shares.length) shares[0] = shares[0].add(rest);
    return shares;
  }
  const split = splitLotByDemand(
    rest,
    indexes.map((index) => others[index]!),
    unit,
  );
  indexes.forEach((index, position) => {
    shares[index] = shares[index].add(split[position]);
  });
  return shares;
}

/** Lượng sống của dòng mẫu, đổi về đơn vị `unit`, làm tròn lên 3 chữ số (D12). */
function needIn(line: SampleLine, unit: string) {
  return ceilToThree(convertQuantity(line.gross, line.unit, unit));
}

/** Phần mẫu theo nguyên liệu đã cắt khỏi phần ăn (để ghi phần bù). */
export type CutTotals = Map<string, { quantity: D; unit: string }>;

function addCut(totals: CutTotals, entryId: string, quantity: D, unit: string) {
  const current = totals.get(entryId);
  if (!current) totals.set(entryId, { quantity, unit });
  else
    current.quantity = current.quantity.add(
      convertQuantity(quantity, unit, current.unit),
    );
}

async function freeStockLots(
  tx: Tx,
  schoolId: string,
  menuDate: Date,
  entryId: string,
) {
  const lots = await readPlanningStock(tx, schoolId, menuDate, [entryId]);
  return lots
    .map((lot) => ({
      id: lot.id,
      unit: lot.unit,
      free: new Decimal(lot.availableQuantity).sub(lot.reservedQuantity),
    }))
    .filter((lot) => lot.free.gt(0));
}

/**
 * Lấy phần mẫu từ phần dư Đợt 1 trong ngày (supply_round_leftovers chưa giải phóng), ưu tiên của chính món:
 * giảm phần dư, cộng phần mẫu vào lô của mẻ. Trả về lượng đã lấy (đơn vị của dòng mẫu).
 */
async function takeSampleFromLeftovers(
  tx: Tx,
  batchId: string,
  menuDayId: string,
  dishId: string,
  line: { ingredientEntryId: string; gross: D; unit: string },
  preferLotId?: string,
): Promise<D> {
  let taken = new Decimal(0);
  if (!tx.supplyRoundLeftover?.findMany) return taken;
  const leftovers = await tx.supplyRoundLeftover.findMany({
    where: { menuDayId, releasedAt: null, quantity: { gt: 0 } },
    select: {
      id: true,
      dishId: true,
      ingredientLotId: true,
      quantity: true,
      unit: true,
      ingredientLot: {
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
    orderBy: { createdAt: "asc" },
  });
  // Ưu tiên phần dư của chính lô (mẫu đúng lô), rồi của chính món, rồi cùng nguyên liệu.
  leftovers.sort(
    (a, b) =>
      +(a.ingredientLotId !== preferLotId) -
        +(b.ingredientLotId !== preferLotId) ||
      +(a.dishId !== dishId) - +(b.dishId !== dishId),
  );
  for (const row of leftovers) {
    const entryId =
      row.ingredientLot.DeliveryItem.ingredientEntryId ??
      row.ingredientLot.DeliveryItem.SupplyRequestItem?.ingredientEntryId;
    if (entryId !== line.ingredientEntryId) continue;
    const remaining = line.gross.sub(taken);
    if (!remaining.gt(0)) break;
    const part = Decimal.min(
      convertQuantity(row.quantity, row.unit, line.unit),
      remaining,
    );
    const amount = Decimal.min(
      ceilToThree(convertQuantity(part, line.unit, row.unit)),
      row.quantity,
    );
    if (!amount.gt(0)) continue;
    const left = row.quantity.sub(amount);
    // Bảng phần dư bắt buộc quantity > 0: dùng hết cho mẫu thì xóa dòng phần dư.
    if (left.gt(0))
      await tx.supplyRoundLeftover.update({
        where: { id: row.id },
        data: { quantity: left },
      });
    else await tx.supplyRoundLeftover.delete({ where: { id: row.id } });
    await tx.cookingBatchLot.upsert({
      where: {
        cookingBatchId_dishId_ingredientLotId: {
          cookingBatchId: batchId,
          dishId,
          ingredientLotId: row.ingredientLotId,
        },
      },
      create: {
        cookingBatchId: batchId,
        dishId,
        ingredientLotId: row.ingredientLotId,
        quantityUsed: 0,
        sampleQuantity: amount,
        unit: row.unit,
      },
      update: { sampleQuantity: { increment: amount } },
    });
    taken = taken.add(part);
  }
  return taken;
}

/**
 * Lấy phần lưu mẫu cho một mẻ đã ghi vào DB (spec 7.3, V1, V14, V36):
 * Mỗi nguồn cung của nguyên liệu trong mẻ một phần mẫu (hai nguồn lưu hai mẫu, cùng nguồn một mẫu):
 * - CUT: trừ khỏi phần ăn trên lô lớn nhất của nguồn (lô không tăng).
 * - TOP_UP: cộng phần mẫu trên một lô đang chờ giao của nguồn (NCC lấy thêm).
 * - STOCK: giữ thêm từ tồn kho còn trống.
 * Nguyên liệu tồn kho không đủ để cắt/không có lô chờ giao thì giữ từ tồn kho.
 */
export async function applyBatchSample(
  tx: Tx,
  batchId: string,
  schoolId: string,
  policy: { fresh: SamplePolicy; stock: SamplePolicy },
): Promise<CutTotals> {
  const batch = await tx.cookingBatch.findUniqueOrThrow({
    where: { id: batchId },
    select: {
      status: true,
      batchCode: true,
      menuDayId: true,
      ...mealCodeSelect,
      MenuDay: { select: { menuDate: true } },
      dishes: {
        select: {
          dishId: true,
          sampleRatio: true,
          sampleUnit: true,
          Dish: {
            select: {
              dishIngredientEntries: {
                orderBy: { ingredientEntryId: "asc" },
                select: {
                  ingredientEntryId: true,
                  ingredientRole: true,
                  requiredQuantity: true,
                  unit: true,
                  IngredientEntry: {
                    select: {
                      wasteRate: true,
                      handlingType: true,
                      Ingredient: { select: { name: true } },
                    },
                  },
                },
              },
            },
          },
        },
      },
      cookingBatchLots: {
        select: {
          dishId: true,
          ingredientLotId: true,
          quantityUsed: true,
          sampleQuantity: true,
          unit: true,
          IngredientLot: {
            select: {
              status: true,
              sourceFacilityId: true,
              DeliveryItem: {
                select: {
                  ingredientEntryId: true,
                  sourceFacilityId: true,
                  SupplyRequestItem: { select: { ingredientEntryId: true } },
                },
              },
            },
          },
        },
      },
    },
  });
  // Mẻ đã hoàn thành đã niêm phong: không cắt hay đổi lô mẫu nữa (specs/sealed-record-lock).
  assertNotSealed(isCookingBatchSealed(batch.status));
  const shared = new Set(
    (
      await tx.menuMealSeasoning.findMany({
        where: menuMealCodeWhere({
          menuDayId: batch.menuDayId,
          mealType: mealCodeOf(batch),
        }),
        select: { ingredientEntryId: true },
      })
    ).map(({ ingredientEntryId }) => ingredientEntryId),
  );
  const unitGroups = await storedSampleUnitGroups(tx, batch.dishes);
  const cut: CutTotals = new Map();
  for (const dish of batch.dishes) {
    if (!dish.sampleRatio) continue;
    const standard = dish.Dish.dishIngredientEntries.filter(
      (line) => !shared.has(line.ingredientEntryId),
    );
    const lines = sampleLines(
      standard.map((line) => ({
        ingredientEntryId: line.ingredientEntryId,
        ingredientName: line.IngredientEntry.Ingredient.name,
        ingredientRole: line.ingredientRole,
        requiredQuantity: line.requiredQuantity,
        unit: line.unit,
        handlingType: line.IngredientEntry.handlingType,
        wasteRate: line.IngredientEntry.wasteRate,
      })),
      dish.sampleRatio,
      dish.sampleUnit
        ? unitGroups.get(normalizedUnitText(dish.sampleUnit))
        : undefined,
    );
    const rows = batch.cookingBatchLots
      .filter((row) => row.dishId === dish.dishId)
      .map((row) => ({
        ...row,
        entryId:
          row.IngredientLot.DeliveryItem.ingredientEntryId ??
          row.IngredientLot.DeliveryItem.SupplyRequestItem?.ingredientEntryId ??
          null,
      }));
    for (const line of lines) {
      if (!line.gross.gt(0)) continue;
      const kind = standard.find(
        (row) => row.ingredientEntryId === line.ingredientEntryId,
      )!.IngredientEntry.handlingType;
      const wanted = kind === "DIRECT_USE" ? policy.fresh : policy.stock;
      const candidates = rows
        .filter((row) => row.entryId === line.ingredientEntryId)
        .sort((a, b) =>
          convertQuantity(b.quantityUsed, b.unit, line.unit).comparedTo(
            convertQuantity(a.quantityUsed, a.unit, line.unit),
          ),
        );
      const where = (lotId: string) => ({
        cookingBatchId_dishId_ingredientLotId: {
          cookingBatchId: batchId,
          dishId: dish.dishId,
          ingredientLotId: lotId,
        },
      });
      // Giữ thêm từ tồn kho còn trống (ưu tiên chính lô). `strict`: thiếu thì báo lỗi.
      const takeFromStock = async (
        amountWanted: D,
        strict: boolean,
        preferLotId?: string,
      ) => {
        let remaining = amountWanted;
        const lots = await freeStockLots(
          tx,
          schoolId,
          batch.MenuDay.menuDate,
          line.ingredientEntryId,
        );
        lots.sort((a, b) => +(a.id !== preferLotId) - +(b.id !== preferLotId));
        for (const lot of lots) {
          if (!remaining.gt(0)) break;
          const available = convertQuantity(lot.free, lot.unit, line.unit);
          const part = Decimal.min(available, remaining);
          const amount = Decimal.min(
            ceilToThree(convertQuantity(part, line.unit, lot.unit)),
            lot.free,
          );
          if (!amount.gt(0)) continue;
          await tx.cookingBatchLot.upsert({
            where: where(lot.id),
            create: {
              cookingBatchId: batchId,
              dishId: dish.dishId,
              ingredientLotId: lot.id,
              quantityUsed: 0,
              sampleQuantity: amount,
              unit: lot.unit,
            },
            update: { sampleQuantity: { increment: amount } },
          });
          remaining = remaining.sub(part);
        }
        if (strict && remaining.gt(new Decimal("0.0005")))
          throw new HttpError(
            409,
            `Không đủ ${line.ingredientName ?? "nguyên liệu"} trong kho để lưu mẫu`,
          );
      };
      // Phần mẫu không lấy được trên lô: CUT đồ tươi lấy từ phần dư Đợt 1 trong ngày (Đợt 2 bù),
      // còn lại giữ từ tồn kho. `first`: nguyên liệu chưa có mẫu nào trong mẻ nên thiếu là lỗi.
      const fallback = async (first: boolean, preferLotId?: string) => {
        let taken = new Decimal(0);
        if (wanted === "CUT" && kind === "DIRECT_USE") {
          taken = await takeSampleFromLeftovers(
            tx,
            batchId,
            batch.menuDayId,
            dish.dishId,
            line,
            preferLotId,
          );
          if (!taken.gt(0)) {
            if (first)
              throw new HttpError(
                409,
                `Mẻ ${batch.batchCode ?? ""} không đủ ${line.ingredientName ?? "nguyên liệu"} để cắt lưu mẫu`,
              );
            return;
          }
        }
        await takeFromStock(line.gross.sub(taken), first, preferLotId);
      };
      if (wanted === "STOCK") {
        await takeFromStock(line.gross, true);
        continue;
      }
      // CUT/TOP_UP: mỗi nguồn cung (cơ sở cung ứng) của nguyên liệu trong mẻ một phần mẫu; hai lô cùng nguồn
      // (vd. Đợt 1 và Đợt 2) chung một mẫu, lô không khai cơ sở là một nguồn riêng
      // (specs/supply-round-qa-fixes FR-B004).
      const sources = new Map<string, typeof candidates>();
      for (const row of candidates) {
        const facility =
          row.IngredientLot.sourceFacilityId ??
          row.IngredientLot.DeliveryItem.sourceFacilityId;
        const key = facility ? `src:${facility}` : `lot:${row.ingredientLotId}`;
        sources.set(key, [...(sources.get(key) ?? []), row]);
      }
      let sampled = 0;
      const missing: string[] = [];
      for (const rowsOfSource of sources.values()) {
        // `candidates` đã xếp lô lớn trước: cắt trên lô lớn nhất còn đủ lượng của nguồn.
        const cutRow =
          wanted === "CUT"
            ? rowsOfSource.find((row) =>
                row.quantityUsed.gt(needIn(line, row.unit)),
              )
            : undefined;
        const topUpRow =
          wanted === "TOP_UP"
            ? rowsOfSource.find((row) => row.IngredientLot.status === "BLOCKED")
            : undefined;
        if (cutRow) {
          const need = needIn(line, cutRow.unit);
          await tx.cookingBatchLot.update({
            where: where(cutRow.ingredientLotId),
            data: {
              quantityUsed: { decrement: need },
              sampleQuantity: { increment: need },
            },
          });
          cutRow.quantityUsed = cutRow.quantityUsed.sub(need);
          addCut(cut, line.ingredientEntryId, need, cutRow.unit);
          sampled += 1;
        } else if (topUpRow) {
          await tx.cookingBatchLot.update({
            where: where(topUpRow.ingredientLotId),
            data: {
              sampleQuantity: { increment: needIn(line, topUpRow.unit) },
            },
          });
          sampled += 1;
        } else missing.push(rowsOfSource[0].ingredientLotId);
      }
      // Nguồn quá nhỏ để cắt (vd. món riêng vài suất) hoặc chỉ có lô đã nhận trong mẻ TOP_UP: lấy mẫu dự phòng.
      if (!candidates.length) await fallback(true);
      for (const lotId of missing) {
        await fallback(sampled === 0, lotId);
        sampled += 1;
      }
    }
  }
  return cut;
}

/**
 * Phần mẫu của gia vị dùng chung của bữa (D13): Σ nhu cầu của các mẻ trong bữa.
 * CUT: trừ khỏi lượng giữ cho bữa (bù ở Đợt 2); STOCK: giữ thêm từ kho.
 */
export async function applyMealSeasoningSample(
  tx: Tx,
  meal: RoundMeal,
  batchIds: readonly string[],
  policy: "CUT" | "STOCK",
): Promise<CutTotals> {
  const cut: CutTotals = new Map();
  if (!batchIds.length) return cut;
  const seasonings = await tx.menuMealSeasoning.findMany({
    where: menuMealCodeWhere(meal),
    select: { ingredientEntryId: true },
  });
  if (!seasonings.length) return cut;
  const shared = new Set(seasonings.map((row) => row.ingredientEntryId));
  const needs = new Map<string, { quantity: D; unit: string }>();
  const batches = await tx.cookingBatchDish.findMany({
    where: { cookingBatchId: { in: [...batchIds] } },
    select: {
      sampleRatio: true,
      sampleUnit: true,
      Dish: {
        select: {
          dishIngredientEntries: {
            select: {
              ingredientEntryId: true,
              ingredientRole: true,
              requiredQuantity: true,
              unit: true,
              IngredientEntry: {
                select: { handlingType: true, wasteRate: true },
              },
            },
          },
        },
      },
    },
  });
  const unitGroups = await storedSampleUnitGroups(tx, batches);
  for (const batch of batches) {
    if (!batch.sampleRatio) continue;
    const lines = sampleLines(
      batch.Dish.dishIngredientEntries
        .filter((line) => shared.has(line.ingredientEntryId))
        .map((line) => ({
          ingredientEntryId: line.ingredientEntryId,
          ingredientRole: line.ingredientRole,
          requiredQuantity: line.requiredQuantity,
          unit: line.unit,
          handlingType: line.IngredientEntry.handlingType,
          wasteRate: line.IngredientEntry.wasteRate,
        })),
      batch.sampleRatio,
      batch.sampleUnit
        ? unitGroups.get(normalizedUnitText(batch.sampleUnit))
        : undefined,
    );
    for (const line of lines) {
      const current = needs.get(line.ingredientEntryId);
      if (!current)
        needs.set(line.ingredientEntryId, {
          quantity: line.gross,
          unit: line.unit,
        });
      else
        current.quantity = current.quantity.add(
          convertQuantity(line.gross, line.unit, current.unit),
        );
    }
  }
  const rows = await repository.seasoningLots(tx, meal);
  const lots = await tx.ingredientLot.findMany({
    where: { id: { in: rows.map((row) => row.ingredientLotId) } },
    select: { id: true, unit: true, availableQuantity: true },
  });
  const reserved = await reservedQuantities(tx, lots);
  for (const [entryId, need] of needs) {
    let remaining = need.quantity;
    const entryRows = rows
      .filter((row) => row.ingredientEntryId === entryId)
      .sort((a, b) => b.quantityUsed.comparedTo(a.quantityUsed));
    for (const row of entryRows) {
      if (!remaining.gt(0)) break;
      const wanted = ceilToThree(
        convertQuantity(remaining, need.unit, row.unit),
      );
      if (policy === "CUT" && row.quantityUsed.gt(wanted)) {
        await tx.menuMealSeasoningLot.update({
          where: { id: row.id },
          data: {
            quantityUsed: { decrement: wanted },
            sampleQuantity: { increment: wanted },
          },
        });
        addCut(cut, entryId, wanted, row.unit);
        remaining = new Decimal(0);
        break;
      }
      const lot = lots.find((item) => item.id === row.ingredientLotId);
      if (!lot) continue;
      const free = convertQuantity(
        lot.availableQuantity.sub(reserved.get(lot.id) ?? 0),
        lot.unit,
        row.unit,
      ).toDecimalPlaces(3, Decimal.ROUND_DOWN);
      const amount = Decimal.min(free, wanted);
      if (!amount.gt(0)) continue;
      await repository.addSeasoningSample(tx, row.id, amount);
      reserved.set(
        lot.id,
        (reserved.get(lot.id) ?? new Decimal(0)).add(
          convertQuantity(amount, row.unit, lot.unit),
        ),
      );
      remaining = remaining.sub(convertQuantity(amount, row.unit, need.unit));
    }
    if (remaining.gt(new Decimal("0.0005")))
      throw new HttpError(409, "Không đủ gia vị dùng chung để lưu mẫu");
  }
  return cut;
}

/** Đợt 2 thêm suất cho bữa: nới lượng gia vị đã giữ theo tổng suất (V9). */
async function extendMealSeasonings(
  tx: Tx,
  meal: RoundMeal,
  schoolId: string,
  menuDate: Date,
  totalPortions: number,
  mode: CookingMode,
  schoolMealId: string,
) {
  const rows = await repository.seasoningLots(tx, meal);
  if (!rows.length) {
    await reserveMealSeasonings(
      tx,
      meal,
      schoolId,
      menuDate,
      totalPortions,
      mode,
      { schoolMealId },
    );
    return;
  }
  if (rows.every((row) => row.plannedPortions >= totalPortions)) return;
  const standards = await tx.menuMealSeasoning.findMany({
    where: menuMealCodeWhere(meal),
  });
  const lots = await tx.ingredientLot.findMany({
    where: { id: { in: rows.map((row) => row.ingredientLotId) } },
    select: { id: true, unit: true, availableQuantity: true },
  });
  const reserved = await reservedQuantities(tx, lots);
  for (const standard of standards) {
    const entryRows = rows.filter(
      (row) => row.ingredientEntryId === standard.ingredientEntryId,
    );
    if (!entryRows.length) continue;
    const added = totalPortions - entryRows[0].plannedPortions;
    if (added <= 0) continue;
    let remaining = standard.quantityPerPortion.mul(added);
    for (const row of entryRows) {
      const lot = lots.find((item) => item.id === row.ingredientLotId)!;
      const free = convertQuantity(
        lot.availableQuantity.sub(reserved.get(lot.id) ?? 0),
        lot.unit,
        standard.unit,
      );
      const part = Decimal.min(free, remaining);
      const amount = ceilToThree(
        convertQuantity(part, standard.unit, row.unit),
      );
      if (amount.gt(0))
        await tx.menuMealSeasoningLot.update({
          where: { id: row.id },
          data: { quantityUsed: { increment: amount } },
        });
      remaining = remaining.sub(part);
    }
    // Lô đã giữ ở Đợt 1 không đủ: lấy tiếp từ lô khác còn trống của cùng gia vị.
    if (remaining.gt(new Decimal("0.0005")))
      for (const lot of await readPlanningStock(
        tx,
        schoolId,
        menuDate,
        [standard.ingredientEntryId],
        true,
      )) {
        if (!remaining.gt(new Decimal("0.0005"))) break;
        if (entryRows.some((row) => row.ingredientLotId === lot.id)) continue;
        const free = new Decimal(lot.availableQuantity)
          .sub(lot.reservedQuantity)
          .toDecimalPlaces(3, Decimal.ROUND_DOWN);
        if (!free.gt(0)) continue;
        const part = Decimal.min(
          convertQuantity(free, lot.unit, standard.unit),
          remaining,
        );
        const amount = Decimal.min(
          ceilToThree(convertQuantity(part, standard.unit, lot.unit)),
          free,
        );
        if (!amount.gt(0)) continue;
        await tx.menuMealSeasoningLot.create({
          data: {
            menuDayId: meal.menuDayId,
            ...schoolMealForWrite(standard.schoolMealId ?? schoolMealId),
            ingredientEntryId: standard.ingredientEntryId,
            ingredientLotId: lot.id,
            quantityUsed: amount,
            unit: lot.unit,
            plannedPortions: totalPortions,
          },
        });
        remaining = remaining.sub(part);
      }
    if (remaining.gt(new Decimal("0.0005")))
      throw new HttpError(
        409,
        "Không đủ gia vị dùng chung trong kho cho suất Đợt 2",
      );
  }
  await tx.menuMealSeasoningLot.updateMany({
    where: { ...menuMealCodeWhere(meal), usedAt: null },
    data: { plannedPortions: totalPortions },
  });
}

/**
 * Suất Đợt 2 của từng món ở từng thực đơn (cùng cách tính với lập lô Đợt 2, có tính suất riêng dị ứng):
 * trọng số chia phần gộp Đợt 2 cho các dòng nối của lô nấu chung (cooking-batch-shared-planning).
 * Kết quả: món → (thực đơn → suất Đợt 2). Dị ứng chỉ tính ở Đợt 2 nên phải chia theo suất món, không theo
 * suất cả bữa: suất trừ cho học sinh dị ứng chỉ thuộc thực đơn khối có học sinh đó.
 */
export async function round2MenuPortions(
  tx: Tx,
  round2: RoundKey,
  meals: readonly RoundMeal[],
  dishIds: readonly string[],
): Promise<Map<string, Map<string, number>>> {
  const weights = new Map<string, Map<string, number>>();
  if (!meals.length || !dishIds.length) return weights;
  const actualByMeal = await repository.actualMealGradePortions(
    tx,
    round2.schoolId,
    round2.deliveryDate,
  );
  const context = {
    gradePortions: await repository.gradePortions(tx, round2),
    actualByMeal,
    fullMeals: await fullMealsContext(
      tx,
      round2.schoolId,
      round2.deliveryDate,
      actualByMeal,
    ),
    splits: new Map<string, MealGroupSplit | null>(),
  };
  const seen = new Set<string>();
  // Mẻ của nhiều bữa (trưa, xế) dùng chung ngày thực đơn: tính theo từng cặp ngày thực đơn × bữa, món chỉ lấy
  // trọng số ở bữa có món (bữa không có món không ghi đè thành 0).
  for (const meal of meals) {
    const mealKey = `${meal.menuDayId}|${meal.mealType}`;
    if (seen.has(mealKey)) continue;
    seen.add(mealKey);
    const menu = await kitchenRepository.findPlanMeal(
      tx,
      meal.menuDayId,
      meal.mealType,
      round2.schoolId,
    );
    const mealTotal = menu ? mealPortions(2, menu, context, meal.mealType) : 0;
    for (const dishId of new Set(dishIds)) {
      const byMenu = weights.get(dishId) ?? new Map<string, number>();
      weights.set(dishId, byMenu);
      const served = menu?.menuDayDishes.some((row) => row.dishId === dishId);
      if (!menu || !served) {
        if (!byMenu.has(meal.menuDayId)) byMenu.set(meal.menuDayId, 0);
        continue;
      }
      byMenu.set(
        meal.menuDayId,
        await dishMealPortions(
          tx,
          round2.schoolId,
          2,
          menu,
          context,
          meal,
          dishId,
          mealTotal,
        ),
      );
    }
  }
  return weights;
}

type RecipeLine = ReturnType<typeof roundDishRecipeLines>[number];
type FallbackLine = {
  ingredientId: string;
  quantityPerPortion: string;
  unit: string;
};

/** Một thực đơn khối có món trong bữa (một dòng `MenuDayDish`). */
interface PlanMember {
  meal: RoundMeal;
  writeMeal: { menuDayId: string } & ReturnType<typeof schoolMealForWrite>;
  menu: PlanMenu;
  portions: number;
  recipe: RecipeLine[];
  fallback: FallbackLine[];
}

/**
 * Kế hoạch lập lô của một món trong một bữa, gộp các thực đơn khối cùng tập gia vị dùng chung
 * (cooking-batch-shared-planning). `meal`/`menu` là thực đơn chính (id nhỏ nhất).
 */
interface MealPlan {
  meal: RoundMeal;
  key: string;
  members: PlanMember[];
  dishId: string;
  dishName: string;
  portions: number;
  menu: PlanMenu;
  recipe: RecipeLine[];
  lines: SampleLine[];
  standard: D;
  unit: string;
  ratio: ReturnType<typeof sampleRatio>;
  fallback: FallbackLine[];
}

/** Định lượng/suất bình quân theo suất của các thực đơn: tổng lượng = Σ suất × định lượng từng thực đơn. */
export function weightedRecipe(
  members: readonly { portions: number; recipe: readonly RecipeLine[] }[],
): RecipeLine[] {
  const total = members.reduce((sum, member) => sum + member.portions, 0);
  const lines = new Map<string, RecipeLine>();
  for (const member of members)
    for (const line of member.recipe) {
      const current = lines.get(line.ingredientEntryId);
      const amount = convertQuantity(
        line.quantityPerPortion.mul(member.portions),
        line.unit,
        current?.unit ?? line.unit,
      );
      if (!current)
        lines.set(line.ingredientEntryId, {
          ...line,
          quantityPerPortion: amount,
        });
      else current.quantityPerPortion = current.quantityPerPortion.add(amount);
    }
  return [...lines.values()].map((line) => ({
    ...line,
    quantityPerPortion:
      total > 0 ? line.quantityPerPortion.div(total) : line.quantityPerPortion,
  }));
}

/** The caller holds the round advisory lock. */
export async function planRoundDish(
  tx: Tx,
  round: RoundKey & { id: string },
  occurrences: readonly RoundOccurrence[],
  actorId: string,
  phase: RoundPhase,
) {
  const { schoolId, deliveryDate } = round;
  const school = await kitchenRepository.findSchoolContext(tx, schoolId);
  if (!school?.cookingMode)
    throw new HttpError(409, "Chưa có chế độ nấu. Liên hệ BGH.");
  const mode: CookingMode =
    phase === "ROUND1_NO_FRESH" ? "COMBINE_LOTS" : school.cookingMode;
  const allMeals = occurrences.map(mealKey);
  await repository.lockMenus(
    tx,
    allMeals.map(({ menuDayId }) => menuDayId),
  );
  const context = await demandContext(
    tx,
    round,
    schoolId,
    phase === "ROUND1_NO_FRESH",
  );
  // Khi lập sớm theo khai báo lô Đợt 1, chỉ lập phần xuất hiện ở bữa Đợt 1; phần bữa khác giữ nguyên cho ROUND1.
  const activeOccurrences =
    phase === "ROUND1_BATCH1" && context.fullMeals?.codes.size
      ? occurrences.filter((occ) =>
          context.fullMeals!.codes.has(mealCodeOf(occ)),
        )
      : occurrences;
  const meals = activeOccurrences.map(mealKey);
  const policy = await organizationRepository.findSamplePolicy(schoolId, tx);
  const unitGroups = await measurementUnitGroups(
    tx,
    activeOccurrences.map(({ Dish }) => Dish.standardUnit),
  );
  const plans: MealPlan[] = [];
  let skippedBatch1Planned = false;
  // Đợt 2: món đã đủ suất ở Đợt 1 (vd. suất riêng ít) thì không còn gì để lập.
  let coveredByBatch1 = false;
  // Đợt 1: món chỉ của nhóm suất riêng (dị ứng) có 0 suất vì dị ứng tính ở Đợt 2; Đợt 2 lập mẻ cho món
  // (specs/supply-round-qa-fixes FR-B002).
  let deferredToBatch2 = false;
  for (const [index, meal] of meals.entries()) {
    const occurrence = activeOccurrences[index];
    const configuredMeal = school.schoolMeals?.find(
      ({ code }) => code === meal.mealType,
    );
    if (!configuredMeal?.servingStart)
      throw new HttpError(409, "Chưa có giờ phục vụ. Liên hệ BGH.");
    const menu = await kitchenRepository.findPlanMeal(
      tx,
      meal.menuDayId,
      meal.mealType,
      schoolId,
    );
    const dish = menu?.menuDayDishes.find(
      ({ dishId }) => dishId === occurrence.dishId,
    );
    if (
      !menu ||
      !dish ||
      menu.approvalStatus !== "APPROVED" ||
      dish.Dish.status !== "ACTIVE"
    )
      throw new HttpError(409, "Món không còn trong thực đơn đã duyệt");
    const portions = await dishMealPortions(
      tx,
      schoolId,
      round.batchNo,
      menu,
      context,
      meal,
      occurrence.dishId,
      mealPortions(round.batchNo, menu, context, meal.mealType),
    );
    if (!portions) {
      if (round.batchNo === 2) coveredByBatch1 = true;
      else deferredToBatch2 = true;
      continue;
    }
    const writeMeal = {
      menuDayId: meal.menuDayId,
      ...schoolMealForWrite(dish.schoolMealId ?? configuredMeal?.id),
    };
    if (round.batchNo === 1) {
      const previous = await kitchenRepository.listMealBatches(tx, meal);
      const existing = previous.filter(
        (batch) =>
          batch.status !== "CANCELLED" &&
          batch.dishes.some(({ dishId }) => dishId === occurrence.dishId),
      );
      if (existing.length) {
        // Món dùng chung A/B có thể đã có mẻ của đợt này ở một phần thực đơn.
        if (
          phase === "ROUND1_NO_FRESH" &&
          existing.every(
            (batch) => batch.BatchGroup?.supplyRoundId === round.id,
          )
        )
          continue;
        if (
          phase === "ROUND1" &&
          mode === "SEPARATE_BY_LOT" &&
          context.fullMeals?.codes.has(meal.mealType)
        ) {
          skippedBatch1Planned = true;
          continue;
        }
        throw new HttpError(
          409,
          "Món đã có mẻ trong bữa ăn; cần đối chiếu trước khi lập mẻ theo đợt",
        );
      }
    }
    const shared = new Set(
      menu.mealSeasonings.map(({ ingredientEntryId }) => ingredientEntryId),
    );
    const allLines = roundDishRecipeLines(dish);
    if (!allLines.length)
      throw new HttpError(
        409,
        "Thiếu định mức chính thức của món trong thực đơn",
      );
    if (
      (await kitchenRepository.hasRecipeAllergy(
        tx,
        deliveryDate,
        meal.mealType,
        schoolId,
        allLines.map((line) => line.ingredientEntryId),
        meal.menuDayId,
      )) &&
      (await recipeAllergyUnsafe(
        tx,
        deliveryDate,
        meal.mealType,
        schoolId,
        allLines.map((line) => line.ingredientEntryId),
        meal.menuDayId,
        occurrence.dishId,
      ))
    )
      throw new HttpError(
        409,
        "Món có chất gây dị ứng. Cần thay món hoặc lập suất riêng.",
      );
    const recipe = allLines.filter(
      (line) => !shared.has(line.ingredientEntryId),
    );
    const member: PlanMember = {
      meal,
      writeMeal,
      menu,
      portions,
      recipe: recipe.length ? recipe : allLines,
      fallback: dish.ingredients.map((line) => ({
        ingredientId: line.ingredientId,
        quantityPerPortion: line.quantityPerPortion.toString(),
        unit: line.unit,
      })),
    };
    const key = consumerKey(
      meal.mealType,
      dish.dishId,
      sharedSignature(shared, allLines),
    );
    const existing = plans.find((plan) => plan.key === key);
    if (existing) {
      existing.members.push(member);
      continue;
    }
    const standardLines = occurrence.Dish.dishIngredientEntries.map((line) => {
      if (line.IngredientEntry.schoolId !== schoolId)
        throw new HttpError(409, "Nguyên liệu món không thuộc trường");
      return {
        ingredientEntryId: line.ingredientEntryId,
        ingredientName: line.IngredientEntry.Ingredient.name,
        ingredientRole: line.ingredientRole,
        requiredQuantity: line.requiredQuantity,
        unit: line.unit,
        handlingType: line.IngredientEntry.handlingType,
        wasteRate: line.IngredientEntry.wasteRate,
      };
    });
    if (!standardLines.length)
      throw new HttpError(409, "Món chưa có công thức.");
    const standard = occurrence.Dish.standardQuantity;
    const standardUnit = occurrence.Dish.standardUnit;
    const standardGroup = unitGroups.get(normalizedUnitText(standardUnit));
    const { amount, unit } = sampleAmountFor(
      standardUnit,
      standardGroup,
      policy,
    );
    const ratio = sampleRatio(standard, amount, standardLines, standardGroup);
    plans.push({
      meal,
      key,
      members: [member],
      dishId: dish.dishId,
      dishName: occurrence.Dish.name,
      portions,
      menu,
      recipe: member.recipe,
      lines: sampleLines(standardLines, ratio.ratio, standardGroup).filter(
        (line) => !shared.has(line.ingredientEntryId),
      ),
      standard,
      unit,
      ratio,
      fallback: member.fallback,
    });
  }
  // Gộp thành viên: thực đơn chính = id nhỏ nhất (ổn định), suất = tổng, định lượng bình quân theo suất.
  for (const plan of plans) {
    plan.members.sort((a, b) =>
      a.meal.menuDayId.localeCompare(b.meal.menuDayId),
    );
    const [primary] = plan.members;
    plan.meal = primary.meal;
    plan.menu = primary.menu;
    plan.fallback = primary.fallback;
    plan.portions = plan.members.reduce(
      (sum, member) => sum + member.portions,
      0,
    );
    plan.recipe =
      plan.members.length > 1 ? weightedRecipe(plan.members) : primary.recipe;
  }
  if (!plans.length) {
    if (phase === "ROUND1_NO_FRESH") return null;
    if (skippedBatch1Planned || coveredByBatch1 || deferredToBatch2)
      return randomUUID().replaceAll("-", "");
    throw new HttpError(409, "Chưa có số suất của đợt cho món trong thực đơn");
  }

  const entryIds = [
    ...new Set(
      plans.flatMap((plan) =>
        plan.recipe.map((line) => line.ingredientEntryId),
      ),
    ),
  ];
  const kinds = new Map(
    (await samples.entryKinds(tx, entryIds)).map((row) => [
      row.id,
      row.handlingType,
    ]),
  );
  const roundLots =
    phase === "ROUND1_NO_FRESH"
      ? []
      : await samples.roundLots(tx, round, entryIds);
  const round1 =
    round.batchNo === 2
      ? await repository.findByKey(tx, { ...round, batchNo: 1 })
      : null;
  const cutting =
    (phase === "ROUND1" && mode === "SEPARATE_BY_LOT") ||
    phase === "ROUND1_BATCH1" ||
    phase === "ROUND2_SEPARATE";

  const round1Context =
    round.batchNo === 2
      ? {
          gradePortions: context.gradePortions,
          actualByMeal: null,
          fullMeals: context.fullMeals,
        }
      : null;
  for (const plan of plans) {
    const key = plan.key;
    // Bữa sáng nấu ngay sau Đợt 1, không có Đợt 2 để lấy mẫu: luôn cắt mẫu trong mẻ (specs/batch1-mid-meal).
    const fullPlan =
      phase === "ROUND1" &&
      Boolean(context.fullMeals?.codes.has(plan.meal.mealType));
    // Gia vị dùng chung giữ theo tổng suất của bữa, theo từng thực đơn khối.
    // Các món cùng bữa dùng chung lượng gia vị đã giữ (có thể đã cắt mẫu): chỉ giữ lần đầu.
    for (const member of plan.members) {
      if (round.batchNo === 1) {
        if (!(await repository.seasoningLots(tx, member.meal)).length)
          await reserveMealSeasonings(
            tx,
            member.meal,
            schoolId,
            deliveryDate,
            member.portions,
            mode,
            { schoolMealId: member.writeMeal.schoolMealId },
          );
      } else
        await extendMealSeasonings(
          tx,
          member.meal,
          schoolId,
          deliveryDate,
          mealPortions(1, member.menu, round1Context!, member.meal.mealType) +
            member.portions,
          mode,
          member.writeMeal.schoolMealId,
        );
    }
    const memberMenuIds = plan.members.map((member) => member.meal.menuDayId);

    const leftovers =
      round1 && round.batchNo === 2
        ? await samples.activeLeftovers(
            tx,
            round1.id,
            { menuDayIds: memberMenuIds, mealType: plan.meal.mealType },
            plan.dishId,
          )
        : [];
    const leftoverLots = leftovers.map((row) => ({
      rowId: row.id,
      lot: {
        id: row.ingredientLotId,
        ingredientEntryId:
          row.ingredientLot.DeliveryItem.ingredientEntryId ??
          row.ingredientLot.DeliveryItem.SupplyRequestItem?.ingredientEntryId ??
          "",
        quantity: row.quantity,
        unit: row.unit,
        sourceFacilityId:
          row.ingredientLot.sourceFacilityId ??
          row.ingredientLot.DeliveryItem.sourceFacilityId ??
          null,
      } satisfies SupplyLot,
    }));
    const fresh: FreshLine[] = [];
    const stockLines: typeof plan.recipe = [];
    for (const line of plan.recipe) {
      const ownLots = roundLots.filter(
        (lot) => lot.ingredientEntryId === line.ingredientEntryId,
      );
      const extra = leftoverLots
        .filter(({ lot }) => lot.ingredientEntryId === line.ingredientEntryId)
        .map(({ lot }) => lot);
      if (
        kinds.get(line.ingredientEntryId) !== "DIRECT_USE" ||
        (!ownLots.length && !extra.length)
      ) {
        stockLines.push(line);
        continue;
      }
      const consumers =
        context.demands.get(line.ingredientEntryId) ?? new Map<string, D>();
      const keys = [...consumers.keys()];
      const position = keys.indexOf(key);
      const reservedRows = context.reserved?.get(line.ingredientEntryId);
      // Phần còn giữ trước của từng người dùng, theo đơn vị lô; null = chia theo trọng số.
      const left: (D | null)[] | null = reservedRows?.size
        ? keys.map((consumer) => {
            const row = reservedRows.get(consumer);
            return row ? row.quantity : null;
          })
        : null;
      const lots: SupplyLot[] = ownLots.flatMap((lot) => {
        const share =
          position < 0
            ? lot.quantity
            : left
              ? splitLotWithReserved(
                  lot.quantity,
                  [...consumers.values()],
                  left.map((value, index) => {
                    if (!value) return null;
                    const unit = reservedRows!.get(keys[index])!.unit;
                    return convertQuantity(value, unit, lot.unit);
                  }),
                  lot.unit,
                ).map((value, index, all) => {
                  // Cập nhật phần còn giữ (đơn vị công thức) cho lô kế tiếp.
                  if (left[index]) {
                    const unit = reservedRows!.get(keys[index])!.unit;
                    left[index] = Decimal.max(
                      0,
                      left[index].sub(convertQuantity(value, lot.unit, unit)),
                    );
                  }
                  return all[index];
                })[position]
              : splitLotByDemand(
                  lot.quantity,
                  [...consumers.values()],
                  lot.unit,
                )[position];
        return share.gt(0)
          ? [
              {
                id: lot.id,
                ingredientEntryId: lot.ingredientEntryId,
                quantity: share,
                unit: lot.unit,
                sourceFacilityId: lot.sourceFacilityId,
              },
            ]
          : [];
      });
      fresh.push({
        ingredientEntryId: line.ingredientEntryId,
        ingredientName: line.ingredientName,
        perPortion: line.quantityPerPortion,
        unit: line.unit,
        lots: [...lots, ...extra],
      });
    }
    const stockLots = await readPlanningStock(
      tx,
      schoolId,
      deliveryDate,
      stockLines.map((line) => line.ingredientEntryId),
      true,
    );
    const stock: StockLine[] = stockLines.map((line) => ({
      ingredientEntryId: line.ingredientEntryId,
      ingredientName: line.ingredientName,
      perPortion: line.quantityPerPortion,
      unit: line.unit,
      lots: stockLots
        .filter((lot) => lot.ingredientEntryId === line.ingredientEntryId)
        .map((lot) => ({
          id: lot.id,
          ingredientEntryId: lot.ingredientEntryId,
          quantity: new Decimal(lot.availableQuantity).sub(
            lot.reservedQuantity,
          ),
          unit: lot.unit,
          sourceFacilityId: lot.sourceFacilityId ?? null,
        }))
        .filter((lot) => lot.quantity.gt(0)),
    }));
    // Bữa sáng nấu ngay sau Đợt 1: cắt mẫu trong mẻ (fullPlan, specs/batch1-mid-meal), trừ trường nấu riêng
    // đã lập mẻ sớm ở ROUND1_BATCH1 cho NCC lấy thêm mẫu trên lô (specs/batch1-meal-sample-topup).
    const isBatch1Separate = phase === "ROUND1_BATCH1";
    const minimum =
      cutting || fullPlan
        ? new Map(
            fresh.flatMap((line) => {
              const sample = plan.lines.find(
                (row) => row.ingredientEntryId === line.ingredientEntryId,
              );
              return sample
                ? [[line.ingredientEntryId, needIn(sample, line.unit)] as const]
                : [];
            }),
          )
        : undefined;
    const result = planBatchesByLots({
      portions: new Decimal(plan.portions),
      mode,
      fresh,
      stock,
      minimumPerBatch: minimum,
      // Bữa sáng không có Đợt 2 để dùng phần dư: dồn hết vào mẻ.
      absorbLeftovers: round.batchNo === 2 || fullPlan || isBatch1Separate,
    });
    const primaryMeal = plan.members[0].writeMeal;
    if (phase === "ROUND1" && !fullPlan && result.leftovers.length)
      await samples.createLeftovers(
        tx,
        result.leftovers.map((lot) => ({
          supplyRoundId: round.id,
          ...primaryMeal,
          dishId: plan.dishId,
          ingredientLotId: lot.ingredientLotId,
          quantity: lot.quantity,
          unit: lot.unit,
        })),
      );
    const usedLeftovers = new Set(
      result.batches.flatMap((batch) =>
        batch.lots.map((lot) => lot.ingredientLotId),
      ),
    );
    const consumed = leftoverLots
      .filter(({ lot }) => usedLeftovers.has(lot.id))
      .map(({ rowId }) => rowId);
    await samples.releaseLeftovers(tx, consumed, new Date());
    const leftoverIds = new Set(leftoverLots.map(({ lot }) => lot.id));
    const freshEntries = new Set(fresh.map((line) => line.ingredientEntryId));
    const toRows = (lots: readonly PlannedLot[]) =>
      lots.map((lot) => ({
        ingredientLotId: lot.ingredientLotId,
        quantityUsed: lot.quantity.toFixed(3),
        unit: lot.unit,
      }));

    let batchesToCreate = result.batches;
    if (round.batchNo === 2) {
      const r1Rows = await repository.round1BatchesForMealDish(
        tx,
        { menuDayIds: memberMenuIds, mealType: plan.meal.mealType },
        plan.dishId,
      );
      const keyOf = (
        lots: readonly {
          ingredientEntryId: string;
          ingredientLotId: string;
          sourceFacilityId: string | null;
        }[],
      ) =>
        mode === "COMBINE_LOTS"
          ? plan.dishId
          : sourceKey(
              plan.dishId,
              lots.filter((lot) => freshEntries.has(lot.ingredientEntryId)),
              (lotId) =>
                lots.find((lot) => lot.ingredientLotId === lotId)
                  ?.sourceFacilityId ?? null,
            );
      const sourceOf = (lotId: string) =>
        [...roundLots, ...leftoverLots.map(({ lot }) => lot)].find(
          (lot) => lot.id === lotId,
        )?.sourceFacilityId ??
        stockLots.find((lot) => lot.id === lotId)?.sourceFacilityId ??
        null;
      const split = splitRound2(
        result.batches.map((batch) => ({
          dishId: plan.dishId,
          plannedPortions: 0,
          key: keyOf(
            batch.lots.map((lot) => ({
              ...lot,
              sourceFacilityId: sourceOf(lot.ingredientLotId),
            })),
          ),
          lots: [batch],
        })),
        r1Rows.map((batch) => ({
          cookingBatchId: batch.id,
          dishId: plan.dishId,
          status: batch.status,
          key: keyOf(
            batch.cookingBatchLots.map((lot) => ({
              ingredientEntryId:
                lot.IngredientLot.DeliveryItem.ingredientEntryId ?? "",
              ingredientLotId: lot.ingredientLotId,
              sourceFacilityId: lot.IngredientLot.sourceFacilityId,
            })),
          ),
        })),
      );
      for (const part of split.parts) {
        const lots: PlannedLot[] = [];
        let portions = new Decimal(0);
        for (const batch of part.lots) {
          portions = portions.add(batch.plannedPortions);
          for (const lot of batch.lots) {
            const existing = lots.find(
              (row) => row.ingredientLotId === lot.ingredientLotId,
            );
            if (existing)
              existing.quantity = existing.quantity.add(lot.quantity);
            else lots.push({ ...lot });
          }
        }
        await repository.createRoundPart(
          tx,
          {
            supplyRoundId: round.id,
            cookingBatchId: part.cookingBatchId,
            dishId: plan.dishId,
            plannedPortions: portions,
          },
          toRows(lots),
          phase === "ROUND2_COMBINE" ? actorId : null,
        );
      }
      batchesToCreate = split.newBatches.flatMap((batch) => batch.lots);
    }
    if (!batchesToCreate.length) continue;

    const [groupCode] = await reserveFpCodes(tx, "BG", 1);
    const codes = await reserveFpCodes(tx, "CB", batchesToCreate.length);
    const group = await kitchenRepository.createPlanGroup(tx, {
      ...primaryMeal,
      schoolId,
      serviceDate: deliveryDate,
      supplyRoundId: round.id,
      createdByUserId: actorId,
      batchCode: groupCode,
    });
    const created: {
      id: string;
      policy: { fresh: SamplePolicy; stock: SamplePolicy } | null;
    }[] = [];
    // Dòng nối: mỗi lô phục vụ mọi thực đơn của nhóm, suất chia theo suất từng thực đơn.
    const menuShares = splitPortionsMatrix(
      batchesToCreate.map((batch) => new Decimal(batch.plannedPortions)),
      plan.members.map((member) => member.portions),
    );
    const profiles = plan.members.flatMap((member) =>
      (member.menu.WeeklyMenu?.grades ?? []).map(({ gradeId }) => ({
        gradeId,
        lines: member.fallback,
      })),
    );
    for (const [index, batch] of batchesToCreate.entries()) {
      const usesLeftover = batch.lots.some((lot) =>
        leftoverIds.has(lot.ingredientLotId),
      );
      const strategy =
        phase === "ROUND1_NO_FRESH"
          ? "STOCK"
          : isBatch1Separate
            ? "TOP_UP"
            : phase === "ROUND1"
              ? mode === "SEPARATE_BY_LOT" || fullPlan
                ? "CUT"
                : "ROUND2_ORDER"
              : phase === "ROUND2_COMBINE" || usesLeftover
                ? "CUT"
                : "TOP_UP";
      const samplePolicy: { fresh: SamplePolicy; stock: SamplePolicy } | null =
        strategy === "ROUND2_ORDER"
          ? null
          : strategy === "STOCK"
            ? { fresh: "STOCK", stock: "STOCK" }
            : strategy === "TOP_UP"
              ? { fresh: "TOP_UP", stock: "STOCK" }
              : phase === "ROUND1"
                ? { fresh: "CUT", stock: "CUT" }
                : { fresh: "CUT", stock: "STOCK" };
      const status =
        phase === "ROUND1" || phase === "ROUND1_NO_FRESH"
          ? "ROUND1_APPROVED"
          : phase === "ROUND2_COMBINE"
            ? "ROUND2_APPROVED"
            : "PENDING_APPROVAL";
      const child = await kitchenRepository.createPlannedChild(
        tx,
        {
          ...primaryMeal,
          schoolId,
          serviceDate: deliveryDate,
          batchGroupId: group.id,
          batchCode: codes[index],
          batchNumber: index + 1,
          dishId: plan.dishId,
          cookingModeApplied: mode,
          createdByUserId: actorId,
          status,
          supplyBatchNo: round.batchNo,
          sampleStrategy: strategy,
          plannedPortions: batch.plannedPortions,
          dishes: {
            create: {
              dishId: plan.dishId,
              plannedPortions: batch.plannedPortions,
              sampleQuantity: plan.ratio.sampleQuantity,
              sampleRatio: plan.ratio.ratio,
              sampleUnit: plan.unit,
              standardQuantitySnapshot: plan.standard,
              allocationRecipeSnapshot: {
                version: 1,
                profiles,
                fallback: plan.fallback,
              },
            },
          },
        },
        toRows(batch.lots).map((row) => ({ ...row, dishId: plan.dishId })),
        plan.members.map((member, column) => ({
          dishId: plan.dishId,
          ...member.writeMeal,
          plannedPortions: menuShares[index][column],
        })),
      );
      created.push({ id: child.id, policy: samplePolicy });
    }
    for (const batch of created)
      if (batch.policy)
        await applyBatchSample(tx, batch.id, schoolId, batch.policy);
    const cutBatches = created
      .filter((batch) => batch.policy?.fresh === "CUT")
      .map(({ id }) => id);
    const stockBatches = created
      .filter((batch) => batch.policy && batch.policy.fresh !== "CUT")
      .map(({ id }) => id);
    await applyMealSeasoningSample(
      tx,
      plan.meal,
      phase === "ROUND1" ? cutBatches : [],
      "CUT",
    );
    await applyMealSeasoningSample(
      tx,
      plan.meal,
      phase === "ROUND1" || phase === "ROUND1_BATCH1"
        ? stockBatches
        : [...stockBatches, ...cutBatches],
      "STOCK",
    );
  }
  return randomUUID().replaceAll("-", "");
}

/**
 * Món × bữa × nguyên liệu có phần suất Đợt 1 không lớn hơn phần mẫu đã cắt — đúng điều kiện đơn Đợt 1
 * cộng thêm phần mẫu (FR-011, `smallBatchSampleExtras`) — nên phần mẫu đã có trong đơn Đợt 1.
 */
async function smallBatchSampleKeys(
  tx: Tx,
  supplyRoundId: string,
  cutRows: Awaited<ReturnType<typeof samples.cutSampleRows>>,
) {
  const keys = new Set<string>();
  if (!cutRows.length || !tx.cookingBatchLot?.findMany) return keys;
  const totals = new Map<string, { portion: D; sample: D; unit: string }>();
  const entryOf = (row: Pick<(typeof cutRows)[number], "IngredientLot">) =>
    row.IngredientLot.DeliveryItem.ingredientEntryId ??
    row.IngredientLot.DeliveryItem.SupplyRequestItem?.ingredientEntryId;
  const add = (key: string, portion: D, sample: D, unit: string) => {
    const current = totals.get(key);
    if (!current) totals.set(key, { portion, sample, unit });
    else {
      current.portion = current.portion.add(
        convertQuantity(portion, unit, current.unit),
      );
      current.sample = current.sample.add(
        convertQuantity(sample, unit, current.unit),
      );
    }
  };
  const dishes = [...new Set(cutRows.map(({ dishId }) => dishId))];
  const rows = await tx.cookingBatchLot.findMany({
    where: {
      dishId: { in: dishes },
      CookingBatch: {
        BatchGroup: { supplyRoundId },
        status: { notIn: ["CANCELLED"] },
      },
    },
    select: {
      dishId: true,
      quantityUsed: true,
      sampleQuantity: true,
      unit: true,
      CookingBatch: { select: { ...mealCodeSelect } },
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
  });
  for (const row of rows) {
    const entryId = entryOf(row);
    if (!entryId) continue;
    try {
      add(
        `${row.dishId}|${mealCodeOf(row.CookingBatch)}|${entryId}`,
        new Decimal(row.quantityUsed),
        new Decimal(row.sampleQuantity),
        row.unit,
      );
    } catch {
      continue;
    }
  }
  for (const [key, { portion, sample }] of totals)
    if (sample.gt(0) && !portion.gt(sample)) keys.add(key);
  return keys;
}

/**
 * Ghi lại phần bù lưu mẫu của Đợt 1 (V1): Σ phần đã cắt theo nguyên liệu ở mẻ CUT
 * và ở gia vị dùng chung của các bữa trong đợt.
 */
export async function refreshCompensations(
  tx: Tx,
  round1: RoundKey & { id: string },
) {
  const totals: CutTotals = new Map();
  // Bữa sáng (specs/batch1-mid-meal, specs/batch1-meal-sample-topup) không có Đợt 2 để bù mẫu.
  const fullMeals = await loadFullBatch1Meals(tx, round1.schoolId);
  const fullMealIds = await loadFullBatch1MealIds(tx, round1.schoolId);
  const cutRows = await samples.cutSampleRows(tx, round1.id, fullMealIds);
  const preOrdered = await smallBatchSampleKeys(tx, round1.id, cutRows);
  const coveredByOrder = new Set<string>();
  for (const row of cutRows) {
    const entryId =
      row.IngredientLot.DeliveryItem.ingredientEntryId ??
      row.IngredientLot.DeliveryItem.SupplyRequestItem?.ingredientEntryId;
    if (!entryId) continue;
    // FR-011: mẻ quá nhỏ đã được đặt thêm một phần mẫu ở Đợt 1 — không bù phần đó. NCC tách nhiều lô
    // thì mỗi lô một mẫu: các phần mẫu của lô còn lại vẫn bù ở Đợt 2.
    const key = `${row.dishId}|${mealCodeOf(row.CookingBatch)}|${entryId}`;
    if (preOrdered.has(key) && !coveredByOrder.has(key)) {
      coveredByOrder.add(key);
      continue;
    }
    addCut(totals, entryId, row.sampleQuantity, row.unit);
  }
  const occurrences = await repository.occurrences(tx, round1);
  const meals = [
    ...new Map(
      occurrences
        .filter((row) => !fullMeals.has(mealCodeOf(row)))
        .map((row) => [`${row.menuDayId}|${mealCodeOf(row)}`, mealKey(row)]),
    ).values(),
  ];
  const hasCutBatch = await tx.cookingBatch.count({
    where: {
      BatchGroup: { supplyRoundId: round1.id },
      sampleStrategy: "CUT",
      ...(fullMealIds.length ? { schoolMealId: { notIn: fullMealIds } } : {}),
    },
  });
  if (hasCutBatch && meals.length)
    for (const row of await repository.seasoningSamples(tx, meals)) {
      const entryId = row.ingredientLot.DeliveryItem.ingredientEntryId;
      if (entryId) addCut(totals, entryId, row.sampleQuantity, row.unit);
    }
  // Nấu chung (V14): mẻ Đợt 1 chưa lấy mẫu; phần mẫu đồ tươi của mỗi mẻ đặt luôn ở Đợt 2.
  const pending = await tx.cookingBatchDish.findMany({
    where: {
      CookingBatch: {
        BatchGroup: { supplyRoundId: round1.id },
        sampleStrategy: "ROUND2_ORDER",
        status: { notIn: ["CANCELLED", "COMPLETED"] },
      },
    },
    select: {
      sampleRatio: true,
      sampleUnit: true,
      menuDayId: true,
      ...mealCodeSelect,
      Dish: {
        select: {
          dishIngredientEntries: {
            select: {
              ingredientEntryId: true,
              ingredientRole: true,
              requiredQuantity: true,
              unit: true,
              IngredientEntry: {
                select: { wasteRate: true, handlingType: true },
              },
            },
          },
        },
      },
    },
  });
  const unitGroups = await storedSampleUnitGroups(tx, pending);
  for (const batch of pending) {
    if (!batch.sampleRatio) continue;
    const shared = new Set(
      (
        await tx.menuMealSeasoning.findMany({
          where: menuMealCodeWhere({
            menuDayId: batch.menuDayId,
            mealType: mealCodeOf(batch),
          }),
          select: { ingredientEntryId: true },
        })
      ).map(({ ingredientEntryId }) => ingredientEntryId),
    );
    const lines = sampleLines(
      batch.Dish.dishIngredientEntries
        .filter(
          (line) =>
            line.IngredientEntry.handlingType === "DIRECT_USE" &&
            !shared.has(line.ingredientEntryId),
        )
        .map((line) => ({
          ingredientEntryId: line.ingredientEntryId,
          ingredientRole: line.ingredientRole,
          requiredQuantity: line.requiredQuantity,
          unit: line.unit,
          handlingType: line.IngredientEntry.handlingType,
          wasteRate: line.IngredientEntry.wasteRate,
        })),
      batch.sampleRatio,
      batch.sampleUnit
        ? unitGroups.get(normalizedUnitText(batch.sampleUnit))
        : undefined,
    );
    for (const line of lines)
      addCut(totals, line.ingredientEntryId, line.gross, line.unit);
  }
  const kinds = new Map(
    (await samples.entryKinds(tx, [...totals.keys()])).map((row) => [
      row.id,
      row.handlingType,
    ]),
  );
  await samples.replaceCompensations(
    tx,
    round1.id,
    [...totals].map(([ingredientEntryId, total]) => ({
      ingredientEntryId,
      kind: kinds.get(ingredientEntryId) === "DIRECT_USE" ? "FRESH" : "STOCK",
      sampleQuantity: total.quantity.toDecimalPlaces(3, Decimal.ROUND_UP),
      unit: total.unit,
    })),
  );
}
