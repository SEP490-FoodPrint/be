import type { PrismaClient } from "../../generated/prisma/client";
import { enforceDailyForBatch1Meal } from "../supply-order/batch1-full-meals";
import { ORG_TYPES, ROLES } from "../../constants/roles";
import type { AuthPrincipal } from "../../types/auth";
import {
  assertPermission,
  assertSystemManager,
  authorizationTransaction,
  withSchoolTransaction,
} from "../../utils/authorization";
import { getPrisma } from "../../utils/database";
import { HttpError } from "../../utils/http-error";
import {
  batchTimes,
  earlyCookPointMessage,
  timelineViolations,
} from "../../utils/meal-timeline";
import { withReadTransaction } from "../../utils/read-transaction";
import { RequestValidationError } from "../../utils/request-validation";
import { formatMealTime, parseMealTime } from "../../utils/school-meal-code";
import {
  DELIVERY_RECEIPT_REMINDER_ROLES,
  SCHOOL_PROCESSES,
  SCHOOL_WINDOW_PROCESSES,
  SCHOOL_PROCESS_LABELS,
  WEEKLY_SCHOOL_PROCESS,
  defaultSchoolReminderRoles,
  isDeliveryReceiptProcess,
} from "./school-process";
import {
  schoolTimeWindowRepository,
  type ProcessReminderRoleRow,
  type ProcessReminderRuleRow,
  type SchoolProcessWindowRow,
  type SchoolProcessWindowWrite,
  type SchoolTimeSettingsRow,
  type SchoolTimeWindowRepository,
} from "./school-time-window.repository";
import type {
  ProcessReminderRequestDTO,
  SchoolTimeWindowsRequestDTO,
} from "./school-time-window.request.dto";
import type {
  ProcessRemindersResponseDTO,
  SchoolTimeWindowsResponseDTO,
} from "./school-time-window.response.dto";

export const SCHOOL_TIME_WINDOWS_VIEW_PERMISSION = "school_time_windows.view";
export const SCHOOL_TIME_WINDOWS_MANAGE_PERMISSION =
  "school_time_windows.manage";
export const PROCESS_REMINDER_MANAGE_PERMISSION = "process_reminder.manage";

function requireSchoolViewer(principal: AuthPrincipal): string {
  assertPermission(
    principal,
    SCHOOL_TIME_WINDOWS_VIEW_PERMISSION,
    SCHOOL_TIME_WINDOWS_MANAGE_PERMISSION,
  );
  if (principal.orgType !== ORG_TYPES.SCHOOL || !principal.schoolId)
    throw new HttpError(
      403,
      "Chỉ tài khoản nhà trường được xem mốc thời gian quy trình",
    );
  return principal.schoolId;
}

function requireBoard(principal: AuthPrincipal): string {
  assertPermission(principal, SCHOOL_TIME_WINDOWS_MANAGE_PERMISSION);
  if (
    principal.role !== ROLES.SCHOOL_MANAGEMENT_BOARD ||
    principal.orgType !== ORG_TYPES.SCHOOL ||
    !principal.schoolId
  )
    throw new HttpError(
      403,
      "Chỉ Ban Giám hiệu được cấu hình mốc thời gian quy trình",
    );
  return principal.schoolId;
}

function mapWindows(
  school: SchoolTimeSettingsRow,
  rows: readonly SchoolProcessWindowRow[],
): SchoolTimeWindowsResponseDTO {
  const byProcess = new Map(rows.map((row) => [row.process, row]));
  return {
    windows: SCHOOL_WINDOW_PROCESSES.map((process) => {
      const row = byProcess.get(process);
      return {
        process,
        label: SCHOOL_PROCESS_LABELS[process],
        dayOfWeek:
          row && process === WEEKLY_SCHOOL_PROCESS ? row.dayOfWeek : null,
        time: row ? formatMealTime(row.timeOfDay) : null,
      };
    }),
    dryStockMinShelfDays: school.dryStockMinShelfDays,
  };
}

function windowWrites(
  input: SchoolTimeWindowsRequestDTO,
): SchoolProcessWindowWrite[] {
  return input.windows.flatMap((window) => {
    const timeOfDay = parseMealTime(window.time);
    if (!timeOfDay) return [];
    return [
      {
        process: window.process,
        dayOfWeek:
          window.process === WEEKLY_SCHOOL_PROCESS
            ? (window.dayOfWeek ?? null)
            : null,
        timeOfDay,
      },
    ];
  });
}

