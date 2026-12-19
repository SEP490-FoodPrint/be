import { ROLES } from "../../constants/roles";
import { enforceDailyForBatch1Meal } from "../supply-order/batch1-full-meals";
import type { Prisma, PrismaClient } from "../../generated/prisma/client";
import type { AuthPrincipal } from "../../types/auth";
import {
  assertPermission,
  withSchoolTransaction,
} from "../../utils/authorization";
import { getPrisma } from "../../utils/database";
import { vietnamToday } from "../../utils/date-time";
import { HttpError } from "../../utils/http-error";
import {
  batchTimes,
  compareMealServingOrder,
  earlyCookPointMessage,
  missingServingTimes,
  timelineViolations,
} from "../../utils/meal-timeline";
import { withReadTransaction } from "../../utils/read-transaction";
import { RequestValidationError } from "../../utils/request-validation";
import {
  schoolMealOverdueScope,
  schoolMealReadScope,
} from "../../utils/resource-access";
import { formatMealTime, parseMealTime } from "../../utils/school-meal-code";
import { schoolTimeWindowRepository } from "../school-time-window/school-time-window.repository";
import {
  schoolMealRepository,
  type SchoolMealFields,
  type SchoolMealRepository,
  type SchoolMealRow,
} from "./school-meal.repository";
import type {
  SchoolMealCreateRequestDTO,
  SchoolMealListQueryDTO,
  SchoolMealOverdueQueryDTO,
  SchoolMealUpdateRequestDTO,
} from "./school-meal.request.dto";
import type {
  SchoolMealOverdueResponseDTO,
  SchoolMealResponseDTO,
} from "./school-meal.response.dto";
import { mealStepStatuses } from "./meal-step-status";

export const SCHOOL_MEAL_MANAGE_PERMISSION = "school_meal.manage";

function requireBoard(principal: AuthPrincipal) {
  assertPermission(principal, SCHOOL_MEAL_MANAGE_PERMISSION);
  schoolMealReadScope(principal);
  if (principal.role !== ROLES.SCHOOL_MANAGEMENT_BOARD)
    throw new HttpError(403, "Chỉ Ban Giám hiệu được cấu hình bữa ăn.");
}

function earliestUnfinishedWeekStart(): Date {
  const date = vietnamToday();
  // Thực đơn bắt đầu thứ Hai và áp dụng đến thứ Sáu (ngày bắt đầu + 4).
  date.setUTCDate(date.getUTCDate() - 4);
  return date;
}

function toResponse(
  row: SchoolMealRow,
  inUse: boolean,
  isDeleted = false,
): SchoolMealResponseDTO {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    servingStart: formatMealTime(row.servingStart),
    servingEnd: formatMealTime(row.servingEnd),
    sortOrder: row.sortOrder,
    isActive: row.isActive,
    inUse,
    isDeleted,
  };
}

type MealSettings = Omit<SchoolMealFields, "sortOrder">;

function validateTimes({ servingStart, servingEnd }: MealSettings) {
  if (servingStart && servingEnd && servingStart >= servingEnd)
    throw new RequestValidationError([
      {
        field: "servingEnd",
        message: "Giờ hoàn thành phân bổ phải sau giờ bắt đầu chế biến.",
      },
    ]);
}

function validateWindowOverlap(
  meal: MealSettings,
  others: readonly SchoolMealRow[],
) {
  const { isActive, servingStart, servingEnd } = meal;
  if (!isActive || !servingStart || !servingEnd) return;
  const conflict = others.find(
    (other) =>
      other.isActive &&
      other.servingStart &&
      other.servingEnd &&
      servingStart < other.servingEnd &&
      other.servingStart < servingEnd,
  );
  if (conflict)
    throw new HttpError(400, `Khung giờ bị chồng với bữa "${conflict.name}".`);
}

function validateAgainstOtherMeals(
  meal: MealSettings,
  others: readonly SchoolMealRow[],
) {
  const name = meal.name.trim().toLowerCase();
  if (others.some((other) => other.name.trim().toLowerCase() === name))
    throw new HttpError(409, "Tên bữa ăn đã tồn tại trong trường.");
  validateWindowOverlap(meal, others);
}

/** Trường luôn còn ít nhất một bữa đang hoạt động sau khi dừng hoặc xóa một bữa. */
function assertKeepsActiveMeal(
  others: readonly { isActive: boolean; deletedAt?: Date | null }[],
) {
  if (!others.some((other) => other.isActive && !other.deletedAt))
    throw new HttpError(409, "Trường phải còn ít nhất một bữa đang hoạt động.");
}

