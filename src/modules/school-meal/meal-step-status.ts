import type { DeliveryStatus } from "../../generated/prisma/client";
import {
  formatMealTime,
  hasPassedMealTime,
} from "../../utils/school-meal-code";
import {
  hasBatchSamples,
  isMealDistributed,
} from "../meal-allocation/meal-distribution-status";

export type MealStep = 1 | 2 | 3 | 4 | 5;

// Các mốc nghiệp vụ trùng với lúc tạo bằng chứng khai báo và kiểm nhận.
const inspectedStatuses = new Set<DeliveryStatus>(["RECEIVED", "REJECTED"]);
const declaredStatuses = new Set<DeliveryStatus>([
  "IN_TRANSIT",
  "ARRIVED",
  "PENDING_APPROVAL",
  "APPROVED",
  ...inspectedStatuses,
]);

type MealProgress = {
  id: string;
  code: string;
  name: string;
  sortOrder: number;
  servingStart: Date | null;
  servingEnd: Date | null;
  cookingBatchs: readonly {
    status: string;
    dishes: Parameters<typeof hasBatchSamples>[0];
  }[];
  dailyMealPortions: Parameters<typeof isMealDistributed>[0];
};

type SchoolMealProgress = {
  supplyRequests: readonly {
    deliveries: readonly { status: DeliveryStatus }[];
  }[];
  schoolMeals: readonly MealProgress[];
};

export function mealStepStatuses(
  day: SchoolMealProgress,
  date: Date,
  now: Date,
) {
  const allDeliveriesReached = (statuses: ReadonlySet<DeliveryStatus>) =>
    day.supplyRequests.every(
      ({ deliveries }) =>
        deliveries.length > 0 &&
        deliveries.every(({ status }) => statuses.has(status)),
    );
  const declared = allDeliveriesReached(declaredStatuses);
  const inspected = allDeliveriesReached(inspectedStatuses);

  return day.schoolMeals.map((meal) => {
    const batches = meal.cookingBatchs.filter(
      ({ status }) => status !== "CANCELLED",
    );
    const servingEnd = formatMealTime(meal.servingEnd);
    let currentStep: MealStep | null = null;
    if (!isMealDistributed(meal.dailyMealPortions)) {
      if (!declared) currentStep = 1;
      else if (!inspected) currentStep = 2;
      else if (
        !batches.length ||
        batches.some(({ status }) => status !== "COMPLETED")
      )
        currentStep = 3;
      else if (batches.some(({ dishes }) => !hasBatchSamples(dishes)))
        currentStep = 4;
      else currentStep = 5;
    }
    return {
      schoolMealId: meal.id,
      code: meal.code,
      name: meal.name,
      sortOrder: meal.sortOrder,
      servingStart: formatMealTime(meal.servingStart),
      servingEnd,
      currentStep,
      overdue:
        currentStep !== null &&
        servingEnd !== null &&
        hasPassedMealTime(date, servingEnd, now),
    };
  });
}
