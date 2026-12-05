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
import { MAX_SCHOOL_MEAL_SORT_ORDER } from "./school-meal.validation";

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
    isDefault: isLegacyMealCode(row.code),
    inUse,
  };
}

function validateTimes({
  servingStart,
  servingEnd,
  cookCutoff,
}: SchoolMealFields) {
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
  meal: SchoolMealFields,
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
  meal: SchoolMealFields,
  others: readonly SchoolMealRow[],
) {
  const name = meal.name.trim().toLowerCase();
  if (others.some((other) => other.name.trim().toLowerCase() === name))
    throw new HttpError(409, "Tên bữa ăn đã tồn tại trong trường.");
  validateWindowOverlap(meal, others);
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
    if (meal.menuDayDishs.length)
      throw new HttpError(
        409,
        "Bữa đang được thực đơn sử dụng, không sửa/xóa được.",
      );
    return meal;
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
          toResponse(meal, meal.menuDayDishs.length > 0),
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

        const maxSortOrder = meals.reduce(
          (max, meal) => Math.max(max, meal.sortOrder),
          0,
        );
        const fields: SchoolMealFields = {
          name: input.name,
          servingStart: parseMealTime(input.servingStart ?? null),
          servingEnd: parseMealTime(input.servingEnd ?? null),
          cookCutoff: parseMealTime(input.cookCutoff ?? null),
          sortOrder: input.sortOrder ?? maxSortOrder + 1,
          isActive: true,
        };
        validateTimes(fields);
        if (fields.sortOrder > MAX_SCHOOL_MEAL_SORT_ORDER)
          throw new RequestValidationError([
            { field: "sortOrder", message: "Hãy chọn thứ tự từ 1 đến 32767." },
          ]);

        validateAgainstOtherMeals(
          fields,
          meals.filter((meal) => meal.deletedAt === null),
        );
        return toResponse(
          await repository.create(tx, schoolId, `MEAL_${suffix}`, fields),
          false,
        );
      });
    },

    update(
      id: string,
      input: SchoolMealUpdateRequestDTO,
      principal: AuthPrincipal,
    ): Promise<SchoolMealResponseDTO> {
      return writeForSchool(principal, async (tx, schoolId) => {
        const meal = await findEditableMeal(tx, schoolId, id);
        if (input.isActive === false && isLegacyMealCode(meal.code))
          throw new HttpError(409, "Không thể ẩn bữa ăn mặc định.");

        const fields: SchoolMealFields = {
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
          sortOrder: input.sortOrder ?? meal.sortOrder,
          isActive: input.isActive ?? meal.isActive,
        };
        validateTimes(fields);
        const meals = await repository.listForValidation(tx, schoolId);
        validateAgainstOtherMeals(
          fields,
          meals.filter((other) => other.id !== id),
        );
        const updated = await repository.update(tx, schoolId, id, fields);
        return toResponse(updated, false);
      });
    },

    remove(id: string, principal: AuthPrincipal): Promise<void> {
      return writeForSchool(principal, async (tx, schoolId) => {
        const meal = await findEditableMeal(tx, schoolId, id);
        if (isLegacyMealCode(meal.code))
          throw new HttpError(409, "Không thể xóa bữa ăn mặc định.");
        await repository.softDelete(tx, schoolId, id, new Date());
      });
    },
  };
}

export type SchoolMealService = ReturnType<typeof createSchoolMealService>;
export const schoolMealService = createSchoolMealService();
