import { applySampleTopUp } from "../supplier-order/auto-top-up";
import { kitchenRepository } from "../kitchen/kitchen.repository";
import {
  isLegacyMealCode,
  mealCodeOf,
  mealCodeSelect,
  schoolMealForWrite,
} from "../../utils/school-meal-code";
import { Prisma, type PrismaClient } from "../../generated/prisma/client";
import type { AuthPrincipal } from "../../types/auth";
import { ROLES } from "../../constants/roles";
import {
  assertPermission,
  withSchoolTransaction,
} from "../../utils/authorization";
import { getPrisma } from "../../utils/database";
import {
  checkMealSeasoningStock,
  checkReservedStock,
  readPlanningStock,
  reservedQuantities,
} from "../kitchen/kitchen.service";
import { HttpError } from "../../utils/http-error";
import {
  attendanceMealGroup,
  batch1MealDishIds,
  mealAttendanceDeadline,
} from "../school-time-window/batch1-meal";
import { mealAttendanceRepository } from "../meal-attendance/meal-attendance.repository";
import { evaluateBatch2Skip } from "../supply-order/fresh-demand.service";
import {
  loadFullBatch1MealIds,
  loadFullBatch1Meals,
} from "../supply-order/batch1-full-meals";
import {
  applyBatchSample,
  applyMealSeasoningSample,
  planRoundDish,
  refreshCompensations,
  round2MenuPortions,
  type RoundPhase,
} from "./round-dish-planning";
import {
  roundSampleRepository as samples,
  supplyRoundRepository as repository,
  type RoundKey,
  type RoundMeal,
  type RoundOccurrence,
  type RoundRequest,
} from "./supply-round.repository";
import { convertQuantity } from "../../utils/quantity-conversion";
import { vietnamToday } from "../../utils/date-time";
import { newRoundEvents, type RoundEvents } from "./round-events";
import { notifyRoundEvents } from "./supply-round-notification";

export { newRoundEvents, type RoundEvents };
import type {
  RoundApprovalDTO,
  RoundDishParamsDTO,
  RoundQueryDTO,
} from "./supply-round.request.dto";
import type {
  RoundSampleGroupDTO,
  RoundSampleLineDTO,
  SupplyRoundResponseDTO,
} from "./supply-round.response.dto";

type Tx = Prisma.TransactionClient;
type Round = NonNullable<Awaited<ReturnType<typeof repository.findByKey>>>;
const VIEW = "cooking_plan.view";
const APPROVE = "cooking_plan.approve";
const transactionOptions = { timeout: 30000 };

function schoolScope(principal: AuthPrincipal, permission: string) {
  assertPermission(principal, permission);
  if (
    principal.orgType !== "SCHOOL" ||
    !principal.schoolId ||
    (permission === APPROVE && principal.role !== ROLES.INGREDIENT_MANAGEMENT)
  )
    throw new HttpError(
      403,
      "Không có quyền thao tác với kế hoạch mẻ của trường",
    );
  return principal.schoolId;
}

function groupOccurrences(occurrences: RoundOccurrence[]) {
  const groups = new Map<string, RoundOccurrence[]>();
  for (const row of occurrences) {
    const list = groups.get(row.dishId) ?? [];
    list.push(row);
    groups.set(row.dishId, list);
  }
  return groups;
}

function usesRequest(occurrence: RoundOccurrence, request: RoundRequest) {
  const entries = new Set(
    occurrence.Dish.dishIngredientEntries.map(
      ({ ingredientEntryId }) => ingredientEntryId,
    ),
  );
  return request.supplyRequestItems.some(
    ({ ingredientEntryId, IngredientEntry }) =>
      IngredientEntry.handlingType === "DIRECT_USE" &&
      entries.has(ingredientEntryId),
  );
}

async function batch1DishesOf(
  tx: Tx,
  schoolId: string,
  occurrences: readonly RoundOccurrence[],
) {
  const meals = await loadFullBatch1Meals(tx, schoolId);
  return batch1MealDishIds(
    occurrences.map((row) => ({
      dishId: row.dishId,
      mealType: mealCodeOf(row),
    })),
    meals,
  );
}

function isDeclared(request: RoundRequest) {
  return (
    ["ACCEPTED", "IN_PROGRESS", "COMPLETED"].includes(request.status) &&
    request.deliveries.length === 1 &&
    (request.deliveries[0].preparationStage !== null ||
      request.deliveries[0].status === "RECEIVED")
  );
}

/** Kho chỉ duyệt/lập lại kế hoạch của đợt có ngày giao là hôm nay (BUG-2 mục 4). */
export function isRoundActionable(deliveryDate: Date, now: Date = new Date()) {
  return deliveryDate.getTime() === vietnamToday(now).getTime();
}

/** Ngày giao đã qua: chỉ xem lại, không tự lập kế hoạch nữa (specs/weekly-delivery-day-edit FR-E001). */
export function isRoundPast(deliveryDate: Date, now: Date = new Date()) {
  return deliveryDate.getTime() < vietnamToday(now).getTime();
}

const NOT_ACTIONABLE_MESSAGE = "Chỉ xử lý kế hoạch của đợt giao hôm nay.";

export type WaitingStage = "DECLARE" | "DELIVER" | "RECEIVE" | "PLANNING";
const WAITING_ORDER: readonly WaitingStage[] = [
  "DECLARE",
  "DELIVER",
  "RECEIVE",
  "PLANNING",
];

/**
 * Giai đoạn đang chờ của một đơn với món còn `WAITING_SUPPLIERS` (BUG-2 mục 2).
 * Đợt 2 nấu riêng chỉ chờ NCC khai báo lô; Đợt 1 và Đợt 2 nấu chung chờ nhận đủ hàng.
 * `null` = đơn đã xong phần của NCC/kho, món chỉ còn chờ hệ thống lập mẻ.
 */
export function requestWaitingStage(
  request: Pick<RoundRequest, "status" | "deliveries">,
  separateRound2: boolean,
): Exclude<WaitingStage, "PLANNING"> | null {
  if (separateRound2)
    return isDeclared(request as RoundRequest) ? null : "DECLARE";
  const [delivery] = request.deliveries;
  if (
    !["ACCEPTED", "IN_PROGRESS", "COMPLETED"].includes(request.status) ||
    !delivery
  )
    return "DECLARE";
  if (request.deliveries.every(({ status }) => status === "RECEIVED"))
    return null;
  return request.deliveries.some(({ status }) =>
    ["PREPARING", "IN_TRANSIT", "CREATED"].includes(status),
  )
    ? "DELIVER"
    : "RECEIVE";
}

/** Giai đoạn chờ sớm nhất của món và các NCC đang ở giai đoạn đó. */
export function dishWaiting(
  stages: readonly {
    supplierName: string;
    stage: Exclude<WaitingStage, "PLANNING"> | null;
  }[],
): { waitingStage: WaitingStage; waitingSuppliers: string[] } {
  const pending = stages.filter((row) => row.stage !== null);
  if (!pending.length)
    return { waitingStage: "PLANNING", waitingSuppliers: [] };
  const waitingStage = WAITING_ORDER.find((stage) =>
    pending.some((row) => row.stage === stage),
  )!;
  return {
    waitingStage,
    waitingSuppliers: [
      ...new Set(
        pending
          .filter((row) => row.stage === waitingStage)
          .map((row) => row.supplierName),
      ),
    ],
  };
}

function waitingRequests(
  occurrence: RoundOccurrence,
  requests: RoundRequest[],
) {
  return requests.filter(
    (request) => usesRequest(occurrence, request) && !isDeclared(request),
  );
}

/**
 * Giai đoạn kế tiếp của chuyến Đợt 2 nấu riêng theo trạng thái các món dùng hàng của chuyến.
 * Chuyến không gắn món nào chỉ đi tiếp khi mọi món của đợt đã duyệt; chuyến có lượng
 * lấy thêm dừng ở bước NCC xác nhận bổ sung lưu mẫu.
 */
export function nextPreparationStage(
  states: readonly (string | undefined)[],
  roundStates: readonly (string | undefined)[],
): "PENDING_WAREHOUSE" | "TOP_UP_PENDING" | "READY_TO_DISPATCH" | null {
  const relevant = states.length ? states : roundStates;
  // TASK-30: không còn bước NCC xác nhận lấy thêm; phần lưu mẫu được cộng tự động khi sẵn sàng giao.
  if (relevant.length && relevant.every((state) => state === "APPROVED"))
    return "READY_TO_DISPATCH";
  return states.some(
    (state) => state === "PENDING_WAREHOUSE" || state === "APPROVED",
  )
    ? "PENDING_WAREHOUSE"
    : null;
}

