import { ORG_TYPES, ROLES } from "../../constants/roles";
import type { Prisma } from "../../generated/prisma/client";
import type { AuthPrincipal } from "../../types/auth";
import {
  assertPermission,
  authorizationTransaction,
  databaseOperation,
  loadPrincipal,
} from "../../utils/authorization";
import { HttpError } from "../../utils/http-error";
import { listWindow, readListPage } from "../../utils/list-query";
import { listScopes } from "../../utils/resource-access";
import {
  assertSourceFacilitiesNotSuspended,
  findSuspendedSourceFacilityIds,
  type SourceGuardDb,
} from "../../utils/source-facility-guard";
import {
  contractSourceRequestRepository,
  type ContractSourceRequestRepository,
  type ContractSourceRequestRow,
} from "./contract-source-request.repository";
import type {
  ApproveContractSourceRequestBodyDTO,
  ContractSourceRequestListQueryDTO,
  ContractSourceRequestParamsDTO,
  CreateContractSourceRequestBodyDTO,
  RejectContractSourceRequestBodyDTO,
} from "./contract-source-request.request.dto";
import type {
  ContractSourceRequestItemDTO,
  ContractSourceRequestListResponseDTO,
} from "./contract-source-request.response.dto";

export function assertSupplierRequester(
  principal: AuthPrincipal,
): asserts principal is AuthPrincipal & { supplierId: string } {
  assertPermission(principal, "contract_source.request");
  if (
    principal.orgType !== ORG_TYPES.SUPPLIER ||
    !principal.supplierId ||
    principal.role !== ROLES.INGREDIENT_SUPPLIER_ADMIN ||
    principal.schoolId !== null ||
    principal.communeFoodSafetyUnitId !== null
  ) {
    throw new HttpError(
      403,
      "Chỉ quản trị viên nhà cung cấp mới được gửi hoặc hủy yêu cầu bổ sung nguồn cung.",
    );
  }
}

function assertSchoolBoardApprover(
  principal: AuthPrincipal,
): asserts principal is AuthPrincipal & { schoolId: string } {
  assertPermission(principal, "contract_source.approve");
  if (
    principal.orgType !== ORG_TYPES.SCHOOL ||
    !principal.schoolId ||
    principal.role !== ROLES.SCHOOL_MANAGEMENT_BOARD ||
    principal.supplierId !== null ||
    principal.communeFoodSafetyUnitId !== null
  ) {
    throw new HttpError(
      403,
      "Chỉ Ban Giám hiệu nhà trường mới được duyệt hoặc từ chối yêu cầu bổ sung nguồn cung.",
    );
  }
}

function isUniqueConstraintError(error: unknown): boolean {
  return Boolean(
    error &&
    typeof error === "object" &&
    "code" in error &&
    error.code === "P2002",
  );
}

function mapContractSourceRequest(
  row: ContractSourceRequestRow,
  suspendedIds: ReadonlySet<string>,
): ContractSourceRequestItemDTO {
  return {
    id: row.id,
    code: row.code,
    contractId: row.contractId,
    contractNumber: row.contractItem.contract.number,
    schoolId: row.contractItem.contract.schoolId,
    schoolName: row.contractItem.contract.school.name,
    supplierId: row.contractItem.contract.supplierId,
    supplierName: row.contractItem.contract.supplier.name,
    ingredientId: row.ingredientId,
    ingredientName: row.contractItem.ingredient.name,
    sourceFacilityId: row.sourceFacilityId,
    sourceFacilityName: row.sourceFacility.name,
    sourceFacilityCode: row.sourceFacility.facilityCode,
    sourceSuspended: suspendedIds.has(row.sourceFacilityId),
    status: row.status,
    note: row.note,
    requestedByName: row.requestedBy.fullName,
    requestedAt: row.requestedAt.toISOString(),
    decidedByName: row.decidedBy?.fullName ?? null,
    decidedAt: row.decidedAt?.toISOString() ?? null,
    decisionNote: row.decisionNote,
  };
}

export interface ContractSourceRequestServiceDeps {
  repository?: ContractSourceRequestRepository;
  loadActor?: typeof loadPrincipal;
  assertNotSuspended?: typeof assertSourceFacilitiesNotSuspended;
  findSuspendedIds?: (
    db: SourceGuardDb,
    sourceFacilityIds: readonly string[],
  ) => Promise<Set<string>>;
  now?: () => Date;
}

function hasRestrictionFindMany(db: unknown): boolean {
  if (!db || typeof db !== "object") return false;
  const delegate = (db as Record<string, unknown>).supplierRestriction;
  return (
    Boolean(delegate) &&
    typeof (delegate as Record<string, unknown>).findMany === "function"
  );
}

