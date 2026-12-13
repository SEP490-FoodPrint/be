import type { Prisma } from "../../generated/prisma/client";
import { getPrisma } from "../../utils/database";
import { listWindow, type ListQuery } from "../../utils/list-query";

/**
 * Chỉ đọc thông tin trường nhận (`School`) và người gửi (`User`);
 * tuyệt đối không join `FoodSafetyIncident.School` để không rò rỉ trường xảy ra sự cố (D13).
 */
export const schoolAlertSelect = {
  id: true,
  code: true,
  incidentId: true,
  targetSchoolId: true,
  matchLevel: true,
  contextSummary: true,
  message: true,
  status: true,
  attemptedAt: true,
  sentAt: true,
  createdAt: true,
  School: { select: { name: true } },
  User: { select: { fullName: true } },
} as const satisfies Prisma.IncidentSchoolAlertSelect;

export type SchoolAlertListRow = Prisma.IncidentSchoolAlertGetPayload<{
  select: typeof schoolAlertSelect;
}>;

export type SchoolAlertListArgs = Pick<
  Prisma.IncidentSchoolAlertFindManyArgs,
  "skip" | "take" | "orderBy" | "where"
> & {
  select: typeof schoolAlertSelect;
};

export type SchoolAlertListReader = (
  args: SchoolAlertListArgs,
) => Promise<SchoolAlertListRow[]>;

export function createSchoolAlertRepository(connect = getPrisma) {
  return {
    async list(
      query: ListQuery,
      where: Prisma.IncidentSchoolAlertWhereInput,
    ): Promise<SchoolAlertListRow[]> {
      const prisma = await connect();
      return prisma.incidentSchoolAlert.findMany({
        ...listWindow(query),
        where,
        select: schoolAlertSelect,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      });
    },
  };
}

export const readSchoolAlertsFromDatabase: SchoolAlertListReader = async (
  args,
) => {
  const prisma = await getPrisma();
  return prisma.incidentSchoolAlert.findMany(args);
};
