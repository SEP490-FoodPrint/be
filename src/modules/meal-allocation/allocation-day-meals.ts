import {
  mealCodeOf,
  orderedMealCodes,
  type MealCodeSource,
} from "../../utils/school-meal-code";
import type { AllocationDay } from "./meal-allocation.repository";

export function mealCodesForDay(data: AllocationDay): string[] {
  return orderedMealCodes(
    [
      ...data.demands,
      ...data.menus.flatMap((menu) => menu.menuDayDishes),
      ...data.batches,
    ].map(mealCodeOf),
    data.schoolMeals ?? [],
  );
}

function mealRowForRevision(row: MealCodeSource) {
  const code = mealCodeOf(row);
  // Giữ vị trí trường mã bữa trong JSON cũ để bản nháp đã lưu giữ được revision.
  return Object.fromEntries(
    Object.entries(row).map(([field, value]): [string, unknown] =>
      field === "schoolMeal" ? ["mealType", code] : [field, value],
    ),
  );
}

export function allocationDayForRevision(data: AllocationDay) {
  // Giữ cấu trúc hash cũ khi mã cấu hình trùng enum đã lưu.
  return {
    ...data,
    schoolMeals: undefined,
    menus: data.menus.map((menu) => ({
      ...menu,
      mealSeasonings: menu.mealSeasonings?.map(mealRowForRevision),
      menuDayDishes: menu.menuDayDishes.map(mealRowForRevision),
      portionGroups: menu.portionGroups.map(mealRowForRevision),
    })),
    batches: data.batches.map(mealRowForRevision),
    demands: data.demands.map(mealRowForRevision),
  };
}