export function createContractSourceRequestService(
  deps: ContractSourceRequestServiceDeps = {},
) {
  const repository = deps.repository ?? contractSourceRequestRepository;
  const loadActor = deps.loadActor ?? loadPrincipal;
  const assertNotSuspended =
    deps.assertNotSuspended ?? assertSourceFacilitiesNotSuspended;
  const findSuspendedIds =
    deps.findSuspendedIds ??
    (async (db: SourceGuardDb, ids: readonly string[]) =>
      hasRestrictionFindMany(db)
        ? findSuspendedSourceFacilityIds(db, ids)
        : new Set<string>());
  const now = deps.now ?? (() => new Date());

  return {
    async list(
      query: ContractSourceRequestListQueryDTO,
      principal: AuthPrincipal,
    ): Promise<ContractSourceRequestListResponseDTO> {
      const scope = listScopes["contract-source-request"](principal);
      const db = await databaseOperation(() => repository.connect());
      const window = listWindow({ page: query.page, limit: query.limit });
      const page = await readListPage(
        () =>
          repository.list(db, {
            scope,
            status: query.status,
            contractId: query.contractId,
            search: query.search,
            skip: window.skip,
            take: window.take,
          }),
        { page: query.page, limit: query.limit },
      );
      const suspendedIds = await databaseOperation(() =>
        findSuspendedIds(
          db,
          page.items.map((item) => item.sourceFacilityId),
        ),
      );
      return {
        items: page.items.map((row) =>
          mapContractSourceRequest(row, suspendedIds),
        ),
        pagination: page.pagination,
      };
    },

    async create(
      body: CreateContractSourceRequestBodyDTO,
      principal: AuthPrincipal,
    ): Promise<ContractSourceRequestItemDTO> {
      assertSupplierRequester(principal);
      const db = await databaseOperation(() => repository.connect());
      return authorizationTransaction(
        db,
        async (tx: Prisma.TransactionClient) => {
          const actor = await loadActor(principal.id, tx);
          assertSupplierRequester(actor);
          if (actor.supplierId !== principal.supplierId) {
            throw new HttpError(
              403,
              "Phạm vi tài khoản đã thay đổi. Vui lòng tải lại trang.",
            );
          }

          const contractItem = await repository.findContractItemForRequest(
            tx,
            body.contractId,
            body.ingredientId,
          );
          if (
            !contractItem ||
            contractItem.contract.supplierId !== actor.supplierId
          ) {
            throw new HttpError(
              404,
              "Không tìm thấy dòng nguyên liệu trong hợp đồng thuộc nhà cung cấp.",
            );
          }
          if (contractItem.contract.status !== "ACTIVE") {
            throw new HttpError(
              409,
              "Chỉ được gửi yêu cầu bổ sung nguồn cung cho hợp đồng đang hiệu lực.",
            );
          }

          const facility = await repository.findSourceFacility(
            tx,
            body.sourceFacilityId,
          );
          if (!facility || facility.supplierId !== actor.supplierId) {
            throw new HttpError(
              404,
              "Không tìm thấy cơ sở nguồn cung thuộc nhà cung cấp.",
            );
          }
          if (facility.status !== "ACTIVE" || !facility.isVisible) {
            throw new HttpError(
              409,
              "Cơ sở nguồn cung đang ngừng hoạt động hoặc bị ẩn.",
            );
          }

          await assertNotSuspended(
            tx,
            [facility.id],
            "gửi yêu cầu bổ sung nguồn cung",
          );

          if (
            await repository.hasApprovedSource(
              tx,
              body.contractId,
              body.ingredientId,
              body.sourceFacilityId,
            )
          ) {
            throw new HttpError(
              409,
              "Nguồn cung này đã được nhà trường phê duyệt trong hợp đồng.",
            );
          }

          if (
            await repository.hasPendingRequest(
              tx,
              body.contractId,
              body.ingredientId,
              body.sourceFacilityId,
            )
          ) {
            throw new HttpError(
              409,
              "Đã có yêu cầu bổ sung nguồn cung này đang chờ nhà trường phê duyệt.",
            );
          }

          const code = await repository.allocateCode(tx);
          try {
            const created = await repository.create(tx, {
              code,
              contractId: body.contractId,
              ingredientId: body.ingredientId,
              sourceFacilityId: body.sourceFacilityId,
              note: body.note ?? null,
              requestedByUserId: actor.id,
              requestedAt: now(),
            });
            return mapContractSourceRequest(created, new Set());
          } catch (error) {
            if (isUniqueConstraintError(error)) {
              throw new HttpError(
                409,
                "Đã có yêu cầu bổ sung nguồn cung này đang chờ nhà trường phê duyệt.",
              );
            }
            throw error;
          }
        },
      );
    },

    async approve(
      params: ContractSourceRequestParamsDTO,
      body: ApproveContractSourceRequestBodyDTO,
      principal: AuthPrincipal,
    ): Promise<ContractSourceRequestItemDTO> {
      assertSchoolBoardApprover(principal);
      const db = await databaseOperation(() => repository.connect());
      return authorizationTransaction(
        db,
        async (tx: Prisma.TransactionClient) => {
          const actor = await loadActor(principal.id, tx);
          assertSchoolBoardApprover(actor);
          if (actor.schoolId !== principal.schoolId) {
            throw new HttpError(
              403,
              "Phạm vi tài khoản đã thay đổi. Vui lòng tải lại trang.",
            );
          }

          await repository.lockRequest(tx, params.id);
          const existing = await repository.findById(tx, params.id);
          if (
            !existing ||
            existing.contractItem.contract.schoolId !== actor.schoolId
          ) {
            throw new HttpError(
              404,
              "Không tìm thấy yêu cầu bổ sung nguồn cung.",
            );
          }
          if (existing.status !== "PENDING") {
            throw new HttpError(
              409,
              "Yêu cầu bổ sung nguồn cung không còn ở trạng thái chờ duyệt.",
            );
          }
          if (existing.contractItem.contract.status !== "ACTIVE") {
            throw new HttpError(
              409,
              "Hợp đồng không còn ở trạng thái đang hiệu lực.",
            );
          }
          if (
            existing.sourceFacility.status !== "ACTIVE" ||
            !existing.sourceFacility.isVisible
          ) {
            throw new HttpError(
              409,
              "Cơ sở nguồn cung đang ngừng hoạt động hoặc bị ẩn.",
            );
          }

          await assertNotSuspended(
            tx,
            [existing.sourceFacilityId],
            "phê duyệt bổ sung nguồn cung",
          );

          const at = now();
          const updated = await repository.updateStatus(tx, existing.id, {
            status: "APPROVED",
            decidedByUserId: actor.id,
            decidedAt: at,
            decisionNote: body.decisionNote ?? null,
          });
          await repository.upsertApprovedSource(tx, {
            contractId: existing.contractId,
            ingredientId: existing.ingredientId,
            sourceFacilityId: existing.sourceFacilityId,
            approvedByUserId: actor.id,
            approvedAt: at,
          });

          return mapContractSourceRequest(updated, new Set());
        },
      );
    },

    async reject(
      params: ContractSourceRequestParamsDTO,
      body: RejectContractSourceRequestBodyDTO,
      principal: AuthPrincipal,
    ): Promise<ContractSourceRequestItemDTO> {
      assertSchoolBoardApprover(principal);
      const db = await databaseOperation(() => repository.connect());
      return authorizationTransaction(
        db,
        async (tx: Prisma.TransactionClient) => {
          const actor = await loadActor(principal.id, tx);
          assertSchoolBoardApprover(actor);
          if (actor.schoolId !== principal.schoolId) {
            throw new HttpError(
              403,
              "Phạm vi tài khoản đã thay đổi. Vui lòng tải lại trang.",
            );
          }

          await repository.lockRequest(tx, params.id);
          const existing = await repository.findById(tx, params.id);
          if (
            !existing ||
            existing.contractItem.contract.schoolId !== actor.schoolId
          ) {
            throw new HttpError(
              404,
              "Không tìm thấy yêu cầu bổ sung nguồn cung.",
            );
          }
          if (existing.status !== "PENDING") {
            throw new HttpError(
              409,
              "Yêu cầu bổ sung nguồn cung không còn ở trạng thái chờ duyệt.",
            );
          }

          const updated = await repository.updateStatus(tx, existing.id, {
            status: "REJECTED",
            decidedByUserId: actor.id,
            decidedAt: now(),
            decisionNote: body.decisionNote,
          });
          const suspendedIds = await findSuspendedIds(tx, [
            updated.sourceFacilityId,
          ]);
          return mapContractSourceRequest(updated, suspendedIds);
        },
      );
    },

    async cancel(
      params: ContractSourceRequestParamsDTO,
      principal: AuthPrincipal,
    ): Promise<ContractSourceRequestItemDTO> {
      assertSupplierRequester(principal);
      const db = await databaseOperation(() => repository.connect());
      return authorizationTransaction(
        db,
        async (tx: Prisma.TransactionClient) => {
          const actor = await loadActor(principal.id, tx);
          assertSupplierRequester(actor);
          if (actor.supplierId !== principal.supplierId) {
            throw new HttpError(
              403,
              "Phạm vi tài khoản đã thay đổi. Vui lòng tải lại trang.",
            );
          }

          await repository.lockRequest(tx, params.id);
          const existing = await repository.findById(tx, params.id);
          if (
            !existing ||
            existing.contractItem.contract.supplierId !== actor.supplierId
          ) {
            throw new HttpError(
              404,
              "Không tìm thấy yêu cầu bổ sung nguồn cung.",
            );
          }
          if (existing.status !== "PENDING") {
            throw new HttpError(
              409,
              "Chỉ được hủy yêu cầu bổ sung nguồn cung đang ở trạng thái chờ duyệt.",
            );
          }

          const updated = await repository.updateStatus(tx, existing.id, {
            status: "CANCELLED",
            decidedByUserId: null,
            decidedAt: null,
          });
          const suspendedIds = await findSuspendedIds(tx, [
            updated.sourceFacilityId,
          ]);
          return mapContractSourceRequest(updated, suspendedIds);
        },
      );
    },
  };
}

export const contractSourceRequestService =
  createContractSourceRequestService();
export type ContractSourceRequestService = ReturnType<
  typeof createContractSourceRequestService
>;
