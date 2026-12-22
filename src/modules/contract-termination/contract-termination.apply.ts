/**
 * Áp dụng bảng ghép nguyên liệu (specs/supplier-contract-termination FR-007, FR-008): thay nguyên liệu của NCC
 * chấm dứt bằng nguyên liệu NCC khác ở mọi nơi dùng cho các ngày SAU ngày hiệu lực; định lượng giữ nguyên.
 * Món/bữa vốn đã có nguyên liệu đích thì gộp một dòng (cộng định lượng sau khi quy đổi đơn vị); khác vai trò
 * hoặc đơn vị không quy đổi được thì báo lỗi, không ghi gì.
 */
import { Prisma } from "../../generated/prisma/client";
import { convertQuantity } from "../../utils/quantity-conversion";
import { formatDay } from "./contract-termination.rules";

type Tx = Prisma.TransactionClient;

export interface ReplacementSide {
  entryId: string;
  ingredientId: string;
  name: string;
  defaultUnit: string;
}

export interface ReplacementPlan {
  schoolId: string;
  from: ReplacementSide;
  to: ReplacementSide;
  /** Ngày cuối còn dùng nguyên liệu cũ; thực đơn, suất theo ngày SAU ngày này mới đổi. */
  lastDay: Date;
}

export const convertible = (from: string, to: string) => {
  try {
    convertQuantity(new Prisma.Decimal(1), from, to);
    return true;
  } catch {
    return false;
  }
};

const convert = (quantity: Prisma.Decimal, from: string, to: string) =>
  convertQuantity(new Prisma.Decimal(quantity), from, to);

async function readRows(tx: Tx, plan: ReplacementPlan) {
  const { schoolId, from, to, lastDay } = plan;
  const dishLines = await tx.dishIngredientEntry.findMany({
    where: {
      ingredientEntryId: { in: [from.entryId, to.entryId] },
      Dish: { schoolId },
    },
    select: {
      dishId: true,
      ingredientEntryId: true,
      ingredientRole: true,
      requiredQuantity: true,
      unit: true,
      Dish: { select: { name: true } },
    },
  });
  const futureDay = {
    menuDate: { gt: lastDay },
    WeeklyMenu: { schoolId },
  };
  const menuLines = await tx.menuDayDishIngredient.findMany({
    where: {
      ingredientId: { in: [from.ingredientId, to.ingredientId] },
      menuDish: { MenuDay: futureDay },
    },
    select: {
      menuDayId: true,
      dishId: true,
      schoolMealId: true,
      ingredientId: true,
      quantityPerPortion: true,
      unit: true,
      menuDish: {
        select: {
          MenuDay: { select: { menuDate: true } },
          Dish: { select: { name: true } },
        },
      },
    },
  });
  const seasonings = await tx.menuMealSeasoning.findMany({
    where: {
      ingredientEntryId: { in: [from.entryId, to.entryId] },
      menuDay: futureDay,
    },
    select: {
      menuDayId: true,
      schoolMealId: true,
      ingredientEntryId: true,
      quantityPerPortion: true,
      unit: true,
      menuDay: { select: { menuDate: true } },
      lots: { select: { id: true, usedAt: true } },
    },
  });
  return { dishLines, menuLines, seasonings };
}

