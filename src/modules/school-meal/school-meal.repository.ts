import type { Prisma } from "../../generated/prisma/client";
import type { schoolMealOverdueScope } from "../../utils/resource-access";
import {
  mealNameKey,
  type DefaultMealTimes,
} from "../../utils/school-meal-code";

export const defaultMealTimesSelect = {
  where: { code: { in: ["LUNCH", "AFTERNOON"] }, deletedAt: null },
  select: { code: true, servingStart: true },
} satisfies Prisma.School$schoolMealsArgs;

const mealSelect = {
  id: true,
  code: true,
  name: true,
  servingStart: true,
  servingEnd: true,
  cookCutoff: true,
  sortOrder: true,
  isActive: true,
} as const satisfies Prisma.SchoolMealSelect;

export type SchoolMealRow = Prisma.SchoolMealGetPayload<{
  select: typeof mealSelect;
}>;
export type SchoolMealFields = Omit<SchoolMealRow, "id" | "code">;

function menuDishesOnDay(
  schoolId: string,
  date: Date,
): Prisma.MenuDayDishWhereInput {
  return { MenuDay: { menuDate: date, WeeklyMenu: { schoolId } } };
}

function dayAllocationSelect(date: Date, schoolId: string) {
  return {
    where: {
      mealDate: date,
      totalPortions: { gt: 0 },
      Class: { schoolId },
    },
    select: {
      totalPortions: true,
      MealAllocation: { select: { status: true } },
    },
  } satisfies Prisma.SchoolMeal$dailyMealPortionsArgs;
}

function selectWithUsage(schoolId: string, earliestWeekStart: Date) {
  return {
    ...mealSelect,
    menuDayDishs: {
      where: {
        MenuDay: {
          WeeklyMenu: { schoolId, weekStartDate: { gte: earliestWeekStart } },
        },
      },
      select: { schoolMealId: true },
      take: 1,
    },
  } as const satisfies Prisma.SchoolMealSelect;
}