function mapReminders(
  rules: readonly ProcessReminderRuleRow[],
  roles: readonly ProcessReminderRoleRow[],
): ProcessRemindersResponseDTO {
  return {
    processes: SCHOOL_PROCESSES.map((process) => {
      const receipt = isDeliveryReceiptProcess(process);
      return {
        process,
        label: SCHOOL_PROCESS_LABELS[process],
        rolesConfigurable: !receipt,
        reminders: rules
          .filter((rule) => rule.process === process)
          .sort((a, b) => a.minutesBefore - b.minutesBefore)
          .map((rule) => ({
            minutesBefore: rule.minutesBefore,
            isActive: rule.isActive,
          })),
        roleCodes: roles
          .filter((role) => role.process === process)
          .map((role) => role.roleCode)
          .sort(),
        defaultRoleCodes: receipt
          ? [...DELIVERY_RECEIPT_REMINDER_ROLES]
          : [...defaultSchoolReminderRoles(process)],
      };
    }),
  };
}

export function createSchoolTimeWindowService(
  repository: SchoolTimeWindowRepository = schoolTimeWindowRepository,
  connect: () => Promise<PrismaClient> = getPrisma,
) {
  return {
    async getMine(
      principal: AuthPrincipal,
    ): Promise<SchoolTimeWindowsResponseDTO> {
      const schoolId = requireSchoolViewer(principal);
      return withReadTransaction(async (tx) => {
        const school = await repository.findSchoolSettings(tx, schoolId);
        if (!school) throw new HttpError(404, "Không tìm thấy trường");
        return mapWindows(school, await repository.listWindows(tx, schoolId));
      }, connect);
    },

    async replaceMine(
      input: SchoolTimeWindowsRequestDTO,
      principal: AuthPrincipal,
    ): Promise<SchoolTimeWindowsResponseDTO> {
      requireBoard(principal);
      return withSchoolTransaction(
        await connect(),
        principal,
        SCHOOL_TIME_WINDOWS_MANAGE_PERMISSION,
        async (tx, actor, schoolId) => {
          requireBoard(actor);
          const meals = await repository.listActiveMeals(tx, schoolId);
          const violations = timelineViolations(
            meals,
            batchTimes(input.windows),
          );
          if (violations.length)
            throw new RequestValidationError(
              violations.map((violation) => {
                const index = input.windows.findIndex(
                  ({ process }) => process === violation.process,
                );
                return {
                  field: `windows.${index}.time`,
                  message:
                    violation.process === "DELIVERY_RECEIPT_BATCH_1"
                      ? earlyCookPointMessage(violation, "windows")
                      : violation.message,
                };
              }),
            );
          await repository.replaceWindows(
            tx,
            schoolId,
            actor.id,
            windowWrites(input),
          );
          const school = await repository.updateSchoolSettings(tx, schoolId, {
            dryStockMinShelfDays: input.dryStockMinShelfDays,
          });
          await enforceDailyForBatch1Meal(tx, schoolId);
          return mapWindows(school, await repository.listWindows(tx, schoolId));
        },
      );
    },

    async listReminders(
      principal: AuthPrincipal,
    ): Promise<ProcessRemindersResponseDTO> {
      assertSystemManager(principal, PROCESS_REMINDER_MANAGE_PERMISSION);
      return withReadTransaction(
        async (tx) =>
          mapReminders(
            await repository.listReminderRules(tx),
            await repository.listReminderRoles(tx),
          ),
        connect,
      );
    },

    // Thay toàn bộ cảnh báo và vai trò nhận của một quy trình.
    async replaceReminders(
      input: ProcessReminderRequestDTO,
      principal: AuthPrincipal,
    ): Promise<ProcessRemindersResponseDTO> {
      assertSystemManager(principal, PROCESS_REMINDER_MANAGE_PERMISSION);
      return authorizationTransaction(await connect(), async (tx) => {
        const actor = await repository.loadLockedActor(
          tx,
          principal.id,
          PROCESS_REMINDER_MANAGE_PERMISSION,
        );
        assertSystemManager(actor, PROCESS_REMINDER_MANAGE_PERMISSION);
        if (input.roleCodes.length) {
          const schoolRoles = new Set(
            await repository.findSchoolRoleCodes(tx, input.roleCodes),
          );
          const invalid = input.roleCodes.flatMap((roleCode, index) =>
            schoolRoles.has(roleCode)
              ? []
              : [
                  {
                    field: `roleCodes.${index}`,
                    message: "Vai trò không thuộc nhóm nhà trường",
                  },
                ],
          );
          if (invalid.length) throw new RequestValidationError(invalid);
        }
        await repository.replaceProcessReminders(
          tx,
          input.process,
          input.reminders,
          input.roleCodes,
        );
        return mapReminders(
          await repository.listReminderRules(tx),
          await repository.listReminderRoles(tx),
        );
      });
    },
  };
}

export const schoolTimeWindowService = createSchoolTimeWindowService();
export type SchoolTimeWindowService = ReturnType<
  typeof createSchoolTimeWindowService
>;
