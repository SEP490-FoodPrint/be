import { allergenMatches } from "../../utils/allergy-match";

/** Dị ứng đã đăng ký của các lớp thuộc một khối (mã nguyên liệu và tên). */
export type GradeAllergy = { ingredientEntryId: string; name: string };

type PortionGroupWrite = {
  isDefault: boolean;
  dishIds: string[];
  avoidedIngredientEntryIds: string[];
};
type MealWrite = {
  dishes: { dishId?: string }[];
  portionGroups?: PortionGroupWrite[];
};
type DayWrite = { meals: MealWrite[] };

/**
 * Nhóm suất riêng còn cần cho khối: nhóm mặc định, hoặc nhóm tránh một nguyên liệu khớp (theo mã hoặc theo tên)
 * với dị ứng đã đăng ký của lớp trong khối.
 */
function groupNeeded(
  group: PortionGroupWrite,
  allergies: readonly GradeAllergy[],
  avoidanceNames: ReadonlyMap<string, string>,
) {
  if (group.isDefault) return true;
  return group.avoidedIngredientEntryIds.some((id) =>
    allergies.some(
      (allergy) =>
        allergy.ingredientEntryId === id ||
        allergenMatches(allergy.name, avoidanceNames.get(id)),
    ),
  );
}

/**
 * Thực đơn soạn chung nhiều khối lưu riêng cho từng khối: khối không có học sinh đăng ký dị ứng khớp thì bỏ nhóm
 * suất riêng đó và các món chỉ thuộc nhóm bị bỏ (món thay). Khối có dị ứng khớp giữ nguyên.
 */
export function keepGradePortionGroups<D extends DayWrite>(
  days: D[],
  allergies: readonly GradeAllergy[],
  avoidanceNames: ReadonlyMap<string, string>,
): D[] {
  return days.map((day) => ({
    ...day,
    meals: day.meals.map((meal) => {
      const groups = meal.portionGroups;
      if (!groups?.length) return meal;
      const kept = groups.filter((group) =>
        groupNeeded(group, allergies, avoidanceNames),
      );
      if (kept.length === groups.length) return meal;
      const keptDishIds = new Set(kept.flatMap((group) => group.dishIds));
      const droppedDishIds = new Set(
        groups
          .filter((group) => !kept.includes(group))
          .flatMap((group) => group.dishIds)
          .filter((id) => !keptDishIds.has(id)),
      );
      return {
        ...meal,
        dishes: meal.dishes.filter(
          (dish) => !dish.dishId || !droppedDishIds.has(dish.dishId),
        ),
        portionGroups: kept,
      };
    }),
  }));
}
