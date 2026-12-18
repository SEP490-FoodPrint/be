import type { Prisma } from "../../generated/prisma/client";
import type { AuthPrincipal } from "../../types/auth";
import {
  sourceFacilityManagementScope,
  type SourceFacilityManagementScope,
} from "../../utils/resource-access";
import {
  authorizationTransaction,
  databaseOperation,
} from "../../utils/authorization";
import { getPrisma } from "../../utils/database";
import { HttpError } from "../../utils/http-error";
import { formatSourceFacilityCode } from "../../utils/source-facility-code";
import type {
  SourceFacilityQueryRequest,
  SourceFacilityCreateRequest,
  SourceFacilityParamsRequest,
  SourceFacilityUpdateRequest,
  SourceFacilityDeactivateRequest,
  SourceFacilityActivateRequest,
} from "./source-facility.request.dto";
import type {
  SourceFacilityListResponse,
  SourceFacilityPageResponse,
  SourceFacilityDetailResponse,
  SourceFacilityCreateResponse,
} from "./source-facility.response.dto";
import {
  sourceFacilityRepository,
  type SourceFacilityRepository,
  type SourceFacilityListRow,
  type SourceFacilityRow,
} from "./source-facility.repository";

function listDto(
  row: SourceFacilityListRow,
  suspendedByAuthority: boolean,
): SourceFacilityListResponse {
  return {
    id: row.id,
    supplierId: row.supplierId,
    facilityCode: row.facilityCode,
    name: row.name,
    status: row.status,
    suspendedByAuthority,
    isVisible: row.isVisible,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function detailDto(
  row: SourceFacilityRow,
  suspendedByAuthority: boolean,
): SourceFacilityDetailResponse {
  return {
    ...listDto(row, suspendedByAuthority),
    address: row.address,
    contactName: row.contactName,
    contactPhone: row.contactPhone,
    contactEmail: row.contactEmail,
  };
}

function found(row: SourceFacilityRow | null): SourceFacilityRow {
  if (!row) throw new HttpError(404, "Không tìm thấy cơ sở cung cấp");
  return row;
}

export function createSourceFacilityService(
  repo: SourceFacilityRepository = sourceFacilityRepository,
  connect = getPrisma,
) {
  async function scope(
    principal: AuthPrincipal,
    tx?: Prisma.TransactionClient,
  ): Promise<SourceFacilityManagementScope> {
    const value = sourceFacilityManagementScope(principal);
    if ((await repo.supplierStatus(value, tx))?.status !== "ACTIVE")
      throw new HttpError(403, "Nhà cung cấp không hoạt động");
    return value;
  }

  async function write<T>(
    principal: AuthPrincipal,
    operation: (
      tx: Prisma.TransactionClient,
      access: SourceFacilityManagementScope,
      actor: AuthPrincipal,
    ) => Promise<T>,
  ): Promise<T> {
    const original = sourceFacilityManagementScope(principal);
    return databaseOperation(async () =>
      authorizationTransaction(await connect(), async (tx) => {
        const actor = await repo.actor(principal.id, tx);
        const current = sourceFacilityManagementScope(actor);
        if (current.supplierId !== original.supplierId)
          throw new HttpError(403, "Phạm vi tài khoản đã thay đổi");
        await repo.lockSupplier(current, tx);
        await scope(actor, tx);
        return operation(tx, current, actor);
      }),
    );
  }

  async function lockEditableTarget(
    access: SourceFacilityManagementScope,
    id: string,
    tx: Prisma.TransactionClient,
  ): Promise<SourceFacilityRow> {
    await repo.lockTarget(access, id, tx);
    const current = found(await repo.find(access, id, tx));
    if ((await repo.suspendedIds([current.id], tx)).has(current.id))
      throw new HttpError(
        409,
        "Cơ sở nguồn cung đang bị cơ quan an toàn thực phẩm đình chỉ, không thể chỉnh sửa",
      );
    return current;
  }

  return {
    async getAll(
      query: SourceFacilityQueryRequest,
      principal: AuthPrincipal,
    ): Promise<SourceFacilityPageResponse> {
      return databaseOperation(async () => {
        const rows = await repo.list(await scope(principal), query);
        const page = rows.slice(0, query.limit);
        const suspended = await repo.suspendedIds(page.map((row) => row.id));
        return {
          items: page.map((row) => listDto(row, suspended.has(row.id))),
          pagination: { ...query, hasNext: rows.length > query.limit },
        };
      });
    },
    async getDetail(
      params: SourceFacilityParamsRequest,
      principal: AuthPrincipal,
    ): Promise<SourceFacilityDetailResponse> {
      return databaseOperation(async () => {
        const row = found(
          await repo.find(await scope(principal), params.sourceFacilityId),
        );
        const suspended = await repo.suspendedIds([row.id]);
        return detailDto(row, suspended.has(row.id));
      });
    },
    create(
      input: SourceFacilityCreateRequest,
      principal: AuthPrincipal,
    ): Promise<SourceFacilityCreateResponse> {
      return write(principal, async (tx, access, actor) => {
        if (await repo.nameExists(access, input.name, tx))
          throw new HttpError(
            409,
            "Tên cơ sở cung cấp đã tồn tại trong nhà cung cấp",
          );
        const code = formatSourceFacilityCode(
          (await repo.highestCodeNumber(access, tx)) + 1n,
        );
        const row = await repo.create(access, input, actor.id, code, tx);
        if (row.facilityCode === null)
          throw new HttpError(
            503,
            "Không thể cấp mã cơ sở cung cấp. Vui lòng thử lại sau.",
          );
        return { ...detailDto(row, false), facilityCode: row.facilityCode };
      });
    },
    update(
      params: SourceFacilityParamsRequest,
      input: SourceFacilityUpdateRequest,
      principal: AuthPrincipal,
    ): Promise<SourceFacilityDetailResponse> {
      return write(principal, async (tx, access, actor) => {
        await lockEditableTarget(access, params.sourceFacilityId, tx);
        if (
          input.name !== undefined &&
          (await repo.nameExists(
            access,
            input.name,
            tx,
            params.sourceFacilityId,
          ))
        )
          throw new HttpError(
            409,
            "Tên cơ sở cung cấp đã tồn tại trong nhà cung cấp",
          );
        return detailDto(
          found(
            await repo.update(
              access,
              params.sourceFacilityId,
              input,
              actor.id,
              tx,
            ),
          ),
          false,
        );
      });
    },
    deactivate(
      params: SourceFacilityParamsRequest,
      _input: SourceFacilityDeactivateRequest,
      principal: AuthPrincipal,
    ): Promise<SourceFacilityDetailResponse> {
      return write(principal, async (tx, access, actor) => {
        const current = await lockEditableTarget(
          access,
          params.sourceFacilityId,
          tx,
        );
        if (current.status === "INACTIVE") return detailDto(current, false);
        return detailDto(
          found(
            await repo.deactivate(
              access,
              params.sourceFacilityId,
              actor.id,
              tx,
            ),
          ),
          false,
        );
      });
    },
    activate(
      params: SourceFacilityParamsRequest,
      _input: SourceFacilityActivateRequest,
      principal: AuthPrincipal,
    ): Promise<SourceFacilityDetailResponse> {
      return write(principal, async (tx, access, actor) => {
        const current = await lockEditableTarget(
          access,
          params.sourceFacilityId,
          tx,
        );
        if (current.status === "ACTIVE") return detailDto(current, false);
        return detailDto(
          found(await repo.activate(access, current.id, actor.id, tx)),
          false,
        );
      });
    },
  };
}

export const sourceFacilityService = createSourceFacilityService();
export type SourceFacilityService = ReturnType<
  typeof createSourceFacilityService
>;