/** Kho duyệt hoặc hệ thống tự duyệt một món cần xác nhận bổ sung mẫu: duyệt phần gộp, mẻ mới và kế hoạch của món. */
async function approveDishPlan(
  tx: Tx,
  roundId: string,
  dishId: string,
  actorId: string,
  targetStatus: "ROUND1_APPROVED" | "ROUND2_APPROVED" = "ROUND2_APPROVED",
  planVersion?: string,
) {
  await repository.approveParts(tx, roundId, dishId, actorId);
  await repository.approveBatches(tx, roundId, dishId, targetStatus);
  await repository.updatePlan(tx, roundId, dishId, {
    status: "APPROVED",
    ...(planVersion !== undefined ? { planVersion, failureMessage: null } : {}),
    approvedAt: new Date(),
    approvedByUserId: actorId,
  });
}

async function refreshRoundStatus(tx: Tx, round: Round, canBeReady = true) {
  const plans = await repository.plans(tx, round.id);
  const status =
    canBeReady &&
    plans.length &&
    plans.every((plan) => plan.status === "APPROVED")
      ? "READY"
      : plans.some((plan) => plan.status !== "WAITING_SUPPLIERS")
        ? "IN_REVIEW"
        : "COLLECTING";
  if (status !== round.status)
    await repository.updateRoundStatus(tx, round.id, status);
  return status;
}

/** Đợt 2 nấu riêng và đơn Đợt 1 có món bữa Đợt 1 (nấu riêng) có giai đoạn chuẩn bị của chuyến. */
async function refreshStages(
  tx: Tx,
  round: Round,
  requests: RoundRequest[],
  dishes: Map<string, RoundOccurrence[]>,
  actorId: string,
  events?: RoundEvents,
) {
  const hasStagedBatch1 =
    round.batchNo === 1 &&
    requests.some((request) =>
      request.deliveries.some((delivery) => delivery.preparationStage !== null),
    );
  if (round.batchNo === 2 || hasStagedBatch1) {
    const plans = await repository.plans(tx, round.id);
    const statusFor = new Map(plans.map((plan) => [plan.dishId, plan.status]));
    // Cùng định nghĩa "lấy thêm" với danh sách lô của NCC (top-up.ts): chỉ chuyến có lượng
    // NCC phải giao thêm mới dừng ở bước xác nhận bổ sung lưu mẫu.
    const topUpDeliveries = new Set(
      (await repository.topUpLines(tx, round)).map(
        (line) => line.IngredientLot.DeliveryItem.deliveryId,
      ),
    );
    const batch1Dishes = hasStagedBatch1
      ? await batch1DishesOf(tx, round.schoolId, [...dishes.values()].flat())
      : null;
    const relevantDishes = batch1Dishes
      ? [...dishes.values()].filter(([dish]) => batch1Dishes.has(dish.dishId))
      : [...dishes.values()];
    const roundStates = relevantDishes.map(([dish]) =>
      statusFor.get(dish.dishId),
    );
    for (const request of requests) {
      const delivery = request.deliveries[0];
      if (
        !delivery?.preparationStage ||
        delivery.status !== "PREPARING" ||
        delivery.preparationStage === "READY_TO_DISPATCH"
      )
        continue;
      const states = relevantDishes
        .filter(([dish]) => usesRequest(dish, request))
        .map(([dish]) => statusFor.get(dish.dishId));
      const next = nextPreparationStage(states, roundStates);
      if (!next || next === delivery.preparationStage) continue;
      if (next === "READY_TO_DISPATCH") {
        // Chuyến cũ đang dừng ở TOP_UP_PENDING cũng đi qua đây và được cộng phần lưu mẫu.
        if (await applySampleTopUp(tx, delivery.id, new Date(), actorId))
          events?.stageChanges.push({
            deliveryId: delivery.id,
            from: delivery.preparationStage,
            to: next,
            topUp: topUpDeliveries.has(delivery.id),
          });
        continue;
      }
      const changed = await repository.setStage(tx, delivery.id, next);
      if (changed.count)
        events?.stageChanges.push({
          deliveryId: delivery.id,
          from: delivery.preparationStage,
          to: next,
        });
    }
  }
  await refreshRoundStatus(tx, round);
}

async function phaseFor(tx: Tx, round: Round): Promise<RoundPhase> {
  const mode = await samples.cookingMode(tx, round.schoolId);
  if (round.batchNo === 2)
    return mode === "COMBINE_LOTS" ? "ROUND2_COMBINE" : "ROUND2_SEPARATE";
  const requests = await repository.requests(tx, round);
  return requests.length ? "ROUND1" : "ROUND1_NO_FRESH";
}

function hasFreshIngredients(occurrences: readonly RoundOccurrence[]) {
  return occurrences.some(({ Dish }) =>
    Dish.dishIngredientEntries.some(
      ({ IngredientEntry }) => IngredientEntry.handlingType === "DIRECT_USE",
    ),
  );
}

/** Nhóm A lập mẻ sau hạn và khi chốt đủ. Nhóm B lập mẻ khi chốt đủ. */
async function noFreshPlanningScope(
  tx: Tx,
  key: RoundKey,
  occurrences: readonly RoundOccurrence[],
  now: Date,
) {
  const { schoolId, deliveryDate } = key;
  const [meals, milestones, attendance] = await Promise.all([
    mealAttendanceRepository.findActiveMeals(tx, schoolId),
    mealAttendanceRepository.findAttendanceMilestones(tx, schoolId),
    samples.attendanceByMeal(tx, schoolId, deliveryDate),
  ]);
  const groups = new Map(
    meals.map((meal) => [
      meal.code,
      attendanceMealGroup(meal.servingStart, milestones),
    ]),
  );
  const groupFor = (code: string) => groups.get(code);
  const pendingGroups = new Set([...attendance.pendingMeals].map(groupFor));
  const deadlineA = mealAttendanceDeadline(deliveryDate, "A", milestones);
  const deadlineB = mealAttendanceDeadline(deliveryDate, "B", milestones);
  const available = occurrences.filter((occ) => {
    const group = groupFor(mealCodeOf(occ));
    return (
      group !== undefined &&
      !pendingGroups.has(group) &&
      (group === "B" || (deadlineA !== null && now > deadlineA))
    );
  });
  const groupBCanResubmit =
    deadlineB !== null &&
    now <= deadlineB &&
    occurrences.some((occ) => groupFor(mealCodeOf(occ)) === "B");
  return {
    occurrences: available,
    mealCodes: new Set(available.map(mealCodeOf)),
    // Bữa B có 0 suất không có mẻ để khóa gửi lại. Chờ hết hạn rồi mới kết thúc đợt.
    allMealsReady:
      !groupBCanResubmit &&
      available.length === occurrences.length &&
      attendance.pending.length === 0,
  };
}

type NoFreshPlanningScope = Awaited<ReturnType<typeof noFreshPlanningScope>>;

