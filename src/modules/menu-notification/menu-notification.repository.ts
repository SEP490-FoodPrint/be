import type { Prisma, PrismaClient } from "../../generated/prisma/client";
import { ROLES } from "../../constants/roles";

export type MenuNotificationDb = PrismaClient | Prisma.TransactionClient;
export type MenuEmailAudience =
  "BOARD" | "NUTRITION" | "KITCHEN" | "INGREDIENT";

const menuSelect = {
  id: true,
  title: true,
  schoolId: true,
  weekStartDate: true,
  submittedAt: true,
  status: true,
  isSchoolWide: true,
  createdByUserId: true,
  School: { select: { name: true, batch1OrderMode: true } },
  User: { select: { fullName: true } },
  grades: { select: { gradeId: true, grade: { select: { name: true } } } },
  menuReviewRecords: { select: { id: true }, take: 1 },
} as const satisfies Prisma.WeeklyMenuSelect;

function effective(schoolId: string, code: string): Prisma.UserWhereInput {
  return {
    Role: {
      rolePermissions: {
        some: { permission: { code, isActive: true } },
      },
    },
    permissionDenials: { none: { schoolId, permission: { code } } },
  };
}

export const menuNotificationRepository = {
  menu(db: MenuNotificationDb, id: string) {
    return db.weeklyMenu.findUnique({ where: { id }, select: menuSelect });
  },
  menus(db: MenuNotificationDb, ids: string[]) {
    return db.weeklyMenu.findMany({
      where: { id: { in: ids }, status: "PENDING_APPROVAL" },
      select: menuSelect,
      orderBy: { id: "asc" },
    });
  },
  recipients(
    db: MenuNotificationDb,
    schoolId: string,
    audience: MenuEmailAudience,
    extraUserIds: string[] = [],
  ) {
    const view = effective(schoolId, "menu.view");
    let access: Prisma.UserWhereInput;
    if (audience === "BOARD") {
      access = {
        roleCode: ROLES.SCHOOL_MANAGEMENT_BOARD,
        AND: [
          view,
          {
            OR: [
              effective(schoolId, "menu.review"),
              effective(schoolId, "menu.approve"),
            ],
          },
        ],
      };
    } else if (audience === "KITCHEN") {
      access = { roleCode: ROLES.SCHOOL_KITCHEN_STAFF, AND: [view] };
    } else if (audience === "INGREDIENT") {
      // BQL NL: người tạo được yêu cầu nhập hàng (specs/weekly-batch1-order FR-008).
      access = effective(schoolId, "supply_request.create");
    } else {
      access = {
        OR: [
          effective(schoolId, "menu.create"),
          ...(extraUserIds.length
            ? [{ id: { in: extraUserIds }, AND: [view] }]
            : []),
        ],
      };
    }
    return db.user.findMany({
      where: {
        schoolId,
        status: "ACTIVE",
        Role: { type: "SCHOOL" },
        AND: [access],
      },
      select: { id: true, email: true, fullName: true },
      orderBy: { id: "asc" },
    });
  },
  queue(
    db: MenuNotificationDb,
    data: {
      menuEventKey: string;
      recipientEmail: string;
      subject: string;
      text: string;
      html: string;
    },
  ) {
    return db.emailOutbox.createMany({ data: [data], skipDuplicates: true });
  },
  academicYears(db: MenuNotificationDb, monday: Date, friday: Date) {
    return db.schoolAcademicYear.findMany({
      where: { startDate: { lte: friday }, endDate: { gte: monday } },
      select: {
        schoolId: true,
        startDate: true,
        endDate: true,
        holidays: true,
      },
    });
  },
  weekMenus(db: MenuNotificationDb, schoolId: string, weekStartDate: Date) {
    return db.weeklyMenu.findMany({
      where: { schoolId, weekStartDate },
      select: menuSelect,
    });
  },
  pendingMenus(db: MenuNotificationDb, afterSunday: Date) {
    return db.weeklyMenu.findMany({
      where: {
        status: "PENDING_APPROVAL",
        weekStartDate: { gt: afterSunday },
      },
      select: menuSelect,
      orderBy: [{ weekStartDate: "asc" }, { id: "asc" }],
    });
  },
  school(db: MenuNotificationDb, id: string) {
    return db.school.findUnique({ where: { id }, select: { name: true } });
  },
};