/** Các vướng mắc khiến không thay được (rỗng = thay được). */
export async function replacementIssues(
  tx: Tx,
  plan: ReplacementPlan,
): Promise<string[]> {
  const { from, to } = plan;
  const issues: string[] = [];
  if (!convertible(from.defaultUnit, to.defaultUnit))
    issues.push(
      `“${from.name}” tính theo ${from.defaultUnit}, còn “${to.name}” tính theo ${to.defaultUnit}: không quy đổi được nên không thay thế cho nhau được.`,
    );
  const { dishLines, menuLines, seasonings } = await readRows(tx, plan);
  for (const line of dishLines.filter(
    (row) => row.ingredientEntryId === from.entryId,
  )) {
    const target = dishLines.find(
      (row) =>
        row.dishId === line.dishId && row.ingredientEntryId === to.entryId,
    );
    if (!convertible(line.unit, to.defaultUnit))
      issues.push(
        `Món “${line.Dish.name}” dùng “${from.name}” theo ${line.unit}, không quy đổi sang ${to.defaultUnit} của “${to.name}” được.`,
      );
    else if (
      target &&
      (target.ingredientRole !== line.ingredientRole ||
        !convertible(line.unit, target.unit))
    )
      issues.push(
        `Món “${line.Dish.name}” đã có sẵn “${to.name}” nhưng dùng khác cách (khác vai trò hoặc đơn vị), nên không cộng chung lượng “${from.name}” vào được.`,
      );
  }
  for (const line of menuLines.filter(
    (row) => row.ingredientId === from.ingredientId,
  )) {
    const target = menuLines.find(
      (row) =>
        row.ingredientId === to.ingredientId &&
        row.menuDayId === line.menuDayId &&
        row.dishId === line.dishId &&
        row.schoolMealId === line.schoolMealId,
    );
    if (
      !convertible(line.unit, to.defaultUnit) ||
      (target && !convertible(line.unit, target.unit))
    )
      issues.push(
        `Thực đơn ngày ${formatDay(line.menuDish.MenuDay.menuDate)}, món “${line.menuDish.Dish.name}”: đơn vị ${line.unit} không quy đổi sang nguyên liệu thay thế được.`,
      );
  }
  for (const row of seasonings.filter(
    (item) => item.ingredientEntryId === from.entryId,
  )) {
    const target = seasonings.find(
      (item) =>
        item.ingredientEntryId === to.entryId &&
        item.menuDayId === row.menuDayId &&
        item.schoolMealId === row.schoolMealId,
    );
    const day = formatDay(row.menuDay.menuDate);
    if (
      !convertible(row.unit, to.defaultUnit) ||
      (target && !convertible(row.unit, target.unit))
    )
      issues.push(
        `Gia vị bữa ăn ngày ${day}: đơn vị ${row.unit} không quy đổi sang nguyên liệu thay thế được.`,
      );
    if (row.lots.some((lot) => lot.usedAt))
      issues.push(
        `Gia vị bữa ăn ngày ${day} đã xuất kho, không đổi sang nguyên liệu khác được.`,
      );
  }
  return [...new Set(issues)];
}

