import type { Prisma, PrismaClient } from "../generated/prisma/client";
import { isContractApprovedSourcesEnforced } from "../config/env";
import { HttpError } from "./http-error";

export type SourceGuardDb = PrismaClient | Prisma.TransactionClient;

export const MISSING_CONTRACT_APPROVED_SOURCES_MESSAGE =
  "Hợp đồng chưa đăng ký nguồn cung cho nguyên liệu này";

export const UNAPPROVED_CONTRACT_SOURCE_MESSAGE =
  "Nguồn cung chưa được nhà trường phê duyệt trong hợp đồng cho nguyên liệu này";

export interface SupplySourceCheckItem {
  ingredientId: string;
  ingredientName?: string | null;
  sourceFacilityIds: readonly string[];
}

/**
 * Trả về tập `sourceFacilityId` đang có hạn chế `SOURCE_SUSPENDED` còn hiệu lực toàn hệ thống.
 */
export async function findSuspendedSourceFacilityIds(
  db: SourceGuardDb,
  sourceFacilityIds: readonly string[],
): Promise<Set<string>> {
  const uniqueIds = [...new Set(sourceFacilityIds.filter(Boolean))];
  if (uniqueIds.length === 0) return new Set();

  const rows = await db.supplierRestriction.findMany({
    where: {
      isActive: true,
      restrictionType: "SOURCE_SUSPENDED",
      sourceFacilityId: { in: uniqueIds },
    },
    select: { sourceFacilityId: true },
  });

  const suspended = new Set<string>();
  for (const row of rows) {
    if (row.sourceFacilityId) suspended.add(row.sourceFacilityId);
  }
  return suspended;
}

/**
 * Trả về tập `supplierId` đang có hạn chế `PAUSE_INTAKE` hoặc `ACCOUNT_LOCKED` còn hiệu lực.
 */
export async function findSuspendedSupplierIds(
  db: SourceGuardDb,
  supplierIds: readonly string[],
): Promise<Set<string>> {
  const uniqueIds = [...new Set(supplierIds.filter(Boolean))];
  if (uniqueIds.length === 0) return new Set();

  const rows = await db.supplierRestriction.findMany({
    where: {
      isActive: true,
      restrictionType: { in: ["PAUSE_INTAKE", "ACCOUNT_LOCKED"] },
      supplierId: { in: uniqueIds },
    },
    select: { supplierId: true },
  });

  return new Set(rows.map((row) => row.supplierId));
}

/**
 * D16: Chặn mọi thao tác sử dụng cơ sở nguồn cung đang bị ATTP đình chỉ (HTTP 409).
 */
export async function assertSourceFacilitiesNotSuspended(
  db: SourceGuardDb,
  sourceFacilityIds: readonly string[],
  actionDescription = "sử dụng nguồn cung này",
): Promise<void> {
  const uniqueIds = [...new Set(sourceFacilityIds.filter(Boolean))];
  if (uniqueIds.length === 0) return;

  const suspended = await db.supplierRestriction.findMany({
    where: {
      isActive: true,
      restrictionType: "SOURCE_SUSPENDED",
      sourceFacilityId: { in: uniqueIds },
    },
    select: {
      sourceFacilityId: true,
      SourceFacility: { select: { name: true, facilityCode: true } },
    },
  });

  if (suspended.length === 0) return;

  const labels = [
    ...new Set(
      suspended.map((row) => {
        const name = row.SourceFacility?.name?.trim();
        const code = row.SourceFacility?.facilityCode?.trim();
        if (name && code) return `${name} (${code})`;
        return name || code || row.sourceFacilityId || "nguồn cung";
      }),
    ),
  ];

  throw new HttpError(
    409,
    `Nguồn cung ${labels.join(", ")} đang bị cơ quan ATTP đình chỉ, không thể ${actionDescription}.`,
  );
}