async function planOne(
  tx: Tx,
  round: Round,
  dishId: string,
  actorId: string,
  requested: boolean,
  phase: RoundPhase,
  events?: RoundEvents,
  dry?: NoFreshPlanningScope,
) {
  const requests = await repository.requests(tx, round);
  const occurrences = groupOccurrences(await repository.occurrences(tx, round));
  const matching = occurrences
    .get(dishId)
    ?.filter((occ) => !dry || dry.mealCodes.has(mealCodeOf(occ)));
  const state = (await repository.plans(tx, round.id)).find(
    (plan) => plan.dishId === dishId,
  );
  if (!matching?.length || !state) {
    if (requested)
      throw new HttpError(404, "Không tìm thấy món trong đợt giao");
    return;
  }
  if (
    state.status !== "WAITING_SUPPLIERS" &&
    state.status !== "REPLAN_REQUIRED" &&
    !(requested && state.status === "PLAN_FAILED") &&
    !(dry && !requested && state.status === "APPROVED")
  ) {
    if (requested)
      throw new HttpError(
        409,
        "Trạng thái món không cho phép lập lại kế hoạch",
      );
    return;
  }
  if (
    phase === "ROUND1" &&
    (await samples.cookingMode(tx, round.schoolId)) === "SEPARATE_BY_LOT"
  ) {
    const batch1Meals = await loadFullBatch1Meals(tx, round.schoolId);
    const allInBatch1 = matching.every((occ) =>
      batch1Meals.has(mealCodeOf(occ)),
    );
    if (allInBatch1 && (await samples.hasRoundDishBatch(tx, round.id, dishId)))
      return;
  }
  if (
    (phase === "ROUND2_SEPARATE" || phase === "ROUND1_BATCH1") &&
    waitingRequests(matching[0], requests).length
  ) {
    if (requested)
      throw new HttpError(409, "Chưa đủ nhà cung cấp khai báo lô cho món");
    return;
  }
  await repository.beginDish(tx);
  try {
    if (phase === "ROUND2_SEPARATE") {
      const round1 = await repository.findByKey(tx, { ...round, batchNo: 1 });
      await samples.resetRound2Dish(tx, round.id, round1?.id ?? null, dishId);
    } else if (phase === "ROUND1_BATCH1") {
      await samples.resetRound1Dish(tx, round.id, dishId);
    }
    const planVersion = await planRoundDish(
      tx,
      round,
      matching,
      actorId,
      phase,
    );
    if (phase !== "ROUND2_SEPARATE" && phase !== "ROUND1_BATCH1") {
      // Đợt 1 phần thường và Đợt 2 nấu chung tự động, kho không duyệt (V12, V14).
      if (planVersion || state.status !== "APPROVED")
        await repository.updatePlan(tx, round.id, dishId, {
          status: "APPROVED",
          planVersion,
          failureMessage: null,
          approvedAt: new Date(),
          approvedByUserId: actorId,
        });
    } else {
      // Mọi món tự duyệt, kể cả món cần NCC lấy thêm nguyên liệu để lưu mẫu: BQL nguyên liệu không còn phải duyệt
      // từng món (BUG-2 mục 3.Q; specs/foodprint-updates mục 5). Lượng lấy thêm hiện trong số lượng đặt.
      await approveDishPlan(
        tx,
        round.id,
        dishId,
        actorId,
        phase === "ROUND1_BATCH1" ? "ROUND1_APPROVED" : "ROUND2_APPROVED",
        planVersion ?? undefined,
      );
    }
  } catch (error) {
    await repository.rollbackDish(tx);
    if (!(error instanceof HttpError))
      console.warn("Supply round planning failed", {
        dishId,
        name: error instanceof Error ? error.name : "unknown",
      });
    await repository.updatePlan(tx, round.id, dishId, {
      status: "PLAN_FAILED",
      planVersion: null,
      failureMessage:
        error instanceof HttpError
          ? error.message
          : "Không thể lập mẻ cho món. Vui lòng thử lại.",
      approvedAt: null,
      approvedByUserId: null,
    });
  }
  await repository.releaseDish(tx);
  if (dry) return;
  // Món còn "chờ kho duyệt" từ trước khi bỏ bước duyệt: tự duyệt để nhà cung cấp không bị kẹt ở bước xác nhận.
  for (const plan of (await repository.plans(tx, round.id)).filter(
    ({ status }) => status === "PENDING_WAREHOUSE",
  ))
    await approveDishPlan(
      tx,
      round.id,
      plan.dishId,
      actorId,
      round.batchNo === 1 ? "ROUND1_APPROVED" : "ROUND2_APPROVED",
    );
  await refreshStages(tx, round, requests, occurrences, actorId, events);
}

/** Đợt 1 xong lập mẻ: ghi phần bù (chỉ khi Đợt 2 chưa có đơn, V7 khóa phần bù đã đặt). */
async function afterRound1Planned(tx: Tx, round: Round) {
  const second = { ...round, batchNo: 2 };
  if (!(await repository.requests(tx, second)).length)
    await refreshCompensations(tx, round);
}

async function finishNoFreshPlanning(
  tx: Tx,
  round: Round,
  scope: NoFreshPlanningScope,
  at: Date,
) {
  const plans = await repository.plans(tx, round.id);
  const approved = new Set(
    plans
      .filter((plan) => plan.status === "APPROVED")
      .map(({ dishId }) => dishId),
  );
  const waitingMeals = new Set(
    scope.occurrences
      .filter(({ dishId }) => !approved.has(dishId))
      .map(mealCodeOf),
  );
  const ready = (await repository.readyBatches(tx, [round.id])).filter(
    (batch) =>
      batch.status === "ROUND1_APPROVED" &&
      scope.mealCodes.has(mealCodeOf(batch)) &&
      !waitingMeals.has(mealCodeOf(batch)),
  );
  for (const batch of ready) {
    await checkReservedStock(tx, batch, round.schoolId);
    await checkMealSeasoningStock(
      tx,
      { menuDayId: batch.menuDayId, mealType: mealCodeOf(batch) },
      round.schoolId,
    );
  }
  if (ready.length)
    await repository.confirmBatches(
      tx,
      ready.map(({ id }) => id),
      at,
    );
  if ((await refreshRoundStatus(tx, round, scope.allMealsReady)) !== "READY")
    return;
  const second = { ...round, batchNo: 2 };
  await repository.lock(tx, second);
  // V34: chỉ kết luận Đợt 2 khi toàn bộ các nhóm đã đóng và lập mẻ xong.
  if (!(await repository.findByKey(tx, second)))
    await repository.markNotNeeded(tx, second, at);
}

/**
 * Lập lại / duyệt Đợt 2 xong thì chốt lô của ngày như khi nhận hàng (finalizeReceivedDay qua afterDayProgress).
 * Trước đây chỉ chạy khi nhận hàng: ngày đã nhận đủ hàng mà Đợt 2 lập lại thành công thì lô kẹt ở "Đã duyệt Đợt 1".
 */
async function finalizeAfterRound2(key: RoundKey | null, actorId: string) {
  if (!key || key.batchNo !== 2) return;
  await supplyRoundService.afterDayProgress({
    schoolId: key.schoolId,
    deliveryDate: key.deliveryDate,
    actorId,
  });
}

async function reconcile(
  key: RoundKey,
  actorId: string,
  options: {
    phase: RoundPhase;
    events?: RoundEvents;
    database?: PrismaClient;
    clock?: () => Date;
  },
) {
  const { phase, events, clock = () => new Date() } = options;
  const database = options.database ?? (await getPrisma());
  const queue = await database.$transaction(async (tx) => {
    if (phase === "ROUND1_NO_FRESH")
      await mealAttendanceRepository.lockSchool(tx, key.schoolId);
    await repository.lock(tx, key);
    const existing = await repository.findByKey(tx, key);
    if (existing?.status === "CLOSED" || existing?.status === "NOT_NEEDED")
      return null;
    const at = clock();
    const allOccurrences = await repository.occurrences(tx, key);
    if (
      phase === "ROUND1_NO_FRESH" &&
      (hasFreshIngredients(allOccurrences) ||
        (await mealAttendanceRepository.hasActiveFreshRequests(
          tx,
          key.schoolId,
          key.deliveryDate,
        )))
    )
      return null;
    const dry =
      phase === "ROUND1_NO_FRESH"
        ? await noFreshPlanningScope(tx, key, allOccurrences, at)
        : undefined;
    if (dry && (!dry.occurrences.length || existing?.status === "READY"))
      return null;
    const round = existing ?? (await repository.create(tx, key));
    const allIds = [...new Set(allOccurrences.map(({ dishId }) => dishId))];
    await repository.ensurePlans(tx, round.id, allIds);
    let ids = allIds;
    if (phase === "ROUND1_BATCH1") {
      const batch1Dishes = await batch1DishesOf(
        tx,
        key.schoolId,
        allOccurrences,
      );
      ids = allIds.filter((id) => batch1Dishes.has(id));
    } else if (dry) {
      ids = [...new Set(dry.occurrences.map(({ dishId }) => dishId))];
    }
    if (!ids.length) return null;
    return {
      roundId: round.id,
      ids,
      dry,
      at,
    };
  }, transactionOptions);
  if (!queue) return;
  for (const dishId of queue.ids) {
    await database.$transaction(async (tx) => {
      if (queue.dry)
        await mealAttendanceRepository.lockSchool(tx, key.schoolId);
      await repository.lock(tx, key);
      const round = await repository.findById(tx, key.schoolId, queue.roundId);
      if (!round || round.status === "CLOSED" || round.status === "NOT_NEEDED")
        return;
      if (queue.dry && round.status === "READY") return;
      await planOne(
        tx,
        round,
        dishId,
        actorId,
        false,
        phase,
        events,
        queue.dry,
      );
    }, transactionOptions);
  }
  if (key.batchNo === 1)
    await database.$transaction(async (tx) => {
      if (queue.dry)
        await mealAttendanceRepository.lockSchool(tx, key.schoolId);
      await repository.lock(tx, key);
      const round = await repository.findById(tx, key.schoolId, queue.roundId);
      if (!round) return;
      if (queue.dry) {
        if (round.status !== "READY" && round.status !== "CLOSED")
          await finishNoFreshPlanning(tx, round, queue.dry, queue.at);
      } else if (phase === "ROUND1_BATCH1")
        await supplyRoundService.confirmFullMeals(
          tx,
          key.schoolId,
          key.deliveryDate,
          new Date(),
        );
      else await afterRound1Planned(tx, round);
    }, transactionOptions);
}

