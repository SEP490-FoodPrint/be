import { ROLES } from "../../constants/roles";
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
import {
  formatMealTime,
  isLegacyMealCode,
  parseMealTime,
} from "../../utils/school-meal-code";
import { schoolTimeWindowRepository } from "../school-time-window/school-time-window.repository";
import {
  schoolMealRepository,
  type SchoolMealFields,
  type SchoolMealRepository,
  type SchoolMealRow,
} from "./school-meal.repository";
import type {
  SchoolMealCreateRequestDTO,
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

function toResponse(row: SchoolMealRow, inUse: boolean): SchoolMealResponseDTO {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    servingStart: formatMealTime(row.servingStart),
    servingEnd: formatMealTime(row.servingEnd),
    cookCutoff: formatMealTime(row.cookCutoff),
    sortOrder: row.sortOrder,
    isActive: row.isActive,
    isRequired: row.isRequired,
    isDefault: isLegacyMealCode(row.code),
    inUse,
  };
}

type MealSettings = Omit<SchoolMealFields, "sortOrder">;

function validateTimes({ servingStart, servingEnd, cookCutoff }: MealSettings) {
  const fields = [];
  if (servingStart && servingEnd && servingStart >= servingEnd) {
    fields.push({
      field: "servingEnd",
      message: "Giờ kết thúc phát phải sau giờ bắt đầu phát.",
    });
  }
  if (cookCutoff && servingStart && cookCutoff > servingStart) {
    fields.push({
      field: "cookCutoff",
      message: "Hạn nấu xong không được muộn hơn giờ bắt đầu phát.",
    });
  }
  if (!fields.length) return;
  throw new RequestValidationError(fields);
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
    throw new HttpError(
      400,
      `Khung giờ phát bị chồng với bữa "${conflict.name}".`,
    );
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
        field: currentMeal.cookCutoff ? "cookCutoff" : "servingStart",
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
      (tx, actor, schoolId) => {
        requireBoard(actor);
        return operation(tx, schoolId);
      },
    );
  }

  async function findEditableMeal(
    tx: Prisma.TransactionClient,
    schoolId: string,
    id: string,
  ) {
    const meal = await repository.find(
      tx,
      schoolId,
      id,
      earliestUnfinishedWeekStart(),
    );
    if (!meal) throw new HttpError(404, "Không tìm thấy bữa ăn.");
    if (meal.menuDayDishs.length || meal.weeklyMenuOptionalMeals.length)
      throw new HttpError(
        409,
        "Bữa đang được thực đơn sử dụng, không sửa/xóa được.",
      );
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

    async list(principal: AuthPrincipal): Promise<SchoolMealResponseDTO[]> {
      const schoolId = schoolMealReadScope(principal);
      return withReadTransaction(async (tx) => {
        const school = await repository.findSchoolStatus(tx, schoolId);
        if (school?.status !== "ACTIVE")
          throw new HttpError(403, "Trường không còn hoạt động.");
        const rows = await repository.list(
          tx,
          schoolId,
          earliestUnfinishedWeekStart(),
        );
        return rows.map((meal) =>
          toResponse(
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
          cookCutoff: parseMealTime(input.cookCutoff ?? null),
          isActive: true,
          isRequired: input.isRequired ?? true,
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
        const meal = await findEditableMeal(tx, schoolId, id);
        if (input.isRequired === false && isLegacyMealCode(meal.code))
          throw new HttpError(
            422,
            "Bữa mặc định luôn là bữa bắt buộc.",
            "DEFAULT_MEAL_REQUIRED",
          );
        if (input.isActive === false && isLegacyMealCode(meal.code))
          throw new HttpError(409, "Không thể ẩn bữa ăn mặc định.");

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
          cookCutoff:
            input.cookCutoff === undefined
              ? meal.cookCutoff
              : parseMealTime(input.cookCutoff),
          isActive: input.isActive ?? meal.isActive,
          isRequired: input.isRequired ?? meal.isRequired,
        };
        validateTimes(fields);
        const meals = await repository.listForValidation(tx, schoolId);
        const others = meals.filter((other) => other.id !== id);
        validateAgainstOtherMeals(fields, others);
        await validateTimeline(tx, schoolId, others, fields);
        const updated = await repository.update(tx, schoolId, id, fields);
        await renumberMeals(tx, schoolId, [...others, updated]);
        return toResponse(updated, false);
      });
    },

    remove(id: string, principal: AuthPrincipal): Promise<void> {
      return writeForSchool(principal, async (tx, schoolId) => {
        const meal = await findEditableMeal(tx, schoolId, id);
        if (isLegacyMealCode(meal.code))
          throw new HttpError(409, "Không thể xóa bữa ăn mặc định.");
        const meals = await repository.listForValidation(tx, schoolId);
        const remaining = meals.filter((other) => other.id !== id);
        await validateTimeline(tx, schoolId, remaining);
        await repository.softDelete(tx, schoolId, id, new Date());
        await renumberMeals(tx, schoolId, remaining);
      });
    },
  };
}

export type SchoolMealService = ReturnType<typeof createSchoolMealService>;
export const schoolMealService = createSchoolMealService();
