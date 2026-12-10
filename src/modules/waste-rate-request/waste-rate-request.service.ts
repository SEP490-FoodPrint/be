import type { PrismaClient } from "../../generated/prisma/client";
import type { AuthPrincipal } from "../../types/auth";
import {
  assertPermission,
  withSchoolTransaction,
} from "../../utils/authorization";
import { getPrisma } from "../../utils/database";
import { HttpError } from "../../utils/http-error";
import { withReadTransaction } from "../../utils/read-transaction";
import { applyWaitingWasteRates } from "./waste-rate-apply";
import {
  wasteRateRequestRepository,
  type WasteRateRequestRepository,
  type WasteRateRequestRow,
} from "./waste-rate-request.repository";
import type {
  WasteRateRequestCreateRequestDTO,
  WasteRateRequestListQueryRequestDTO,
} from "./waste-rate-request.request.dto";
import type {
  WasteRateItemApplyStatus,
  WasteRateRequestDTO,
  WasteRateRequestListResponseDTO,
  WasteRateRequestStatus,
} from "./waste-rate-request.response.dto";

/** Bếp tự quản lý tỷ lệ hao hụt: lưu thay đổi và xem lịch sử (không còn bước BGH duyệt). */
export const WASTE_RATE_MANAGE_PERMISSION = "ingredient_waste_rate.manage";

/** Lý do mặc định khi Bếp không nhập. */
export const WASTE_RATE_DEFAULT_REASON = "Bếp cập nhật tỷ lệ hao hụt";

const DEFAULT_LIMIT = 20;

function schoolOf(principal: AuthPrincipal) {
  assertPermission(principal, WASTE_RATE_MANAGE_PERMISSION);
  if (principal.orgType !== "SCHOOL" || !principal.schoolId)
    throw new HttpError(403, "Thao tác yêu cầu phạm vi trường đã xác thực");
  return principal.schoolId;
}

export function toWasteRateRequestDto(
  row: WasteRateRequestRow,
): WasteRateRequestDTO {
  return {
    id: row.id,
    status: row.status as WasteRateRequestStatus,
    reason: row.reason,
    requestedBy: {
      id: row.requestedBy.id,
      fullName: row.requestedBy.fullName,
    },
    requestedAt: row.requestedAt.toISOString(),
    reviewedBy: row.reviewedBy
      ? { id: row.reviewedBy.id, fullName: row.reviewedBy.fullName }
      : null,
    reviewedAt: row.reviewedAt?.toISOString() ?? null,
    reviewNote: row.reviewNote,
    items: row.items.map((item) => ({
      id: item.id,
      ingredientEntryId: item.ingredientEntryId,
      ingredientName: item.IngredientEntry.Ingredient.name,
      unit: item.IngredientEntry.Ingredient.defaultUnit,
      oldRate: item.oldRate.toFixed(4),
      newRate: item.newRate.toFixed(4),
      applyStatus: item.applyStatus as WasteRateItemApplyStatus,
      appliedAt: item.appliedAt?.toISOString() ?? null,
      note: item.note,
    })),
  };
}