/** Ghi log có ngữ cảnh khi bước tự động của đợt giao lỗi (gọi sau commit nên không chặn thao tác gốc). */
export function logSupplyRoundHookFailure(
  hook: string,
  key: { schoolId: string; deliveryDate: Date },
  error: unknown,
) {
  console.warn(`Supply round hook failed (${hook})`, {
    schoolId: key.schoolId,
    deliveryDate: key.deliveryDate.toISOString().slice(0, 10),
    name: error instanceof Error ? error.name : "unknown",
    message: error instanceof Error ? error.message : String(error),
  });
}

/** Mọi chuyến của các đơn đồ tươi trong đợt đã nhận (có ít nhất một đơn). */
function allReceived(requests: RoundRequest[]) {
  return (
    requests.length > 0 &&
    requests.every(
      ({ deliveries }) =>
        deliveries.length > 0 &&
        deliveries.every(({ status }) => status === "RECEIVED"),
    )
  );
}

/**
 * Đợt 2 đã có hàng: trả lại phần đồ khô và gia vị đã cắt ở Đợt 1 bằng tồn kho (V9, V16).
 * Phần đồ tươi đã nằm trong lượng đặt Đợt 2 (V5, V18).
 */
async function restoreStockCompensations(tx: Tx, round1: Round) {
  const compensations = (await samples.compensations(tx, round1.id)).filter(
    (row) => row.kind === "STOCK",
  );
  if (!compensations.length) return;
  // Mẫu đã cắt của bữa sáng (specs/batch1-mid-meal) không được bù ở Đợt 2: không trả lại vào mẻ đó.
  const fullMeals = await loadFullBatch1Meals(tx, round1.schoolId);
  const rows = await samples.cutSampleRows(
    tx,
    round1.id,
    await loadFullBatch1MealIds(tx, round1.schoolId),
  );
  const occurrences = (await repository.occurrences(tx, round1)).filter(
    (row) => !fullMeals.has(mealCodeOf(row)),
  );
  const meals = [
    ...new Map(
      occurrences.map((row) => {
        const mealType = mealCodeOf(row);
        return [
          `${row.menuDayId}|${mealType}`,
          { menuDayId: row.menuDayId, mealType },
        ];
      }),
    ).values(),
  ];
  let schoolMeals:
    Awaited<ReturnType<typeof kitchenRepository.findSchoolMeals>> | undefined;
  const EPS = new Prisma.Decimal("0.0005");
  const freeOf = async (lotId: string) => {
    const lot = await tx.ingredientLot.findUniqueOrThrow({
      where: { id: lotId },
      select: { id: true, unit: true, availableQuantity: true },
    });
    return {
      unit: lot.unit,
      free: lot.availableQuantity
        .sub(await reservedQuantitiesFor(tx, lot))
        .toDecimalPlaces(3, Prisma.Decimal.ROUND_DOWN),
    };
  };
  /**
   * Trả `want` (đơn vị `unit`) vào nơi đã cắt: ưu tiên đúng lô cũ, hết chỗ thì lô khác cùng nguyên liệu.
   * Trả về lượng đã trả được (đơn vị `unit`).
   */
  const restore = async (
    entryId: string,
    unit: string,
    want: Prisma.Decimal,
    lotId: string,
    addSame: (quantity: Prisma.Decimal) => Promise<unknown>,
    addOther: (
      lot: { id: string; unit: string },
      quantity: Prisma.Decimal,
    ) => Promise<unknown>,
  ) => {
    let rest = want;
    const same = await freeOf(lotId);
    const sameTake = Prisma.Decimal.min(
      convertQuantity(same.free, same.unit, unit).toDecimalPlaces(
        3,
        Prisma.Decimal.ROUND_DOWN,
      ),
      rest,
    );
    if (sameTake.gt(0)) {
      await addSame(sameTake);
      rest = rest.sub(sameTake);
    }
    if (rest.gt(EPS))
      for (const lot of await readPlanningStock(
        tx,
        round1.schoolId,
        round1.deliveryDate,
        [entryId],
        true,
      )) {
        if (!rest.gt(EPS)) break;
        if (lot.id === lotId) continue;
        const free = new Prisma.Decimal(lot.availableQuantity)
          .sub(lot.reservedQuantity)
          .toDecimalPlaces(3, Prisma.Decimal.ROUND_DOWN);
        const amount = Prisma.Decimal.min(
          free,
          convertQuantity(rest, unit, lot.unit).toDecimalPlaces(
            3,
            Prisma.Decimal.ROUND_UP,
          ),
        );
        if (!amount.gt(0)) continue;
        await addOther(lot, amount);
        rest = rest.sub(convertQuantity(amount, lot.unit, unit));
      }
    return want.sub(Prisma.Decimal.max(rest, 0));
  };
  for (const compensation of compensations) {
    const entryId = compensation.ingredientEntryId;
    let remaining = compensation.sampleQuantity;
    // 1) Mỗi mẻ đã cắt được bù đúng phần của mình.
    for (const row of rows) {
      if (!remaining.gt(EPS)) break;
      const rowEntry =
        row.IngredientLot.DeliveryItem.ingredientEntryId ??
        row.IngredientLot.DeliveryItem.SupplyRequestItem?.ingredientEntryId;
      if (rowEntry !== entryId) continue;
      const want = Prisma.Decimal.min(
        row.sampleQuantity,
        convertQuantity(remaining, compensation.unit, row.unit),
      );
      const batchKey = {
        cookingBatchId: row.cookingBatchId,
        dishId: row.dishId,
      };
      const restored = await restore(
        entryId,
        row.unit,
        want,
        row.ingredientLotId,
        (quantity) =>
          tx.cookingBatchLot.update({
            where: {
              cookingBatchId_dishId_ingredientLotId: {
                ...batchKey,
                ingredientLotId: row.ingredientLotId,
              },
            },
            data: { quantityUsed: { increment: quantity } },
          }),
        (lot, quantity) =>
          tx.cookingBatchLot.upsert({
            where: {
              cookingBatchId_dishId_ingredientLotId: {
                ...batchKey,
                ingredientLotId: lot.id,
              },
            },
            create: {
              ...batchKey,
              ingredientLotId: lot.id,
              quantityUsed: quantity,
              unit: lot.unit,
            },
            update: { quantityUsed: { increment: quantity } },
          }),
      );
      remaining = remaining.sub(
        convertQuantity(restored, row.unit, compensation.unit),
      );
    }
    // 2) Phần còn lại là gia vị dùng chung đã cắt ở các bữa.
    for (const meal of meals)
      for (const row of await repository.seasoningLots(tx, meal)) {
        if (!remaining.gt(EPS)) break;
        if (row.ingredientEntryId !== entryId || !row.sampleQuantity.gt(0))
          continue;
        const want = Prisma.Decimal.min(
          row.sampleQuantity,
          convertQuantity(remaining, compensation.unit, row.unit),
        );
        const restored = await restore(
          entryId,
          row.unit,
          want,
          row.ingredientLotId,
          (quantity) =>
            tx.menuMealSeasoningLot.update({
              where: { id: row.id },
              data: { quantityUsed: { increment: quantity } },
            }),
          async (lot, quantity) => {
            if (!row.schoolMealId)
              schoolMeals ??= await kitchenRepository.findSchoolMeals(
                tx,
                round1.schoolId,
              );
            const writeMeal = schoolMealForWrite(
              row.schoolMealId ??
                schoolMeals?.find(({ code }) => code === meal.mealType)?.id,
            );
            return tx.menuMealSeasoningLot.upsert({
              where: {
                menuDayId_schoolMealId_ingredientEntryId_ingredientLotId: {
                  menuDayId: meal.menuDayId,
                  schoolMealId: writeMeal.schoolMealId,
                  ingredientEntryId: entryId,
                  ingredientLotId: lot.id,
                },
              },
              create: {
                menuDayId: meal.menuDayId,
                ...writeMeal,
                ingredientEntryId: entryId,
                ingredientLotId: lot.id,
                quantityUsed: quantity,
                unit: lot.unit,
                plannedPortions: row.plannedPortions,
              },
              update: { quantityUsed: { increment: quantity } },
            });
          },
        );
        remaining = remaining.sub(
          convertQuantity(restored, row.unit, compensation.unit),
        );
      }
    if (remaining.gt(EPS)) {
      const entry = await tx.ingredientEntry.findUnique({
        where: { id: entryId },
        select: { Ingredient: { select: { name: true } } },
      });
      throw new HttpError(
        409,
        `Kho không đủ ${entry?.Ingredient.name ?? "đồ khô/gia vị"} để bù phần lưu mẫu của Đợt 1 (thiếu ${remaining.toDecimalPlaces(3).toString()} ${compensation.unit}); cần nhập thêm trước khi nấu`,
      );
    }
  }
}

