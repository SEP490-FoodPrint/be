import type {
  Prisma,
  PrismaClient,
  SchoolProcess,
  SupplyRequestStatus,
} from "../../generated/prisma/client";
import { ROLES } from "../../constants/roles";
import { classesWithApprovedMeal } from "../../utils/menu-meals";
import {
  DELIVERY_RECEIPT_REMINDER_ROLES,
  SCHOOL_PROCESSES,
} from "./school-process";

/** Truy vấn của job cảnh báo trước mốc thời gian quy trình (specs/school-time-windows, FR-007, FR-009, FR-010). */
export type ProcessReminderDb = PrismaClient | Prisma.TransactionClient;

/**
 * Đơn tươi còn hiệu lực với nhà cung cấp ở bước nhận hàng (FR-010): đã gửi NCC (`SENT`), NCC đã nhận (`ACCEPTED`)
 * hoặc đang giao (`IN_PROGRESS`). `DRAFT` chưa gửi NCC, `CANCELLED` đã huỷ, `COMPLETED` đã nhận đủ hàng.
 */
export const DELIVERY_RECEIPT_ORDER_STATUSES = [
  "SENT",
  "ACCEPTED",
  "IN_PROGRESS",
] as const satisfies readonly SupplyRequestStatus[];

const recipientSelect = {
  email: true,
  fullName: true,
} as const satisfies Prisma.UserSelect;

export type ProcessReminderRecipientRow = Prisma.UserGetPayload<{
  select: typeof recipientSelect;
}>;

export interface ProcessReminderSchoolsFilter {
  processes: readonly SchoolProcess[];
  /** Khoảng ngày của mốc đang xét (giờ Việt Nam, 00:00 UTC). */
  from: Date;
  to: Date;
}

export interface ProcessReminderDispatchFilter {
  schoolIds: readonly string[];
  processes: readonly SchoolProcess[];
  occurrenceDates: readonly Date[];
}

export interface ProcessReminderDispatchClaim {
  schoolId: string;
  process: SchoolProcess;
  schoolMealId: string | null;
  occurrenceDate: Date;
  minutesBefore: number;
}

export interface ProcessReminderOutboxRow {
  menuEventKey: string;
  recipientEmail: string;
  subject: string;
  text: string;
  html: string;
}

/** Đơn Đợt 1 thuộc yêu cầu tuần: có giờ giao riêng, nhắc NCC theo giờ đó (specs/batch1-order-mode FR-008). */
export interface WeeklyDeliveryOrderRow {
  id: string;
  schoolId: string;
  requestedDeliveryDate: Date | null;
  requestedDeliveryTime: Date | null;
  School: { name: string };
  Supplier: { users: ProcessReminderRecipientRow[] };
}

export interface ProcessReminderRuleRow {
  process: SchoolProcess;
  minutesBefore: number;
}

export interface ProcessReminderRoleRow {
  process: SchoolProcess;
  roleCode: string;
}

export interface ProcessReminderSchoolRow {
  id: string;
  name: string;
  /** Thiếu = WEEKLY_AUTO (không nhắc Đợt 1 hằng ngày). */
  batch1OrderMode?: "WEEKLY_AUTO" | "DAILY_MANUAL";
  schoolMeals: {
    id: string;
    name: string;
    servingStart: Date | null;
    menuDayDishs: { MenuDay: { menuDate: Date } }[];
  }[];
  processWindows: {
    process: SchoolProcess;
    dayOfWeek: number | null;
    timeOfDay: Date;
  }[];
  academicYears: {
    startDate: Date;
    endDate: Date;
    holidays: Prisma.JsonValue;
  }[];
}

/** Hợp đồng repository; runtime và test chỉ phụ thuộc vào interface này. */
export interface ProcessReminderRepository {
  activeRules(db: ProcessReminderDb): Promise<ProcessReminderRuleRow[]>;
  reminderRoles(db: ProcessReminderDb): Promise<ProcessReminderRoleRow[]>;
  activeSchools(
    db: ProcessReminderDb,
    filter: ProcessReminderSchoolsFilter,
  ): Promise<ProcessReminderSchoolRow[]>;
  existingDispatches(
    db: ProcessReminderDb,
    filter: ProcessReminderDispatchFilter,
  ): Promise<ProcessReminderDispatchClaim[]>;
  schoolRoleRecipients(
    db: ProcessReminderDb,
    schoolId: string,
    roleCodes: readonly string[],
    meal?: { schoolMealId: string; date: Date },
  ): Promise<ProcessReminderRecipientRow[]>;
  supplierRecipients(
    db: ProcessReminderDb,
    order: { schoolId: string; deliveryDate: Date; batchNo: number },
  ): Promise<ProcessReminderRecipientRow[]>;
  claimDispatch(
    tx: Prisma.TransactionClient,
    claim: ProcessReminderDispatchClaim,
  ): Promise<boolean>;
  queueEmails(
    tx: Prisma.TransactionClient,
    rows: readonly ProcessReminderOutboxRow[],
  ): Promise<number>;
  /**
   * Trường tự động theo tuần cần nhắc tạo yêu cầu Đợt 1 của tuần `weekStart`: tuần đó có thực đơn và mọi
   * thực đơn đã duyệt, nhưng chưa có yêu cầu tuần nào (specs/batch1-order-mode FR-009).
   */
  weeklyRequestMissing(
    db: ProcessReminderDb,
    schoolId: string,
    weekStart: Date,
  ): Promise<boolean>;
  /** Đơn Đợt 1 theo tuần còn hiệu lực có ngày giao trong khoảng xét. */
  weeklyDeliveryOrders(
    db: ProcessReminderDb,
    filter: { from: Date; to: Date },
  ): Promise<WeeklyDeliveryOrderRow[]>;
}