/** Thay nguyên liệu; gọi sau `replacementIssues` rỗng, trong cùng giao dịch. */
export async function applyReplacement(tx: Tx, plan: ReplacementPlan) {
  const { schoolId, from, to, lastDay } = plan;
  const { dishLines, menuLines, seasonings } = await readRows(tx, plan);

  // 1. Công thức món.
  for (const line of dishLines.filter(
    (row) => row.ingredientEntryId === from.entryId,
  )) {
    const target = dishLines.find(
      (row) =>
        row.dishId === line.dishId && row.ingredientEntryId === to.entryId,
    );
    if (target) {
      await tx.dishIngredientEntry.update({
        where: {
          dishId_ingredientEntryId: {
            dishId: line.dishId,
            ingredientEntryId: to.entryId,
          },
        },
        data: {
          requiredQuantity: new Prisma.Decimal(target.requiredQuantity).add(
            convert(line.requiredQuantity, line.unit, target.unit),
          ),
        },
      });
      await tx.dishIngredientEntry.delete({
        where: {
          dishId_ingredientEntryId: {
            dishId: line.dishId,
            ingredientEntryId: from.entryId,
          },
        },
      });
    } else
      await tx.dishIngredientEntry.update({
        where: {
          dishId_ingredientEntryId: {
            dishId: line.dishId,
            ingredientEntryId: from.entryId,
          },
        },
        data: { ingredientEntryId: to.entryId },
      });
  }

  // 2. Nguyên liệu cố định của món trong thực đơn các ngày sau.
  for (const line of menuLines.filter(
    (row) => row.ingredientId === from.ingredientId,
  )) {
    const key = {
      menuDayId: line.menuDayId,
      dishId: line.dishId,
      schoolMealId: line.schoolMealId,
    };
    const target = menuLines.find(
      (row) =>
        row.ingredientId === to.ingredientId &&
        row.menuDayId === line.menuDayId &&
        row.dishId === line.dishId &&
        row.schoolMealId === line.schoolMealId,
    );
    const where = (ingredientId: string) => ({
      menuDayId_dishId_schoolMealId_ingredientId: { ...key, ingredientId },
    });
    if (target) {
      await tx.menuDayDishIngredient.update({
        where: where(to.ingredientId),
        data: {
          quantityPerPortion: new Prisma.Decimal(target.quantityPerPortion).add(
            convert(line.quantityPerPortion, line.unit, target.unit),
          ),
        },
      });
      await tx.menuDayDishIngredient.delete({
        where: where(from.ingredientId),
      });
    } else
      await tx.menuDayDishIngredient.update({
        where: where(from.ingredientId),
        data: { ingredientId: to.ingredientId },
      });
  }

  // 3. Gia vị chung của bữa các ngày sau: bỏ lô cũ đã giữ chỗ (chưa xuất) rồi đổi nguyên liệu.
  for (const row of seasonings.filter(
    (item) => item.ingredientEntryId === from.entryId,
  )) {
    if (row.lots.length)
      await tx.menuMealSeasoningLot.deleteMany({
        where: { id: { in: row.lots.map((lot) => lot.id) }, usedAt: null },
      });
    const target = seasonings.find(
      (item) =>
        item.ingredientEntryId === to.entryId &&
        item.menuDayId === row.menuDayId &&
        item.schoolMealId === row.schoolMealId,
    );
    const where = (ingredientEntryId: string) => ({
      menuDayId_schoolMealId_ingredientEntryId: {
        menuDayId: row.menuDayId,
        schoolMealId: row.schoolMealId,
        ingredientEntryId,
      },
    });
    if (target) {
      await tx.menuMealSeasoning.update({
        where: where(to.entryId),
        data: {
          quantityPerPortion: new Prisma.Decimal(target.quantityPerPortion).add(
            convert(row.quantityPerPortion, row.unit, target.unit),
          ),
        },
      });
      await tx.menuMealSeasoning.delete({ where: where(from.entryId) });
    } else
      await tx.menuMealSeasoning.update({
        where: where(from.entryId),
        data: { ingredientEntryId: to.entryId },
      });
  }

  // 4. Dị ứng của lớp: trùng thì giữ một dòng với số học sinh lớn hơn.
  await tx.$executeRaw`
    UPDATE "foodprint"."class_allergies" target
       SET "affected_count" = GREATEST(target."affected_count", source."affected_count"), "updated_at" = now()
      FROM "foodprint"."class_allergies" source
      JOIN "foodprint"."classes" klass ON klass."id" = source."class_id"
     WHERE klass."school_id" = ${schoolId}::uuid
       AND source."ingredient_entry_id" = ${from.entryId}::uuid
       AND target."class_id" = source."class_id"
       AND target."group_no" = source."group_no"
       AND target."ingredient_entry_id" = ${to.entryId}::uuid`;
  await tx.$executeRaw`
    DELETE FROM "foodprint"."class_allergies" source
     USING "foodprint"."class_allergies" target, "foodprint"."classes" klass
     WHERE klass."id" = source."class_id"
       AND klass."school_id" = ${schoolId}::uuid
       AND source."ingredient_entry_id" = ${from.entryId}::uuid
       AND target."class_id" = source."class_id"
       AND target."group_no" = source."group_no"
       AND target."ingredient_entry_id" = ${to.entryId}::uuid`;
  await tx.$executeRaw`
    UPDATE "foodprint"."class_allergies" source
       SET "ingredient_entry_id" = ${to.entryId}::uuid, "updated_at" = now()
      FROM "foodprint"."classes" klass
     WHERE klass."id" = source."class_id"
       AND klass."school_id" = ${schoolId}::uuid
       AND source."ingredient_entry_id" = ${from.entryId}::uuid`;

  // 5. Nhóm suất tránh dị ứng của thực đơn các ngày sau.
  await tx.$executeRaw`
    DELETE FROM "foodprint"."menu_meal_portion_group_avoidances" source
     USING "foodprint"."menu_meal_portion_groups" grp,
           "foodprint"."menu_days" day,
           "foodprint"."weekly_menus" menu,
           "foodprint"."menu_meal_portion_group_avoidances" target
     WHERE grp."id" = source."portion_group_id"
       AND day."id" = grp."menu_day_id"
       AND menu."id" = day."weekly_menu_id"
       AND menu."school_id" = ${schoolId}::uuid
       AND day."menu_date" > ${lastDay}::date
       AND source."ingredient_entry_id" = ${from.entryId}::uuid
       AND target."portion_group_id" = source."portion_group_id"
       AND target."ingredient_entry_id" = ${to.entryId}::uuid`;
  await tx.$executeRaw`
    UPDATE "foodprint"."menu_meal_portion_group_avoidances" source
       SET "ingredient_entry_id" = ${to.entryId}::uuid
      FROM "foodprint"."menu_meal_portion_groups" grp,
           "foodprint"."menu_days" day,
           "foodprint"."weekly_menus" menu
     WHERE grp."id" = source."portion_group_id"
       AND day."id" = grp."menu_day_id"
       AND menu."id" = day."weekly_menu_id"
       AND menu."school_id" = ${schoolId}::uuid
       AND day."menu_date" > ${lastDay}::date
       AND source."ingredient_entry_id" = ${from.entryId}::uuid`;

  // 6. Suất dị ứng đã điểm danh cho các ngày sau: trùng thì giữ số suất lớn hơn.
  await tx.$executeRaw`
    UPDATE "foodprint"."daily_allergy_portions" target
       SET "portion_count" = GREATEST(target."portion_count", source."portion_count"), "updated_at" = now()
      FROM "foodprint"."daily_allergy_portions" source
      JOIN "foodprint"."daily_meal_portions" portion ON portion."id" = source."daily_meal_portion_id"
      JOIN "foodprint"."classes" klass ON klass."id" = portion."class_id"
     WHERE klass."school_id" = ${schoolId}::uuid
       AND portion."meal_date" > ${lastDay}::date
       AND source."ingredient_entry_id" = ${from.entryId}::uuid
       AND target."daily_meal_portion_id" = source."daily_meal_portion_id"
       AND target."class_id" = source."class_id"
       AND target."group_no" = source."group_no"
       AND target."ingredient_entry_id" = ${to.entryId}::uuid`;
  await tx.$executeRaw`
    DELETE FROM "foodprint"."daily_allergy_portions" source
     USING "foodprint"."daily_allergy_portions" target,
           "foodprint"."daily_meal_portions" portion,
           "foodprint"."classes" klass
     WHERE portion."id" = source."daily_meal_portion_id"
       AND klass."id" = portion."class_id"
       AND klass."school_id" = ${schoolId}::uuid
       AND portion."meal_date" > ${lastDay}::date
       AND source."ingredient_entry_id" = ${from.entryId}::uuid
       AND target."daily_meal_portion_id" = source."daily_meal_portion_id"
       AND target."class_id" = source."class_id"
       AND target."group_no" = source."group_no"
       AND target."ingredient_entry_id" = ${to.entryId}::uuid`;
  await tx.$executeRaw`
    UPDATE "foodprint"."daily_allergy_portions" source
       SET "ingredient_entry_id" = ${to.entryId}::uuid, "updated_at" = now()
      FROM "foodprint"."daily_meal_portions" portion,
           "foodprint"."classes" klass
     WHERE portion."id" = source."daily_meal_portion_id"
       AND klass."id" = portion."class_id"
       AND klass."school_id" = ${schoolId}::uuid
       AND portion."meal_date" > ${lastDay}::date
       AND source."ingredient_entry_id" = ${from.entryId}::uuid`;
}