async function reservedQuantitiesFor(
  tx: Tx,
  lot: { id: string; unit: string },
) {
  return (await reservedQuantities(tx, [lot])).get(lot.id)!;
}

async function view(tx: Tx, key: RoundKey): Promise<SupplyRoundResponseDTO> {
  const round = await repository.findByKey(tx, key);
  const requests = await repository.requests(tx, key);
  const occurrences = await repository.occurrences(tx, key);
  const matching = groupOccurrences(occurrences);
  const plans = round ? await repository.plans(tx, round.id) : [];
  const first = new Map(plans.map((plan) => [plan.dishId, plan]));
  const topUps = new Map<string, RoundSampleGroupDTO>();
  const fromStock = new Map<string, RoundSampleGroupDTO>();
  const activeDeliveries = new Set(
    requests.flatMap((request) => request.deliveries.map(({ id }) => id)),
  );
  const add = (
    lot: Awaited<
      ReturnType<typeof repository.batchSamples>
    >[number]["IngredientLot"],
    detail: Omit<RoundSampleLineDTO, "lotId" | "lotCode" | "source">,
  ) => {
    const item = lot.DeliveryItem;
    const incoming = activeDeliveries.has(item.Delivery.id);
    const supplier = incoming ? item.Delivery.Supplier : null;
    const bucket = incoming ? topUps : fromStock;
    const ingredientName =
      item.IngredientEntry?.Ingredient.name ??
      item.ingredientNameSnapshot ??
      "Nguyên liệu";
    const groupKey = JSON.stringify([
      item.ingredientEntryId ?? ingredientName,
      supplier?.id,
      detail.unit,
    ]);
    const group = bucket.get(groupKey) ?? {
      ingredientName,
      supplierName: supplier?.name ?? null,
      totalQuantity: "0",
      unit: detail.unit,
      lines: [],
    };
    group.totalQuantity = new Prisma.Decimal(group.totalQuantity)
      .add(detail.quantity)
      .toString();
    group.lines.push({
      ...detail,
      lotId: lot.id,
      lotCode: lot.lotCode,
      source: item.sourceFacilityNameSnapshot,
    });
    bucket.set(groupKey, group);
  };
  const cookingMode = await samples.cookingMode(tx, key.schoolId);
  const separateRound2 = key.batchNo === 2 && cookingMode === "SEPARATE_BY_LOT";
  const batch1Dishes =
    key.batchNo === 1 && cookingMode === "SEPARATE_BY_LOT"
      ? await batch1DishesOf(tx, key.schoolId, occurrences)
      : new Set<string>();
  const separateBatch1 =
    key.batchNo === 1 &&
    cookingMode === "SEPARATE_BY_LOT" &&
    batch1Dishes.size > 0;
  const separateMode = separateRound2 || separateBatch1;
  const topUpDishes =
    round && separateMode
      ? new Set(
          (await repository.topUpLines(tx, round)).map((line) => line.dishId),
        )
      : null;
  if (round) {
    for (const row of await repository.batchSamples(tx, round.id)) {
      const [dish] = row.CookingBatch.dishes;
      add(row.IngredientLot, {
        quantity: row.sampleQuantity.toString(),
        unit: row.unit,
        batchCode: row.CookingBatch.batchCode,
        dishName: dish?.Dish.name ?? null,
        sampleQuantity: dish?.sampleQuantity?.toString() ?? null,
        sampleUnit: dish?.sampleUnit ?? null,
        mealType: mealCodeOf(row.CookingBatch),
      });
    }
    if (occurrences.length)
      for (const row of await repository.seasoningSamples(
        tx,
        occurrences.map((row) => ({
          menuDayId: row.menuDayId,
          mealType: mealCodeOf(row),
        })),
      )) {
        add(row.ingredientLot, {
          quantity: row.sampleQuantity.toString(),
          unit: row.unit,
          batchCode: null,
          dishName: null,
          sampleQuantity: null,
          sampleUnit: null,
          mealType: mealCodeOf(row),
        });
      }
  }
  const dishStatus = (id: string) =>
    first.get(id)?.status ?? "WAITING_SUPPLIERS";
  const dishIds = [...matching.keys()];
  const checkedTopUpIds = separateRound2 ? dishIds : [...batch1Dishes];
  return {
    id: round?.id ?? null,
    date: key.deliveryDate.toISOString().slice(0, 10),
    batchNo: key.batchNo,
    status: round?.status ?? null,
    actionable: isRoundActionable(key.deliveryDate),
    sampleTopUp: !separateMode
      ? null
      : topUpDishes?.size
        ? "REQUIRED"
        : checkedTopUpIds.length &&
            checkedTopUpIds.every((id) => dishStatus(id) === "APPROVED")
          ? "NOT_REQUIRED"
          : "PENDING",
    dishes: [...matching].map(([id, [dish]]) => {
      const earlyDish =
        separateRound2 || (separateBatch1 && batch1Dishes.has(id));
      return {
        id,
        name: dish.Dish.name,
        topUpRequired: earlyDish ? Boolean(topUpDishes?.has(id)) : null,
        status: dishStatus(id),
        planVersion: first.get(id)?.planVersion ?? null,
        failureMessage: first.get(id)?.failureMessage ?? null,
        // Chỉ món còn chờ mới có giai đoạn chờ và danh sách NCC đang chờ.
        ...(dishStatus(id) === "WAITING_SUPPLIERS"
          ? dishWaiting(
              requests
                .filter((request) => usesRequest(dish, request))
                .map((request) => ({
                  supplierName: request.Supplier.name,
                  stage: requestWaitingStage(request, earlyDish),
                })),
            )
          : { waitingStage: null, waitingSuppliers: [] }),
      };
    }),
    deliveries: requests.flatMap((request) =>
      request.deliveries.map(({ id, preparationStage }) => ({
        id,
        preparationStage,
        supplierName: request.Supplier.name,
      })),
    ),
    topUps: [...topUps.values()],
    fromStock: [...fromStock.values()],
    cookingMode,
    ...(await roundExtras(tx, key, round)),
  };
}

/** Phần bù của Đợt 1 và phần dư/thừa (TASK-10 v8) cho màn kế hoạch mẻ. */
async function roundExtras(
  tx: Tx,
  key: RoundKey,
  round: Round | null,
): Promise<
  Pick<
    SupplyRoundResponseDTO,
    "compensations" | "leftovers" | "round1Ready" | "batch2NotNeeded"
  >
> {
  const round1 =
    key.batchNo === 1
      ? round
      : await repository.findByKey(tx, { ...key, batchNo: 1 });
  const round2 = await repository.findByKey(tx, { ...key, batchNo: 2 });
  const compensations = round1
    ? await samples.compensations(tx, round1.id)
    : [];
  const names = new Map(
    (
      await tx.ingredientEntry.findMany({
        where: {
          id: { in: compensations.map((row) => row.ingredientEntryId) },
        },
        select: { id: true, Ingredient: { select: { name: true } } },
      })
    ).map((row) => [row.id, row.Ingredient.name]),
  );
  const leftovers = round1 ? await samples.leftoversOfRound(tx, round1.id) : [];
  return {
    round1Ready: Boolean(
      round1 && (round1.status === "READY" || round1.status === "CLOSED"),
    ),
    batch2NotNeeded: round2?.status === "NOT_NEEDED",
    compensations: compensations.map((row) => ({
      ingredientEntryId: row.ingredientEntryId,
      ingredientName: names.get(row.ingredientEntryId) ?? "Nguyên liệu",
      kind: row.kind,
      quantity: row.sampleQuantity.toString(),
      unit: row.unit,
    })),
    leftovers: leftovers.map((row) => ({
      ingredientName:
        row.ingredientLot.DeliveryItem.ingredientNameSnapshot ?? "Nguyên liệu",
      source: row.ingredientLot.DeliveryItem.sourceFacilityNameSnapshot,
      lotCode: row.ingredientLot.lotCode,
      dishName: row.dish.name,
      mealType: mealCodeOf(row),
      quantity: row.quantity.toString(),
      unit: row.unit,
      surplus: round2?.status === "NOT_NEEDED",
    })),
  };
}

