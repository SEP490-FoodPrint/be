import type { AuthPrincipal } from "../../types/auth";
import { listScopes } from "../../utils/resource-access";
import type { Prisma, PrismaClient } from "../../generated/prisma/client";
import { getPrisma } from "../../utils/database";
import { assertPermission } from "../../utils/authorization";
import { HttpError } from "../../utils/http-error";
import { wasteRateLockedDay } from "../supply-round/pipeline-lock";
import { formatDateDMY } from "../../utils/date-time";
import { wasteRateRequestRepository } from "../waste-rate-request/waste-rate-request.repository";
import { withReadTransaction } from "../../utils/read-transaction";
import {
  listWindow,
  readListPage,
  type ListQuery,
} from "../../utils/list-query";
import {
  ingredientEntryRepository as repository,
  type WasteRateRow,
} from "./ingredient-entry.repository";
import type {
  IngredientWasteRateDTO,
  IngredientWasteRateListResponseDTO,
} from "./ingredient-entry.response.dto";

const WASTE_RATE_PERMISSIONS = [
  "ingredient_waste_rate.manage",
  "ingredient_waste_rate.approve",
];

const select = {
  id: true,
  schoolId: true,
  ingredientId: true,
  shelfLifeDays: true,
  handlingType: true,
  dryStockKind: true,
  wasteRate: true,
  status: true,
  createdAt: true,
  updatedAt: true,
} as const satisfies Prisma.IngredientEntrySelect;

type ListRow = Prisma.IngredientEntryGetPayload<{ select: typeof select }>;
type ListArguments = Pick<
  Prisma.IngredientEntryFindManyArgs,
  "skip" | "take" | "orderBy" | "where"
> & {
  select: typeof select;
};
type ListReader = (args: ListArguments) => Promise<ListRow[]>;

const readFromDatabase: ListReader = async (args) => {
  const prisma = await getPrisma();
  return prisma.ingredientEntry.findMany(args);
};

function toWasteRateDto(
  row: WasteRateRow,
  extra: Pick<
    IngredientWasteRateDTO,
    "locked" | "lockedUntilDay" | "pendingRate" | "approvedWaitingRate"
  >,
): IngredientWasteRateDTO {
  return {
    ...extra,
    id: row.id,
    ingredientId: row.ingredientId,
    ingredientName: row.Ingredient.name,
    unit: row.Ingredient.defaultUnit,
    handlingType: row.handlingType,
    wasteRate: row.wasteRate.toFixed(4),
  };
}

function requireSchoolScope(principal: AuthPrincipal): string {
  assertPermission(principal, ...WASTE_RATE_PERMISSIONS);
  if (principal.orgType !== "SCHOOL" || !principal.schoolId)
    throw new HttpError(403, "Thao tác yêu cầu phạm vi trường đã xác thực");
  return principal.schoolId;
}

export function createIngredientEntryService(
  read: ListReader = readFromDatabase,
  connect: () => Promise<PrismaClient> = getPrisma,
) {
  return {
    getAll(query: ListQuery, principal: AuthPrincipal) {
      const where = listScopes["ingredient-entry"](principal);
      return readListPage(
        () =>
          read({
            ...listWindow(query),
            where,
            select,
            orderBy: [{ id: "asc" }],
          }),
        query,
      );
    },

    /** Danh mục nguyên liệu đang dùng của trường kèm tỷ lệ hao hụt (màn cấu hình của bếp). */
    async listWasteRates(
      principal: AuthPrincipal,
    ): Promise<IngredientWasteRateListResponseDTO> {
      const schoolId = requireSchoolScope(principal);
      return withReadTransaction(async (tx) => {
        const rows = await repository.listWasteRates(tx, schoolId);
        const pending = new Map<string, string>();
        const waiting = new Map<string, string>();
        for (const item of await wasteRateRequestRepository.openItemsBySchool(
          tx,
          schoolId,
        ))
          (item.request.status === "PENDING" ? pending : waiting).set(
            item.ingredientEntryId,
            item.newRate.toFixed(4),
          );
        const doneCache = new Map<string, boolean>();
        const items: IngredientWasteRateDTO[] = [];
        for (const row of rows) {
          const day = await wasteRateLockedDay(tx, schoolId, row.id, doneCache);
          items.push(
            toWasteRateDto(row, {
              locked: Boolean(day),
              lockedUntilDay: day ? formatDateDMY(day) : null,
              pendingRate: pending.get(row.id) ?? null,
              approvedWaitingRate: waiting.get(row.id) ?? null,
            }),
          );
        }
        return { items };
      }, connect);
    },
  };
}

export const ingredientEntryService = createIngredientEntryService();
export type IngredientEntryService = ReturnType<
  typeof createIngredientEntryService
>;
