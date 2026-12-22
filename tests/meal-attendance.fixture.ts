import assert from "node:assert/strict";
import type { PrismaClient } from "../src/generated/prisma/client";
import type { AuthPrincipal } from "../src/types/auth";

const SCHOOL_ID = "10000000-0000-4000-8000-000000000001";
const TEACHER_ID = "10000000-0000-4000-8000-000000000002";
const CLASS_ID = "10000000-0000-4000-8000-000000000003";
export const DEMAND_ID = "10000000-0000-4000-8000-000000000004";
const ENTRY_ID = "10000000-0000-4000-8000-000000000005";
export const LUNCH_ID = "10000000-0000-4000-8000-000000000006";
export const THIRD_MEAL_ID = "10000000-0000-4000-8000-000000000007";
export const FOURTH_MEAL_ID = "10000000-0000-4000-8000-000000000008";
export const DATE = new Date("2026-11-04T00:00:00.000Z");

export const teacher: AuthPrincipal = {
  id: TEACHER_ID,
  username: "homeroom_teacher",
  fullName: "Giáo viên chủ nhiệm",
  roleId: "role",
  role: "HOMEROOM_TEACHER",
  orgType: "SCHOOL",
  schoolId: SCHOOL_ID,
  supplierId: null,
  communeFoodSafetyUnitId: null,
  permissions: ["daily_meal_portion.view", "daily_meal_portion.update"],
};

const identity = {
  id: teacher.id,
  username: teacher.username,
  fullName: teacher.fullName,
  roleId: teacher.roleId,
  schoolId: teacher.schoolId,
  supplierId: null,
  communeFoodSafetyUnitId: null,
  status: "ACTIVE",
  Role: {
    code: teacher.role,
    type: "SCHOOL",
    rolePermissions: teacher.permissions.map((code) => ({
      permission: { code, isActive: true },
    })),
  },
  permissionDenials: [],
};

