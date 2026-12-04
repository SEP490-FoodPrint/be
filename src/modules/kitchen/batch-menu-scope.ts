import type { Prisma } from "../../generated/prisma/client";
import { mealCodeWhere } from "../../utils/school-meal-code";

/**
 * Điều kiện Prisma: lô nấu phục vụ thực đơn/bữa này (bảng nối lô ↔ thực đơn,
 * specs/cooking-batch-menu-dishes). Lô nấu chung nhiều khối được tính cho mọi thực đơn nó phục vụ.
 */
export function batchesServingMeal(meal: {
  menuDayId: string;
  mealType?: string;
}): Prisma.CookingBatchWhereInput {
  return {
    dishes: {
      some: {
        menuDishes: {
          some: {
            menuDayId: meal.menuDayId,
            ...(meal.mealType ? mealCodeWhere(meal.mealType) : {}),
          },
        },
      },
    },
  };
}