export const supplyRoundService = {
  /** Bước 3 của NCC (Đợt 2 nấu riêng hoặc Đợt 1 có món bữa Đợt 1): trạng thái theo nguyên liệu của chuyến. */
  async deliveryTopUpStatus(db: Tx, deliveryId: string) {
    const delivery = await db.delivery.findUnique({
      where: { id: deliveryId },
      select: {
        schoolId: true,
        preparationStage: true,
        deliveryItems: {
          select: {
            ingredientEntryId: true,
            ingredientNameSnapshot: true,
            Ingredient: { select: { name: true } },
          },
        },
        SupplyRequest: {
          select: {
            id: true,
            orderType: true,
            batchNo: true,
            requestedDeliveryDate: true,
          },
        },
      },
    });
    const request = delivery?.SupplyRequest;
    if (
      !delivery ||
      !request?.requestedDeliveryDate ||
      (request.batchNo !== 1 && request.batchNo !== 2)
    )
      return [];
    if (request.batchNo === 1) {
      if (
        request.orderType !== "DIRECT_USE" ||
        !delivery.preparationStage ||
        (await samples.cookingMode(db, delivery.schoolId)) !== "SEPARATE_BY_LOT"
      )
        return [];
    }
    const key = {
      schoolId: delivery.schoolId,
      deliveryDate: request.requestedDeliveryDate,
      batchNo: request.batchNo,
    };
    const round = await repository.findByKey(db, key);
    const plans = round ? await repository.plans(db, round.id) : [];
    const statusFor = new Map(plans.map((plan) => [plan.dishId, plan]));
    const requests = await repository.requests(db, key);
    const rawOccurrences = await repository.occurrences(db, key);
    const occurrences = groupOccurrences(rawOccurrences);
    const batch1Dishes =
      request.batchNo === 1
        ? await batch1DishesOf(db, delivery.schoolId, rawOccurrences)
        : null;
    const entries = new Map<string, string>();
    for (const item of delivery.deliveryItems)
      if (item.ingredientEntryId && !entries.has(item.ingredientEntryId))
        entries.set(
          item.ingredientEntryId,
          item.ingredientNameSnapshot ?? item.Ingredient.name,
        );
    return [...entries].map(([ingredientEntryId, ingredientName]) => {
      const dishes = [...occurrences.values()].filter(
        ([dish]) =>
          (!batch1Dishes || batch1Dishes.has(dish.dishId)) &&
          dish.Dish.dishIngredientEntries.some(
            (line) => line.ingredientEntryId === ingredientEntryId,
          ),
      );
      const waitingFor = new Set<string>();
      let ready = true;
      let approved = true;
      let failed = false;
      let waitingSuppliers = false;
      for (const [dish] of dishes) {
        const plan = statusFor.get(dish.dishId);
        const status = plan?.status ?? "WAITING_SUPPLIERS";
        if (status !== "APPROVED") approved = false;
        if (status === "APPROVED" || status === "PENDING_WAREHOUSE") {
          if (status === "PENDING_WAREHOUSE")
            waitingFor.add(`Kho trường duyệt món ${dish.Dish.name}`);
          continue;
        }
        ready = false;
        if (status === "PLAN_FAILED") failed = true;
        // TASK-30 G2: không nêu tên nhà cung cấp khác với NCC đang xem.
        if (waitingRequests(dish, requests).length) {
          waitingSuppliers = true;
          waitingFor.add(
            `Nhà cung cấp khác khai báo lô cho món ${dish.Dish.name}`,
          );
        } else waitingFor.add(`Trường xử lý kế hoạch món ${dish.Dish.name}`);
      }
      return {
        ingredientEntryId,
        ingredientName,
        ready,
        approved: ready && approved,
        failed,
        waitingSuppliers,
        waitingFor: [...waitingFor],
      };
    });
  },
  /**
   * Gọi sau khi commit nhận hàng hoặc chốt điểm danh lớp cuối (V11, V14, V20, V34):
   * tạo mẻ Đợt 1 khi đủ điều kiện, lập Đợt 2 nấu chung khi đã nhận đủ, xét "Đợt 2 không cần",
   * rồi chuyển mẻ sang chính thức nếu xong cả ngày.
   */
  async afterDayProgress(
    input: {
      schoolId: string;
      deliveryDate: Date;
      actorId: string;
      noFreshOnly?: boolean;
    },
    connect = getPrisma,
    clock = () => new Date(),
  ) {
    const { schoolId, deliveryDate, actorId } = input;
    const first = { schoolId, deliveryDate, batchNo: 1 };
    const second = { schoolId, deliveryDate, batchNo: 2 };
    const database = await connect();
    const state = await database.$transaction(async (tx) => {
      const round1 = await repository.findByKey(tx, first);
      const requests1 = await repository.requests(tx, first);
      const occurrences = await repository.occurrences(tx, first);
      const requests2 = await repository.requests(tx, second);
      return {
        round1Ready: round1?.status === "READY" || round1?.status === "CLOSED",
        canPlanRound1: occurrences.length > 0 && allReceived(requests1),
        noFresh:
          occurrences.length > 0 &&
          !requests1.length &&
          !requests2.length &&
          !hasFreshIngredients(occurrences),
        mode: await samples.cookingMode(tx, schoolId),
        requests2,
      };
    }, transactionOptions);
    if (state.noFresh) {
      if (!state.round1Ready)
        await reconcile(first, actorId, {
          phase: "ROUND1_NO_FRESH",
          database,
          clock,
        });
      return;
    }
    if (input.noFreshOnly) return;
    if (!state.round1Ready && state.canPlanRound1)
      await reconcile(first, actorId, { phase: "ROUND1", database });
    if (state.mode === "COMBINE_LOTS" && allReceived(state.requests2))
      await reconcile(second, actorId, { phase: "ROUND2_COMBINE", database });
    await database.$transaction(async (tx) => {
      const now = clock();
      const round1 = await repository.findByKey(tx, first);
      if (
        round1 &&
        (round1.status === "READY" || round1.status === "CLOSED") &&
        (await samples.attendancePending(tx, schoolId, deliveryDate)) === 0 &&
        !(await repository.requests(tx, second)).length
      )
        await supplyRoundService.evaluateAndSkipBatch2IfReady(
          tx,
          schoolId,
          deliveryDate,
          now,
        );
      await repository.lock(tx, first);
      await repository.lock(tx, second);
      await supplyRoundService.finalizeReceivedDay(
        tx,
        schoolId,
        deliveryDate,
        now,
        actorId,
      );
    }, transactionOptions);
  },
  async evaluateAndSkipBatch2IfReady(
    tx: Tx,
    schoolId: string,
    deliveryDate: Date,
    at: Date,
  ) {
    const firstKey = { schoolId, deliveryDate, batchNo: 1 };
    const secondKey = { schoolId, deliveryDate, batchNo: 2 };
    await repository.lock(tx, firstKey);
    await repository.lock(tx, secondKey);
    const round1 = await repository.findByKey(tx, firstKey);
    // V20: chỉ kết luận khi mẻ Đợt 1 đã tạo (đã biết phần cắt mẫu).
    if (!round1 || !["READY", "CLOSED"].includes(round1.status)) return;
    const existing = await repository.findByKey(tx, secondKey);
    if (existing && existing.status !== "NOT_NEEDED") return;
    if (!existing) {
      const decision = await evaluateBatch2Skip(
        tx,
        schoolId,
        deliveryDate.toISOString().slice(0, 10),
      );
      if (!decision?.notNeeded) return;
      await repository.markNotNeeded(tx, secondKey, at);
    }
    // V37: phần dư Đợt 1 không vào mẻ, hiển thị thừa.
    await samples.releaseRoundLeftovers(tx, round1.id, at);
  },
  /**
   * Mẻ Đợt 1 của bữa giữa Đợt 1 và Đợt 2 ("bữa sáng") chuyển chính thức ngay, không chờ Đợt 2.
   * Một bữa chỉ chốt khi mọi mẻ còn mở của bữa đã duyệt Đợt 1.
   * - Nấu chung (specs/batch1-mid-meal): Đợt 1 sẵn sàng và mọi đơn Đợt 1 trong ngày đã nhận.
   * - Nấu riêng (specs/batch1-meal-sample-topup): chốt sớm khi mọi lô của các mẻ bữa đó đã nhận,
   *   không chờ đơn Đợt 1 của các bữa khác.
   * Đợt 2 không lập bữa sáng nên mẻ bữa sáng không có phần Đợt 2 cần gộp.
   */
  async confirmFullMeals(
    tx: Tx,
    schoolId: string,
    deliveryDate: Date,
    at: Date,
  ) {
    const firstKey = { schoolId, deliveryDate, batchNo: 1 };
    const first = await repository.findByKey(tx, firstKey);
    if (!first) return;
    const mealIds = await loadFullBatch1MealIds(tx, schoolId);
    if (!mealIds.length) return;
    const dayReceived =
      ["READY", "CLOSED"].includes(first.status) &&
      allReceived(await repository.requests(tx, firstKey));
    if (
      !dayReceived &&
      (await samples.cookingMode(tx, schoolId)) !== "SEPARATE_BY_LOT"
    )
      return;
    const byMeal = new Map<
      string,
      Awaited<ReturnType<typeof repository.fullMealBatches>>
    >();
    for (const batch of await repository.fullMealBatches(
      tx,
      first.id,
      mealIds,
    )) {
      const key = `${batch.menuDayId}|${mealCodeOf(batch)}`;
      byMeal.set(key, [...(byMeal.get(key) ?? []), batch]);
    }
    const groups = [...byMeal.values()]
      .map((batches) => batches.filter(({ status }) => status !== "CONFIRMED"))
      .filter(
        (open) =>
          open.length &&
          open.every(({ status }) => status === "ROUND1_APPROVED"),
      );
    let ready = groups.flat();
    if (!dayReceived) {
      const received = await samples.receivedBatchLotIds(
        tx,
        schoolId,
        ready.flatMap((batch) =>
          batch.cookingBatchLots.map((lot) => lot.ingredientLotId),
        ),
      );
      ready = groups
        .filter((open) =>
          open.every(
            (batch) =>
              batch.cookingBatchLots.length > 0 &&
              batch.cookingBatchLots.every((lot) =>
                received.has(lot.ingredientLotId),
              ),
          ),
        )
        .flat();
    }
    if (!ready.length) return;
    for (const batch of ready) {
      await checkReservedStock(tx, batch, schoolId);
      await checkMealSeasoningStock(
        tx,
        { menuDayId: batch.menuDayId, mealType: mealCodeOf(batch) },
        schoolId,
      );
    }
    await repository.confirmBatches(
      tx,
      ready.map(({ id }) => id),
      at,
    );
  },
  async finalizeReceivedDay(
    tx: Tx,
    schoolId: string,
    deliveryDate: Date,
    at: Date,
    actorId?: string,
  ) {
    // Mẻ bữa sáng chốt trước, không chờ Đợt 2 (specs/batch1-mid-meal, specs/batch1-meal-sample-topup).
    await supplyRoundService.confirmFullMeals(tx, schoolId, deliveryDate, at);
    const firstKey = { schoolId, deliveryDate, batchNo: 1 };
    const secondKey = { ...firstKey, batchNo: 2 };
    const first = await repository.findByKey(tx, firstKey);
    const second = await repository.findByKey(tx, secondKey);
    if (
      !first ||
      !["READY", "CLOSED"].includes(first.status) ||
      !second ||
      !["READY", "CLOSED", "NOT_NEEDED"].includes(second.status)
    )
      return;
    const keys =
      second.status === "NOT_NEEDED" ? [firstKey] : [firstKey, secondKey];
    for (const key of keys) {
      const requests = await repository.requests(tx, key);
      // Ngày không đồ tươi: Đợt 1 không có đơn nào (V34).
      if (!requests.length && key.batchNo === 1) continue;
      if (!allReceived(requests)) return;
    }
    const ids =
      second.status === "NOT_NEEDED" ? [first.id] : [first.id, second.id];
    const batches = await repository.readyBatches(tx, ids);
    if (
      !batches.length ||
      batches.some(
        ({ status }) =>
          status !== "ROUND1_APPROVED" && status !== "ROUND2_APPROVED",
      )
    )
      return;
    const batchIds = batches.map(({ id }) => id);
    const parts = await repository.parts(tx, batchIds);
    if (
      parts.some(
        ({ status, supplyRoundId }) =>
          status !== "APPROVED" ||
          second.status === "NOT_NEEDED" ||
          supplyRoundId !== second.id,
      )
    )
      return;
    // Lô nấu chung: phần gộp Đợt 2 chia cho dòng nối theo suất Đợt 2 của món ở từng thực đơn.
    const menuWeights = parts.length
      ? await round2MenuPortions(
          tx,
          secondKey,
          await repository.batchMenuMeals(
            tx,
            parts.map(({ cookingBatchId }) => cookingBatchId),
          ),
          parts.map(({ dishId }) => dishId),
        )
      : undefined;
    for (const part of parts)
      await repository.mergePart(tx, part, at, menuWeights?.get(part.dishId));
    // Nấu chung: phần mẫu lấy khi gộp (Đợt 2 đã đặt sẵn) hoặc cắt từ mẻ Đợt 1 khi Đợt 2 không cần (V14, V19).
    const pendingSamples = (
      await tx.cookingBatch.findMany({
        where: { id: { in: batchIds }, sampleStrategy: "ROUND2_ORDER" },
        select: {
          id: true,
          menuDayId: true,
          ...mealCodeSelect,
          schoolMeal: { select: { code: true, schoolId: true } },
          sampleStrategy: true,
        },
      })
    ).filter((batch) => batch.sampleStrategy === "ROUND2_ORDER");
    for (const batch of pendingSamples) {
      await applyBatchSample(tx, batch.id, schoolId, {
        fresh: "CUT",
        stock: "STOCK",
      });
      await tx.cookingBatch.update({
        where: { id: batch.id },
        data: { sampleStrategy: "CUT" },
      });
    }
    const byMeal = new Map<string, { meal: RoundMeal; ids: string[] }>();
    for (const batch of pendingSamples) {
      const mealType = mealCodeOf(batch);
      if (
        !isLegacyMealCode(mealType) &&
        batch.schoolMeal?.schoolId !== schoolId
      )
        throw new HttpError(409, "Không tìm thấy bữa ăn của trường.");
      const key = `${batch.menuDayId}|${mealType}`;
      const entry = byMeal.get(key) ?? {
        meal: { menuDayId: batch.menuDayId, mealType },
        ids: [],
      };
      entry.ids.push(batch.id);
      byMeal.set(key, entry);
    }
    for (const { meal, ids: mealBatchIds } of byMeal.values())
      await applyMealSeasoningSample(tx, meal, mealBatchIds, "STOCK");
    if (second.status !== "NOT_NEEDED")
      await restoreStockCompensations(tx, first);
    for (const batch of await repository.readyBatches(tx, ids)) {
      await checkReservedStock(tx, batch, schoolId);
      await checkMealSeasoningStock(
        tx,
        { menuDayId: batch.menuDayId, mealType: mealCodeOf(batch) },
        schoolId,
      );
    }
    await repository.confirmBatches(tx, batchIds, at);
    void actorId;
  },
  async onLotsDeclared(id: string) {
    const database = await getPrisma();
    const declared = await repository.declaration(database, id);
    const request = declared?.SupplyRequest;
    if (
      !declared?.createdByUserId ||
      !request?.requestedDeliveryDate ||
      request.orderType !== "DIRECT_USE" ||
      (request.batchNo !== 1 && request.batchNo !== 2)
    )
      return;
    if (request.batchNo === 1) {
      const mode = await samples.cookingMode(database, request.schoolId);
      if (mode !== "SEPARATE_BY_LOT") return;
    }
    const key = {
      schoolId: request.schoolId,
      deliveryDate: request.requestedDeliveryDate,
      batchNo: request.batchNo,
    };
    const events = newRoundEvents();
    await reconcile(key, declared.createdByUserId, {
      phase: request.batchNo === 1 ? "ROUND1_BATCH1" : "ROUND2_SEPARATE",
      events,
    });
    await notifyRoundEvents(key, events);
  },
  async onDeliveryRejected(
    tx: Tx,
    deliveryId: string,
    cancelWaitingBatches: boolean,
  ) {
    await repository.cleanupRejectedDelivery(
      tx,
      deliveryId,
      cancelWaitingBatches,
    );
  },
  /**
   * Đợt 1 đã nhận đủ hàng mà chưa từng lập mẻ (bước tự động sau nhận hàng bị lỗi):
   * chạy lại bước tự động (idempotent) khi Kho mở kế hoạch mẻ hoặc tạo đơn Đợt 2.
   */
  async ensureRound1Planned(
    schoolId: string,
    deliveryDate: Date,
    actorId: string,
  ) {
    const first = { schoolId, deliveryDate, batchNo: 1 };
    const database = await getPrisma();
    const due = await database.$transaction(async (tx) => {
      const round1 = await repository.findByKey(tx, first);
      if (round1 && (round1.status === "READY" || round1.status === "CLOSED"))
        return false;
      return allReceived(await repository.requests(tx, first));
    }, transactionOptions);
    if (!due) return;
    try {
      await supplyRoundService.afterDayProgress({
        schoolId,
        deliveryDate,
        actorId,
      });
    } catch (error) {
      logSupplyRoundHookFailure("ensure-round1", first, error);
      throw new HttpError(
        409,
        "Đợt 1 đã nhận đủ hàng nhưng hệ thống chưa lập được mẻ. Tải lại trang; nếu vẫn lỗi, liên hệ quản trị.",
      );
    }
  },
  async get(query: RoundQueryDTO, principal: AuthPrincipal) {
    const key = {
      schoolId: schoolScope(principal, VIEW),
      deliveryDate: query.date,
      batchNo: query.batchNo,
    };
    // Ngày đã qua không lập lại kế hoạch được (isRoundActionable), nên xem chỉ đọc.
    if (!isRoundPast(key.deliveryDate))
      await supplyRoundService.ensureRound1Planned(
        key.schoolId,
        key.deliveryDate,
        principal.id,
      );
    const db = await getPrisma();
    return db.$transaction((tx) => view(tx, key));
  },
  /**
   * Kho mở/tải lại trang kế hoạch của đợt hôm nay: chạy lại các bước tự động (idempotent)
   * để gỡ trường hợp hook sau khai báo lô hoặc sau nhận hàng bị lỗi (BUG-2 mục 2). Ngày khác chỉ đọc.
   */
  async sync(query: RoundQueryDTO, principal: AuthPrincipal) {
    const schoolId = schoolScope(principal, APPROVE);
    const key = {
      schoolId,
      deliveryDate: query.date,
      batchNo: query.batchNo,
    };
    if (isRoundActionable(key.deliveryDate) && key.batchNo === 1) {
      const database = await getPrisma();
      const state = await database.$transaction(
        async (tx) => ({
          mode: await samples.cookingMode(tx, schoolId),
          requests: await repository.requests(tx, key),
        }),
        transactionOptions,
      );
      if (
        state.mode === "SEPARATE_BY_LOT" &&
        state.requests.some((request) =>
          request.deliveries.some(
            (delivery) => delivery.preparationStage !== null,
          ),
        )
      ) {
        const events = newRoundEvents();
        await reconcile(key, principal.id, { phase: "ROUND1_BATCH1", events });
        await notifyRoundEvents(key, events);
      }
    } else if (isRoundActionable(key.deliveryDate) && key.batchNo === 2) {
      const database = await getPrisma();
      const state = await database.$transaction(
        async (tx) => ({
          mode: await samples.cookingMode(tx, schoolId),
          requests: await repository.requests(tx, key),
          round: await repository.findByKey(tx, key),
        }),
        transactionOptions,
      );
      if (state.requests.length && state.mode === "SEPARATE_BY_LOT") {
        const events = newRoundEvents();
        await reconcile(key, principal.id, {
          phase: "ROUND2_SEPARATE",
          events,
        });
        await notifyRoundEvents(key, events);
        // Đợt 2 đã nhận đủ: chốt lô của ngày (lô có thể kẹt nếu lần nhận hàng cuối chưa lập được mẻ).
        if (allReceived(state.requests))
          await finalizeAfterRound2(key, principal.id);
      } else if (
        state.mode === "COMBINE_LOTS" &&
        allReceived(state.requests) &&
        state.round?.status !== "READY" &&
        state.round?.status !== "CLOSED"
      )
        await supplyRoundService.afterDayProgress({
          schoolId,
          deliveryDate: key.deliveryDate,
          actorId: principal.id,
        });
    }
    // Đợt 1 đã nhận đủ mà chưa lập mẻ được xử lý trong `get` (ensureRound1Planned).
    return supplyRoundService.get(query, principal);
  },
  async retry(params: RoundDishParamsDTO, principal: AuthPrincipal) {
    schoolScope(principal, APPROVE);
    const events = newRoundEvents();
    const database = await getPrisma();
    const { key, result, noFresh } = await withSchoolTransaction(
      database,
      principal,
      APPROVE,
      async (tx, actor, schoolId) => {
        schoolScope(actor, APPROVE);
        const round = await repository.findById(tx, schoolId, params.id);
        if (!round) throw new HttpError(404, "Không tìm thấy đợt giao");
        await repository.lock(tx, round);
        const current = await repository.findById(tx, schoolId, params.id);
        if (
          !current ||
          ![1, 2].includes(current.batchNo) ||
          current.status === "CLOSED" ||
          current.status === "NOT_NEEDED"
        )
          throw new HttpError(409, "Đợt giao không còn lập được mẻ");
        if (!isRoundActionable(current.deliveryDate))
          throw new HttpError(409, NOT_ACTIONABLE_MESSAGE);
        let phase = await phaseFor(tx, current);
        if (
          current.batchNo === 1 &&
          phase === "ROUND1" &&
          (await samples.cookingMode(tx, schoolId)) === "SEPARATE_BY_LOT"
        ) {
          const batch1Dishes = await batch1DishesOf(
            tx,
            schoolId,
            await repository.occurrences(tx, current),
          );
          if (batch1Dishes.has(params.dishId)) phase = "ROUND1_BATCH1";
        }
        if (
          phase === "ROUND1" &&
          !allReceived(await repository.requests(tx, current))
        )
          throw new HttpError(
            409,
            "Đợt 1 chưa nhận đủ hàng; mẻ chỉ lập sau khi nhận đủ",
          );
        let dry: NoFreshPlanningScope | undefined;
        if (phase === "ROUND1_NO_FRESH") {
          const occurrences = await repository.occurrences(tx, current);
          if (
            hasFreshIngredients(occurrences) ||
            (await mealAttendanceRepository.hasActiveFreshRequests(
              tx,
              schoolId,
              current.deliveryDate,
            ))
          )
            throw new HttpError(409, "Chưa đủ điều kiện lập mẻ Đợt 1");
          dry = await noFreshPlanningScope(
            tx,
            current,
            occurrences,
            new Date(),
          );
          if (!dry.occurrences.some(({ dishId }) => dishId === params.dishId))
            throw new HttpError(
              409,
              "Điểm danh chưa đủ điều kiện lập mẻ cho món này",
            );
        }
        await planOne(
          tx,
          current,
          params.dishId,
          actor.id,
          true,
          phase,
          events,
          dry,
        );
        if (current.batchNo === 1 && !dry) {
          if (phase === "ROUND1_BATCH1")
            await supplyRoundService.confirmFullMeals(
              tx,
              schoolId,
              current.deliveryDate,
              new Date(),
            );
          else await afterRound1Planned(tx, current);
        }
        return {
          key: current,
          result: await view(tx, current),
          noFresh: Boolean(dry),
        };
      },
    );
    if (noFresh) {
      try {
        await supplyRoundService.afterDayProgress({
          ...key,
          actorId: principal.id,
        });
        return database.$transaction((tx) => view(tx, key));
      } catch (error) {
        logSupplyRoundHookFailure("retry", key, error);
        return result;
      }
    }
    await notifyRoundEvents(key, events);
    await finalizeAfterRound2(key, principal.id);
    return result;
  },
  async approve(
    params: RoundDishParamsDTO,
    input: RoundApprovalDTO,
    principal: AuthPrincipal,
  ) {
    schoolScope(principal, APPROVE);
    const events = newRoundEvents();
    let mailKey: RoundKey | null = null;
    const result = await withSchoolTransaction(
      await getPrisma(),
      principal,
      APPROVE,
      async (tx, actor, schoolId) => {
        schoolScope(actor, APPROVE);
        const round = await repository.findById(tx, schoolId, params.id);
        if (!round) throw new HttpError(404, "Không tìm thấy đợt giao");
        await repository.lock(tx, round);
        const current = await repository.findById(tx, schoolId, params.id);
        // Đợt 2 nấu riêng và Đợt 1 nấu riêng có món bữa Đợt 1 đều có món chờ kho duyệt bổ sung lưu mẫu.
        if (
          !current ||
          ![1, 2].includes(current.batchNo) ||
          current.status === "CLOSED" ||
          current.status === "NOT_NEEDED"
        )
          throw new HttpError(409, "Đợt giao không còn duyệt được");
        if (!isRoundActionable(current.deliveryDate))
          throw new HttpError(409, NOT_ACTIONABLE_MESSAGE);
        const plan = (await repository.plans(tx, current.id)).find(
          ({ dishId }) => dishId === params.dishId,
        );
        if (!plan)
          throw new HttpError(404, "Không tìm thấy món trong đợt giao");
        if (
          plan.status !== "PENDING_WAREHOUSE" ||
          plan.planVersion !== input.planVersion
        )
          throw new HttpError(409, "Kế hoạch đã thay đổi");
        await approveDishPlan(
          tx,
          current.id,
          params.dishId,
          actor.id,
          current.batchNo === 1 ? "ROUND1_APPROVED" : "ROUND2_APPROVED",
        );
        await refreshStages(
          tx,
          current,
          await repository.requests(tx, current),
          groupOccurrences(await repository.occurrences(tx, current)),
          actor.id,
          events,
        );
        if (current.batchNo === 1)
          await supplyRoundService.confirmFullMeals(
            tx,
            schoolId,
            current.deliveryDate,
            new Date(),
          );
        mailKey = current;
        return view(tx, current);
      },
    );
    if (mailKey) await notifyRoundEvents(mailKey, events);
    await finalizeAfterRound2(mailKey, principal.id);
    return result;
  },
};
