import type { Prisma } from "../../generated/prisma/client";
import { menuRepository } from "./menu.repository";

type Tx = Prisma.TransactionClient;

export const EDITABLE_MENU_STATUSES = ["DRAFT", "REVISION_REQUIRED"] as const;

/** Chỉ sửa được thực đơn chưa gửi (DRAFT) hoặc bị BGH trả về (REVISION_REQUIRED); chờ duyệt và đã duyệt chỉ xem. */
export function canEditMenuDay(dayStatus: string, weekStatus: string) {
  return (
    (EDITABLE_MENU_STATUSES as readonly string[]).includes(weekStatus) &&
    (EDITABLE_MENU_STATUSES as readonly string[]).includes(dayStatus)
  );
}

export type MealRecipeReader = (
  tx: Tx,
  schoolId: string,
  ids: string[],
  gradeIds?: readonly string[],
) => Promise<{
  dishes: {
    dishId: string;
    ingredients: {
      ingredientId: string;
      quantityPerPortion: string;
      unit: string;
    }[];
  }[];
  seasonings: {
    ingredientEntryId: string;
    name: string;
    quantityPerPortion: string;
    unit: string;
  }[];
  ingredientIds: string[];
}>;

/**
 * Đổi `oldId` sang `newId` trong mọi ngày thực đơn đang ở trạng thái sửa được (DRAFT / REVISION_REQUIRED)
 * của trường, tính lại định lượng nguyên liệu và gia vị theo công thức món mới và giữ liên kết nhóm suất.
 */
export async function replaceDishInEditableMenus(
  tx: Tx,
  schoolId: string,
  oldId: string,
  newId: string,
  readRecipe: MealRecipeReader,
): Promise<string[]> {
  if (oldId === newId) return [];
  const days = await tx.menuDay.findMany({
    where: {
      approvalStatus: { in: [...EDITABLE_MENU_STATUSES] },
      WeeklyMenu: {
        schoolId,
        status: { in: [...EDITABLE_MENU_STATUSES] },
      },
      menuDayDishes: {
        some: { dishId: oldId },
      },
    },
    select: {
      id: true,
      weeklyMenuId: true,
      approvalStatus: true,
      WeeklyMenu: {
        select: {
          status: true,
          grades: { select: { gradeId: true } },
        },
      },
      menuDayDishes: {
        orderBy: [{ displayOrder: "asc" }, { dishId: "asc" }],
        select: {
          dishId: true,
          schoolMealId: true,
          displayOrder: true,
          portionSize: true,
          portionUnit: true,
        },
      },
    },
  });

  const changedMenuIds = new Set<string>();
  for (const day of days) {
    if (!canEditMenuDay(day.approvalStatus, day.WeeklyMenu.status)) continue;
    const gradeIds = (day.WeeklyMenu.grades ?? []).map((g) => g.gradeId);
    const meals = new Map<string, typeof day.menuDayDishes>();
    for (const row of day.menuDayDishes) {
      const list = meals.get(row.schoolMealId) ?? [];
      list.push(row);
      meals.set(row.schoolMealId, list);
    }

    for (const [schoolMealId, rawRows] of meals) {
      const mealRows = [...rawRows].sort(
        (a, b) =>
          (a.displayOrder ?? Number.MAX_SAFE_INTEGER) -
            (b.displayOrder ?? Number.MAX_SAFE_INTEGER) ||
          a.dishId.localeCompare(b.dishId),
      );
      const oldRow = mealRows.find((row) => row.dishId === oldId);
      if (!oldRow) continue;
      changedMenuIds.add(day.weeklyMenuId);

      const hasNewAlready = mealRows.some((row) => row.dishId === newId);
      const dishIds = hasNewAlready
        ? mealRows
            .filter((row) => row.dishId !== oldId)
            .map((row) => row.dishId)
        : mealRows.map((row) => (row.dishId === oldId ? newId : row.dishId));

      const recipe = await readRecipe(tx, schoolId, dishIds, gradeIds);

      const oldGroupRows = await tx.menuMealPortionGroupDish.findMany({
        where: { menuDayId: day.id, schoolMealId, dishId: oldId },
        select: { portionGroupId: true },
      });
      let targetGroupIds: string[] = [];
      if (oldGroupRows.length) {
        const groupIds = [
          ...new Set(oldGroupRows.map((row) => row.portionGroupId)),
        ];
        await tx.menuMealPortionGroupDish.deleteMany({
          where: { menuDayId: day.id, schoolMealId, dishId: oldId },
        });
        const existingNewGroups = hasNewAlready
          ? await tx.menuMealPortionGroupDish.findMany({
              where: {
                menuDayId: day.id,
                schoolMealId,
                dishId: newId,
                portionGroupId: { in: groupIds },
              },
              select: { portionGroupId: true },
            })
          : [];
        const existingSet = new Set(
          existingNewGroups.map((row) => row.portionGroupId),
        );
        targetGroupIds = groupIds.filter((gid) => !existingSet.has(gid));
      }

      await tx.menuDayDish.deleteMany({
        where: { menuDayId: day.id, schoolMealId, dishId: oldId },
      });
      if (!hasNewAlready) {
        await tx.menuDayDish.create({
          data: {
            menuDayId: day.id,
            dishId: newId,
            schoolMealId,
            displayOrder: oldRow.displayOrder ?? null,
            portionSize: oldRow.portionSize ?? null,
            portionUnit: oldRow.portionUnit ?? null,
          },
        });
      }

      const mealRef = { menuDayId: day.id, schoolMealId };
      await menuRepository.deleteMealIngredientsByMealId(tx, mealRef);
      await menuRepository.deleteMealSeasoningsByMealId(tx, mealRef);
      if (recipe.dishes.some((dish) => dish.ingredients.length > 0)) {
        await menuRepository.insertMealIngredients(tx, mealRef, recipe);
      }
      if (recipe.seasonings.length > 0) {
        await menuRepository.insertMealSeasonings(
          tx,
          mealRef,
          recipe.seasonings,
        );
      }
      for (const portionGroupId of targetGroupIds) {
        await menuRepository.insertGroupDishes(tx, mealRef, portionGroupId, [
          newId,
        ]);
      }
    }
  }
  return [...changedMenuIds];
}