export const schoolMealRepository = {
  async findMealProgress(
    tx: Prisma.TransactionClient,
    scope: ReturnType<typeof schoolMealOverdueScope>,
    date: Date,
  ) {
    const freshOrders = {
      requestedDeliveryDate: date,
      orderType: "DIRECT_USE",
      status: { in: ["SENT", "ACCEPTED", "IN_PROGRESS", "COMPLETED"] },
    } satisfies Prisma.SupplyRequestWhereInput;
    const schools = await tx.school.findMany({
      where: {
        status: "ACTIVE",
        ...(scope.kind === "SCHOOL"
          ? { id: scope.schoolId }
          : {
              supplyRequests: {
                some: { ...freshOrders, supplierId: scope.supplierId },
              },
            }),
      },
      orderBy: [{ name: "asc" }, { id: "asc" }],
      select: {
        id: true,
        name: true,
        supplyRequests: {
          where: freshOrders,
          select: {
            deliveries: {
              where: { status: { notIn: ["CANCELLED", "CANCELLED_MEAL"] } },
              select: { status: true },
            },
          },
        },
      },
    });
    return Promise.all(
      schools.map(async (school) => {
        const schoolMeals = await tx.schoolMeal.findMany({
          where: {
            schoolId: school.id,
            menuDayDishs: { some: menuDishesOnDay(school.id, date) },
          },
          orderBy: [{ sortOrder: "asc" }, { code: "asc" }],
          select: {
            ...mealSelect,
            dailyMealPortions: dayAllocationSelect(date, school.id),
            cookingBatchs: {
              where: {
                schoolId: school.id,
                serviceDate: date,
                status: { not: "CANCELLED" },
              },
              select: {
                status: true,
                dishes: {
                  select: {
                    retainedFoodSamples: { take: 1, select: { id: true } },
                  },
                },
              },
            },
          },
        });
        return { ...school, schoolMeals };
      }),
    );
  },
  findMealsForCookingDay(
    tx: Prisma.TransactionClient,
    schoolId: string,
    date: Date,
    code: string,
  ) {
    const dishes = menuDishesOnDay(schoolId, date);
    return tx.schoolMeal.findMany({
      where: { schoolId, OR: [{ code }, { menuDayDishs: { some: dishes } }] },
      orderBy: [{ sortOrder: "asc" }, { code: "asc" }],
      select: {
        id: true,
        code: true,
        name: true,
        sortOrder: true,
        servingStart: true,
        servingEnd: true,
        menuDayDishs: { where: dishes, take: 1, select: { dishId: true } },
        dailyMealPortions: dayAllocationSelect(date, schoolId),
      },
    });
  },
  findSchoolStatus(tx: Prisma.TransactionClient, schoolId: string) {
    return tx.school.findUnique({
      where: { id: schoolId },
      select: { status: true },
    });
  },
  list(
    tx: Prisma.TransactionClient,
    schoolId: string,
    earliestWeekStart: Date,
  ) {
    return tx.schoolMeal.findMany({
      where: { schoolId, deletedAt: null },
      orderBy: [{ sortOrder: "asc" }, { code: "asc" }],
      select: selectWithUsage(schoolId, earliestWeekStart),
    });
  },
  find(
    tx: Prisma.TransactionClient,
    schoolId: string,
    id: string,
    earliestWeekStart: Date,
  ) {
    return tx.schoolMeal.findFirst({
      where: { id, schoolId, deletedAt: null },
      select: selectWithUsage(schoolId, earliestWeekStart),
    });
  },
  listForValidation(
    tx: Prisma.TransactionClient,
    schoolId: string,
    includeDeleted = false,
  ) {
    return tx.schoolMeal.findMany({
      where: includeDeleted ? { schoolId } : { schoolId, deletedAt: null },
      select: { ...mealSelect, deletedAt: true },
    });
  },
  create(
    tx: Prisma.TransactionClient,
    schoolId: string,
    code: string,
    fields: SchoolMealFields,
  ) {
    return tx.schoolMeal.create({
      data: { schoolId, code, ...fields },
      select: mealSelect,
    });
  },
  update(
    tx: Prisma.TransactionClient,
    schoolId: string,
    id: string,
    fields: SchoolMealFields,
  ) {
    return tx.schoolMeal.update({
      where: { id, schoolId, deletedAt: null },
      data: fields,
      select: mealSelect,
    });
  },
  async updateServingStart(
    tx: Prisma.TransactionClient,
    schoolId: string,
    id: string,
    servingStart: Date | null,
  ) {
    await tx.schoolMeal.update({
      where: { id, schoolId, deletedAt: null },
      data: { servingStart },
      select: { id: true },
    });
  },
  async updateSchoolMealTimes(
    tx: Prisma.TransactionClient,
    schoolId: string,
    times: Partial<DefaultMealTimes>,
  ) {
    await tx.school.update({
      where: { id: schoolId },
      data: times,
      select: { id: true },
    });
  },
  async softDelete(
    tx: Prisma.TransactionClient,
    schoolId: string,
    id: string,
    deletedAt: Date,
  ) {
    await tx.schoolMeal.update({
      where: { id, schoolId, deletedAt: null },
      data: { deletedAt },
      select: { id: true },
    });
  },
};

export type SchoolMealRepository = typeof schoolMealRepository;

/** Tên hiển thị của các bữa đã dùng, gồm cả bữa đã xóa mềm. */
export async function findSchoolMealNames(
  db: Pick<Prisma.TransactionClient, "schoolMeal">,
  codesBySchool: ReadonlyMap<string, ReadonlySet<string>>,
): Promise<Map<string, string>> {
  if (!codesBySchool.size) return new Map();
  const rows = await db.schoolMeal.findMany({
    where: {
      OR: [...codesBySchool].map(([schoolId, codes]) => ({
        schoolId,
        code: { in: [...codes] },
      })),
    },
    select: { schoolId: true, code: true, name: true },
  });
  return new Map(
    rows.map((row) => [mealNameKey(row.schoolId, row.code), row.name]),
  );
}
