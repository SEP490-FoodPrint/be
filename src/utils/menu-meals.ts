import type { Prisma } from "../generated/prisma/client";
import { HttpError } from "./http-error";

export type MenuSchoolMeal = {
  id: string;
  code: string;
  name: string;
  sortOrder: number;
  isActive: boolean;
  isRequired: boolean;
  deletedAt: Date | null;
};

function isAvailable(meal: MenuSchoolMeal): boolean {
  return meal.isActive && meal.deletedAt === null;
}

export class MenuMealSelectionError extends HttpError {
  constructor(message: string) {
    super(422, message);
  }
}

export function applicableMeals(
  schoolMeals: readonly MenuSchoolMeal[],
  optionalMealIds: readonly string[],
): MenuSchoolMeal[] {
  const selected = new Set(optionalMealIds);
  return schoolMeals
    .filter(
      (meal) => isAvailable(meal) && (meal.isRequired || selected.has(meal.id)),
    )
    .sort((a, b) => a.sortOrder - b.sortOrder || a.code.localeCompare(b.code));
}

/** Phạm vi lớp có món của bữa trong ngày thực đơn đã duyệt. */
export function classesWithApprovedMeal(
  schoolId: string,
  date: Date,
  meal: Prisma.MenuDayDishWhereInput,
): Prisma.ClassWhereInput {
  const menu = {
    schoolId,
    menuDays: {
      some: {
        menuDate: date,
        approvalStatus: "APPROVED",
        menuDayDishes: { some: meal },
      },
    },
  } satisfies Prisma.WeeklyMenuWhereInput;

  return {
    schoolId,
    status: "ACTIVE",
    OR: [
      { School: { weeklyMenus: { some: { ...menu, isSchoolWide: true } } } },
      { grade: { weeklyMenus: { some: { weeklyMenu: menu } } } },
    ],
  };
}

export function assertNoUnselectedMealDishes(
  days: readonly {
    meals: readonly {
      mealType: string;
      dishes: readonly unknown[];
      seasonings: readonly unknown[];
    }[];
  }[],
  schoolMeals: readonly MenuSchoolMeal[],
  optionalMealIds: readonly string[],
): void {
  const selected = new Set(optionalMealIds);
  const usedCodes = new Set(
    days.flatMap((day) =>
      day.meals
        .filter((meal) => meal.dishes.length || meal.seasonings.length)
        .map((meal) => meal.mealType),
    ),
  );
  const unselected = schoolMeals.filter(
    (meal) =>
      isAvailable(meal) &&
      !meal.isRequired &&
      !selected.has(meal.id) &&
      usedCodes.has(meal.code),
  );
  if (unselected.length)
    throw new MenuMealSelectionError(
      `Bữa ${unselected.map((meal) => meal.name).join(", ")} chưa được chọn cho thực đơn này.`,
    );
}
