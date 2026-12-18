import type { AuthPrincipal } from "../../types/auth";
import { getPrisma } from "../../utils/database";
import { assertPermission } from "../../utils/authorization";
import { HttpError } from "../../utils/http-error";
import { ROLES } from "../../constants/roles";
import { isComplaintSubmitter, listScopes } from "../../utils/resource-access";
import { createRecordCorrectionRepository } from "../record-correction/record-correction.repository";
import { summaryOf } from "../record-correction/record-correction.summary";

const correctionRepository = createRecordCorrectionRepository();

function countComplaints(
  rows: { complaintType: string; Complaint: { status: string } }[],
) {
  const counts = new Map<
    string,
    { status: string; type: string; count: number }
  >();
  for (const row of rows) {
    const key = `${row.Complaint.status}|${row.complaintType}`;
    const entry = counts.get(key) ?? {
      status: row.Complaint.status,
      type: row.complaintType,
      count: 0,
    };
    entry.count += 1;
    counts.set(key, entry);
  }
  return [...counts.values()];
}

export async function getSchoolOverview(
  principal: AuthPrincipal,
  connect: typeof getPrisma = getPrisma,
) {
  assertPermission(principal, "dashboard.view");
  if (principal.orgType !== "SCHOOL" || !principal.schoolId) {
    throw new HttpError(403, "Tài khoản chưa thuộc phạm vi trường học.");
  }
  const db = await connect();
  const schoolId = principal.schoolId;
  const allowed = (...codes: string[]) =>
    codes.some((code) => principal.permissions.includes(code));
  const canReadComplaints =
    allowed("meal_complaint.view") &&
    (principal.role === ROLES.SCHOOL_MANAGEMENT_BOARD ||
      isComplaintSubmitter(principal.role));
  // Q23: phụ huynh/GVCN chỉ thấy hồ sơ sự cố mình báo (cùng phạm vi với /api/food-safety-incidents).
  const incidentScope =
    allowed("food_safety_incident.view") &&
    principal.role !== ROLES.SCHOOL_ADMINISTRATION
      ? listScopes["food-safety-incident"](principal)
      : null;
  // Chỉ người có quyền duyệt điều chỉnh mới thấy việc chờ duyệt.
  const canApproveCorrections = allowed("record_correction.approve");
  // Dashboard access does not grant access to another business module.
  const [school, menus, complaints, suppliers, incidents, corrections] =
    await db.$transaction([
      db.school.findUniqueOrThrow({
        where: { id: schoolId },
        select: { id: true, name: true },
      }),
      db.weeklyMenu.findMany({
        where: {
          schoolId,
          ...(!allowed("menu.view") ? { id: { in: [] } } : {}),
        },
        select: { id: true, title: true, status: true, weekStartDate: true },
        orderBy: { weekStartDate: "desc" },
      }),
      // Trạng thái nằm ở bảng cha, loại khiếu nại ở bảng con: đếm theo cặp sau khi đọc.
      db.mealComplaint.findMany({
        where: {
          schoolId,
          ...(isComplaintSubmitter(principal.role)
            ? { Complaint: { senderUserId: principal.id } }
            : {}),
          ...(!canReadComplaints ? { id: { in: [] } } : {}),
        },
        select: {
          complaintType: true,
          Complaint: { select: { status: true } },
        },
      }),
      db.schoolSupplierRelationship.groupBy({
        by: ["status"],
        where: {
          schoolId,
          ...(!allowed(
            "supplier_relationship.view",
            "supplier_relationship.manage",
          )
            ? { id: { in: [] } }
            : {}),
        },
        _count: { _all: true },
      }),
      db.foodSafetyIncident.findMany({
        where: incidentScope
          ? { ...incidentScope, schoolId }
          : { schoolId, id: { in: [] } },
        select: {
          id: true,
          title: true,
          status: true,
          occurredAt: true,
          createdAt: true,
        },
        orderBy: { createdAt: "desc" },
      }),
      correctionRepository.summarize(db, {
        schoolId,
        status: "PENDING",
        ...(!canApproveCorrections ? { id: { in: [] } } : {}),
      }),
    ]);
  const canReadSchoolProfile = allowed("school.manage");
  const canReadSchoolUsers = allowed("school_user.manage");
  const canReadTimeWindows = allowed("school_time_windows.view");
  const canReadAuditSummary = allowed("audit_log.view");
  const hasSystemOverview =
    canReadSchoolProfile ||
    canReadSchoolUsers ||
    canReadTimeWindows ||
    canReadAuditSummary;

  let system: {
    schoolProfile: {
      code: string | null;
      email: string | null;
      phone: string | null;
      address: string | null;
      boardingScale: string | null;
      status: string;
      cookingMode: string | null;
      batch1OrderMode: string;
      supplyAutoSend: boolean;
      dryStockMinShelfDays: number | null;
    } | null;
    accounts: {
      total: number;
      active: number;
      locked: number;
      unverified: number;
      byRole: { roleCode: string; count: number }[];
    } | null;
    structure: {
      gradeCount: number;
      classCount: number;
      registeredPortions: number;
      activeMealCount: number;
      configuredWindows: number | null;
      academicYear: {
        academicYear: string;
        startDate: string;
        endDate: string;
      } | null;
    } | null;
    audit7dCount: number | null;
  } | null = null;

  if (hasSystemOverview) {
    const sevenDaysAgo = new Date(Date.now() - 7 * 86400000);
    const [
      profileRow,
      userRows,
      gradeCount,
      classAgg,
      activeMealCount,
      latestYear,
      configuredWindows,
      audit7dCount,
    ] = await Promise.all([
      canReadSchoolProfile
        ? db.school.findUnique({
            where: { id: schoolId },
            select: {
              code: true,
              email: true,
              phone: true,
              address: true,
              boardingScale: true,
              status: true,
              cookingMode: true,
              batch1OrderMode: true,
              supplyAutoSend: true,
              dryStockMinShelfDays: true,
            },
          })
        : Promise.resolve(null),
      canReadSchoolUsers
        ? db.user.findMany({
            where: {
              schoolId,
              roleCode: { not: ROLES.SCHOOL_ADMINISTRATION },
            },
            select: { status: true, roleCode: true },
          })
        : Promise.resolve(null),
      canReadSchoolProfile
        ? db.schoolGrade.count({ where: { schoolId } })
        : Promise.resolve(0),
      canReadSchoolProfile
        ? db.class.aggregate({
            where: { schoolId, status: "ACTIVE" },
            _count: { _all: true },
            _sum: { registeredMealPortions: true },
          })
        : Promise.resolve(null),
      canReadSchoolProfile
        ? db.schoolMeal.count({
            where: { schoolId, isActive: true, deletedAt: null },
          })
        : Promise.resolve(0),
      canReadSchoolProfile
        ? db.schoolAcademicYear.findFirst({
            where: { schoolId },
            orderBy: { startDate: "desc" },
            select: { academicYear: true, startDate: true, endDate: true },
          })
        : Promise.resolve(null),
      canReadTimeWindows
        ? db.schoolProcessWindow.count({ where: { schoolId } })
        : Promise.resolve(null),
      canReadAuditSummary
        ? db.auditLog.count({
            where: { schoolId, occurredAt: { gte: sevenDaysAgo } },
          })
        : Promise.resolve(null),
    ]);

    let accountsSummary: NonNullable<typeof system>["accounts"] = null;
    if (userRows) {
      const roleCounts = new Map<string, number>();
      let active = 0;
      let locked = 0;
      let unverified = 0;
      for (const row of userRows) {
        if (row.status === "ACTIVE") active += 1;
        else if (row.status === "UNVERIFIED") unverified += 1;
        else locked += 1;
        roleCounts.set(row.roleCode, (roleCounts.get(row.roleCode) ?? 0) + 1);
      }
      accountsSummary = {
        total: userRows.length,
        active,
        locked,
        unverified,
        byRole: [...roleCounts.entries()].map(([roleCode, count]) => ({
          roleCode,
          count,
        })),
      };
    }

    system = {
      schoolProfile: profileRow,
      accounts: accountsSummary,
      structure: canReadSchoolProfile
        ? {
            gradeCount,
            classCount: classAgg?._count._all ?? 0,
            registeredPortions: Number(
              classAgg?._sum.registeredMealPortions ?? 0,
            ),
            activeMealCount,
            configuredWindows,
            academicYear: latestYear
              ? {
                  academicYear: latestYear.academicYear,
                  startDate: latestYear.startDate.toISOString().slice(0, 10),
                  endDate: latestYear.endDate.toISOString().slice(0, 10),
                }
              : null,
          }
        : canReadTimeWindows
          ? {
              gradeCount: 0,
              classCount: 0,
              registeredPortions: 0,
              activeMealCount: 0,
              configuredWindows,
              academicYear: null,
            }
          : null,
      audit7dCount,
    };
  }

  return {
    school,
    menus: allowed("menu.view") ? menus : null,
    complaints: canReadComplaints ? countComplaints(complaints) : null,
    suppliers: allowed(
      "supplier_relationship.view",
      "supplier_relationship.manage",
    )
      ? suppliers.map(({ status, _count }) => ({ status, count: _count._all }))
      : null,
    incidents: incidentScope ? incidents : null,
    corrections: canApproveCorrections ? summaryOf(corrections) : null,
    system,
    updatedAt: new Date().toISOString(),
  };
}