/** Kết quả hoàn tất chấm dứt (lưu `supplier_contract_terminations.outcome`, FR-018). */
export interface TerminationOutcome {
  replaced: { from: string; to: string; supplierName: string; auto: boolean }[];
  removedDishes: string[];
  /** Id của món bị ngừng (cùng thứ tự `removedDishes`), để dùng lại khi ghép muộn. */
  removedDishIds: string[];
  /** Ngày (yyyy-mm-dd) có thực đơn bị bỏ món, cần chọn lại món và duyệt lại. */
  reopenedMenuDays: string[];
  hiddenAllergies: {
    className: string;
    groupNo: number;
    ingredient: string;
    affectedCount: number;
  }[];
  returnedLots: {
    ingredient: string;
    lotCode: string;
    quantity: string;
    unit: string;
  }[];
  cancelledOrders: string[];
  /** Đơn sau ngày hiệu lực không hủy được (đang giao, hoặc có nguyên liệu của hợp đồng khác). */
  keptOrders: string[];
  skipped: string[];
}

export interface RemovalPlan {
  schoolId: string;
  terminationId: string;
  lastDay: Date;
  /** Nguyên liệu của trường (của NCC cũ) không ghép được. */
  entryIds: string[];
  ingredientIds: string[];
}

const isoDay = (day: Date) => day.toISOString().slice(0, 10);

