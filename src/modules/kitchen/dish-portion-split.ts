import type { Prisma } from "../../generated/prisma/client";
import {
  allergyGroupTarget,
  expectedSpecialGroupCounts,
  groupAllergies,
  type AllergyGroupRow,
} from "../../utils/allergy-match";
import { classScopeForMenuDay } from "../menu/menu.repository";

type Tx = Prisma.TransactionClient;

/**
 * Nhóm suất của một bữa trong một ngày thực đơn, kèm số suất riêng dự kiến (theo dị ứng lớp đã khai)
 * và số suất riêng thực tế (theo các lớp đã chốt). Dùng để tính số suất của TỪNG món thay vì nhân
 * mọi món với toàn bộ suất của bữa (specs/013-cooking-batch-groups: không suy ra suất bằng nhau giữa các món).
 */
export interface MealGroupSplit {
  defaultDishIds: ReadonlySet<string>;
  special: { id: string; dishIds: ReadonlySet<string> }[];
  /** Suất riêng dự kiến theo nhóm (dị ứng khai của lớp, chưa điểm danh). */
  planned: ReadonlyMap<string, number>;
  /** Suất riêng đã chốt theo nhóm; null khi chưa lớp nào chốt. */
  actual: ReadonlyMap<string, number> | null;
}

/**
 * Số suất của món `dishId` khi bữa có `total` suất và nhóm suất riêng có `counts` suất.
 * Món của nhóm thường: bỏ phần suất riêng không ăn món này. Món chỉ có ở nhóm riêng: chỉ phần nhóm riêng.
 */
export function dishPortionsOf(
  split: MealGroupSplit | null | undefined,
  dishId: string,
  total: number,
  counts: ReadonlyMap<string, number> | null | undefined,
): number {
  if (!split || !split.special.length || total <= 0) return total;
  const countOf = (id: string) => counts?.get(id) ?? 0;
  if (split.defaultDishIds.has(dishId)) {
    const excluded = split.special
      .filter((group) => !group.dishIds.has(dishId))
      .reduce((sum, group) => sum + countOf(group.id), 0);
    return Math.max(0, total - excluded);
  }
  const owners = split.special.filter((group) => group.dishIds.has(dishId));
  // Món không gắn nhóm nào (dữ liệu cũ): giữ đủ suất như trước.
  if (!owners.length) return total;
  const included = owners.reduce((sum, group) => sum + countOf(group.id), 0);
  return Math.min(total, included);
}

/**
 * Nạp nhóm suất của bữa `mealType` ngày thực đơn `menuDayId`; `gradeIds` giới hạn lớp tính suất riêng
 * (đặt hàng tính theo khối). Bữa không có nhóm suất riêng -> null (mọi món tính đủ suất).
 */