// 04/11/2026 (thứ Tư) lúc 08:00 giờ Việt Nam.
const NOW = new Date("2026-11-04T01:00:00.000Z");
export const clock = () => NOW;
const time = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00.000Z`);

export interface CalendarFixture {
  holidays?: unknown[];
  /** Đợt tạm dừng bán trú còn hiệu lực vào ngày khai suất. */
  pause?: { fromDate: Date; toDate: Date | null } | null;
  hasYear?: boolean;
  hasMenu?: boolean;
  missingSchoolMeal?: boolean;
  mealType?: "LUNCH" | "MEAL_3";
  /** Mốc của trường (specs/batch1-meal-attendance); mặc định chưa cấu hình. */
  windows?: { process: string; timeOfDay: Date }[];
  /** Giờ bắt đầu phát của MEAL_3. */
  thirdMealServingStart?: Date;
  fourthMealServingStart?: Date;
  /** Giờ hoàn thành phân bổ bữa cuối có thực đơn của ngày học trước (mặc định 16:00). */
  afternoonServingEnd?: Date;
  /** Có bữa chiều trong thực đơn ngày học trước hay chỉ có bữa trưa. */
  menuMeals?: ("LUNCH" | "AFTERNOON")[];
  /**
   * Thực đơn & trạng thái ngày học trước (specs/next-day-attendance):
   * "none" không có thực đơn, "pending" chưa phân bổ xong, "allocated" / "served" đã phân bổ. Mặc định "none".
   */
  today?: "none" | "pending" | "allocated" | "served";
  orders?: { batchNo: number; status: string }[];
  rounds?: { batchNo: number; status: string }[];
  mealWithBatch?: string;
  allocated?: boolean;
  groupBComplete?: boolean;
}

export function database(
  status: "NONE" | "DRAFT" | "FINALIZED" = "NONE",
  calendar: CalendarFixture = {},
) {
  const writes: Array<{ operation: string; args: unknown }> = [];
  const assignedClass = {
    id: CLASS_ID,
    name: "3A1",
    academicYear: "2026-2027",
    registeredMealPortions: 30,
    classAllergies: [
      {
        groupNo: 1,
        ingredientEntryId: ENTRY_ID,
        affectedCount: 3,
        IngredientEntry: { Ingredient: { name: "Lạc" } },
      },
    ],
  };
  const meals = [
    {
      id: LUNCH_ID,
      code: "LUNCH",
      name: "Bữa trưa",
      servingStart: time("11:00"),
      isActive: true,
    },
    {
      id: THIRD_MEAL_ID,
      code: "MEAL_3",
      name: "Bữa sáng",
      servingStart: calendar.thirdMealServingStart ?? null,
      isActive: true,
    },
    ...(calendar.fourthMealServingStart
      ? [
          {
            id: FOURTH_MEAL_ID,
            code: "MEAL_4",
            name: "Bữa phụ sáng",
            servingStart: calendar.fourthMealServingStart,
            isActive: true,
          },
        ]
      : []),
  ];
  const demand = {
    id: DEMAND_ID,
    classId: CLASS_ID,
    confirmedByUserId: TEACHER_ID,
    mealDate: DATE,
    mealType: calendar.mealType === "MEAL_3" ? null : "LUNCH",
    schoolMeal: { code: calendar.mealType ?? "LUNCH" },
    schoolMealId: calendar.mealType === "MEAL_3" ? THIRD_MEAL_ID : LUNCH_ID,
    totalPortions: 25,
    allergyNotes: null,
    status: status === "NONE" ? "DRAFT" : status,
    finalizedAt: status === "FINALIZED" ? DATE : null,
    createdAt: DATE,
    updatedAt: DATE,
    portionGroups: [],
    dailyAllergyPortions: [],
  };
  const tx = {
    $queryRaw: () => Promise.resolve([]),
    school: {
      findUnique: () => Promise.resolve({ status: "ACTIVE" }),
      findMany: ({ where }: { where: { OR: unknown[] } }) => {
        assert.deepEqual(where.OR[0], {
          processWindows: { some: { process: "MEAL_ATTENDANCE" } },
        });
        return Promise.resolve([{ id: SCHOOL_ID }]);
      },
    },
    schoolMeal: {
      findMany: () => Promise.resolve(meals),
      findUnique: ({
        where,
      }: {
        where: { schoolId_code: { schoolId: string; code: string } };
      }) => {
        assert.equal(where.schoolId_code.schoolId, SCHOOL_ID);
        if (calendar.missingSchoolMeal) return Promise.resolve(null);
        return Promise.resolve(
          meals.find(({ code }) => code === where.schoolId_code.code) ?? null,
        );
      },
    },
    // Trường chưa cấu hình mốc nhận hàng: mọi bữa là bữa thường (specs/batch1-meal-attendance).
    schoolProcessWindow: {
      findMany: () => Promise.resolve(calendar.windows ?? []),
    },
    user: { findUnique: () => Promise.resolve(identity) },
    schoolMealPause: {
      findFirst: () => Promise.resolve(calendar.pause ?? null),
    },
    schoolAcademicYear: {
      findFirst: () =>
        Promise.resolve(
          calendar.hasYear === false
            ? null
            : { academicYear: "2026-2027", holidays: calendar.holidays ?? [] },
        ),
    },
    menuDay: {
      findFirst: () =>
        Promise.resolve(calendar.hasMenu === false ? null : { id: "menu-day" }),
      count: () =>
        Promise.resolve((calendar.today ?? "none") === "none" ? 0 : 1),
      findMany: () =>
        Promise.resolve(
          (calendar.today ?? "none") === "none"
            ? []
            : [
                {
                  WeeklyMenu: { isSchoolWide: true, grades: [] },
                  menuDayDishes: (
                    calendar.menuMeals ?? ["LUNCH", "AFTERNOON"]
                  ).map((code) =>
                    code === "LUNCH"
                      ? {
                          schoolMeal: {
                            code: "LUNCH",
                            name: "Bữa trưa",
                            sortOrder: 1,
                            servingEnd: time("11:30"),
                          },
                        }
                      : {
                          schoolMeal: {
                            code: "AFTERNOON",
                            name: "Bữa chiều",
                            sortOrder: 2,
                            servingEnd:
                              calendar.afternoonServingEnd ?? time("16:00"),
                          },
                        },
                  ),
                },
              ],
        ),
    },
    class: {
      findMany: (args: { select: { homeroomAssignments?: unknown } }) =>
        Promise.resolve(
          args.select.homeroomAssignments
            ? [
                {
                  ...assignedClass,
                  homeroomAssignments: [{ teacherUserId: TEACHER_ID }],
                },
              ]
            : [
                {
                  gradeId: null,
                  dailyMealPortions: ["LUNCH", "AFTERNOON"].map((code) => ({
                    schoolMeal: { code },
                    status: "FINALIZED",
                    totalPortions: 25,
                    MealAllocation:
                      calendar.today === "served"
                        ? { status: "DISTRIBUTED" }
                        : calendar.today === "allocated" || code === "LUNCH"
                          ? { status: "ALLOCATED" }
                          : null,
                  })),
                },
              ],
        ),
    },
    // Gửi lại suất đã chốt (specs/next-day-attendance): chia lại nhóm suất, đếm lớp còn chưa chốt.
    dailyMealPortionGroup: {
      deleteMany: (args: unknown) => {
        writes.push({ operation: "clearPortionGroups", args });
        return Promise.resolve({ count: 1 });
      },
    },
    menuMealPortionGroup: { findMany: () => Promise.resolve([]) },
    supplyRequest: {
      count: () =>
        Promise.resolve(
          calendar.orders?.filter(
            ({ status }) => !["DRAFT", "CANCELLED"].includes(status),
          ).length ?? 0,
        ),
      findMany: ({ where }: { where: { status: { notIn: string[] } } }) =>
        Promise.resolve(
          calendar.orders?.filter(
            ({ status }) => !where.status.notIn.includes(status),
          ) ?? [],
        ),
    },
    supplyRound: {
      findMany: () => Promise.resolve(calendar.rounds ?? []),
      findUnique: ({
        where,
      }: {
        where: { schoolId_deliveryDate_batchNo: { batchNo: number } };
      }) =>
        Promise.resolve(
          calendar.rounds?.find(
            ({ batchNo }) =>
              batchNo === where.schoolId_deliveryDate_batchNo.batchNo,
          ) ?? null,
        ),
    },
    cookingBatch: {
      count: () => Promise.resolve(calendar.mealWithBatch ? 1 : 0),
      findFirst: ({
        where,
      }: {
        where: { OR: [{ schoolMeal: { code: string } }] };
      }) =>
        Promise.resolve(
          calendar.mealWithBatch === where.OR[0].schoolMeal.code
            ? { id: "batch" }
            : null,
        ),
    },
    // Ngày có bữa tối chưa lớp nào chốt: chưa đủ để chạy bước sau điểm danh.
    weeklyMenu: {
      findMany: () =>
        Promise.resolve([
          {
            isSchoolWide: true,
            grades: [],
            menuDays: [
              {
                menuDayDishes: [
                  {
                    schoolMeal: {
                      code: calendar.groupBComplete ? "LUNCH" : "DINNER",
                    },
                  },
                ],
              },
            ],
          },
        ]),
    },
    classHomeroomAssignment: {
      findFirst: (args: { select?: { Class?: unknown } }) =>
        Promise.resolve(
          args.select?.Class ? { Class: assignedClass } : { id: "assignment" },
        ),
    },
    dailyMealPortion: {
      findFirst: ({
        where,
      }: {
        where: { id?: string; classId?: string; Class?: unknown };
      }) =>
        Promise.resolve(
          where.id || where.Class
            ? {
                ...demand,
                MealAllocation: calendar.allocated
                  ? { id: "allocation" }
                  : null,
              }
            : status === "NONE"
              ? null
              : {
                  id: DEMAND_ID,
                  status,
                  MealAllocation: calendar.allocated
                    ? { id: "allocation" }
                    : null,
                },
        ),
      upsert: (args: unknown) => {
        writes.push({ operation: "upsert", args });
        return Promise.resolve({ id: DEMAND_ID });
      },
      update: (args: unknown) => {
        writes.push({ operation: "update", args });
        return Promise.resolve({ ...demand, status: "FINALIZED" });
      },
      findUniqueOrThrow: () =>
        Promise.resolve({ ...demand, _count: { portionGroups: 0 } }),
    },
    dailyAllergyPortion: {
      deleteMany: (args: unknown) => {
        writes.push({ operation: "deleteAllergies", args });
        return Promise.resolve({ count: 0 });
      },
      createMany: (args: unknown) => {
        writes.push({ operation: "createAllergies", args });
        return Promise.resolve({ count: 1 });
      },
    },
  };
  const db = {
    ...tx,
    $transaction: (operation: (client: typeof tx) => Promise<unknown>) =>
      operation(tx),
  } as unknown as PrismaClient;
  return { db, writes };
}

export const draftInput = (overrides: Record<string, unknown> = {}) => ({
  date: DATE,
  mealType: "LUNCH" as const,
  totalPortions: 25,
  allergyNotes: null,
  // Lớp trong fixture có 1 dị ứng; GVCN bắt buộc khai số suất (kể cả 0).
  allergies: [{ groupNo: 1, portionCount: 0 }],
  ...overrides,
});