/**
 * Nguyên liệu không ghép được (FR-018): ngừng món dùng nó, bỏ món khỏi thực đơn các ngày sau và chuyển thực đơn
 * đã gửi/đã duyệt về "Cần chỉnh sửa", bỏ gia vị bữa/tránh dị ứng/suất dị ứng các ngày sau, ẩn dị ứng lớp
 * (lưu bản ghi).
 */
export async function removeEntries(
  tx: Tx,
  plan: RemovalPlan,
): Promise<
  Pick<
    TerminationOutcome,
    "removedDishes" | "removedDishIds" | "reopenedMenuDays" | "hiddenAllergies"
  >
> {
  const { schoolId, lastDay, entryIds, ingredientIds } = plan;
  if (!entryIds.length)
    return {
      removedDishes: [],
      removedDishIds: [],
      reopenedMenuDays: [],
      hiddenAllergies: [],
    };

  // 1. Ngừng món.
  const dishes = await tx.dish.findMany({
    where: {
      schoolId,
      status: "ACTIVE",
      dishIngredientEntries: { some: { ingredientEntryId: { in: entryIds } } },
    },
    select: { id: true, name: true },
    orderBy: { name: "asc" },
  });
  const dishIds = dishes.map((dish) => dish.id);
  if (dishIds.length)
    await tx.dish.updateMany({
      where: { id: { in: dishIds } },
      data: { status: "INACTIVE" },
    });

  // 2. Bỏ món khỏi thực đơn các ngày sau; thực đơn đã gửi/đã duyệt chuyển "Cần chỉnh sửa".
  // Món đã lập mẻ nấu là dữ liệu lịch sử (FK Restrict từ mẻ nấu): giữ nguyên, không xóa.
  const menuDishes = await tx.menuDayDish.findMany({
    where: {
      MenuDay: { menuDate: { gt: lastDay }, WeeklyMenu: { schoolId } },
      OR: [
        { dishId: { in: dishIds } },
        { ingredients: { some: { ingredientId: { in: ingredientIds } } } },
      ],
      cookingBatchDishes: { none: {} },
      cookingBatchMenuDishes: { none: {} },
      cookingBatches: { none: {} },
    },
    select: {
      menuDayId: true,
      dishId: true,
      schoolMealId: true,
      MenuDay: {
        select: {
          menuDate: true,
          weeklyMenuId: true,
          WeeklyMenu: { select: { status: true } },
        },
      },
    },
  });
  for (const row of menuDishes) {
    const key = {
      menuDayId: row.menuDayId,
      dishId: row.dishId,
      schoolMealId: row.schoolMealId,
    };
    await tx.menuMealPortionGroupDish.deleteMany({ where: key });
    await tx.menuDayDish.delete({
      where: { menuDayId_dishId_schoolMealId: key },
    });
  }
  const submitted = menuDishes.filter(
    (row) => row.MenuDay.WeeklyMenu.status !== "DRAFT",
  );
  if (submitted.length) {
    await tx.menuDay.updateMany({
      where: {
        id: { in: [...new Set(submitted.map((row) => row.menuDayId))] },
        approvalStatus: { in: ["APPROVED", "PENDING_APPROVAL"] },
      },
      data: { approvalStatus: "REVISION_REQUIRED" },
    });
    await tx.weeklyMenu.updateMany({
      where: {
        id: {
          in: [...new Set(submitted.map((row) => row.MenuDay.weeklyMenuId))],
        },
        status: { in: ["APPROVED", "PENDING_APPROVAL"] },
      },
      data: { status: "REVISION_REQUIRED" },
    });
  }

  // 3. Gia vị bữa các ngày sau (bỏ lô giữ chỗ chưa xuất; đã xuất thì giữ nguyên).
  const seasonings = await tx.menuMealSeasoning.findMany({
    where: {
      ingredientEntryId: { in: entryIds },
      menuDay: { menuDate: { gt: lastDay }, WeeklyMenu: { schoolId } },
    },
    select: {
      menuDayId: true,
      schoolMealId: true,
      ingredientEntryId: true,
      lots: { select: { id: true, usedAt: true } },
    },
  });
  for (const row of seasonings) {
    if (row.lots.some((lot) => lot.usedAt)) continue;
    if (row.lots.length)
      await tx.menuMealSeasoningLot.deleteMany({
        where: { id: { in: row.lots.map((lot) => lot.id) } },
      });
    await tx.menuMealSeasoning.delete({
      where: {
        menuDayId_schoolMealId_ingredientEntryId: {
          menuDayId: row.menuDayId,
          schoolMealId: row.schoolMealId,
          ingredientEntryId: row.ingredientEntryId,
        },
      },
    });
  }

  // 4. Tránh dị ứng, suất dị ứng các ngày sau.
  for (const entryId of entryIds) {
    await tx.$executeRaw`
      DELETE FROM "foodprint"."menu_meal_portion_group_avoidances" source
       USING "foodprint"."menu_meal_portion_groups" grp,
             "foodprint"."menu_days" day,
             "foodprint"."weekly_menus" menu
       WHERE grp."id" = source."portion_group_id"
         AND day."id" = grp."menu_day_id"
         AND menu."id" = day."weekly_menu_id"
         AND menu."school_id" = ${schoolId}::uuid
         AND day."menu_date" > ${lastDay}::date
         AND source."ingredient_entry_id" = ${entryId}::uuid`;
    await tx.$executeRaw`
      DELETE FROM "foodprint"."daily_allergy_portions" source
       USING "foodprint"."daily_meal_portions" portion,
             "foodprint"."classes" klass
       WHERE portion."id" = source."daily_meal_portion_id"
         AND klass."id" = portion."class_id"
         AND klass."school_id" = ${schoolId}::uuid
         AND portion."meal_date" > ${lastDay}::date
         AND source."ingredient_entry_id" = ${entryId}::uuid`;
  }

  // 5. Ẩn dị ứng lớp: lưu bản ghi rồi bỏ khỏi danh sách đang dùng.
  const allergies = await tx.classAllergy.findMany({
    where: { ingredientEntryId: { in: entryIds }, Class: { schoolId } },
    select: {
      classId: true,
      groupNo: true,
      ingredientEntryId: true,
      affectedCount: true,
      Class: { select: { name: true } },
      IngredientEntry: { select: { Ingredient: { select: { name: true } } } },
    },
  });
  if (allergies.length) {
    await tx.classAllergyArchive.createMany({
      data: allergies.map((row) => ({
        terminationId: plan.terminationId,
        classId: row.classId,
        groupNo: row.groupNo,
        ingredientEntryId: row.ingredientEntryId,
        affectedCount: row.affectedCount,
      })),
    });
    await tx.classAllergy.deleteMany({
      where: { ingredientEntryId: { in: entryIds }, Class: { schoolId } },
    });
  }

  return {
    removedDishes: dishes.map((dish) => dish.name),
    removedDishIds: dishIds,
    reopenedMenuDays: [
      ...new Set(menuDishes.map((row) => isoDay(row.MenuDay.menuDate))),
    ].sort(),
    hiddenAllergies: allergies.map((row) => ({
      className: row.Class.name,
      groupNo: row.groupNo,
      ingredient: row.IngredientEntry.Ingredient.name,
      affectedCount: row.affectedCount,
    })),
  };
}