export async function loadMealGroupSplit(
  tx: Tx,
  schoolId: string,
  menuDayId: string,
  mealType: string,
  gradeIds?: readonly string[] | null,
): Promise<MealGroupSplit | null> {
  // Client giả trong test cũ không có bảng nhóm suất: coi như bữa không có suất riêng.
  if (!tx.menuMealPortionGroup?.findMany) return null;
  const groups = await tx.menuMealPortionGroup.findMany({
    where: { menuDayId, schoolMeal: { code: mealType } },
    select: {
      id: true,
      isDefault: true,
      dishes: { select: { dishId: true } },
      avoidances: {
        select: {
          ingredientEntryId: true,
          ingredientEntry: {
            select: { Ingredient: { select: { name: true } } },
          },
        },
      },
    },
    orderBy: { id: "asc" },
  });
  const special = groups.filter((group) => !group.isDefault);
  if (!special.length) return null;
  const menuDay = await tx.menuDay.findUnique({
    where: { id: menuDayId },
    select: { menuDate: true },
  });
  if (!menuDay) return null;
  const classWhere: Prisma.ClassWhereInput = {
    AND: [
      classScopeForMenuDay(schoolId, menuDayId),
      { status: "ACTIVE" },
      ...(gradeIds?.length ? [{ gradeId: { in: [...gradeIds] } }] : []),
    ],
  };
  const [declared, finalized] = await Promise.all([
    tx.classAllergy.findMany({
      where: { Class: classWhere, affectedCount: { gt: 0 } },
      select: {
        classId: true,
        groupNo: true,
        ingredientEntryId: true,
        affectedCount: true,
        IngredientEntry: { select: { Ingredient: { select: { name: true } } } },
      },
    }),
    tx.dailyMealPortion.findMany({
      where: {
        mealDate: menuDay.menuDate,
        schoolMeal: { code: mealType },
        status: "FINALIZED",
        Class: classWhere,
      },
      select: {
        portionGroups: { select: { portionGroupId: true, portionCount: true } },
        dailyAllergyPortions: {
          select: {
            groupNo: true,
            ingredientEntryId: true,
            portionCount: true,
            IngredientEntry: {
              select: { Ingredient: { select: { name: true } } },
            },
          },
        },
      },
    }),
  ]);
  const add = (
    target: Map<string, number>,
    from: ReadonlyMap<string, number>,
  ) => {
    for (const [id, count] of from)
      target.set(id, (target.get(id) ?? 0) + count);
  };
  // Dị ứng khai theo lớp: mỗi lớp quy về nhóm suất riêng một lần (nhóm dị ứng tính một lần).
  const planned = new Map<string, number>();
  const byClass = new Map<string, AllergyGroupRow[]>();
  for (const row of declared)
    byClass.set(row.classId, [
      ...(byClass.get(row.classId) ?? []),
      {
        groupNo: row.groupNo,
        ingredientEntryId: row.ingredientEntryId,
        allergenName: row.IngredientEntry.Ingredient.name,
        portionCount: row.affectedCount,
      },
    ]);
  for (const rows of byClass.values())
    add(planned, expectedSpecialGroupCounts(groups, rows));
  let actual: Map<string, number> | null = null;
  for (const demand of finalized) {
    actual ??= new Map();
    if (demand.portionGroups.length) {
      add(
        actual,
        new Map(
          demand.portionGroups
            .filter((row) => special.some((g) => g.id === row.portionGroupId))
            .map((row) => [row.portionGroupId, row.portionCount]),
        ),
      );
      continue;
    }
    add(
      actual,
      expectedSpecialGroupCounts(
        groups,
        demand.dailyAllergyPortions.map((row) => ({
          groupNo: row.groupNo,
          ingredientEntryId: row.ingredientEntryId,
          allergenName: row.IngredientEntry.Ingredient.name,
          portionCount: row.portionCount,
        })),
      ),
    );
  }
  return {
    defaultDishIds: new Set(
      groups
        .filter((group) => group.isDefault)
        .flatMap((group) => group.dishes.map(({ dishId }) => dishId)),
    ),
    special: special.map((group) => ({
      id: group.id,
      dishIds: new Set(group.dishes.map(({ dishId }) => dishId)),
    })),
    planned,
    actual,
  };
}

/**
 * Món có làm học sinh dị ứng đã chốt ăn phải không: mỗi nhóm dị ứng (khai trong ngày) chứa nguyên liệu
 * của món phải được chuyển sang một nhóm suất riêng KHÔNG có món này (quy tắc allergyGroupTarget).
 * Thay cho kiểm tra cũ chặn món chỉ vì lớp có học sinh dị ứng, kể cả khi thực đơn đã lập suất riêng.
 */
export async function recipeAllergyUnsafe(
  tx: Tx,
  menuDate: Date,
  mealType: string,
  schoolId: string,
  entryIds: readonly string[],
  menuDayId: string,
  dishId: string,
): Promise<boolean> {
  if (!tx.menuMealPortionGroup?.findMany) return true;
  const demands = await tx.dailyMealPortion.findMany({
    where: {
      mealDate: menuDate,
      schoolMeal: { code: mealType },
      status: "FINALIZED",
      Class: classScopeForMenuDay(schoolId, menuDayId),
      dailyAllergyPortions: {
        some: {
          ingredientEntryId: { in: [...entryIds] },
          portionCount: { gt: 0 },
        },
      },
    },
    select: {
      dailyAllergyPortions: {
        select: {
          groupNo: true,
          ingredientEntryId: true,
          portionCount: true,
          IngredientEntry: {
            select: { Ingredient: { select: { name: true } } },
          },
        },
      },
    },
  });
  if (!demands.length) return false;
  const groups = await tx.menuMealPortionGroup.findMany({
    where: { menuDayId, schoolMeal: { code: mealType } },
    select: {
      id: true,
      isDefault: true,
      dishes: { select: { dishId: true } },
      avoidances: {
        select: {
          ingredientEntryId: true,
          ingredientEntry: {
            select: { Ingredient: { select: { name: true } } },
          },
        },
      },
    },
    orderBy: { id: "asc" },
  });
  const recipe = new Set(entryIds);
  for (const demand of demands)
    for (const allergyGroup of groupAllergies(
      demand.dailyAllergyPortions.map((row) => ({
        groupNo: row.groupNo,
        ingredientEntryId: row.ingredientEntryId,
        allergenName: row.IngredientEntry.Ingredient.name,
        portionCount: row.portionCount,
      })),
    )) {
      if (!allergyGroup.allergens.some((a) => recipe.has(a.ingredientEntryId)))
        continue;
      const target = allergyGroupTarget(groups, allergyGroup);
      const group = groups.find(({ id }) => id === target);
      if (!group || group.dishes.some((dish) => dish.dishId === dishId))
        return true;
    }
  return false;
}
