import type { AuthPrincipal } from "../../types/auth";
import { listScopes } from "../../utils/resource-access";
import {
  listWindow,
  readListPage,
  type ListQuery,
} from "../../utils/list-query";
import {
  readSchoolAlertsFromDatabase,
  schoolAlertSelect,
  type SchoolAlertListReader,
  type SchoolAlertListRow,
} from "./school-alert.repository";
import type {
  SchoolAlertListItemDTO,
  SchoolAlertListResponseDTO,
} from "./school-alert.response.dto";

function mapAlertRow(row: SchoolAlertListRow): SchoolAlertListItemDTO {
  return {
    id: row.id,
    code: row.code,
    incidentId: row.incidentId,
    targetSchoolId: row.targetSchoolId,
    targetSchoolName: row.School?.name ?? null,
    sentByName: row.User?.fullName ?? null,
    matchLevel: row.matchLevel,
    contextSummary: row.contextSummary,
    message: row.message,
    status: row.status,
    attemptedAt: row.attemptedAt?.toISOString() ?? null,
    sentAt: row.sentAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export function createSchoolAlertService(
  read: SchoolAlertListReader = readSchoolAlertsFromDatabase,
) {
  return {
    async getAll(
      query: ListQuery,
      principal: AuthPrincipal,
    ): Promise<SchoolAlertListResponseDTO> {
      const where = listScopes["school-alert"](principal);
      const page = await readListPage(
        () =>
          read({
            ...listWindow(query),
            where,
            select: schoolAlertSelect,
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          }),
        query,
      );
      return {
        items: page.items.map(mapAlertRow),
        pagination: {
          page: page.pagination.page,
          limit: page.pagination.limit,
          hasNext: page.pagination.hasNext,
        },
      };
    },
  };
}

export const schoolAlertService = createSchoolAlertService();
export type SchoolAlertService = ReturnType<typeof createSchoolAlertService>;