/** Tồn kho của NCC cũ không xuất được nữa: ghi xuất "Trả lại NCC" phần còn lại, lô về 0 (FR-018). */
export async function returnStock(
  tx: Tx,
  input: { terminationId: string; supplierName: string; entryIds: string[] },
): Promise<TerminationOutcome["returnedLots"]> {
  if (!input.entryIds.length) return [];
  const lots = await tx.ingredientLot.findMany({
    where: {
      availableQuantity: { gt: 0 },
      status: { in: ["AVAILABLE", "BLOCKED"] },
      DeliveryItem: { ingredientEntryId: { in: input.entryIds } },
    },
    select: {
      id: true,
      lotCode: true,
      availableQuantity: true,
      unit: true,
      DeliveryItem: {
        select: {
          IngredientEntry: {
            select: { Ingredient: { select: { name: true } } },
          },
        },
      },
    },
    orderBy: { lotCode: "asc" },
  });
  const returned: TerminationOutcome["returnedLots"] = [];
  for (const lot of lots) {
    await tx.menuMealSeasoningLot.deleteMany({
      where: { ingredientLotId: lot.id, usedAt: null },
    });
    await tx.inventoryTransaction.create({
      data: {
        ingredientLotId: lot.id,
        movementType: "ADJUSTMENT_OUT",
        quantity: lot.availableQuantity,
        unit: lot.unit,
        referenceType: "SUPPLIER_CONTRACT_TERMINATION",
        referenceId: input.terminationId,
        note: `Trả lại ${input.supplierName} do chấm dứt hợp đồng.`,
      },
    });
    await tx.ingredientLot.update({
      where: { id: lot.id },
      data: { availableQuantity: 0, status: "DEPLETED" },
    });
    returned.push({
      ingredient: lot.DeliveryItem.IngredientEntry?.Ingredient.name ?? "",
      lotCode: lot.lotCode,
      quantity: new Prisma.Decimal(lot.availableQuantity).toString(),
      unit: lot.unit,
    });
  }
  return returned;
}

