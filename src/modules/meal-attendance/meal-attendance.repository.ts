import type { Prisma } from "../../generated/prisma/client";
import type { SchoolProcess } from "../../generated/prisma/enums";
import { classesWithApprovedMeal } from "../../utils/menu-meals";
import { minuteOfTime } from "../school-time-window/batch1-meal";
import {
  mealCodeSelect,
  mealCodeWhere,
  type schoolMealForWrite,
} from "../../utils/school-meal-code";

type SubmissionKey = { classId: string; mealDate: Date; mealType: string };
type MealForWrite = ReturnType<typeof schoolMealForWrite>;

function submissionWhere({ classId, mealDate, mealType }: SubmissionKey) {
  return { classId, mealDate, ...mealCodeWhere(mealType) };
}

export const assignedClassSelect = {
  Class: {
    select: {
      id: true,
      name: true,
      academicYear: true,
      registeredMealPortions: true,
      classAllergies: {
        select: {
          groupNo: true,
          ingredientEntryId: true,
          affectedCount: true,
          IngredientEntry: {
            select: { Ingredient: { select: { name: true } } },
          },
        },
        orderBy: [{ groupNo: "asc" }, { ingredientEntryId: "asc" }],
      },
    },
  },
} as const satisfies Prisma.ClassHomeroomAssignmentSelect;

