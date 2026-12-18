import { batchesServingMeal } from "../kitchen/batch-menu-scope";
import { shortList } from "../../utils/short-list";
import type { AuthPrincipal } from "../../types/auth";
import { listScopes } from "../../utils/resource-access";
import type { Prisma, PrismaClient } from "../../generated/prisma/client";
import {
  assertPermission,
  withSchoolTransaction,
} from "../../utils/authorization";
import { HttpError } from "../../utils/http-error";
import { formatDateDMY } from "../../utils/date-time";
import { assertRoundTwoPortionGroupsUnlocked } from "../supply-round/pipeline-lock";
import type {
  MealSummaryQuery,
  ClassAllergyProfileInput,
  DailyPortionGroupsInput,
  DailyMealPortionInput,
} from "./meal-attendance.validation";
import { assertPortionGroupSafety } from "../kitchen/kitchen.service";
import { roundSampleRepository } from "../supply-round/supply-round.repository";
import {
  logSupplyRoundHookFailure,
  supplyRoundService,
} from "../supply-round/supply-round.service";
import {
  allergyCountsFromGroups,
  expectedSpecialGroupCounts,
  splitPortionsIntoGroups,
} from "../../utils/allergy-match";
import { getPrisma } from "../../utils/database";
import { loadFullBatch1Meals } from "../supply-order/batch1-full-meals";
import {
  listWindow,
  readListPage,
  type ListQuery,
} from "../../utils/list-query";
import { currentAcademicYear } from "../class/academic-year";
import { expandMenuHolidays } from "../../utils/menu-week";
import {
  addDays,
  batch1AttendanceDeadline,
  deliveryDueAt,
  formatVietnamDateTime,
  isBatch1Meal,
} from "../school-time-window/batch1-meal";
import {
  mealCodeOf,
  mealCodeSelect,
  mealCodeWhere,
  menuMealCodeWhere,
  schoolMealForWrite,
  type MealCodeSource,
} from "../../utils/school-meal-code";
import {
  mealAttendanceRepository,
  type MealAttendanceRepository,
} from "./meal-attendance.repository";
import type { MyClassMealResponseDTO } from "./meal-attendance.response.dto";

const select = {
  id: true,
  classId: true,
  confirmedByUserId: true,
  mealDate: true,
  ...mealCodeSelect,
  totalPortions: true,
  status: true,
  finalizedAt: true,
  createdAt: true,
  updatedAt: true,
  Class: { select: { name: true, academicYear: true } },
  dailyAllergyPortions: {
    select: { groupNo: true, ingredientEntryId: true, portionCount: true },
  },
} as const satisfies Prisma.DailyMealPortionSelect;

type ListRow = Prisma.DailyMealPortionGetPayload<{ select: typeof select }>;
type ListArguments = Pick<
  Prisma.DailyMealPortionFindManyArgs,
  "skip" | "take" | "orderBy" | "where"
> & {
  select: typeof select;
};
type ListReader = (args: ListArguments) => Promise<ListRow[]>;

const readFromDatabase: ListReader = async (args) => {
  const prisma = await getPrisma();
  return prisma.dailyMealPortion.findMany(args);
};

function toMealResponse<T extends MealCodeSource>({ schoolMeal, ...row }: T) {
  return {
    ...row,
    mealType: mealCodeOf({ schoolMeal }),
  };
}

/**
 * Sau khi GVCN chốt sĩ số: nếu thực đơn của bữa đã duyệt và có nhóm suất, tự ghi phần chia nhóm
 * (suất dị ứng GVCN khai lúc điểm danh -> nhóm suất riêng; còn lại -> nhóm thường) để bếp chế biến được.
 * Thực đơn chưa duyệt / chưa có nhóm suất / đã chia rồi thì bỏ qua.
 */
