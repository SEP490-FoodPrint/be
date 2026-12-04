import { HttpError } from "./http-error";
import { isoDateOnly } from "./date-time";

export type MealCodeSource = {
  mealType?: string | null;
  schoolMeal: { code: string };
};

export function mealCodeOf(row: MealCodeSource): string {
  return row.schoolMeal.code;
}

export function isLegacyMealCode(code: string): code is "LUNCH" | "AFTERNOON" {
  return code === "LUNCH" || code === "AFTERNOON";
}

export function parseMealTime(value: string | null): Date | null {
  return value ? new Date(`1970-01-01T${value}:00.000Z`) : null;
}

export function formatMealTime(value: Date | null): string | null {
  return value ? value.toISOString().slice(11, 16) : null;
}

export function hasPassedMealTime(
  date: Date,
  time: string,
  now: Date,
): boolean {
  return now.getTime() > Date.parse(`${isoDateOnly(date)}T${time}:00+07:00`);
}

export type DefaultMealTimes = {
  lunchTime: Date | null;
  afternoonMealTime: Date | null;
};

export function defaultMealTimesOf(
  meals: readonly { code: string; servingStart: Date | null }[],
): DefaultMealTimes {
  return {
    lunchTime:
      meals.find((meal) => meal.code === "LUNCH")?.servingStart ?? null,
    afternoonMealTime:
      meals.find((meal) => meal.code === "AFTERNOON")?.servingStart ?? null,
  };
}

export function mealCodeWhere(code: string) {
  return { schoolMeal: { code } };
}

export const mealCodeSelect = {
  mealType: true,
  schoolMeal: { select: { code: true } },
} as const;

export const mealNameSelect = { select: { code: true, name: true } } as const;

export const mealNameKey = (schoolId: string, code: string): string =>
  schoolId + ":" + code;

export type MenuMealCode = { menuDayId: string; mealType: string };

export function menuMealCodeWhere({ menuDayId, mealType }: MenuMealCode) {
  return { menuDayId, ...mealCodeWhere(mealType) };
}

export type SchoolMealOrder = { code: string; sortOrder: number };

export const schoolMealCatalogSelect = {
  code: true,
  name: true,
  sortOrder: true,
} as const;

export function orderedMealCodes(
  codes: Iterable<string>,
  schoolMeals: readonly SchoolMealOrder[],
): string[] {
  const orderByCode = new Map(
    schoolMeals.map(({ code, sortOrder }) => [code, sortOrder]),
  );
  return [...new Set(codes)].sort((left, right) => {
    const leftOrder = orderByCode.get(left) ?? Number.POSITIVE_INFINITY;
    const rightOrder = orderByCode.get(right) ?? Number.POSITIVE_INFINITY;
    if (leftOrder !== rightOrder) return leftOrder - rightOrder;
    return left < right ? -1 : Number(left > right);
  });
}

export function schoolMealForWrite(
  code: string,
  schoolMealId: string | null | undefined,
) {
  if (!schoolMealId)
    throw new HttpError(409, "Không tìm thấy bữa ăn của trường.");
  return { mealType: isLegacyMealCode(code) ? code : null, schoolMealId };
}