export function createWasteRateRequestService(
  repository: WasteRateRequestRepository = wasteRateRequestRepository,
  connect: () => Promise<PrismaClient> = getPrisma,
  apply: typeof applyWaitingWasteRates = applyWaitingWasteRates,
  now: () => Date = () => new Date(),
) {
  async function found(
    tx: Parameters<WasteRateRequestRepository["findById"]>[0],
    schoolId: string,
    id: string,
  ) {
    const row = await repository.findById(tx, schoolId, id);
    if (!row) throw new HttpError(404, "Không tìm thấy đề xuất tỷ lệ hao hụt");
    return row;
  }

  return {
    async list(
      query: WasteRateRequestListQueryRequestDTO,
      principal: AuthPrincipal,
    ): Promise<WasteRateRequestListResponseDTO> {
      const schoolId = schoolOf(principal);
      const page = query.page ?? 1;
      const limit = query.limit ?? DEFAULT_LIMIT;
      const { rows, total, pendingCount } = await withReadTransaction(
        (tx) =>
          repository.list(tx, schoolId, {
            status: query.status,
            skip: (page - 1) * limit,
            take: limit,
          }),
        connect,
      );
      return {
        items: rows.map(toWasteRateRequestDto),
        page,
        limit,
        total,
        pendingCount,
      };
    },

    async get(id: string, principal: AuthPrincipal) {
      const schoolId = schoolOf(principal);
      return toWasteRateRequestDto(
        await withReadTransaction((tx) => found(tx, schoolId, id), connect),
      );
    },

    /**
     * Bếp lưu một lần nhiều nguyên liệu: lưu thành một dòng lịch sử rồi áp dụng ngay. Nguyên liệu đang khoá (có đơn
     * hoặc mẻ của ngày chưa phân bổ xong) giữ ở trạng thái chờ và tự áp dụng khi mở khoá (TASK-30 Q2).
     */
    async create(
      input: WasteRateRequestCreateRequestDTO,
      principal: AuthPrincipal,
    ): Promise<WasteRateRequestDTO> {
      return withSchoolTransaction(
        await connect(),
        principal,
        WASTE_RATE_MANAGE_PERMISSION,
        async (tx, actor, schoolId) => {
          const entries = await repository.findActiveEntries(
            tx,
            schoolId,
            input.items.map((item) => item.ingredientEntryId),
          );
          const current = new Map(
            entries.map((entry) => [entry.id, entry.wasteRate.toFixed(4)]),
          );
          if (current.size !== input.items.length)
            throw new HttpError(
              404,
              "Có nguyên liệu không còn trong danh mục của trường",
            );
          const items = input.items
            .map((item) => ({
              ingredientEntryId: item.ingredientEntryId,
              oldRate: current.get(item.ingredientEntryId)!,
              newRate: item.wasteRate,
            }))
            .filter((item) => item.oldRate !== item.newRate);
          if (!items.length)
            throw new HttpError(
              400,
              "Chưa có tỷ lệ nào khác với số đang áp dụng",
            );
          const created = await repository.create(tx, {
            schoolId,
            reason: input.reason || WASTE_RATE_DEFAULT_REASON,
            requestedByUserId: actor.id,
            items,
          });
          // Không còn bước duyệt: ghi nhận Bếp là người quyết định rồi áp dụng.
          await repository.closePending(tx, schoolId, created.id, {
            status: "APPROVED",
            reviewedByUserId: actor.id,
            reviewedAt: now(),
          });
          await repository.supersedeOlderWaiting(
            tx,
            schoolId,
            created.id,
            items.map((item) => item.ingredientEntryId),
          );
          await apply(tx, schoolId, actor, { now: now() });
          return toWasteRateRequestDto(await found(tx, schoolId, created.id));
        },
      );
    },

    /** Job định kỳ: áp dụng các dòng đã lưu nhưng đang chờ của nguyên liệu vừa mở khoá. */
    async applyDue(): Promise<number> {
      const db = await connect();
      const schools = await withReadTransaction(
        (tx) => repository.schoolsWithWaiting(tx),
        connect,
      );
      let applied = 0;
      for (const schoolId of schools) {
        // Khoá dòng trường như thao tác lưu của Bếp để job và Bếp không áp dụng trùng một dòng.
        const result = await db.$transaction(
          async (tx) => {
            await repository.lockSchool(tx, schoolId);
            return apply(tx, schoolId, null, { now: now() });
          },
          { maxWait: 20000, timeout: 60000 },
        );
        applied += result.applied;
      }
      return applied;
    },
  };
}

export const wasteRateRequestService = createWasteRateRequestService();
export type WasteRateRequestService = ReturnType<
  typeof createWasteRateRequestService
>;
