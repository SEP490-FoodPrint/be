import { SCHOOL_PROCESS_LABELS } from "../modules/school-time-window/school-process";
import { formatMealTime } from "./school-meal-code";

const BATCH_PROCESSES = {
  sr1: "SUPPLY_REQUEST_BATCH_1",
  dr1: "DELIVERY_RECEIPT_BATCH_1",
  sr2: "SUPPLY_REQUEST_BATCH_2",
  dr2: "DELIVERY_RECEIPT_BATCH_2",
} as const;

type BatchPoint = keyof typeof BATCH_PROCESSES;
type BatchProcess = (typeof BATCH_PROCESSES)[BatchPoint];
type BatchTimes = Record<BatchPoint, string | null>;
type TimelineMeal = {
  name: string;
  isActive: boolean;
  servingStart: Date | null;
};

type TimelineViolation<Meal> =
  | {
      process: typeof BATCH_PROCESSES.dr1;
      meal: Meal;
      cookPoint: string;
      receiptTime: string;
    }
  | { process: typeof BATCH_PROCESSES.dr2; message: string };

type OrderedMeal = Pick<TimelineMeal, "servingStart"> & {
  code: string;
  sortOrder: number;
};

export function compareMealServingOrder(left: OrderedMeal, right: OrderedMeal) {
  const leftTime = left.servingStart?.getTime() ?? Number.POSITIVE_INFINITY;
  const rightTime = right.servingStart?.getTime() ?? Number.POSITIVE_INFINITY;
  if (leftTime !== rightTime) return leftTime - rightTime;
  return (
    left.sortOrder - right.sortOrder || left.code.localeCompare(right.code)
  );
}

export const MISSING_SERVING_START =
  "Bữa đang hoạt động phải có giờ bắt đầu chế biến.";
export const MISSING_SERVING_END =
  "Bữa đang hoạt động phải có giờ hoàn thành phân bổ.";

export function missingServingTimes(
  meal: Pick<TimelineMeal, "isActive" | "servingStart"> & {
    servingEnd: Date | null;
  },
) {
  const issues = [];
  if (meal.isActive && meal.servingStart === null)
    issues.push({ field: "servingStart", message: MISSING_SERVING_START });
  if (meal.isActive && meal.servingEnd === null)
    issues.push({ field: "servingEnd", message: MISSING_SERVING_END });
  return issues;
}

/** Mốc so với giờ nhận hàng (TASK-22: chỉ còn giờ bắt đầu chế biến của bữa). */
export function mealCookPoint(meal: Pick<TimelineMeal, "servingStart">) {
  return formatMealTime(meal.servingStart);
}

export function batchTimes(
  windows: readonly { process: string; time: string | null }[],
): BatchTimes {
  const times = new Map(windows.map(({ process, time }) => [process, time]));
  return {
    sr1: times.get(BATCH_PROCESSES.sr1) ?? null,
    dr1: times.get(BATCH_PROCESSES.dr1) ?? null,
    sr2: times.get(BATCH_PROCESSES.sr2) ?? null,
    dr2: times.get(BATCH_PROCESSES.dr2) ?? null,
  };
}

export function batchOrderMessage(
  previous: BatchProcess,
  time: string,
  allowEqual: boolean,
) {
  const label = SCHOOL_PROCESS_LABELS[previous];
  return allowEqual
    ? `Giờ này không được sớm hơn ${label} (${time}).`
    : `Giờ này phải sau ${label} (${time}).`;
}

/** Mốc điểm danh phải trước mốc tạo yêu cầu nhập hàng Đợt 2 (specs/foodprint-updates mục 6). */
export function attendanceOrderIssue(
  attendance: string | null | undefined,
  sr2: string | null,
) {
  if (!attendance || !sr2 || attendance < sr2) return null;
  return {
    process: "MEAL_ATTENDANCE" as const,
    message: `Giờ điểm danh phải trước ${SCHOOL_PROCESS_LABELS[BATCH_PROCESSES.sr2]} (${sr2}).`,
  };
}

export function batchOrderIssues(times: BatchTimes) {
  const issues: { process: BatchProcess; message: string }[] = [];
  let previous: { point: BatchPoint; time: string } | undefined;
  for (const point of ["sr1", "dr1", "sr2", "dr2"] as const) {
    const time = times[point];
    if (time === null) continue;
    if (previous) {
      const allowEqual = previous.point === "dr1" && point === "sr2";
      if (time < previous.time || (!allowEqual && time === previous.time)) {
        issues.push({
          process: BATCH_PROCESSES[point],
          message: batchOrderMessage(
            BATCH_PROCESSES[previous.point],
            previous.time,
            allowEqual,
          ),
        });
      }
    }
    previous = { point, time };
  }
  return issues;
}

export function earlyCookPointMessage(
  {
    meal,
    cookPoint,
    receiptTime,
  }: {
    meal: Pick<TimelineMeal, "name">;
    cookPoint: string;
    receiptTime: string;
  },
  context: "currentMeal" | "otherMeal" | "windows",
) {
  const detail = `${cookPoint} sớm hơn giờ nhận hàng đợt 1 (${receiptTime}).`;
  if (context === "currentMeal") return `Giờ bắt đầu chế biến ${detail}`;
  if (context === "otherMeal")
    return `Cần sửa trước: bữa "${meal.name}" có giờ bắt đầu chế biến ${detail}`;
  return `Bữa "${meal.name}" có giờ bắt đầu chế biến ${detail}`;
}

export function missingSecondBatchMealMessage(time: string) {
  return `Cần ít nhất một bữa đang hoạt động có giờ bắt đầu chế biến từ ${time} (giờ nhận hàng đợt 2) trở đi.`;
}

/** Đầu vào chỉ gồm các bữa chưa xóa. */
export function timelineViolations<Meal extends TimelineMeal>(
  meals: readonly Meal[],
  { dr1, dr2 }: BatchTimes,
) {
  const violations: TimelineViolation<Meal>[] = [];
  let hasSecondBatchMeal = false;
  for (const meal of meals) {
    if (!meal.isActive) continue;
    const cookPoint = mealCookPoint(meal);
    if (cookPoint === null) continue;
    if (dr1 !== null && cookPoint < dr1)
      violations.push({
        process: BATCH_PROCESSES.dr1,
        meal,
        cookPoint,
        receiptTime: dr1,
      });
    if (dr2 !== null && cookPoint >= dr2) hasSecondBatchMeal = true;
  }
  if (dr2 !== null && !hasSecondBatchMeal)
    violations.push({
      process: BATCH_PROCESSES.dr2,
      message: missingSecondBatchMealMessage(dr2),
    });
  return violations;
}
