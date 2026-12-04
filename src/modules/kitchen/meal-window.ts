import {
  formatMealTime,
  hasPassedMealTime,
} from "../../utils/school-meal-code";

type CookingMeal = {
  code: string;
  name: string;
  sortOrder: number;
  servingStart: Date | null;
  servingEnd: Date | null;
  hasMenuDishes: boolean;
  distributed: boolean;
};

export function mealWindowError(
  meals: readonly CookingMeal[],
  code: string,
  date: Date,
  now: Date,
): string | null {
  const meal = meals.find((item) => item.code === code);
  if (!meal) return "Không tìm thấy bữa ăn của trường.";
  const end = formatMealTime(meal.servingEnd);
  if (!meal.servingStart || !end)
    return `BGH cần cấu hình giờ phát của ${meal.name} trước`;
  if (hasPassedMealTime(date, end, now))
    return `Đã qua giờ kết thúc ${meal.name} (${end}). Không tạo/bắt đầu mẻ mới`;

  const previous = meals
    .filter((item) => item.hasMenuDishes && item.sortOrder < meal.sortOrder)
    .sort((left, right) => right.sortOrder - left.sortOrder)[0];
  if (!previous) return null;
  if (!previous.distributed) return `Cần xác nhận giao ${previous.name} trước`;
  const previousEnd = formatMealTime(previous.servingEnd);
  if (!previousEnd)
    return `BGH cần cấu hình giờ phát của ${previous.name} trước`;
  if (!hasPassedMealTime(date, previousEnd, now))
    return `${meal.name} mở sau ${previousEnd} (giờ kết thúc ${previous.name})`;
  return null;
}
