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
  WasteRateRequestApproveRequestDTO,
  WasteRateRequestCreateRequestDTO,
  WasteRateRequestListQueryRequestDTO,
  WasteRateRequestRejectRequestDTO,
} from "./waste-rate-request.request.dto";
import type {
  WasteRateItemApplyStatus,
  WasteRateRequestDTO,
  WasteRateRequestListResponseDTO,
  WasteRateRequestStatus,
} from "./waste-rate-request.response.dto";

/** Bếp: gửi / huỷ đề xuất, xem lịch sử. */
export const WASTE_RATE_MANAGE_PERMISSION = "ingredient_waste_rate.manage";
/** BGH: duyệt / từ chối, xem lịch sử. */
export const WASTE_RATE_APPROVE_PERMISSION = "ingredient_waste_rate.approve";

const DEFAULT_LIMIT = 20;

function schoolOf(principal: AuthPrincipal) {
  assertPermission(
    principal,
    WASTE_RATE_MANAGE_PERMISSION,
    WASTE_RATE_APPROVE_PERMISSION,
  );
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

  async function close(
    principal: AuthPrincipal,
    permission: string,
    id: string,
    data: Parameters<WasteRateRequestRepository["closePending"]>[3],
    after?: Parameters<typeof withSchoolTransaction>[3],
  ): Promise<WasteRateRequestDTO> {
    return withSchoolTransaction(
      await connect(),
      principal,
      permission,
      async (tx, actor, schoolId) => {
        await found(tx, schoolId, id);
        const count = await repository.closePending(tx, schoolId, id, {
          ...data,
          ...(data.status === "CANCELLED"
            ? {}
            : { reviewedByUserId: actor.id, reviewedAt: now() }),
        });
        if (!count)
          throw new HttpError(
            409,
            "Đề xuất đã được xử lý, vui lòng tải lại trang",
          );
        if (after) await after(tx, actor, schoolId);
        return toWasteRateRequestDto(await found(tx, schoolId, id));
      },
    );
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

    /** Bếp gửi một đề xuất gồm nhiều nguyên liệu (TASK-30 Q3); mỗi trường tối đa một đề xuất chờ. */
    async create(
      input: WasteRateRequestCreateRequestDTO,
      principal: AuthPrincipal,
    ): Promise<WasteRateRequestDTO> {
      return withSchoolTransaction(
        await connect(),
        principal,
        WASTE_RATE_MANAGE_PERMISSION,
        async (tx, actor, schoolId) => {
          if (await repository.findPendingId(tx, schoolId))
            throw new HttpError(
              409,
              "Trường đang có một đề xuất tỷ lệ hao hụt chờ BGH duyệt. Vui lòng chờ duyệt hoặc huỷ đề xuất đó trước.",
            );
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
              "Đề xuất chưa có tỷ lệ nào khác với số đang áp dụng",
            );
          return toWasteRateRequestDto(
            await repository.create(tx, {
              schoolId,
              reason: input.reason,
              requestedByUserId: actor.id,
              items,
            }),
          );
        },
      );
    },

    cancel(id: string, principal: AuthPrincipal) {
      return close(principal, WASTE_RATE_MANAGE_PERMISSION, id, {
        status: "CANCELLED",
      });
    },

    /** BGH duyệt cả đề xuất; nguyên liệu không khoá áp dụng ngay, còn lại chờ mở khoá (Q2). */
    approve(
      id: string,
      input: WasteRateRequestApproveRequestDTO,
      principal: AuthPrincipal,
    ) {
      return close(
        principal,
        WASTE_RATE_APPROVE_PERMISSION,
        id,
        { status: "APPROVED", reviewNote: input.note || null },
        async (tx, actor, schoolId) => {
          const row = await found(tx, schoolId, id);
          await repository.supersedeOlderWaiting(
            tx,
            schoolId,
            id,
            row.items.map((item) => item.ingredientEntryId),
          );
          await apply(tx, schoolId, actor, { now: now() });
        },
      );
    },

    reject(
      id: string,
      input: WasteRateRequestRejectRequestDTO,
      principal: AuthPrincipal,
    ) {
      return close(principal, WASTE_RATE_APPROVE_PERMISSION, id, {
        status: "REJECTED",
        reviewNote: input.note,
      });
    },

    /** Job định kỳ: áp dụng các dòng đã duyệt của nguyên liệu vừa mở khoá. */
    async applyDue(): Promise<number> {
      const db = await connect();
      const schools = await withReadTransaction(
        (tx) => repository.schoolsWithWaiting(tx),
        connect,
      );
      let applied = 0;
      for (const schoolId of schools) {
        // Khoá dòng trường như các thao tác duyệt để job và BGH không áp dụng trùng một dòng.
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
