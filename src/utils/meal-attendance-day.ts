import {
  mealCodeOf,
  orderedMealCodes,
  type MealCodeSource,
  type SchoolMealOrder,
} from "./school-meal-code";

export interface AttendanceClassRow {
  name: string;
  gradeId: string | null;
  dailyMealPortions: (MealCodeSource & { totalPortions: number })[];
}

export interface AttendanceMenuRow {
  isSchoolWide: boolean;
  grades: { gradeId: string }[];
  menuDays: { menuDayDishes: MealCodeSource[] }[];
}

export interface AttendanceSummary {
  /** Tên lớp còn thiếu bản chốt của ít nhất một bữa có thực đơn cho khối của lớp. */
  pending: string[];
  /** Mã bữa còn ít nhất một lớp chưa chốt. */
  pendingMeals: Set<string>;
  /** Suất đã chốt theo bữa → khối. */
  actualByMeal: Map<string, Map<string, number>>;
  /** Các bữa có thực đơn đã duyệt cho khối (khóa `""` = lớp chưa xếp khối, chỉ thực đơn toàn trường). */
  mealsFor: (gradeId: string | null) => Set<string>;
}

/**
 * Điểm danh theo từng bữa (UC 22, BR-IMD-06): lớp phải chốt mọi bữa
 * có thực đơn đã duyệt cho khối của lớp; sĩ số thực tế tính riêng từng bữa.
 */
export function summarizeAttendance(
  classes: AttendanceClassRow[],
  menus: AttendanceMenuRow[],
  schoolMeals: readonly SchoolMealOrder[] = [],
): AttendanceSummary {
  const rows = menus.flatMap((menu) =>
    menu.menuDays.flatMap((day) => day.menuDayDishes),
  );
  const orderedMeals = orderedMealCodes(rows.map(mealCodeOf), schoolMeals);
  const cache = new Map<string, Set<string>>();
  const mealsFor = (gradeId: string | null) => {
    const key = gradeId ?? "";
    let meals = cache.get(key);
    if (!meals) {
      const offered = new Set(
        menus
          .filter(
            (menu) =>
              menu.isSchoolWide ||
              menu.grades.some((grade) => grade.gradeId === gradeId),
          )
          .flatMap((menu) =>
            menu.menuDays.flatMap((day) => day.menuDayDishes.map(mealCodeOf)),
          ),
      );
      meals = new Set(orderedMeals.filter((code) => offered.has(code)));
      cache.set(key, meals);
    }
    return meals;
  };
  const pending: string[] = [];
  const pendingMeals = new Set<string>();
  const actualByMeal = new Map(
    orderedMeals.map((meal) => [meal, new Map<string, number>()]),
  );
  for (const row of classes) {
    const meals = mealsFor(row.gradeId);
    const finalized = new Map<string, number>();
    for (const portion of row.dailyMealPortions) {
      const code = mealCodeOf(portion);
      finalized.set(code, (finalized.get(code) ?? 0) + portion.totalPortions);
    }
    const missingMeals = [...meals].filter((meal) => !finalized.has(meal));
    if (missingMeals.length) pending.push(row.name);
    for (const meal of missingMeals) pendingMeals.add(meal);
    if (!row.gradeId) continue;
    for (const meal of meals) {
      const byGrade = actualByMeal.get(meal)!;
      byGrade.set(
        row.gradeId,
        (byGrade.get(row.gradeId) ?? 0) + (finalized.get(meal) ?? 0),
      );
    }
  }
  return { pending, pendingMeals, actualByMeal, mealsFor };
}
