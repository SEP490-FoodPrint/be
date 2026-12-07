import type { Prisma } from "../../generated/prisma/client";
import { formatDateDMY } from "../../utils/date-time";
import { mealCodeOf, mealCodeSelect } from "../../utils/school-meal-code";
import { currentAcademicYear } from "./academic-year";

type Tx = Prisma.TransactionClient;

/**
 * Ngày D đang chạy quy trình suất ăn (đặt nguyên liệu → chế biến → phân bổ) của trường,
 * thuộc năm học `academicYear`, tính từ `today` trở đi; null nếu không có.
 */
export type MealDayLockReader = (
  tx: Tx,
  schoolId: string,
  academicYear: string,
  today: Date,
) => Promise<Date | null>;

export interface MealDayMenu {
  isSchoolWide: boolean;
  gradeIds: string[];
  mealTypes: string[];
}

export interface MealDayClass {
  gradeId: string | null;
  portions: {
    mealType: string;
    status: string;
    totalPortions: number;
    allocationStatus: string | null;
  }[];
}

const SERVED: ReadonlySet<string> = new Set(["DISTRIBUTED", "FINALIZED"]);
/** Suất đã phân bổ (kể cả đã bàn giao): mở điểm danh ngày học sau (specs/next-day-attendance). */
export const MEAL_ALLOCATED_STATUSES: ReadonlySet<string> = new Set([
  "ALLOCATED",
  "DISTRIBUTED",
  "FINALIZED",
]);

/**
 * Ngày đã "bàn giao mọi bữa": mỗi lớp có suất đã chốt điểm danh cho từng bữa mà khối của lớp
 * có thực đơn đã duyệt, và mọi suất > 0 đã được bàn giao (`DISTRIBUTED`/`FINALIZED`).
 */
export function isMealDayDone(
  menus: readonly MealDayMenu[],
  classes: readonly MealDayClass[],
  done: ReadonlySet<string> = SERVED,
): boolean {
  for (const row of classes) {
    const required = new Set<string>();
    for (const menu of menus)
      if (
        menu.isSchoolWide ||
        (row.gradeId !== null && menu.gradeIds.includes(row.gradeId))
      )
        for (const mealType of menu.mealTypes) required.add(mealType);
    for (const mealType of required) {
      const portion = row.portions.find((item) => item.mealType === mealType);
      if (!portion || portion.status !== "FINALIZED") return false;
      if (
        portion.totalPortions > 0 &&
        !done.has(portion.allocationStatus ?? "")
      )
        return false;
    }
  }
  return true;
}

export function mealPortionLockMessage(mealDate: Date): string {
  return `Trường đang trong quy trình suất ăn ngày ${formatDateDMY(mealDate)} (đặt nguyên liệu → chế biến → phân bổ). Chỉ sửa số suất, khối, trạng thái lớp sau khi bàn giao xong các bữa của ngày này.`;
}

export const readRunningMealDay: MealDayLockReader = async (
  tx,
  schoolId,
  academicYear,
  today,
) =>
  hasRunningMealDay(tx, schoolId, today, {
    includesDay: (day) => currentAcademicYear(day) === academicYear,
  });

export const excludedCookingStatuses = [
  "COMPLETED",
  "CONFIRMED",
  "CANCELLED",
] as const;
export const unusedOrderStatuses = ["DRAFT", "CANCELLED"] as const;

export async function hasRunningMealDay(
  tx: Tx,
  schoolId: string,
  today: Date,
  options: {
    includesDay?: (day: Date) => boolean;
    allOrders?: boolean;
  } = {},
): Promise<Date | null> {
  const menuScope = { menuDate: { gte: today }, WeeklyMenu: { schoolId } };
  const [orders, rounds, batches] = await Promise.all([
    tx.supplyRequest.findMany({
      where: {
        schoolId,
        ...(options.allOrders ? {} : { orderType: "DIRECT_USE", batchNo: 1 }),
        status: { notIn: [...unusedOrderStatuses] },
        requestedDeliveryDate: { gte: today },
      },
      select: { requestedDeliveryDate: true },
      distinct: ["requestedDeliveryDate"],
    }),
    tx.supplyRound.findMany({
      where: {
        schoolId,
        deliveryDate: { gte: today },
        status: { notIn: ["CLOSED", "NOT_NEEDED"] },
      },
      select: { deliveryDate: true },
    }),
    tx.menuDay.findMany({
      where: {
        ...menuScope,
        cookingBatches: {
          some: { status: { notIn: [...excludedCookingStatuses] } },
        },
      },
      select: { menuDate: true },
    }),
  ]);
  const days = new Set<number>();
  for (const row of orders)
    if (row.requestedDeliveryDate)
      days.add(row.requestedDeliveryDate.getTime());
  for (const row of rounds) days.add(row.deliveryDate.getTime());
  for (const row of batches) days.add(row.menuDate.getTime());
  for (const timestamp of [...days].sort((a, b) => a - b)) {
    const day = new Date(timestamp);
    if (options.includesDay?.(day) === false) continue;
    if (!(await readMealDayDone(tx, schoolId, day))) return day;
  }
  return null;
}

export async function readMealDayDone(
  tx: Tx,
  schoolId: string,
  day: Date,
  done: ReadonlySet<string> = SERVED,
): Promise<boolean> {
  const academicYear = currentAcademicYear(day);
  const [menuDays, classes] = await Promise.all([
    tx.menuDay.findMany({
      where: {
        menuDate: day,
        approvalStatus: "APPROVED",
        WeeklyMenu: { schoolId },
      },
      select: {
        WeeklyMenu: {
          select: {
            isSchoolWide: true,
            grades: { select: { gradeId: true } },
          },
        },
        menuDayDishes: { select: mealCodeSelect },
      },
    }),
    tx.class.findMany({
      where: {
        schoolId,
        academicYear,
        status: "ACTIVE",
        registeredMealPortions: { gt: 0 },
      },
      select: {
        gradeId: true,
        dailyMealPortions: {
          where: { mealDate: day },
          select: {
            ...mealCodeSelect,
            status: true,
            totalPortions: true,
            MealAllocation: { select: { status: true } },
          },
        },
      },
    }),
  ]);
  return (
    menuDays.length > 0 &&
    isMealDayDone(
      menuDays.map((row) => ({
        isSchoolWide: row.WeeklyMenu.isSchoolWide,
        gradeIds: row.WeeklyMenu.grades.map((grade) => grade.gradeId),
        mealTypes: [...new Set(row.menuDayDishes.map(mealCodeOf))],
      })),
      classes.map((row) => ({
        gradeId: row.gradeId,
        portions: row.dailyMealPortions.map((portion) => ({
          mealType: mealCodeOf(portion),
          status: portion.status,
          totalPortions: portion.totalPortions,
          allocationStatus: portion.MealAllocation?.status ?? null,
        })),
      })),
      done,
    )
  );
}