async function validateTimeline(
  tx: Prisma.TransactionClient,
  schoolId: string,
  others: readonly SchoolMealRow[],
  currentMeal?: MealSettings,
) {
  const fields = currentMeal ? missingServingTimes(currentMeal) : [];
  const windows = await schoolTimeWindowRepository.listWindows(tx, schoolId);
  const times = batchTimes(
    windows.map(({ process, timeOfDay }) => ({
      process,
      time: formatMealTime(timeOfDay),
    })),
  );
  const meals = currentMeal ? [...others, currentMeal] : others;
  for (const violation of timelineViolations(meals, times)) {
    if (violation.process === "DELIVERY_RECEIPT_BATCH_2") {
      fields.push({ field: "timeline", message: violation.message });
    } else if (violation.meal === currentMeal) {
      fields.push({
        field: "servingStart",
        message: earlyCookPointMessage(violation, "currentMeal"),
      });
    } else {
      fields.push({
        field: "timeline",
        message: earlyCookPointMessage(violation, "otherMeal"),
      });
    }
  }
  if (fields.length) throw new RequestValidationError(fields);
}

export function createSchoolMealService(
  repository: SchoolMealRepository = schoolMealRepository,
  connect: () => Promise<PrismaClient> = getPrisma,
  now: () => Date = () => new Date(),
) {
  async function writeForSchool<T>(
    principal: AuthPrincipal,
    operation: (tx: Prisma.TransactionClient, schoolId: string) => Promise<T>,
  ): Promise<T> {
    requireBoard(principal);
    return withSchoolTransaction(
      await connect(),
      principal,
      SCHOOL_MEAL_MANAGE_PERMISSION,
      async (tx, actor, schoolId) => {
        requireBoard(actor);
        const result = await operation(tx, schoolId);
        // Đổi giờ bữa có thể làm xuất hiện bữa giữa Đợt 1 và Đợt 2 (specs/batch1-auto-send).
        await enforceDailyForBatch1Meal(tx, schoolId);
        return result;
      },
    );
  }

  async function findEditableMeal(
    tx: Prisma.TransactionClient,
    schoolId: string,
    id: string,
    /** Bữa đang dùng vẫn cho sửa khi thay đổi chỉ bổ sung giờ còn thiếu. */
    onlyFillsMissingTimes?: (meal: SchoolMealRow) => boolean,
    inUseMessage = "Bữa đang được thực đơn sử dụng, không sửa/xóa được.",
  ) {
    const meal = await repository.find(
      tx,
      schoolId,
      id,
      earliestUnfinishedWeekStart(),
    );
    if (!meal) throw new HttpError(404, "Không tìm thấy bữa ăn.");
    if (
      (meal.menuDayDishs.length || meal.weeklyMenuOptionalMeals.length) &&
      !onlyFillsMissingTimes?.(meal)
    )
      throw new HttpError(409, inUseMessage);
    return meal;
  }

  async function renumberMeals(
    tx: Prisma.TransactionClient,
    schoolId: string,
    meals: SchoolMealRow[],
  ) {
    if (meals.length > 32767)
      throw new HttpError(409, "Số bữa ăn của trường vượt quá giới hạn 32767.");
    meals.sort(compareMealServingOrder);
    for (const [index, meal] of meals.entries()) {
      const sortOrder = index + 1;
      if (meal.sortOrder === sortOrder) continue;
      await repository.updateSortOrder(tx, schoolId, meal.id, sortOrder);
      meal.sortOrder = sortOrder;
    }
  }

  return {
    async overdue(
      input: SchoolMealOverdueQueryDTO,
      principal: AuthPrincipal,
    ): Promise<SchoolMealOverdueResponseDTO[]> {
      const scope = schoolMealOverdueScope(principal);
      const timestamp = now();
      const date = input.date ? new Date(input.date) : vietnamToday(timestamp);
      return withReadTransaction(async (tx) => {
        const schools = await repository.findMealProgress(tx, scope, date);
        return schools.flatMap((school) =>
          mealStepStatuses(school, date, timestamp).flatMap((meal) => {
            const {
              schoolMealId,
              code,
              name,
              servingEnd,
              currentStep,
              overdue,
            } = meal;
            if (!overdue || servingEnd === null || currentStep === null)
              return [];
            const result = {
              schoolMealId,
              code,
              name,
              servingEnd,
              currentStep,
            };
            if (scope.kind === "SCHOOL") return [result];
            if (currentStep > 2) return [];
            return [
              { ...result, schoolId: school.id, schoolName: school.name },
            ];
          }),
        );
      }, connect);
    },

    async list(
      principal: AuthPrincipal,
      query: SchoolMealListQueryDTO = { includeDeleted: false },
    ): Promise<SchoolMealResponseDTO[]> {
      const schoolId = schoolMealReadScope(principal);
      return withReadTransaction(async (tx) => {
        const school = await repository.findSchoolStatus(tx, schoolId);
        if (school?.status !== "ACTIVE")
          throw new HttpError(403, "Trường không còn hoạt động.");
        const rows = await repository.list(
          tx,
          schoolId,
          earliestUnfinishedWeekStart(),
          query.includeDeleted,
        );
        return rows.map((meal) =>
          meal.deletedAt
            ? toResponse(meal, false, true)
            : toResponse(
                meal,
                meal.menuDayDishs.length > 0 ||
                  meal.weeklyMenuOptionalMeals.length > 0,
              ),
        );
      }, connect);
    },

    create(
      input: SchoolMealCreateRequestDTO,
      principal: AuthPrincipal,
    ): Promise<SchoolMealResponseDTO> {
      return writeForSchool(principal, async (tx, schoolId) => {
        const meals = await repository.listForValidation(tx, schoolId, true);
        const codes = new Set(meals.map((meal) => meal.code));
        let suffix = 3;
        while (codes.has(`MEAL_${suffix}`)) suffix++;

        const fields: MealSettings = {
          name: input.name,
          servingStart: parseMealTime(input.servingStart ?? null),
          servingEnd: parseMealTime(input.servingEnd ?? null),
          isActive: true,
        };
        validateTimes(fields);
        const remaining = meals.filter((meal) => meal.deletedAt === null);
        validateAgainstOtherMeals(fields, remaining);
        await validateTimeline(tx, schoolId, remaining, fields);
        const created = await repository.create(
          tx,
          schoolId,
          `MEAL_${suffix}`,
          {
            ...fields,
            sortOrder: 1,
          },
        );
        await renumberMeals(tx, schoolId, [...remaining, created]);
        return toResponse(created, false);
      });
    },

    update(
      id: string,
      input: SchoolMealUpdateRequestDTO,
      principal: AuthPrincipal,
    ): Promise<SchoolMealResponseDTO> {
      return writeForSchool(principal, async (tx, schoolId) => {
        // Bữa đang được thực đơn dùng mà thiếu giờ (dữ liệu cũ): chỉ cho điền giờ còn trống,
        // không đổi tên, trạng thái hay giờ đã có — nếu không bếp không xác nhận nấu được.
        const sameTime = (
          current: Date | null,
          next: string | null | undefined,
        ) =>
          next === undefined ||
          (current !== null &&
            next !== null &&
            parseMealTime(next)?.getTime() === current.getTime());
        const meal = await findEditableMeal(
          tx,
          schoolId,
          id,
          (current) =>
            (current.servingStart === null || current.servingEnd === null) &&
            (input.name === undefined || input.name === current.name) &&
            (input.isActive === undefined ||
              input.isActive === current.isActive) &&
            (current.servingStart === null ||
              sameTime(current.servingStart, input.servingStart)) &&
            (current.servingEnd === null ||
              sameTime(current.servingEnd, input.servingEnd)),
          // Dừng bữa: thực đơn từ tuần hiện tại trở đi đã dùng bữa thì chặn; thực đơn quá khứ giữ nguyên.
          input.isActive === false
            ? "Bữa đang có trong thực đơn từ tuần này trở đi, chưa dừng được. Dừng sau khi các thực đơn đó đã qua."
            : undefined,
        );

        const fields: MealSettings = {
          name: input.name ?? meal.name,
          servingStart:
            input.servingStart === undefined
              ? meal.servingStart
              : parseMealTime(input.servingStart),
          servingEnd:
            input.servingEnd === undefined
              ? meal.servingEnd
              : parseMealTime(input.servingEnd),
          isActive: input.isActive ?? meal.isActive,
        };
        validateTimes(fields);
        const meals = await repository.listForValidation(tx, schoolId);
        const others = meals.filter((other) => other.id !== id);
        // Dừng hẳn một bữa: quy tắc "sau Đợt 2 phải còn ít nhất 1 bữa" do validateTimeline kiểm tra.
        if (!fields.isActive && meal.isActive) assertKeepsActiveMeal(others);
        validateAgainstOtherMeals(fields, others);
        await validateTimeline(tx, schoolId, others, fields);
        const updated = await repository.update(tx, schoolId, id, fields);
        await renumberMeals(tx, schoolId, [...others, updated]);
        return toResponse(updated, false);
      });
    },

    remove(id: string, principal: AuthPrincipal): Promise<void> {
      return writeForSchool(principal, async (tx, schoolId) => {
        // Không còn bữa mặc định: mọi bữa (kể cả Trưa, Xế) xóa được khi không có trong thực đơn
        // từ tuần hiện tại và trường vẫn còn bữa hoạt động sau Đợt 2.
        const meal = await findEditableMeal(tx, schoolId, id);
        const meals = await repository.listForValidation(tx, schoolId);
        const remaining = meals.filter((other) => other.id !== id);
        if (meal.isActive) assertKeepsActiveMeal(remaining);
        await validateTimeline(tx, schoolId, remaining);
        await repository.softDelete(tx, schoolId, id, new Date());
        await renumberMeals(tx, schoolId, remaining);
      });
    },
  };
}

export type SchoolMealService = ReturnType<typeof createSchoolMealService>;
export const schoolMealService = createSchoolMealService();