const CANCELLABLE_DELIVERIES: ReadonlySet<string> = new Set([
  "CREATED",
  "PREPARING",
  "CANCELLED",
  "REJECTED",
]);

/**
 * Hủy đơn của NCC cũ giao sau ngày hiệu lực (kể cả đã tiếp nhận) và phiếu giao chưa xuất (FR-018).
 * Đơn đang giao hoặc có nguyên liệu của hợp đồng khác còn hiệu lực thì giữ.
 */
export async function cancelOrders(
  tx: Tx,
  input: {
    schoolId: string;
    supplierId: string;
    lastDay: Date;
    entryIds: string[];
  },
): Promise<Pick<TerminationOutcome, "cancelledOrders" | "keptOrders">> {
  const orders = await tx.supplyRequest.findMany({
    where: {
      schoolId: input.schoolId,
      supplierId: input.supplierId,
      requestedDeliveryDate: { gt: input.lastDay },
      status: { in: ["DRAFT", "SENT", "ACCEPTED", "IN_PROGRESS"] },
    },
    select: {
      id: true,
      requestNo: true,
      supplyRequestItems: { select: { ingredientEntryId: true } },
      deliveries: { select: { status: true } },
    },
    orderBy: [{ requestedDeliveryDate: "asc" }, { requestNo: "asc" }],
  });
  const affected = new Set(input.entryIds);
  const cancelledOrders: string[] = [];
  const keptOrders: string[] = [];
  for (const order of orders) {
    if (
      order.supplyRequestItems.some(
        (item) => !affected.has(item.ingredientEntryId),
      ) ||
      order.deliveries.some(
        (delivery) => !CANCELLABLE_DELIVERIES.has(delivery.status),
      )
    ) {
      keptOrders.push(order.requestNo);
      continue;
    }
    await tx.delivery.updateMany({
      where: {
        supplyRequestId: order.id,
        status: { in: ["CREATED", "PREPARING"] },
      },
      data: { status: "CANCELLED" },
    });
    await tx.supplyRequest.update({
      where: { id: order.id },
      data: { status: "CANCELLED" },
    });
    cancelledOrders.push(order.requestNo);
  }
  return { cancelledOrders, keptOrders };
}

