import type { Prisma, SchoolProcess } from "../../generated/prisma/client";
import { loadPrincipal } from "../../utils/authorization";
import type { SchoolWindowProcessCode } from "./school-process";

type Tx = Prisma.TransactionClient;

const schoolTimeSettingsSelect = {
  dryStockMinShelfDays: true,
} as const satisfies Prisma.SchoolSelect;

export type SchoolTimeSettingsRow = Prisma.SchoolGetPayload<{
  select: typeof schoolTimeSettingsSelect;
}>;

const schoolProcessWindowSelect = {
  process: true,
  dayOfWeek: true,
  timeOfDay: true,
} as const satisfies Prisma.SchoolProcessWindowSelect;

export type SchoolProcessWindowRow = Prisma.SchoolProcessWindowGetPayload<{
  select: typeof schoolProcessWindowSelect;
}>;

const reminderRuleSelect = {
  process: true,
  minutesBefore: true,
  isActive: true,
} as const satisfies Prisma.ProcessReminderRuleSelect;

export type ProcessReminderRuleRow = Prisma.ProcessReminderRuleGetPayload<{
  select: typeof reminderRuleSelect;
}>;

const reminderRoleSelect = {
  process: true,
  roleCode: true,
} as const satisfies Prisma.ProcessReminderRoleSelect;

export type ProcessReminderRoleRow = Prisma.ProcessReminderRoleGetPayload<{
  select: typeof reminderRoleSelect;
}>;

export interface SchoolProcessWindowWrite {
  process: SchoolWindowProcessCode;
  dayOfWeek: number | null;
  timeOfDay: Date;
}

export interface ProcessReminderWrite {
  minutesBefore: number;
  isActive: boolean;
}

export function createSchoolTimeWindowRepository() {
  return {
    findSchoolSettings(tx: Tx, schoolId: string) {
      return tx.school.findUnique({
        where: { id: schoolId },
        select: schoolTimeSettingsSelect,
      });
    },
    listWindows(tx: Tx, schoolId: string) {
      return tx.schoolProcessWindow.findMany({
        where: { schoolId },
        select: schoolProcessWindowSelect,
        orderBy: { process: "asc" },
      });
    },
    listActiveMeals(tx: Tx, schoolId: string) {
      return tx.schoolMeal.findMany({
        where: { schoolId, isActive: true, deletedAt: null },
        select: {
          name: true,
          isActive: true,
          isRequired: true,
          servingStart: true,
          cookCutoff: true,
        },
      });
    },
    /** Thay toàn bộ mốc của trường: xoá quy trình không còn mốc, ghi đè các mốc được gửi. */
    async replaceWindows(
      tx: Tx,
      schoolId: string,
      updatedByUserId: string,
      windows: readonly SchoolProcessWindowWrite[],
    ) {
      await tx.schoolProcessWindow.deleteMany({
        where: {
          schoolId,
          process: { notIn: windows.map((window) => window.process) },
        },
      });
      for (const window of windows) {
        const data = {
          dayOfWeek: window.dayOfWeek,
          timeOfDay: window.timeOfDay,
          updatedByUserId,
        };
        await tx.schoolProcessWindow.upsert({
          where: { schoolId_process: { schoolId, process: window.process } },
          create: { schoolId, process: window.process, ...data },
          update: data,
          select: { process: true },
        });
      }
    },
    updateSchoolSettings(
      tx: Tx,
      schoolId: string,
      data: SchoolTimeSettingsRow,
    ) {
      return tx.school.update({
        where: { id: schoolId },
        data,
        select: schoolTimeSettingsSelect,
      });
    },
    /** Khoá actor/role/quyền rồi đọc lại principal trong transaction ghi cấu hình toàn hệ thống. */
    async loadLockedActor(tx: Tx, userId: string, permissionCode: string) {
      await tx.$queryRaw`SELECT id FROM foodprint.users WHERE id = ${userId}::uuid FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM foodprint.roles WHERE id = (SELECT role_id FROM foodprint.users WHERE id = ${userId}::uuid) FOR SHARE`;
      await tx.$queryRaw`SELECT id FROM foodprint.permissions WHERE code = ${permissionCode} FOR SHARE`;
      return loadPrincipal(userId, tx);
    },
    listReminderRules(tx: Tx) {
      return tx.processReminderRule.findMany({
        select: reminderRuleSelect,
        orderBy: [{ process: "asc" }, { minutesBefore: "asc" }],
      });
    },
    listReminderRoles(tx: Tx) {
      return tx.processReminderRole.findMany({
        select: reminderRoleSelect,
        orderBy: [{ process: "asc" }, { roleCode: "asc" }],
      });
    },
    async findSchoolRoleCodes(tx: Tx, codes: readonly string[]) {
      const rows = await tx.role.findMany({
        where: { code: { in: [...codes] }, type: "SCHOOL" },
        select: { code: true },
      });
      return rows.map((row) => row.code);
    },
    /** Thay toàn bộ cảnh báo và vai trò nhận của một quy trình. */
    async replaceProcessReminders(
      tx: Tx,
      process: SchoolProcess,
      reminders: readonly ProcessReminderWrite[],
      roleCodes: readonly string[],
    ) {
      await tx.processReminderRule.deleteMany({ where: { process } });
      if (reminders.length)
        await tx.processReminderRule.createMany({
          data: reminders.map((reminder) => ({
            process,
            minutesBefore: reminder.minutesBefore,
            isActive: reminder.isActive,
          })),
        });
      await tx.processReminderRole.deleteMany({ where: { process } });
      if (roleCodes.length)
        await tx.processReminderRole.createMany({
          data: roleCodes.map((roleCode) => ({ process, roleCode })),
        });
    },
  };
}

export const schoolTimeWindowRepository = createSchoolTimeWindowRepository();
export type SchoolTimeWindowRepository = ReturnType<
  typeof createSchoolTimeWindowRepository
>;