/**
 * Hàm kiểm tra dùng chung (D16 + D20 + D21):
 * 1. Luôn chặn nguồn cung đang bị đình chỉ toàn hệ thống (`SOURCE_SUSPENDED`) với HTTP 409.
 * 2. Khi bật ràng buộc hợp đồng (`ENFORCE_CONTRACT_APPROVED_SOURCES`, mặc định `true`),
 *    kiểm tra mỗi cặp `(ingredientId, sourceFacilityId)` thuộc danh sách nguồn đã duyệt trong
 *    hợp đồng đang hiệu lực giữa trường và nhà cung cấp.
 */
export async function assertSourceFacilitiesAllowedForSupply(
  db: SourceGuardDb,
  input: {
    schoolId: string;
    supplierId: string;
    items: readonly SupplySourceCheckItem[];
    actionDescription?: string;
    enforceContractSources?: boolean;
  },
): Promise<void> {
  const allFacilityIds = input.items.flatMap((item) => item.sourceFacilityIds);
  await assertSourceFacilitiesNotSuspended(
    db,
    allFacilityIds,
    input.actionDescription ?? "cung ứng từ nguồn này",
  );

  const shouldEnforceContract =
    input.enforceContractSources ?? isContractApprovedSourcesEnforced();
  if (!shouldEnforceContract || input.items.length === 0) return;

  const ingredientIds = [
    ...new Set(input.items.map((item) => item.ingredientId).filter(Boolean)),
  ];
  if (ingredientIds.length === 0) return;

  const activeContract = await db.supplierContract.findFirst({
    where: {
      schoolId: input.schoolId,
      supplierId: input.supplierId,
      status: "ACTIVE",
    },
    orderBy: [{ activatedAt: "desc" }, { createdAt: "desc" }],
    select: {
      id: true,
      items: {
        where: { ingredientId: { in: ingredientIds } },
        select: {
          ingredientId: true,
          approvedSources: {
            select: { sourceFacilityId: true },
          },
        },
      },
    },
  });

  if (!activeContract) {
    throw new HttpError(409, MISSING_CONTRACT_APPROVED_SOURCES_MESSAGE);
  }

  const approvedByIngredient = new Map<string, Set<string>>();
  for (const item of activeContract.items) {
    approvedByIngredient.set(
      item.ingredientId,
      new Set(item.approvedSources.map((src) => src.sourceFacilityId)),
    );
  }

  for (const item of input.items) {
    const approved = approvedByIngredient.get(item.ingredientId);
    if (!approved || approved.size === 0) {
      throw new HttpError(409, MISSING_CONTRACT_APPROVED_SOURCES_MESSAGE);
    }
    if (item.sourceFacilityIds.length === 0) {
      throw new HttpError(409, UNAPPROVED_CONTRACT_SOURCE_MESSAGE);
    }
    for (const facilityId of item.sourceFacilityIds) {
      if (!approved.has(facilityId)) {
        throw new HttpError(409, UNAPPROVED_CONTRACT_SOURCE_MESSAGE);
      }
    }
  }
}

/**
 * Tìm tập `ingredientId` có ít nhất một nguồn cung đã duyệt trong hợp đồng ACTIVE giữa trường và NCC.
 */
export async function findContractApprovedSourcesByIngredient(
  db: SourceGuardDb,
  schoolId: string,
  supplierId: string,
): Promise<Map<string, Set<string>>> {
  const activeContract = await db.supplierContract.findFirst({
    where: {
      schoolId,
      supplierId,
      status: "ACTIVE",
    },
    orderBy: [{ activatedAt: "desc" }, { createdAt: "desc" }],
    select: {
      items: {
        select: {
          ingredientId: true,
          approvedSources: {
            select: { sourceFacilityId: true },
          },
        },
      },
    },
  });

  const result = new Map<string, Set<string>>();
  if (!activeContract) return result;

  for (const item of activeContract.items) {
    result.set(
      item.ingredientId,
      new Set(item.approvedSources.map((src) => src.sourceFacilityId)),
    );
  }
  return result;
}