export async function autoSplitPortionGroups(
  tx: Prisma.TransactionClient,
  dailyMealPortionId: string,
  userId: string,
  schoolId: string,
) {
  const demand = await tx.dailyMealPortion.findUniqueOrThrow({
    where: { id: dailyMealPortionId },
    select: {
      classId: true,
      mealDate: true,
      ...mealCodeSelect,
      totalPortions: true,
      status: true,
      _count: { select: { portionGroups: true } },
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
  if (demand.status !== "FINALIZED" || demand._count.portionGroups) return;
  const day = await tx.menuDay.findFirst({
    where: {
      menuDate: demand.mealDate,
      approvalStatus: "APPROVED",
      WeeklyMenu: {
        schoolId,
        OR: [
          { isSchoolWide: true },
          {
            grades: {
              some: { grade: { classes: { some: { id: demand.classId } } } },
            },
          },
        ],
      },
    },
    select: { id: true },
  });
  if (!day) return;
  const groups = await assertPortionGroupSafety(
    tx,
    { menuDayId: day.id, mealType: mealCodeOf(demand) },
    schoolId,
  );
  if (!groups.length) return;
  const counts = splitPortionsIntoGroups(
    groups,
    demand.totalPortions,
    demand.dailyAllergyPortions.map((a) => ({
      groupNo: a.groupNo,
      ingredientEntryId: a.ingredientEntryId,
      allergenName: a.IngredientEntry.Ingredient.name,
      portionCount: a.portionCount,
    })),
  );
  if (!counts)
    throw new HttpError(
      422,
      "Số suất dị ứng đã khai vượt sĩ số đã chốt của lớp",
    );
  for (const [portionGroupId, portionCount] of counts)
    await tx.dailyMealPortionGroup.create({
      data: {
        dailyMealPortionId,
        portionGroupId,
        portionCount,
        confirmedByUserId: userId,
      },
    });
}

export function createMealAttendanceService(
  read: ListReader = readFromDatabase,
  connect: () => Promise<PrismaClient> = getPrisma,
  repository: MealAttendanceRepository = mealAttendanceRepository,
  clock: () => Date = () => new Date(),
) {
  /** Ngày hôm nay theo giờ Việt Nam (UTC+7), dạng YYYY-MM-DD. */
  const vietnamToday = () =>
    new Date(clock().getTime() + 7 * 3600000).toISOString().slice(0, 10);
  const dmy = (iso: string) => iso.split("-").reverse().join("/");

  const isoOf = (date: Date) => date.toISOString().slice(0, 10);

  /** Ngày học: không phải Thứ Bảy, Chủ nhật, ngày nghỉ; thuộc năm học của trường. */
  async function isSchoolDay(
    db: Prisma.TransactionClient,
    schoolId: string,
    date: Date,
  ) {
    const weekday = date.getUTCDay();
    if (weekday === 0 || weekday === 6) return false;
    const year = await repository.findAcademicYearOn(db, schoolId, date);
    if (!year) return false;
    const iso = isoOf(date);
    return !expandMenuHolidays(year.holidays, iso, iso).length;
  }

  /** Ngày học gần nhất sau (`step` 1) hoặc trước (`step` −1) ngày `from`; tìm trong 31 ngày. */
  async function schoolDayFrom(
    db: Prisma.TransactionClient,
    schoolId: string,
    from: Date,
    step: 1 | -1 = 1,
  ) {
    for (let offset = 1; offset <= 31; offset++) {
      const date = addDays(from, offset * step);
      if (await isSchoolDay(db, schoolId, date)) return date;
    }
    return null;
  }

  /**
   * Trường có bữa giữa Đợt 1 và Đợt 2 (bữa sáng, specs/next-day-attendance): GVCN điểm danh mọi bữa của
   * ngày học D. Đợt 1 của D tạo vào chính ngày D theo mốc BGH, nên điểm danh D đóng ở mốc "Tạo yêu cầu
   * nhập hàng đợt 1" của D, và mở sau giờ hoàn thành phân bổ của bữa cuối có thực đơn ở ngày học trước D
   * (ngày đó không có thực đơn đã duyệt thì mở luôn). D là ngày học sớm nhất từ hôm nay còn chưa tới hạn.
   * `null` nếu trường không có bữa sáng: mọi bữa điểm danh trong ngày như cũ.
   */
  async function nextDayWindow(db: Prisma.TransactionClient, schoolId: string) {
    const [milestones, meals] = await Promise.all([
      repository.findBatch1Milestones(db, schoolId),
      repository.findActiveMeals(db, schoolId),
    ]);
    if (!meals.some((meal) => isBatch1Meal(meal.servingStart, milestones)))
      return null;
    const batch1 = milestones.supplyRequestBatch1;
    if (!batch1)
      return {
        date: null,
        deadline: null,
        opened: false,
        opensAt: null,
        lastMealName: null,
        configured: false,
      };
    const today = todayDate();
    const date =
      (await isSchoolDay(db, schoolId, today)) &&
      clock() <= batch1AttendanceDeadline(today, batch1)
        ? today
        : await schoolDayFrom(db, schoolId, today);
    if (!date)
      return {
        date: null,
        deadline: null,
        opened: false,
        opensAt: null,
        lastMealName: null,
        configured: true,
      };
    const previous = await schoolDayFrom(db, schoolId, date, -1);
    const lastMeal = previous
      ? await repository.findLastMenuMealOnDay(db, schoolId, previous)
      : null;
    const opensAt =
      previous && lastMeal?.servingEnd
        ? deliveryDueAt(previous, lastMeal.servingEnd)
        : null;
    return {
      date,
      deadline: batch1AttendanceDeadline(date, batch1),
      opened: !opensAt || clock() > opensAt,
      opensAt,
      lastMealName: lastMeal?.name ?? null,
      configured: true,
    };
  }

  /**
   * Chốt một lớp × một bữa ngày `date` theo sĩ số bán trú, suất dị ứng bằng số em từng nhóm (coi như không ai vắng),
   * rồi chia vào nhóm suất của thực đơn. Bỏ qua khi lớp đã chốt bữa này hoặc lớp không có thực đơn bữa đó.
   * `confirmedByUserId` là người ghi nhận (GVCN của lớp). Trả true khi đã chốt.
   */
  async function finalizeClassMeal(
    tx: Prisma.TransactionClient,
    input: {
      schoolId: string;
      klass: {
        id: string;
        registeredMealPortions: number;
        classAllergies: {
          groupNo: number;
          ingredientEntryId: string;
          affectedCount: number;
        }[];
      };
      meal: { code: string };
      date: Date;
      now: Date;
      confirmedByUserId: string;
      note: string;
    },
  ) {
    const { schoolId, klass, meal, date, now, confirmedByUserId } = input;
    const key = { classId: klass.id, mealDate: date };
    const existing = await repository.findSubmissionState(tx, {
      ...key,
      mealType: meal.code,
    });
    if (existing?.status === "FINALIZED") return false;
    if (
      !(await repository.findClassMenuDay(tx, {
        schoolId,
        classId: klass.id,
        date,
        mealType: meal.code,
      }))
    )
      return false;
    const resolved = await resolveMealForWrite(tx, schoolId, meal.code);
    const demand = await repository.saveDraft(tx, key, resolved.fields, {
      confirmedByUserId,
      totalPortions: klass.registeredMealPortions,
      allergyNotes: input.note,
    });
    await repository.replaceAllergies(
      tx,
      demand.id,
      klass.id,
      klass.classAllergies.map((row) => ({
        groupNo: row.groupNo,
        ingredientEntryId: row.ingredientEntryId,
        portionCount: row.affectedCount,
      })),
    );
    await repository.finalizeSubmission(
      tx,
      demand.id,
      resolved.fields.schoolMealId,
      confirmedByUserId,
      now,
    );
    await autoSplitPortionGroups(tx, demand.id, confirmedByUserId, schoolId);
    return true;
  }

  /**
   * Lớp chưa chốt bữa `meals` ngày `date` (có thực đơn, có GVCN): hệ thống chốt đủ sĩ số bán trú,
   * suất dị ứng bằng số em từng nhóm, người chốt ghi là GVCN. Mỗi lớp × bữa một transaction.
   */
  async function finalizeWithRegistered(
    db: PrismaClient,
    schoolId: string,
    date: Date,
    meals: readonly { code: string; name: string }[],
    now: Date,
    logError: (message: string) => void,
  ) {
    const year = await repository.findAcademicYearOn(db, schoolId, date);
    if (!year) return 0;
    const classes = await repository.findClassesForAutoFinalize(
      db,
      schoolId,
      year.academicYear,
    );
    let finalized = 0;
    for (const klass of classes)
      for (const meal of meals) {
        const teacherId = klass.homeroomAssignments[0]?.teacherUserId;
        try {
          const done = await db.$transaction(async (tx) => {
            if (!teacherId) {
              // Chỉ báo khi lớp thực sự cần chốt bữa này.
              const existing = await repository.findSubmissionState(tx, {
                classId: klass.id,
                mealDate: date,
                mealType: meal.code,
              });
              if (
                existing?.status !== "FINALIZED" &&
                (await repository.findClassMenuDay(tx, {
                  schoolId,
                  classId: klass.id,
                  date,
                  mealType: meal.code,
                }))
              )
                logError(
                  `Lớp ${klass.id} chưa có GVCN: chưa tự chốt được ${meal.name} ngày ${isoOf(date)}.`,
                );
              return false;
            }
            return finalizeClassMeal(tx, {
              schoolId,
              klass,
              meal,
              date,
              now,
              confirmedByUserId: teacherId,
              note: "Hệ thống tự chốt đủ sĩ số bán trú do quá hạn điểm danh.",
            });
          });
          if (done) finalized++;
        } catch (error) {
          logError(
            `Chưa tự chốt được ${meal.name} của lớp ${klass.id} ngày ${isoOf(date)} (${error instanceof Error ? error.name : "lỗi"}); thử lại lượt sau.`,
          );
        }
      }
    return finalized;
  }

  /**
   * Tạo yêu cầu Đợt 1 (tay hoặc tự gửi) của trường có bữa sáng: lớp chưa điểm danh bữa giữa Đợt 1 và Đợt 2
   * thì hệ thống chốt luôn đủ sĩ số bán trú (specs/batch1-order-finalize-breakfast), trong cùng transaction
   * với đơn để số suất của đơn và của điểm danh là một. Người chốt là GVCN, lớp chưa có GVCN thì là người tạo đơn.
   */
  async function finalizeBatch1MealsForOrder(
    tx: Prisma.TransactionClient,
    schoolId: string,
    date: Date,
    actorId: string,
  ) {
    const fullMeals = await loadFullBatch1Meals(tx, schoolId);
    if (!fullMeals.size) return 0;
    const year = await repository.findAcademicYearOn(tx, schoolId, date);
    if (!year) return 0;
    const meals = (await repository.findActiveMeals(tx, schoolId)).filter(
      (meal) => fullMeals.has(meal.code),
    );
    const classes = await repository.findClassesForAutoFinalize(
      tx,
      schoolId,
      year.academicYear,
    );
    const now = clock();
    let finalized = 0;
    for (const klass of classes)
      for (const meal of meals)
        if (
          await finalizeClassMeal(tx, {
            schoolId,
            klass,
            meal,
            date,
            now,
            confirmedByUserId:
              klass.homeroomAssignments[0]?.teacherUserId ?? actorId,
            note: "Hệ thống chốt đủ sĩ số bán trú khi tạo yêu cầu Đợt 1 (lớp chưa điểm danh).",
          })
        )
          finalized++;
    return finalized;
  }

  /**
   * GVCN khai/chốt cho hôm nay; trường có bữa sáng thì mọi bữa khai cho ngày học kế tiếp, từ lúc phân bổ
   * xong hôm nay tới hạn. Luôn kiểm tra đúng ngày học có thực đơn bữa đó cho lớp.
   */
  async function assertDeclarableDay(
    db: Prisma.TransactionClient,
    key: {
      schoolId: string;
      classId: string;
      date: Date;
      mealType: string;
    },
    mealName: string,
  ) {
    const iso = key.date.toISOString().slice(0, 10);
    const today = vietnamToday();
    const early = await nextDayWindow(db, key.schoolId);
    if (early) {
      if (!early.configured)
        throw new HttpError(
          422,
          `Ban Giám hiệu chưa cấu hình mốc "Tạo yêu cầu nhập hàng đợt 1": chưa điểm danh được ${mealName}.`,
        );
      if (!early.date || iso !== isoOf(early.date)) {
        const passed = batch1AttendanceDeadline(
          key.date,
          (await repository.findBatch1Milestones(db, key.schoolId))
            .supplyRequestBatch1!,
        );
        throw new HttpError(
          422,
          early.date && key.date < early.date && clock() > passed
            ? `Đã quá hạn điểm danh ngày ${dmy(iso)} (${formatVietnamDateTime(passed)}). Hệ thống tự lấy đủ sĩ số bán trú.`
            : early.date
              ? `Trường có bữa sáng: đang điểm danh cho ngày học ${dmy(isoOf(early.date))}.`
              : `Chưa có ngày học kế tiếp để điểm danh ${mealName}.`,
        );
      }
      if (!early.opened)
        throw new HttpError(
          422,
          early.opensAt
            ? `Điểm danh ngày ${dmy(iso)} mở sau ${formatVietnamDateTime(early.opensAt)} (giờ hoàn thành phân bổ ${early.lastMealName ?? "bữa cuối"} của ngày học trước đó).`
            : `Điểm danh ngày ${dmy(iso)} mở sau giờ hoàn thành phân bổ của bữa cuối có thực đơn ngày học trước đó.`,
        );
      if (early.deadline && clock() > early.deadline)
        throw new HttpError(
          422,
          `Đã quá hạn điểm danh ${mealName} (${formatVietnamDateTime(early.deadline)}). Hệ thống tự lấy đủ sĩ số bán trú.`,
        );
    } else if (iso !== today)
      throw new HttpError(
        422,
        `Chỉ được khai và chốt suất ăn cho hôm nay (${dmy(today)})`,
      );
    const weekday = key.date.getUTCDay();
    if (weekday === 0 || weekday === 6)
      throw new HttpError(422, "Thứ Bảy, Chủ nhật không có bữa bán trú");
    const year = await repository.findAcademicYearOn(
      db,
      key.schoolId,
      key.date,
    );
    if (!year)
      throw new HttpError(422, `Ngày ${dmy(iso)} không thuộc năm học.`);
    const holiday = expandMenuHolidays(year.holidays, iso, iso)[0];
    if (holiday)
      throw new HttpError(
        422,
        `Ngày ${dmy(iso)} là ngày nghỉ${holiday.reason ? ` (${holiday.reason})` : ""}, không khai suất ăn`,
      );
    if (!(await repository.findClassMenuDay(db, key)))
      throw new HttpError(
        422,
        `Ngày ${dmy(iso)} chưa có thực đơn ${mealName} cho khối của lớp`,
      );
    // Đang trong khoảng điểm danh trước của trường có bữa sáng: gửi lại được (specs/next-day-attendance).
    return Boolean(early);
  }

  /**
   * Trường có bữa sáng, đã đóng điểm danh ngày `date` (specs/next-day-attendance): chạy bước sau điểm danh
   * mà lúc GVCN chốt đã hoãn lại (ngày không đồ tươi thì lập mẻ, đủ điều kiện thì kết luận Đợt 2).
   * Ngày có đơn đồ tươi thì bước này chạy theo luồng nhận hàng như cũ; đã có đợt Đợt 1 thì đã chạy rồi.
   */
  async function afterAttendanceClosed(
    db: PrismaClient,
    schoolId: string,
    date: Date,
  ) {
    const input = { schoolId, deliveryDate: date, actorId: "" };
    try {
      if (
        (await roundSampleRepository.attendancePending(db, schoolId, date)) !==
        0
      )
        return;
      const started = await repository.findDayPipeline(db, schoolId, date);
      if (started.requests || started.rounds.some((row) => row.batchNo === 1))
        return;
      const actorId = await repository.findDayConfirmer(db, schoolId, date);
      if (!actorId) return;
      await supplyRoundService.afterDayProgress({ ...input, actorId });
    } catch (error) {
      logSupplyRoundHookFailure("attendance", input, error);
    }
  }

  async function resolveMealForWrite(
    tx: Prisma.TransactionClient,
    schoolId: string,
    code: string,
  ) {
    const meal = await repository.findSchoolMeal(tx, schoolId, code);
    return {
      fields: schoolMealForWrite(meal?.id),
      name: meal!.name,
    };
  }

  async function assignedClass(
    db: Prisma.TransactionClient,
    principal: AuthPrincipal,
    date: Date,
  ) {
    if (
      principal.role !== "HOMEROOM_TEACHER" ||
      principal.orgType !== "SCHOOL" ||
      !principal.schoolId
    )
      throw new HttpError(403, "Chỉ GVCN được khai báo suất ăn của lớp");
    const assignment = await repository.findAssignedClass(
      db,
      principal.id,
      principal.schoolId,
      currentAcademicYear(date),
    );
    if (!assignment) throw new HttpError(404, "Bạn chưa được phân công lớp.");
    return assignment.Class;
  }

  async function owned(
    db: Prisma.TransactionClient,
    id: string,
    principal: AuthPrincipal,
  ) {
    if (principal.orgType !== "SCHOOL" || !principal.schoolId)
      throw new HttpError(403, "Cần phạm vi trường");
    const demand = await db.dailyMealPortion.findFirst({
      where: { id, Class: { schoolId: principal.schoolId } },
      include: {
        schoolMeal: mealCodeSelect.schoolMeal,
        portionGroups: true,
        dailyAllergyPortions: true,
      },
    });
    if (!demand) throw new HttpError(404, "Không tìm thấy suất ăn của lớp");
    if (principal.role === "HOMEROOM_TEACHER") {
      const assignment = await db.classHomeroomAssignment.findFirst({
        where: {
          classId: demand.classId,
          teacherUserId: principal.id,
          endedAt: null,
        },
        select: { id: true },
      });
      if (!assignment)
        throw new HttpError(403, "GVCN chỉ thao tác lớp đang được phân công");
    }
    return demand;
  }
  /** Nguyên liệu trong kho trường thuộc NCC đang liên kết (ACTIVE) — dùng để khai dị ứng lớp. */
  function allergyOptionWhere(
    schoolId: string,
  ): Prisma.IngredientEntryWhereInput {
    return {
      schoolId,
      status: "ACTIVE",
      Ingredient: {
        status: "ACTIVE",
        Supplier: {
          status: "ACTIVE",
          schoolSupplierRelationships: {
            some: { schoolId, status: "ACTIVE" },
          },
        },
      },
    };
  }
  const todayDate = () => new Date(`${vietnamToday()}T00:00:00Z`);

  return {
    async getClassAllergyOptions(principal: AuthPrincipal) {
      assertPermission(principal, "daily_meal_portion.view");
      const db = await connect();
      await assignedClass(db, principal, todayDate());
      const rows = await db.ingredientEntry.findMany({
        where: allergyOptionWhere(principal.schoolId!),
        select: {
          id: true,
          Ingredient: {
            select: {
              name: true,
              ingredientCategory: { select: { categoryName: true } },
              Supplier: { select: { name: true } },
            },
          },
        },
        orderBy: { Ingredient: { name: "asc" } },
        take: 2000,
      });
      return rows.map((row) => ({
        ingredientEntryId: row.id,
        name: row.Ingredient.name,
        category: row.Ingredient.ingredientCategory?.categoryName ?? null,
        supplierName: row.Ingredient.Supplier?.name ?? null,
      }));
    },

    async saveClassAllergies(
      input: ClassAllergyProfileInput,
      principal: AuthPrincipal,
    ) {
      return withSchoolTransaction(
        await connect(),
        principal,
        "daily_meal_portion.update",
        async (tx, actor) => {
          const assigned = await assignedClass(tx, actor, todayDate());
          const totalStudents = input.groups.reduce(
            (sum, group) => sum + group.affectedCount,
            0,
          );
          if (totalStudents > assigned.registeredMealPortions)
            throw new HttpError(
              422,
              `Học sinh dị ứng (${totalStudents}) nhiều hơn suất của lớp (${assigned.registeredMealPortions}).`,
            );
          const current = new Set(
            assigned.classAllergies.map((row) => row.ingredientEntryId),
          );
          const newIds = [
            ...new Set(input.groups.flatMap((g) => g.ingredientEntryIds)),
          ].filter((id) => !current.has(id));
          if (newIds.length) {
            const allowed = await tx.ingredientEntry.count({
              where: {
                ...allergyOptionWhere(actor.schoolId!),
                id: { in: newIds },
              },
            });
            if (allowed !== newIds.length)
              throw new HttpError(
                422,
                "Chỉ được chọn nguyên liệu trong kho trường thuộc NCC đang liên kết",
              );
          }
          // Ghi lại toàn bộ nhóm: nhóm k = tập nguyên liệu + số học sinh chung của nhóm.
          // Suất đã khai các ngày trước lưu bản chụp nhóm riêng nên không bị ảnh hưởng.
          await tx.classAllergy.deleteMany({ where: { classId: assigned.id } });
          const rows = input.groups.flatMap((group, index) =>
            group.ingredientEntryIds.map((ingredientEntryId) => ({
              classId: assigned.id,
              groupNo: index + 1,
              ingredientEntryId,
              affectedCount: group.affectedCount,
              updatedByUserId: actor.id,
            })),
          );
          if (rows.length) await tx.classAllergy.createMany({ data: rows });
          return (await assignedClass(tx, actor, todayDate())).classAllergies;
        },
      );
    },

    /**
     * Ngày điểm danh từng bữa của GVCN: trường không có bữa sáng là hôm nay; có bữa sáng thì mọi bữa là ngày
     * học đang điểm danh, mở khi ngày học trước đó phân bổ xong (`opened`) tới hạn (specs/next-day-attendance).
     */
    async getMySchedule(principal: AuthPrincipal) {
      assertPermission(principal, "daily_meal_portion.view");
      const db = await connect();
      const today = vietnamToday();
      await assignedClass(db, principal, new Date(`${today}T00:00:00.000Z`));
      const schoolId = principal.schoolId!;
      const [meals, early] = await Promise.all([
        repository.findActiveMeals(db, schoolId),
        nextDayWindow(db, schoolId),
      ]);
      const rows = meals.map((meal) => ({
        mealType: meal.code,
        name: meal.name,
        nextDay: Boolean(early),
        date: early ? (early.date ? isoOf(early.date) : null) : today,
        deadline: early?.deadline?.toISOString() ?? null,
        opened: early ? early.opened : true,
        opensAt: early?.opensAt?.toISOString() ?? null,
        lastMealName: early?.lastMealName ?? null,
        closed: Boolean(early?.deadline && clock() > early.deadline),
        configured: early ? early.configured : true,
      }));
      return { today, meals: rows };
    },

    /**
     * Trường có bữa sáng, quá hạn điểm danh ngày học kế tiếp: lớp chưa chốt bữa nào thì hệ thống chốt đủ
     * sĩ số bán trú (suất dị ứng = số em của từng nhóm), người chốt ghi là GVCN của lớp
     * (specs/batch1-meal-attendance, specs/next-day-attendance: áp dụng mọi bữa của ngày).
     * Xét ngày hôm nay và ngày học kế tiếp; mỗi lớp một transaction. Trả số bản ghi đã tự chốt.
     */
    async autoFinalizeBatch1Meals(
      logError: (message: string) => void = console.error,
    ) {
      const db = await connect();
      const now = clock();
      const today = new Date(`${vietnamToday()}T00:00:00.000Z`);
      let finalized = 0;
      for (const school of await repository.findBatch1Schools(db)) {
        const milestones = await repository.findBatch1Milestones(db, school.id);
        if (!milestones.supplyRequestBatch1) continue;
        const meals = await repository.findActiveMeals(db, school.id);
        if (!meals.some((meal) => isBatch1Meal(meal.servingStart, milestones)))
          continue;
        const next = await schoolDayFrom(db, school.id, today);
        const dates = [today, ...(next ? [next] : [])].filter(
          (date) =>
            now >
            batch1AttendanceDeadline(date, milestones.supplyRequestBatch1!),
        );
        for (const date of dates) {
          finalized += await finalizeWithRegistered(
            db,
            school.id,
            date,
            meals,
            now,
            logError,
          );
          await afterAttendanceClosed(db, school.id, date);
        }
      }
      return finalized;
    },

    /**
     * Nhập tự động Đợt 2 (specs/batch1-auto-send-run): tới mốc tạo yêu cầu Đợt 2, lớp chưa chốt bữa nào
     * của ngày thì hệ thống chốt đủ sĩ số bán trú. Trả số bản ghi đã tự chốt.
     */
    finalizeBatch1MealsForOrder,

    async autoFinalizeDay(
      schoolId: string,
      date: Date,
      logError: (message: string) => void = console.error,
    ) {
      const db = await connect();
      const meals = await repository.findActiveMeals(db, schoolId);
      return finalizeWithRegistered(
        db,
        schoolId,
        date,
        meals,
        clock(),
        logError,
      );
    },

    async getMyClass(
      query: MealSummaryQuery,
      principal: AuthPrincipal,
    ): Promise<MyClassMealResponseDTO> {
      assertPermission(principal, "daily_meal_portion.view");
      const db = await connect();
      const assigned = await assignedClass(db, principal, query.date);
      const [submission, hasMenu] = await Promise.all([
        repository.findSubmission(db, {
          classId: assigned.id,
          mealDate: query.date,
          mealType: query.mealType,
        }),
        repository.hasApprovedClassMeal(db, {
          schoolId: principal.schoolId!,
          classId: assigned.id,
          date: query.date,
          mealType: query.mealType,
        }),
      ]);
      return {
        class: assigned,
        hasMenu,
        submission: submission && toMealResponse(submission),
      };
    },

    /**
     * GVCN lưu suất ăn của lớp. Trường có bữa sáng: trong khoảng điểm danh (trước hạn), suất đã gửi bếp
     * được gửi lại; hệ thống ghi đè, chốt lại ngay và chia lại nhóm suất (specs/next-day-attendance).
     * Ngày đã có đơn đồ tươi, đợt cung ứng hoặc mẻ nấu thì không gửi lại (số đó đã được dùng).
     */
    async saveDraft(input: DailyMealPortionInput, principal: AuthPrincipal) {
      return withSchoolTransaction(
        await connect(),
        principal,
        "daily_meal_portion.update",
        async (tx, actor, schoolId) => {
          const assigned = await assignedClass(tx, actor, input.date);
          if (input.totalPortions > assigned.registeredMealPortions)
            throw new HttpError(
              422,
              `Tối đa ${assigned.registeredMealPortions} suất, đang nhập ${input.totalPortions}.`,
            );
          const meal = await resolveMealForWrite(tx, schoolId, input.mealType);
          const advance = await assertDeclarableDay(
            tx,
            {
              schoolId,
              classId: assigned.id,
              date: input.date,
              mealType: input.mealType,
            },
            meal.name,
          );
          // Nhóm dị ứng hiện tại của lớp: groupNo -> số học sinh + các nguyên liệu
          const masterGroups = new Map<
            number,
            {
              affectedCount: number;
              ingredientEntryIds: string[];
              names: string[];
            }
          >();
          for (const row of assigned.classAllergies) {
            const group = masterGroups.get(row.groupNo) ?? {
              affectedCount: row.affectedCount,
              ingredientEntryIds: [],
              names: [],
            };
            group.ingredientEntryIds.push(row.ingredientEntryId);
            group.names.push(row.IngredientEntry.Ingredient.name);
            masterGroups.set(row.groupNo, group);
          }
          for (const allergy of input.allergies) {
            const master = masterGroups.get(allergy.groupNo);
            if (!master || allergy.portionCount > master.affectedCount)
              throw new HttpError(
                422,
                "Suất dị ứng nhiều hơn số học sinh dị ứng.",
              );
          }
          const key = {
            classId: assigned.id,
            mealDate: input.date,
            mealType: input.mealType,
          };
          const existing = await repository.findSubmissionState(tx, key);
          const resubmit = existing?.status === "FINALIZED";
          if (resubmit && !advance)
            throw new HttpError(
              409,
              "Suất ăn đã chốt, không thể sửa trực tiếp",
            );
          if (resubmit && existing.MealAllocation)
            throw new HttpError(409, "Suất ăn đã phân bổ, không gửi lại được.");
          if (resubmit) {
            const started = await repository.findDayPipeline(
              tx,
              schoolId,
              input.date,
            );
            if (started.requests || started.rounds.length || started.batches)
              throw new HttpError(
                409,
                `Ngày ${dmy(isoOf(input.date))} đã đặt hàng hoặc lập mẻ theo số điểm danh, không gửi lại được. Cần thay đổi thì báo Ban giám hiệu.`,
              );
          }
          if (resubmit) await repository.clearPortionGroups(tx, existing.id);
          const declared = new Set(input.allergies.map((item) => item.groupNo));
          const missing = [...masterGroups].find(
            ([groupNo]) => !declared.has(groupNo),
          );
          if (missing)
            throw new HttpError(
              422,
              `Nhập số suất nhóm ${shortList(missing[1].names)} (0 nếu không có).`,
            );
          const data = {
            confirmedByUserId: actor.id,
            totalPortions: input.totalPortions,
            allergyNotes: input.allergyNotes,
          };
          const demand = await repository.saveDraft(
            tx,
            { classId: key.classId, mealDate: key.mealDate },
            meal.fields,
            data,
          );
          // Lưu bản chụp từng nhóm: mỗi nguyên liệu của nhóm một dòng, cùng số suất của nhóm
          await repository.replaceAllergies(
            tx,
            demand.id,
            assigned.id,
            input.allergies.flatMap((item) =>
              masterGroups
                .get(item.groupNo)!
                .ingredientEntryIds.map((ingredientEntryId) => ({
                  groupNo: item.groupNo,
                  ingredientEntryId,
                  portionCount: item.portionCount,
                })),
            ),
          );
          if (resubmit) {
            const finalized = await repository.finalizeSubmission(
              tx,
              demand.id,
              meal.fields.schoolMealId,
              actor.id,
              clock(),
            );
            // Bước sau điểm danh chạy khi đóng điểm danh (autoFinalizeBatch1Meals), không chạy ở đây.
            await autoSplitPortionGroups(tx, demand.id, actor.id, schoolId);
            return toMealResponse(finalized);
          }
          return toMealResponse(
            await repository.getSubmissionById(tx, demand.id),
          );
        },
      );
    },

    async finalize(id: string, principal: AuthPrincipal) {
      let dayFinalized: {
        schoolId: string;
        deliveryDate: Date;
        actorId: string;
      } | null = null;
      const result = await withSchoolTransaction(
        await connect(),
        principal,
        "daily_meal_portion.update",
        async (tx, actor, schoolId) => {
          if (actor.role !== "HOMEROOM_TEACHER")
            throw new HttpError(403, "Chỉ GVCN được chốt suất ăn của lớp");
          const demand = await owned(tx, id, actor);
          if (demand.status === "FINALIZED") return toMealResponse(demand);
          const mealType = mealCodeOf(demand);
          const meal = await resolveMealForWrite(tx, schoolId, mealType);
          const advance = await assertDeclarableDay(
            tx,
            {
              schoolId,
              classId: demand.classId,
              date: demand.mealDate,
              mealType,
            },
            meal.name,
          );
          const now = new Date();
          const finalized = await repository.finalizeSubmission(
            tx,
            id,
            meal.fields.schoolMealId,
            actor.id,
            now,
          );
          await autoSplitPortionGroups(tx, id, actor.id, actor.schoolId!);
          // Ngày chốt xong khi mọi lớp chốt đủ các bữa có thực đơn cho khối (UC 22).
          const pending = await roundSampleRepository.attendancePending(
            tx,
            actor.schoolId!,
            demand.mealDate,
          );
          // Trường có bữa sáng điểm danh trước: GVCN còn gửi lại được tới hạn, nên bước sau điểm danh
          // (lập mẻ ngày không đồ tươi, kết luận Đợt 2) chạy khi đóng điểm danh (specs/next-day-attendance).
          if (pending === 0 && !advance)
            dayFinalized = {
              schoolId: actor.schoolId!,
              deliveryDate: demand.mealDate,
              actorId: actor.id,
            };
          return toMealResponse(finalized);
        },
      );
      if (dayFinalized) {
        // Sau khi commit: ngày không đồ tươi thì tạo mẻ; đủ điều kiện thì kết luận Đợt 2 (V20, V34).
        try {
          await supplyRoundService.afterDayProgress(dayFinalized);
        } catch (error) {
          logSupplyRoundHookFailure("attendance", dayFinalized, error);
        }
      }
      return result;
    },

    async getPortionGroups(id: string, principal: AuthPrincipal) {
      assertPermission(principal, "daily_meal_portion.view");
      const db = await connect(),
        demand = await owned(db, id, principal);
      const groups = await db.menuMealPortionGroup.findMany({
        where: {
          menuDay: {
            menuDate: demand.mealDate,
            WeeklyMenu: {
              schoolId: principal.schoolId!,
              OR: [
                { isSchoolWide: true },
                {
                  grades: {
                    some: {
                      grade: { classes: { some: { id: demand.classId } } },
                    },
                  },
                },
              ],
            },
          },
          ...mealCodeWhere(mealCodeOf(demand)),
        },
        include: {
          schoolMeal: mealCodeSelect.schoolMeal,
          dishes: { select: { dishId: true } },
          avoidances: { select: { ingredientEntryId: true } },
        },
        orderBy: { id: "asc" },
      });
      return {
        dailyMealPortionId: id,
        totalPortions: demand.totalPortions,
        groups: groups.map(toMealResponse),
        counts: demand.portionGroups,
        dailyAllergyPortions: demand.dailyAllergyPortions,
      };
    },
    async savePortionGroups(
      id: string,
      input: DailyPortionGroupsInput,
      principal: AuthPrincipal,
    ) {
      return withSchoolTransaction(
        await connect(),
        principal,
        "daily_meal_portion.update",
        async (tx, actor, schoolId) => {
          if (actor.role !== "HOMEROOM_TEACHER")
            throw new HttpError(403, "Chỉ GVCN chốt số suất nhóm của lớp");
          const demand = await owned(tx, id, actor);
          if (demand.status !== "FINALIZED")
            throw new HttpError(409, "Cần chốt tổng số suất của lớp trước");
          const meal = {
            menuDayId: input.menuDayId,
            mealType: mealCodeOf(demand),
          };
          const day = await tx.menuDay.findFirst({
            where: {
              id: input.menuDayId,
              menuDate: demand.mealDate,
              WeeklyMenu: {
                schoolId,
                OR: [
                  { isSchoolWide: true },
                  {
                    grades: {
                      some: {
                        grade: { classes: { some: { id: demand.classId } } },
                      },
                    },
                  },
                ],
              },
            },
            select: { approvalStatus: true },
          });
          if (!day)
            throw new HttpError(
              404,
              "Ngày thực đơn không khớp suất ăn của lớp",
            );
          if (day.approvalStatus !== "APPROVED")
            throw new HttpError(
              409,
              "Chỉ chốt nhóm suất cho ngày thực đơn đã duyệt",
            );
          const groups = await assertPortionGroupSafety(tx, meal, schoolId);
          if (
            groups.length !== input.groups.length ||
            groups.some(
              (g) => !input.groups.some((i) => i.portionGroupId === g.id),
            ) ||
            input.groups.reduce((n, g) => n + g.portionCount, 0) !==
              demand.totalPortions
          )
            throw new HttpError(
              422,
              "Các nhóm phải đủ, không trùng và bằng tổng suất của lớp.",
            );
          if (
            demand.portionGroups.some(
              (g) => !groups.some((i) => i.id === g.portionGroupId),
            )
          )
            throw new HttpError(
              409,
              "Suất ăn đã chốt cho thực đơn khác. Tải lại trang.",
            );
          // Quy suất nhóm riêng về dị ứng khai báo của lớp theo mã hoặc tên.
          const master = await tx.classAllergy.findMany({
            where: { classId: demand.classId },
            select: {
              groupNo: true,
              ingredientEntryId: true,
              affectedCount: true,
              IngredientEntry: {
                select: { Ingredient: { select: { name: true } } },
              },
            },
          });
          const inputCount = (groupId: string) =>
            input.groups.find((g) => g.portionGroupId === groupId)!
              .portionCount;
          const masterAllergies = [
            ...new Map(
              master.map((m) => [
                m.ingredientEntryId,
                {
                  ingredientEntryId: m.ingredientEntryId,
                  allergenName: m.IngredientEntry.Ingredient.name,
                },
              ]),
            ).values(),
          ];
          const { uncovered, relevant } = allergyCountsFromGroups(
            groups,
            inputCount,
            masterAllergies,
          );
          // Mỗi nhóm dị ứng tính một lần vào nhóm suất riêng phù hợp nhất (allergyGroupTarget).
          const nameOf = new Map(
            masterAllergies.map((m) => [m.ingredientEntryId, m.allergenName]),
          );
          const expectedFromDaily = expectedSpecialGroupCounts(
            groups,
            demand.dailyAllergyPortions.map((a) => ({
              groupNo: a.groupNo,
              ingredientEntryId: a.ingredientEntryId,
              allergenName: nameOf.get(a.ingredientEntryId) ?? "",
              portionCount: a.portionCount,
            })),
          );
          if (
            demand.dailyAllergyPortions.some((a) =>
              relevant.has(a.ingredientEntryId),
            ) &&
            [...expectedFromDaily].some(
              ([groupId, count]) => inputCount(groupId) !== count,
            )
          )
            throw new HttpError(
              422,
              "Nhóm suất khác số suất dị ứng đã chốt. Tải lại trang.",
            );
          const capacity = expectedSpecialGroupCounts(
            groups,
            master.map((m) => ({
              groupNo: m.groupNo,
              ingredientEntryId: m.ingredientEntryId,
              allergenName: m.IngredientEntry.Ingredient.name,
              portionCount: m.affectedCount,
            })),
          );
          if (
            uncovered ||
            [...capacity].some(([groupId, max]) => inputCount(groupId) > max)
          )
            throw new HttpError(
              422,
              "Số suất chưa khớp dị ứng của lớp. Liên hệ Y tế.",
            );
          const unchanged =
            demand.portionGroups.length === groups.length &&
            input.groups.every((g) =>
              demand.portionGroups.some(
                (p) =>
                  p.portionGroupId === g.portionGroupId &&
                  p.portionCount === g.portionCount,
              ),
            );
          if (unchanged)
            return {
              dailyMealPortionId: id,
              groups: demand.portionGroups,
              unchanged: true,
            };
          await assertRoundTwoPortionGroupsUnlocked(
            tx,
            schoolId,
            demand.mealDate,
            clock(),
          );
          if (
            (await tx.cookingBatch.count({
              where: batchesServingMeal(meal),
            })) ||
            (await tx.menuMealSeasoningLot.count({
              where: menuMealCodeWhere(meal),
            })) ||
            (await tx.mealAllocation.count({
              where: { dailyMealPortionId: id },
            }))
          )
            throw new HttpError(
              409,
              `Bữa ngày ${formatDateDMY(demand.mealDate)} đã chuẩn bị hoặc phát, không sửa được nhóm suất.`,
            );
          const now = new Date();
          for (const group of input.groups)
            await tx.dailyMealPortionGroup.upsert({
              where: {
                dailyMealPortionId_portionGroupId: {
                  dailyMealPortionId: id,
                  portionGroupId: group.portionGroupId,
                },
              },
              create: {
                dailyMealPortionId: id,
                ...group,
                confirmedByUserId: actor.id,
                confirmedAt: now,
              },
              update: {
                portionCount: group.portionCount,
                confirmedByUserId: actor.id,
                confirmedAt: now,
              },
            });
          return {
            dailyMealPortionId: id,
            groups: await tx.dailyMealPortionGroup.findMany({
              where: { dailyMealPortionId: id },
              orderBy: { portionGroupId: "asc" },
            }),
            unchanged: false,
          };
        },
      );
    },
    async summary(query: MealSummaryQuery, principal: AuthPrincipal) {
      assertPermission(
        principal,
        "daily_meal_portion.view",
        "cooking_batch.view",
        "menu.view",
        "supply_request.create",
      );
      if (principal.orgType !== "SCHOOL" || !principal.schoolId)
        throw new HttpError(403, "Cần phạm vi trường");
      const db = await connect();
      return db.$transaction(
        async (tx) => {
          const { demand, pending, schoolClasses, portions } =
            await repository.readMealSummary(tx, {
              schoolId: principal.schoolId!,
              date: query.date,
              mealType: query.mealType,
              teacherUserId:
                principal.role === "HOMEROOM_TEACHER"
                  ? principal.id
                  : undefined,
            });

          const portionMap = new Map(portions.map((p) => [p.classId, p]));

          const classes = schoolClasses.map((cls) => {
            const p = portionMap.get(cls.id);
            const teacherName =
              cls.homeroomAssignments[0]?.Teacher?.fullName ||
              p?.User?.fullName ||
              null;
            return {
              classId: cls.id,
              className: cls.name,
              gradeId: cls.gradeId,
              gradeName: cls.grade?.name || null,
              registeredPortions: cls.registeredMealPortions,
              actualPortions: p ? p.totalPortions : 0,
              status: p ? p.status : "NOT_REPORTED",
              teacherName,
              finalizedAt: p?.finalizedAt ? p.finalizedAt.toISOString() : null,
              allergyNotes: p?.allergyNotes || null,
            };
          });

          return {
            date: query.date.toISOString().slice(0, 10),
            mealType: query.mealType,
            totalPortions: demand._sum.totalPortions ?? 0,
            finalizedClasses: demand._count,
            pendingClasses: pending,
            classes,
          };
        },
        { isolationLevel: "RepeatableRead" },
      );
    },
    getAll(query: ListQuery, principal: AuthPrincipal) {
      const where = listScopes["meal-attendance"](principal);
      return readListPage(
        async () =>
          (
            await read({
              ...listWindow(query),
              where,
              select,
              orderBy: [
                { mealDate: "desc" },
                { schoolMeal: { sortOrder: "asc" } },
                { schoolMeal: { code: "asc" } },
                { id: "desc" },
              ],
            })
          ).map(toMealResponse),
        query,
      );
    },
  };
}

export const mealAttendanceService = createMealAttendanceService();
export type MealAttendanceService = ReturnType<
  typeof createMealAttendanceService
>;