export function createMealAttendanceRepository() {
  return {
    async readMealSummary(
      tx: Prisma.TransactionClient,
      key: {
        schoolId: string;
        date: Date;
        mealType: string;
        teacherUserId?: string;
      },
    ) {
      const meal = mealCodeWhere(key.mealType);
      const classWhere: Prisma.ClassWhereInput = {
        ...classesWithApprovedMeal(key.schoolId, key.date, meal),
        ...(key.teacherUserId && {
          homeroomAssignments: {
            some: { teacherUserId: key.teacherUserId, endedAt: null },
          },
        }),
      };
      const where: Prisma.DailyMealPortionWhereInput = {
        mealDate: key.date,
        ...meal,
        Class: classWhere,
      };
      const demand = await tx.dailyMealPortion.aggregate({
        where: { ...where, status: "FINALIZED" },
        _sum: { totalPortions: true },
        _count: true,
      });
      const pending = await tx.dailyMealPortion.count({
        where: { ...where, status: "DRAFT" },
      });
      const schoolClasses = await tx.class.findMany({
        where: classWhere,
        select: {
          id: true,
          name: true,
          gradeId: true,
          grade: { select: { id: true, name: true } },
          registeredMealPortions: true,
          homeroomAssignments: {
            where: { endedAt: null },
            select: { Teacher: { select: { fullName: true } } },
          },
        },
        orderBy: { name: "asc" },
      });
      const portions = await tx.dailyMealPortion.findMany({
        where,
        select: {
          id: true,
          classId: true,
          totalPortions: true,
          status: true,
          finalizedAt: true,
          allergyNotes: true,
          User: { select: { fullName: true } },
        },
      });
      return { demand, pending, schoolClasses, portions };
    },
    findAssignedClass(
      tx: Prisma.TransactionClient,
      teacherUserId: string,
      schoolId: string,
      academicYear: string,
    ) {
      return tx.classHomeroomAssignment.findFirst({
        where: {
          teacherUserId,
          endedAt: null,
          Class: { schoolId, academicYear, status: "ACTIVE" },
        },
        select: assignedClassSelect,
      });
    },
    findAcademicYearOn(
      tx: Prisma.TransactionClient,
      schoolId: string,
      date: Date,
    ) {
      return tx.schoolAcademicYear.findFirst({
        where: { schoolId, startDate: { lte: date }, endDate: { gte: date } },
        select: { academicYear: true, holidays: true },
        orderBy: { startDate: "desc" },
      });
    },
    findClassMenuDay(
      tx: Prisma.TransactionClient,
      key: {
        schoolId: string;
        classId: string;
        date: Date;
        mealType: string;
      },
    ) {
      return tx.menuDay.findFirst({
        where: {
          menuDate: key.date,
          menuDayDishes: { some: mealCodeWhere(key.mealType) },
          WeeklyMenu: {
            schoolId: key.schoolId,
            OR: [
              { isSchoolWide: true },
              {
                grades: {
                  some: {
                    grade: { classes: { some: { id: key.classId } } },
                  },
                },
              },
            ],
          },
        },
        select: { id: true },
      });
    },
    async hasApprovedClassMeal(
      tx: Prisma.TransactionClient,
      key: { schoolId: string; classId: string; date: Date; mealType: string },
    ): Promise<boolean> {
      const matchingClass = await tx.class.findFirst({
        where: {
          id: key.classId,
          ...classesWithApprovedMeal(
            key.schoolId,
            key.date,
            mealCodeWhere(key.mealType),
          ),
        },
        select: { id: true },
      });
      return matchingClass !== null;
    },
    findSchoolMeal(
      tx: Prisma.TransactionClient,
      schoolId: string,
      code: string,
    ) {
      return tx.schoolMeal.findUnique({
        where: { schoolId_code: { schoolId, code }, deletedAt: null },
        select: { id: true, name: true, servingStart: true },
      });
    },
    /** Trường `ACTIVE` có đủ mốc tạo yêu cầu Đợt 1 và nhận hàng Đợt 1, Đợt 2 (có thể có bữa sáng). */
    findBatch1Schools(db: Prisma.TransactionClient) {
      const has = (process: SchoolProcess) => ({
        processWindows: { some: { process } },
      });
      return db.school.findMany({
        where: {
          status: "ACTIVE",
          AND: [
            has("SUPPLY_REQUEST_BATCH_1"),
            has("DELIVERY_RECEIPT_BATCH_1"),
            has("DELIVERY_RECEIPT_BATCH_2"),
          ],
        },
        select: { id: true },
      });
    },
    /** Lớp đang hoạt động có suất bán trú, kèm nhóm dị ứng và GVCN hiện tại (để tự chốt đủ sĩ số). */
    findClassesForAutoFinalize(
      db: Prisma.TransactionClient,
      schoolId: string,
      academicYear: string,
    ) {
      return db.class.findMany({
        where: {
          schoolId,
          academicYear,
          status: "ACTIVE",
          registeredMealPortions: { gt: 0 },
        },
        select: {
          id: true,
          registeredMealPortions: true,
          classAllergies: {
            select: {
              groupNo: true,
              ingredientEntryId: true,
              affectedCount: true,
            },
          },
          homeroomAssignments: {
            where: { endedAt: null },
            select: { teacherUserId: true },
            take: 1,
          },
        },
        orderBy: { name: "asc" },
      });
    },
    /** Bữa đang hoạt động của trường (để GVCN biết bữa nào điểm danh từ hôm trước). */
    /** Bữa cuối có thực đơn đã duyệt của ngày `date` (mở điểm danh ngày học kế tiếp sau giờ hoàn thành phân bổ của bữa này). */
    async findLastMenuMealOnDay(
      db: Prisma.TransactionClient,
      schoolId: string,
      date: Date,
    ) {
      const menus = await db.menuDay.findMany({
        where: {
          menuDate: date,
          approvalStatus: "APPROVED",
          WeeklyMenu: { schoolId },
        },
        select: {
          menuDayDishes: {
            select: {
              schoolMeal: {
                select: {
                  code: true,
                  name: true,
                  sortOrder: true,
                  servingEnd: true,
                },
              },
            },
          },
        },
      });
      const meals = menus.flatMap((day) =>
        day.menuDayDishes.map((dish) => dish.schoolMeal),
      );
      if (!meals.length) return null;
      return (
        meals.sort((left, right) => {
          const endDiff =
            (right.servingEnd ? minuteOfTime(right.servingEnd) : -1) -
            (left.servingEnd ? minuteOfTime(left.servingEnd) : -1);
          return endDiff !== 0
            ? endDiff
            : (right.sortOrder ?? 0) - (left.sortOrder ?? 0);
        })[0] ?? null
      );
    },
    findActiveMeals(db: Prisma.TransactionClient, schoolId: string) {
      return db.schoolMeal.findMany({
        where: { schoolId, isActive: true, deletedAt: null },
        select: { code: true, name: true, servingStart: true },
        orderBy: [{ sortOrder: "asc" }, { code: "asc" }],
      });
    },
    /** Mốc "Tạo yêu cầu đợt 1", "Nhận đơn hàng đợt 1/2" của trường (specs/batch1-meal-attendance). */
    async findBatch1Milestones(db: Prisma.TransactionClient, schoolId: string) {
      const rows = await db.schoolProcessWindow.findMany({
        where: {
          schoolId,
          process: {
            in: [
              "SUPPLY_REQUEST_BATCH_1",
              "DELIVERY_RECEIPT_BATCH_1",
              "DELIVERY_RECEIPT_BATCH_2",
            ],
          },
        },
        select: { process: true, timeOfDay: true },
      });
      const time = (process: string) =>
        rows.find((row) => row.process === process)?.timeOfDay ?? null;
      return {
        supplyRequestBatch1: time("SUPPLY_REQUEST_BATCH_1"),
        deliveryReceiptBatch1: time("DELIVERY_RECEIPT_BATCH_1"),
        deliveryReceiptBatch2: time("DELIVERY_RECEIPT_BATCH_2"),
      };
    },
    findSubmission(tx: Prisma.TransactionClient, key: SubmissionKey) {
      return tx.dailyMealPortion.findFirst({
        where: submissionWhere(key),
        include: {
          schoolMeal: mealCodeSelect.schoolMeal,
          dailyAllergyPortions: {
            select: {
              groupNo: true,
              ingredientEntryId: true,
              portionCount: true,
            },
            orderBy: [{ groupNo: "asc" }, { ingredientEntryId: "asc" }],
          },
          MealAllocation: { select: { id: true, status: true } },
        },
      });
    },
    findSubmissionState(tx: Prisma.TransactionClient, key: SubmissionKey) {
      return tx.dailyMealPortion.findFirst({
        where: submissionWhere(key),
        select: {
          id: true,
          status: true,
          MealAllocation: { select: { id: true } },
        },
      });
    },
    /**
     * Ngày `date` đã bắt đầu quy trình dùng số điểm danh (specs/next-day-attendance): có đơn nhập hàng
     * (không tính nháp/hủy), có đợt cung ứng hoặc có mẻ nấu chưa hủy. Khi đó không gửi lại điểm danh.
     */
    async findDayPipeline(
      db: Prisma.TransactionClient,
      schoolId: string,
      date: Date,
    ) {
      const [requests, rounds, batches] = await Promise.all([
        db.supplyRequest.count({
          where: {
            schoolId,
            requestedDeliveryDate: date,
            orderType: "DIRECT_USE",
            status: { notIn: ["DRAFT", "CANCELLED"] },
          },
        }),
        db.supplyRound.findMany({
          where: { schoolId, deliveryDate: date },
          select: { batchNo: true, status: true },
        }),
        db.cookingBatch.count({
          where: {
            schoolId,
            status: { not: "CANCELLED" },
            MenuDay: { menuDate: date },
          },
        }),
      ]);
      return { requests, rounds, batches };
    },
    /** Một người đã chốt điểm danh ngày `date` (ghi làm người chạy bước sau điểm danh). */
    async findDayConfirmer(
      db: Prisma.TransactionClient,
      schoolId: string,
      date: Date,
    ) {
      const row = await db.dailyMealPortion.findFirst({
        where: { mealDate: date, status: "FINALIZED", Class: { schoolId } },
        select: { confirmedByUserId: true },
        orderBy: { finalizedAt: "desc" },
      });
      return row?.confirmedByUserId ?? null;
    },
    /** Gửi lại suất đã chốt (specs/next-day-attendance): bỏ phần chia nhóm suất cũ để chia lại. */
    clearPortionGroups(
      tx: Prisma.TransactionClient,
      dailyMealPortionId: string,
    ) {
      return tx.dailyMealPortionGroup.deleteMany({
        where: { dailyMealPortionId },
      });
    },
    async saveDraft(
      tx: Prisma.TransactionClient,
      key: Omit<SubmissionKey, "mealType">,
      meal: MealForWrite,
      data: {
        confirmedByUserId: string;
        totalPortions: number;
        allergyNotes: string | null;
      },
    ) {
      return tx.dailyMealPortion.upsert({
        where: {
          classId_mealDate_schoolMealId: {
            ...key,
            schoolMealId: meal.schoolMealId,
          },
        },
        update: data,
        create: { ...key, ...meal, ...data, status: "DRAFT" },
        select: { id: true },
      });
    },
    async replaceAllergies(
      tx: Prisma.TransactionClient,
      dailyMealPortionId: string,
      classId: string,
      allergies: Array<{
        groupNo: number;
        ingredientEntryId: string;
        portionCount: number;
      }>,
    ) {
      await tx.dailyAllergyPortion.deleteMany({
        where: { dailyMealPortionId },
      });
      const rows = allergies.filter((item) => item.portionCount > 0);
      if (rows.length)
        await tx.dailyAllergyPortion.createMany({
          data: rows.map((item) => ({ dailyMealPortionId, classId, ...item })),
        });
    },
    getSubmissionById(tx: Prisma.TransactionClient, id: string) {
      return tx.dailyMealPortion.findUniqueOrThrow({
        where: { id },
        include: {
          schoolMeal: mealCodeSelect.schoolMeal,
          dailyAllergyPortions: {
            select: {
              groupNo: true,
              ingredientEntryId: true,
              portionCount: true,
            },
            orderBy: [{ groupNo: "asc" }, { ingredientEntryId: "asc" }],
          },
        },
      });
    },
    finalizeSubmission(
      tx: Prisma.TransactionClient,
      id: string,
      schoolMealId: string,
      confirmedByUserId: string,
      finalizedAt: Date,
    ) {
      return tx.dailyMealPortion.update({
        where: { id },
        data: {
          status: "FINALIZED",
          finalizedAt,
          confirmedByUserId,
          schoolMealId,
        },
        include: {
          schoolMeal: mealCodeSelect.schoolMeal,
          dailyAllergyPortions: {
            select: {
              groupNo: true,
              ingredientEntryId: true,
              portionCount: true,
            },
            orderBy: [{ groupNo: "asc" }, { ingredientEntryId: "asc" }],
          },
        },
      });
    },
  };
}

export const mealAttendanceRepository = createMealAttendanceRepository();
export type MealAttendanceRepository = ReturnType<
  typeof createMealAttendanceRepository
>;
