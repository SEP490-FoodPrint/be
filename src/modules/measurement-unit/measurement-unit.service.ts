import type { Prisma } from "../../generated/prisma/client";
import type { AuthPrincipal } from "../../types/auth";
import {
  assertSystemManager,
  authorizationTransaction,
} from "../../utils/authorization";
import { withReadTransaction } from "../../utils/read-transaction";
import { getPrisma } from "../../utils/database";
import { HttpError } from "../../utils/http-error";
import {
  measurementUnitRepository as repo,
  type MeasurementUnitRow,
} from "./measurement-unit.repository";
import {
  hasControlChar,
  normalizedUnitText,
} from "./measurement-unit.validation";
import type {
  UnitQueryRequest,
  UnitParamsRequest,
  UnitCreateRequest,
  UnitUpdateRequest,
} from "./measurement-unit.request.dto";
import type {
  MeasurementUnitResponse,
  MeasurementUnitPageResponse,
} from "./measurement-unit.response.dto";
export function slugifyUnitCode(source: string): string {
  const ascii = source
    .trim()
    .normalize("NFC")
    .replace(/[đĐ]/g, "d")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "");
  return ascii ? ascii.slice(0, 30).replace(/[-_]+$/, "") || "dv" : "dv";
}

function unitAliases(r: MeasurementUnitRow): string[] {
  return [
    ...new Set([r.code, r.symbol, ...r.aliases.map((item) => item.alias)]),
  ];
}
function dto(r: MeasurementUnitRow): MeasurementUnitResponse {
  return {
    id: r.id,
    code: r.code,
    name: r.name,
    symbol: r.symbol,
    group: r.group,
    status: r.status,
    aliases: r.aliases.map((a) => a.alias),
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}
export async function resolveMeasurementUnit(
  tx: Prisma.TransactionClient,
  value: string,
  allowInactive: boolean | string = false,
) {
  const unit = await repo.resolve(tx, normalizedUnitText(value));
  if (!unit)
    throw new HttpError(422, `Đơn vị “${value}” chưa có trong danh mục`);
  if (
    unit.status !== "ACTIVE" &&
    allowInactive !== true &&
    allowInactive !== unit.symbol
  )
    throw new HttpError(422, `Đơn vị “${value}” đã ngừng sử dụng`);
  return {
    id: unit.id,
    symbol: unit.symbol,
    group: unit.group as UnitCreateRequest["group"],
  };
}

/** Tra cả đơn vị đã ngừng sử dụng để đọc được đơn vị đã lưu của mẻ cũ. */
export async function measurementUnitGroups(
  tx: Prisma.TransactionClient,
  units: readonly string[],
): Promise<Map<string, string>> {
  const aliases = [...new Set(units.map(normalizedUnitText))];
  const rows = aliases.length ? await repo.findAliasGroups(tx, aliases) : [];
  return new Map(rows.map(({ alias, group }) => [alias, group]));
}

export function createMeasurementUnitService(connect = getPrisma) {
  async function write<T>(
    principal: AuthPrincipal,
    operation: (tx: Prisma.TransactionClient) => Promise<T>,
  ) {
    assertSystemManager(principal, "measurement_unit.manage");
    try {
      return await authorizationTransaction(await connect(), async (tx) => {
        const actor = await repo.actor(tx, principal.id);
        assertSystemManager(actor, "measurement_unit.manage");
        try {
          return await operation(tx);
        } catch (error) {
          if (
            error &&
            typeof error === "object" &&
            "code" in error &&
            error.code === "P2002"
          )
            throw new HttpError(
              409,
              "Mã, ký hiệu hoặc tên gọi khác đã tồn tại.",
            );
          throw error;
        }
      });
    } catch (error) {
      if (
        error &&
        typeof error === "object" &&
        "code" in error &&
        error.code === "P2002"
      )
        throw new HttpError(409, "Mã, ký hiệu hoặc tên gọi khác đã tồn tại.");
      throw error;
    }
  }
  return {
    list(
      input: UnitQueryRequest,
      principal: AuthPrincipal,
    ): Promise<MeasurementUnitPageResponse> {
      if (!principal.id) throw new HttpError(401, "Yêu cầu đăng nhập");
      return withReadTransaction(async (tx) => {
        const { items, total } = await repo.list(tx, input);
        return {
          items: items.map(dto),
          pagination: {
            page: input.page,
            limit: input.limit,
            total,
            totalPages: Math.ceil(total / input.limit),
          },
        };
      }, connect);
    },
    get(
      input: UnitParamsRequest,
      principal: AuthPrincipal,
    ): Promise<MeasurementUnitResponse> {
      if (!principal.id) throw new HttpError(401, "Yêu cầu đăng nhập");
      return withReadTransaction(async (tx) => {
        const row = await repo.find(tx, input.id);
        if (!row) throw new HttpError(404, "Không tìm thấy đơn vị tính");
        return dto(row);
      }, connect);
    },
    create(input: UnitCreateRequest, principal: AuthPrincipal) {
      return write(principal, async (tx) => {
        const symbol =
          input.symbol ?? normalizedUnitText(input.name).slice(0, 30).trim();
        if (!symbol || hasControlChar(symbol))
          throw new HttpError(400, "Đơn vị không hợp lệ");
        let code = input.code;
        if (!code) {
          const base = slugifyUnitCode(input.name);
          code = base;
          let seq = 2;
          while (await repo.codeOrAliasExists(tx, code)) {
            const suffix = `-${seq++}`;
            const stem =
              base.slice(0, 30 - suffix.length).replace(/[-_]+$/, "") || "dv";
            code = `${stem}${suffix}`;
          }
        }
        return dto(
          await repo.create(tx, {
            ...input,
            code,
            symbol,
            aliases: [...new Set([code, symbol, ...input.aliases])],
          }),
        );
      });
    },
    update(
      params: UnitParamsRequest,
      input: UnitUpdateRequest,
      principal: AuthPrincipal,
    ) {
      return write(principal, async (tx) => {
        const current = await repo.find(tx, params.id);
        if (!current) throw new HttpError(404, "Không tìm thấy đơn vị tính");
        if (input.status === "INACTIVE" && current.status !== "INACTIVE") {
          const used = await repo.usageCount(
            tx,
            current.id,
            unitAliases(current),
          );
          if (used > 0)
            throw new HttpError(
              409,
              `Đơn vị “${current.symbol}” đang được dùng ở ${used} nơi, không thể ngừng sử dụng.`,
            );
        }
        return dto(await repo.update(tx, params.id, input));
      });
    },
    remove(params: UnitParamsRequest, principal: AuthPrincipal) {
      return write(principal, async (tx) => {
        const current = await repo.find(tx, params.id);
        if (!current) throw new HttpError(404, "Không tìm thấy đơn vị tính");
        const used = await repo.usageCount(
          tx,
          current.id,
          unitAliases(current),
        );
        if (used > 0)
          throw new HttpError(
            409,
            `Đơn vị “${current.symbol}” đang được dùng ở ${used} nơi, không thể xóa.`,
          );
        await repo.remove(tx, current.id);
      });
    },
  };
}
export const measurementUnitService = createMeasurementUnitService();
export type MeasurementUnitService = ReturnType<
  typeof createMeasurementUnitService
>;