/**
 * Ghép muộn sau khi đã chấm dứt (FR-021): dị ứng lớp đã ẩn của nguyên liệu cũ hiện lại, chuyển sang nguyên liệu
 * mới (trùng thì giữ số học sinh lớn hơn); món đã ngừng được dùng lại khi không còn nguyên liệu nào chưa ghép.
 * Món đã bỏ khỏi thực đơn không tự thêm lại: nhân viên dinh dưỡng chọn lại món.
 */
export async function restoreAfterLateMapping(
  tx: Tx,
  input: {
    terminationId: string;
    schoolId: string;
    fromEntryId: string;
    toEntryId: string;
    removedDishIds: string[];
    /** Nguyên liệu của NCC cũ vẫn chưa ghép (sau lần ghép này). */
    orphanEntryIds: string[];
  },
): Promise<{ restoredDishIds: string[]; restoredAllergies: number }> {
  const archived = await tx.classAllergyArchive.findMany({
    where: {
      terminationId: input.terminationId,
      ingredientEntryId: input.fromEntryId,
    },
    select: { id: true, classId: true, groupNo: true, affectedCount: true },
  });
  for (const row of archived) {
    const key = {
      classId: row.classId,
      groupNo: row.groupNo,
      ingredientEntryId: input.toEntryId,
    };
    const existing = await tx.classAllergy.findUnique({
      where: { classId_groupNo_ingredientEntryId: key },
      select: { affectedCount: true },
    });
    if (existing)
      await tx.classAllergy.update({
        where: { classId_groupNo_ingredientEntryId: key },
        data: {
          affectedCount: Math.max(existing.affectedCount, row.affectedCount),
        },
      });
    else
      await tx.classAllergy.create({
        data: { ...key, affectedCount: row.affectedCount },
      });
  }
  if (archived.length)
    await tx.classAllergyArchive.deleteMany({
      where: { id: { in: archived.map((row) => row.id) } },
    });

  const orphan = new Set(input.orphanEntryIds);
  const dishes = input.removedDishIds.length
    ? await tx.dish.findMany({
        where: {
          id: { in: input.removedDishIds },
          schoolId: input.schoolId,
          status: "INACTIVE",
        },
        select: {
          id: true,
          dishIngredientEntries: { select: { ingredientEntryId: true } },
        },
      })
    : [];
  const restoredDishIds = dishes
    .filter(
      (dish) =>
        !dish.dishIngredientEntries.some((line) =>
          orphan.has(line.ingredientEntryId),
        ),
    )
    .map((dish) => dish.id);
  if (restoredDishIds.length)
    await tx.dish.updateMany({
      where: { id: { in: restoredDishIds } },
      data: { status: "ACTIVE" },
    });
  return { restoredDishIds, restoredAllergies: archived.length };
}