export function createProcessReminderRepository(): ProcessReminderRepository {
  return {
    activeRules(db) {
      return db.processReminderRule.findMany({
        where: { isActive: true, process: { in: [...SCHOOL_PROCESSES] } },
        select: { process: true, minutesBefore: true },
        orderBy: [{ process: "asc" }, { minutesBefore: "asc" }],
      });
    },
    reminderRoles(db) {
      return db.processReminderRole.findMany({
        select: { process: true, roleCode: true },
        orderBy: [{ process: "asc" }, { roleCode: "asc" }],
      });
    },
    /** Trường `ACTIVE` có mốc của quy trình đang có cảnh báo và có năm học giao khoảng ngày xét. */
    activeSchools(db, filter) {
      const processes = [...filter.processes];
      const yearInRange = {
        startDate: { lte: filter.to },
        endDate: { gte: filter.from },
      } satisfies Prisma.SchoolAcademicYearWhereInput;
      const mealEnabled = processes.includes("MEAL");
      const batch1Attendance = processes.includes("BATCH1_MEAL_ATTENDANCE");
      const groupBAttendance = processes.includes("MEAL_ATTENDANCE");
      const menuDishesInRange = {
        MenuDay: {
          menuDate: {
            gte: filter.from,
            lte: batch1Attendance
              ? new Date(filter.to.getTime() + 2 * 24 * 60 * 60 * 1000)
              : filter.to,
          },
          approvalStatus: "APPROVED",
        },
      } satisfies Prisma.MenuDayDishWhereInput;
      const windowProcesses: SchoolProcess[] = [
        ...processes,
        ...(batch1Attendance ? (["SUPPLY_REQUEST_BATCH_1"] as const) : []),
        ...(batch1Attendance || groupBAttendance
          ? (["DELIVERY_RECEIPT_BATCH_1", "DELIVERY_RECEIPT_BATCH_2"] as const)
          : []),
      ];
      const mealInRange = {
        isActive: true,
        deletedAt: null,
        menuDayDishs: { some: menuDishesInRange },
      } satisfies Prisma.SchoolMealWhereInput;
      const timedMealInRange = { ...mealInRange, servingStart: { not: null } };
      const hasMilestone: Prisma.SchoolWhereInput[] = [
        { processWindows: { some: { process: { in: processes } } } },
        ...(batch1Attendance
          ? [
              {
                processWindows: {
                  some: { process: "SUPPLY_REQUEST_BATCH_1" as const },
                },
              },
            ]
          : []),
        ...(mealEnabled ? [{ schoolMeals: { some: timedMealInRange } }] : []),
      ];
      return db.school.findMany({
        where: {
          status: "ACTIVE",
          academicYears: { some: yearInRange },
          OR: hasMilestone,
        },
        select: {
          id: true,
          name: true,
          batch1OrderMode: true,
          schoolMeals: {
            where: groupBAttendance
              ? mealInRange
              : mealEnabled || batch1Attendance
                ? timedMealInRange
                : { id: { in: [] } },
            select: {
              id: true,
              name: true,
              servingStart: true,
              menuDayDishs: {
                where: menuDishesInRange,
                distinct: ["menuDayId"],
                select: { MenuDay: { select: { menuDate: true } } },
              },
            },
          },
          processWindows: {
            where: { process: { in: windowProcesses } },
            select: { process: true, dayOfWeek: true, timeOfDay: true },
          },
          academicYears: {
            where: yearInRange,
            select: { startDate: true, endDate: true, holidays: true },
          },
        },
        orderBy: { id: "asc" },
      });
    },
    existingDispatches(db, filter) {
      return db.processReminderDispatch.findMany({
        where: {
          schoolId: { in: [...filter.schoolIds] },
          process: { in: [...filter.processes] },
          occurrenceDate: { in: [...filter.occurrenceDates] },
        },
        select: {
          schoolId: true,
          process: true,
          schoolMealId: true,
          occurrenceDate: true,
          minutesBefore: true,
        },
      });
    },
    /** FR-009: nhắc MEAL cho GVCN đang phụ trách lớp có bữa; vai trò cấp trường nhận theo cấu hình. */
    schoolRoleRecipients(db, schoolId, roleCodes, meal) {
      if (!roleCodes.length) return Promise.resolve([]);
      return db.user.findMany({
        where: {
          schoolId,
          status: "ACTIVE",
          email: { not: null },
          roleCode: { in: [...roleCodes] },
          ...(meal &&
            roleCodes.includes(ROLES.HOMEROOM_TEACHER) && {
              OR: [
                { roleCode: { not: ROLES.HOMEROOM_TEACHER } },
                {
                  homeroomAssignments: {
                    some: {
                      endedAt: null,
                      Class: classesWithApprovedMeal(schoolId, meal.date, {
                        schoolMealId: meal.schoolMealId,
                      }),
                    },
                  },
                },
              ],
            }),
        },
        select: recipientSelect,
        orderBy: { id: "asc" },
      });
    },
    /**
     * FR-010: tài khoản `ACTIVE` có email, vai trò nhà cung cấp, của NCC có đơn tươi (`DIRECT_USE`) còn hiệu lực
     * giao cho trường đúng ngày giao và đúng đợt.
     */
    supplierRecipients(db, order) {
      return db.user.findMany({
        where: {
          status: "ACTIVE",
          email: { not: null },
          roleCode: { in: [...DELIVERY_RECEIPT_REMINDER_ROLES] },
          Supplier: {
            supplyRequests: {
              some: {
                schoolId: order.schoolId,
                orderType: "DIRECT_USE",
                batchNo: order.batchNo,
                requestedDeliveryDate: order.deliveryDate,
                status: { in: [...DELIVERY_RECEIPT_ORDER_STATUSES] },
                weekId: null,
                // Hàng đã đến (giao sớm) thì không nhắc nữa.
                deliveries: { none: { arrivedAt: { not: null } } },
              },
            },
          },
        },
        select: recipientSelect,
        orderBy: { id: "asc" },
      });
    },
    /**
     * Giành quyền gửi bằng UNIQUE của `process_reminder_dispatches` (FR-007): `ON CONFLICT DO NOTHING` chờ
     * transaction đang giữ cùng khoá rồi trả `false` nếu tiến trình khác đã ghi.
     */
    async claimDispatch(tx, claim) {
      const { count } = await tx.processReminderDispatch.createMany({
        data: [claim],
        skipDuplicates: true,
      });
      return count === 1;
    },
    async weeklyRequestMissing(db, schoolId, weekStart) {
      const [menus, notApproved, weeks] = await Promise.all([
        db.weeklyMenu.count({ where: { schoolId, weekStartDate: weekStart } }),
        db.weeklyMenu.count({
          where: {
            schoolId,
            weekStartDate: weekStart,
            status: { not: "APPROVED" },
          },
        }),
        db.supplyRequestWeek.count({
          where: { schoolId, weekStartDate: weekStart },
        }),
      ]);
      return menus > 0 && notApproved === 0 && weeks === 0;
    },
    weeklyDeliveryOrders(db, filter) {
      return db.supplyRequest.findMany({
        where: {
          weekId: { not: null },
          orderType: "DIRECT_USE",
          batchNo: 1,
          status: { in: [...DELIVERY_RECEIPT_ORDER_STATUSES] },
          requestedDeliveryDate: { gte: filter.from, lte: filter.to },
          requestedDeliveryTime: { not: null },
          // Hàng đã đến (giao sớm) thì không nhắc nữa.
          deliveries: { none: { arrivedAt: { not: null } } },
          School: { status: "ACTIVE" },
        },
        select: {
          id: true,
          schoolId: true,
          requestedDeliveryDate: true,
          requestedDeliveryTime: true,
          School: { select: { name: true } },
          Supplier: {
            select: {
              users: {
                where: {
                  status: "ACTIVE",
                  email: { not: null },
                  roleCode: { in: [...DELIVERY_RECEIPT_REMINDER_ROLES] },
                },
                select: recipientSelect,
                orderBy: { id: "asc" },
              },
            },
          },
        },
        orderBy: { id: "asc" },
      });
    },
    async queueEmails(tx, rows) {
      if (!rows.length) return 0;
      const { count } = await tx.emailOutbox.createMany({
        data: [...rows],
        skipDuplicates: true,
      });
      return count;
    },
  };
}

export const processReminderRepository = createProcessReminderRepository();
