import type { AuthPrincipal } from "../../types/auth";
import { renderDeliveryQrBatch } from "../../utils/qr-code";
import { recordPhotoUrl, type RecordPhoto } from "../../utils/record-photo";
import {
  assertPermission,
  databaseOperation,
  withSchoolTransaction,
} from "../../utils/authorization";
import { HttpError } from "../../utils/http-error";
import {
  assertNotSealed,
  isDeclarationSealed,
  isInspectionSealed,
} from "../blockchain-proof/sealed-record";
import {
  logSupplyRoundHookFailure,
  supplyRoundService,
} from "../supply-round/supply-round.service";
import { supplyRoundRepository } from "../supply-round/supply-round.repository";
import { DEFAULT_DRY_STOCK_MIN_SHELF_DAYS } from "../school-time-window/school-process";
import { getDeliveryStatusLabel } from "../../utils/delivery-status";
import { ROLE_LABELS, ROLES } from "../../constants/roles";
import {
  DELIVERY_INSPECTION_ROLES,
  DEFAULT_INSPECTION_TIERS,
  DRY_STOCK_INSPECTION_TIERS,
  INSPECTION_TIER_LABELS,
  resolveSchoolTiers,
  resolveInspectionTiers,
  isInspectionComplete,
  type DeliveryInspectionRoleCode,
  type DeliveryInspectionTierCode,
} from "../../constants/delivery-inspection";
import {
  deliveryInspectionRepository as inspections,
  deliveryListSelect,
  readDeliveriesFromDatabase,
  type DeliveryInspectionDetailRow,
  type DeliveryInspectionRow,
  type DeliveryListReader,
  type InspectionDateRange,
} from "./delivery.repository";
import type {
  DeliveryArrivalBodyDTO,
  DeliveryArrivalQueryDTO,
  DeliveryInspectionQueryDTO,
  DeliveryInspectionDecisionDTO,
  DeliveryInspectionLookupDTO,
} from "./delivery.request.dto";
import type {
  DeliveryInspectionDTO,
  DeliveryInspectionLookupResultDTO,
  DeliveryListResponseDTO,
} from "./delivery.response.dto";

/**
 * Chuẩn hóa nội dung quét được: link tem QR (lấy đoạn cuối của đường dẫn),
 * mã QR thô hoặc mã đợt giao nhập tay.
 */
export function scannedDeliveryCode(raw: string): string {
  const value = raw.trim();
  try {
    const url = new URL(value);
    if (url.protocol === "http:" || url.protocol === "https:") {
      const segments = url.pathname.split("/").filter(Boolean);
      const last = segments.at(-1);
      if (last) return decodeURIComponent(last).slice(0, 160);
    }
  } catch {
    // Không phải URL: dùng nguyên giá trị (mã QR thô hoặc mã đợt giao).
  }
  return value.slice(0, 160);
}
import type { PrismaClient } from "../../generated/prisma/client";
import { listScopes } from "../../utils/resource-access";
import { assertSourceFacilitiesNotSuspended } from "../../utils/source-facility-guard";
import { Prisma } from "../../generated/prisma/client";
import { convertQuantity } from "../kitchen/kitchen.service";
import { getPrisma } from "../../utils/database";
import {
  blockchainProofService,
  recordSeal,
  type ProofRef,
} from "../blockchain-proof/blockchain-proof.service";
import {
  listWindow,
  readListPage,
  type ListQuery,
} from "../../utils/list-query";

export function createDeliveryService(
  read: DeliveryListReader = readDeliveriesFromDatabase,
) {
  return {
    async getAll(
      query: ListQuery,
      principal: AuthPrincipal,
    ): Promise<DeliveryListResponseDTO> {
      const where = listScopes["delivery"](principal);
      const page = await readListPage(
        () =>
          read({
            ...listWindow(query),
            where,
            select: deliveryListSelect,
            orderBy: [{ createdAt: "desc" }],
          }),
        query,
      );
      return {
        items: page.items.map((row) => ({
          id: row.id,
          deliveryNo: row.deliveryNo,
          supplyRequestId: row.supplyRequestId,
          orderNo: row.SupplyRequest?.requestNo ?? null,
          requestNo: row.SupplyRequest?.requestNo ?? null,
          ...deliveryOrderTypeBatch(row),
          supplierId: row.supplierId,
          supplierName: row.Supplier?.name ?? null,
          supplierPhone: row.Supplier?.phone ?? null,
          status: row.status,
          preparationStage: row.preparationStage ?? null,
          vehiclePlate: row.vehiclePlate ?? null,
          driverName:
            row.driverName ?? row.SupplyRequest?.week?.driverName ?? null,
          driverPhone:
            row.driverPhone ?? row.SupplyRequest?.week?.driverPhone ?? null,
          expectedArrivalAt: row.expectedArrivalAt?.toISOString() ?? null,
          arrivedAt: row.arrivedAt?.toISOString() ?? null,
          receivedAt: row.receivedAt?.toISOString() ?? null,
          requestedDeliveryDate:
            row.SupplyRequest?.requestedDeliveryDate?.toISOString() ?? null,
          note: row.note ?? row.SupplyRequest?.note ?? null,
          deliveryApprovals:
            row.deliveryApprovals?.map((a) => ({
              id: a.id,
              roleId: a.roleId,
              roleCode: a.Role?.code ?? "",
              roleName: a.Role?.name ?? "",
              userId: a.userId,
              userName: a.User?.fullName ?? "",
              decision: a.decision,
              reason: a.reason ?? null,
              decidedAt: a.decidedAt.toISOString(),
            })) ?? [],
          deliveryItems:
            row.deliveryItems?.map((di) => ({
              id: di.id,
              actualQuantity: di.actualQuantity.toString(),
              ...(di.sampleTopUpQuantity?.gt(0)
                ? { sampleTopUpQuantity: di.sampleTopUpQuantity.toString() }
                : {}),
              unit: di.unit,
              note: di.note ?? null,
              requestedQuantity:
                di.SupplyRequestItem?.requestedQuantity?.toString() ?? null,
              ingredientName:
                di.Ingredient?.name ??
                di.SupplyRequestItem?.IngredientEntry?.Ingredient?.name ??
                null,
              handlingType:
                di.IngredientEntry?.handlingType ??
                di.SupplyRequestItem?.IngredientEntry?.handlingType ??
                null,
            })) ?? [],
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
        })),
        pagination: page.pagination,
      };
    },
  };
}

export const deliveryService = createDeliveryService();
export type DeliveryService = ReturnType<typeof createDeliveryService>;

export const deliveryInspectionRoles = [
  ROLES.SCHOOL_NUTRITION_OFFICER,
  ROLES.SCHOOL_KITCHEN_STAFF,
  ROLES.INGREDIENT_MANAGEMENT,
  ROLES.PARENTS_COMMITTEE,
] as const;
type DeliveryInspectionRole = (typeof deliveryInspectionRoles)[number];

/**
 * Xe đồ lưu kho khi mọi dòng hàng là DRY_STOCK: chỉ Ban quản lý nguyên liệu kiểm tra.
 * Chỉ cần 1 dòng đồ tươi là xe đồ tươi, theo cấu hình phân nhóm duyệt của trường.
 * Không suy luận theo nhà cung cấp.
 */
export function isDryDelivery(row: {
  SupplyRequest?: { orderType?: string | null } | null;
  deliveryItems?: {
    IngredientEntry: { handlingType: string } | null;
    SupplyRequestItem: {
      IngredientEntry: { handlingType: string } | null;
    } | null;
  }[];
}): boolean {
  // Đơn có orderType là nguồn sự thật; chỉ xe STANDALONE (hoặc đơn cũ chưa backfill) suy từ dòng hàng.
  const orderType = row.SupplyRequest?.orderType;
  if (orderType) return orderType === "DRY_STOCK";
  const items = row.deliveryItems ?? [];
  return (
    items.length > 0 &&
    items.every(
      (item) =>
        (item.IngredientEntry?.handlingType ??
          item.SupplyRequestItem?.IngredientEntry?.handlingType) ===
        "DRY_STOCK",
    )
  );
}

/** orderType/batchNo của xe: lấy từ SupplyRequest; xe STANDALONE suy loại từ dòng hàng, không có đợt. */
export function deliveryOrderTypeBatch(
  row: Parameters<typeof isDryDelivery>[0] & {
    SupplyRequest?: {
      orderType?: string | null;
      batchNo?: number | null;
    } | null;
  },
): { orderType: "DIRECT_USE" | "DRY_STOCK" | null; batchNo: number | null } {
  const orderType = row.SupplyRequest?.orderType;
  if (orderType === "DRY_STOCK" || orderType === "DIRECT_USE")
    return { orderType, batchNo: row.SupplyRequest?.batchNo ?? null };
  if (!row.deliveryItems?.length) return { orderType: null, batchNo: null };
  return {
    orderType: isDryDelivery(row) ? "DRY_STOCK" : "DIRECT_USE",
    batchNo: null,
  };
}

export function requiredInspectionRoles(row: {
  SupplyRequest?: { orderType?: string | null } | null;
  deliveryItems?: {
    IngredientEntry: { handlingType: string } | null;
    SupplyRequestItem: {
      IngredientEntry: { handlingType: string } | null;
    } | null;
  }[];
}): readonly DeliveryInspectionRole[] {
  return isDryDelivery(row)
    ? ["INGREDIENT_MANAGEMENT_DEPARTMENT"]
    : deliveryInspectionRoles;
}

/** Bộ phận này có bị ẩn xe đồ lưu đồ lưu khong (chỉ Ban quản lý nguyên liệu thấy xe đồ lưu kho). */
const hidesDryOnly = (principal: AuthPrincipal) =>
  principal.role !== "INGREDIENT_MANAGEMENT_DEPARTMENT";

/** Xe không thuộc phạm vi của bộ phận (xe đồ lưu kho với bộ phận khác) coi như không tồn tại. */
function assertVisibleTo(
  row: Parameters<typeof requiredInspectionRoles>[0],
  principal: AuthPrincipal,
) {
  if (!requiredInspectionRoles(row).some((role) => role === principal.role))
    throw new HttpError(404, "Không tìm thấy đợt giao trong trường");
}

function inspectionScope(principal: AuthPrincipal) {
  assertPermission(principal, "delivery.view");
  if (
    principal.orgType !== "SCHOOL" ||
    !principal.schoolId ||
    !deliveryInspectionRoles.some((role) => role === principal.role)
  ) {
    throw new HttpError(
      403,
      "Chỉ các bộ phận kiểm tra đầu vào của trường được truy cập",
    );
  }
  return principal.schoolId;
}

/** Người duyệt chính và mọi quyết định "Không đạt" phải kèm ảnh; bộ phận khác bấm "Đạt" thì ảnh tùy chọn. */
export function assertInspectionPhoto(
  tier: DeliveryInspectionTierCode | undefined,
  decision: DeliveryInspectionDecisionDTO["decision"],
  photo: RecordPhoto | null,
) {
  if (photo) return;
  if (decision === "REJECT")
    throw new HttpError(400, "Chọn Không đạt phải kèm ảnh nguyên liệu.");
  if (tier === "PRIMARY")
    throw new HttpError(400, "Người duyệt chính phải kèm ảnh nguyên liệu.");
}

const TIER_ORDER: Record<DeliveryInspectionTierCode, number> = {
  PRIMARY: 1,
  REQUIRED: 2,
  OPTIONAL: 3,
};

function inspectionDTO(
  row: DeliveryInspectionRow,
  principal: AuthPrincipal,
  schoolTiers?: Record<
    DeliveryInspectionRoleCode,
    DeliveryInspectionTierCode
  > | null,
): DeliveryInspectionDTO {
  const source = row.SupplyRequest;
  const sourceType =
    row.creationMode ?? (row.supplyRequestId ? "REQUEST" : "STANDALONE");
  const rejectedCount = source?._count?.deliveries ?? 0;
  const isDryOnly = isDryDelivery(row);

  const activeTiers = resolveInspectionTiers(row, isDryOnly, schoolTiers);

  const currentTier =
    isDryOnly && principal.role === "INGREDIENT_MANAGEMENT_DEPARTMENT"
      ? "PRIMARY"
      : (activeTiers[principal.role as DeliveryInspectionRoleCode] ?? null);

  const effectiveSchoolTiers = schoolTiers ?? DEFAULT_INSPECTION_TIERS;
  const canConfirmArrival =
    row.status === "IN_TRANSIT" &&
    row.traceabilityVersion === 1 &&
    principal.permissions.includes("delivery.inspect") &&
    (isDryOnly
      ? principal.role === "INGREDIENT_MANAGEMENT_DEPARTMENT"
      : effectiveSchoolTiers[principal.role as DeliveryInspectionRoleCode] ===
        "PRIMARY");

  const hasBlockingReject = row.deliveryApprovals.some((approval) => {
    if (approval.decision !== "REJECT") return false;
    const approverTier =
      activeTiers[approval.Role.code as DeliveryInspectionRoleCode];
    return approverTier === "PRIMARY" || approverTier === "REQUIRED";
  });

  const canInspect =
    principal.permissions.includes("delivery.inspect") &&
    requiredInspectionRoles(row).some((role) => role === principal.role) &&
    (!source || (rejectedCount <= 2 && source.status !== "CANCELLED")) &&
    ["ARRIVED", "PENDING_APPROVAL"].includes(row.status) &&
    !hasBlockingReject &&
    !row.deliveryApprovals.some(
      (approval) => approval.roleId === principal.roleId,
    );

  const requiredRoles = requiredInspectionRoles(row)
    .map((code) => {
      const tier =
        isDryOnly && code === "INGREDIENT_MANAGEMENT_DEPARTMENT"
          ? "PRIMARY"
          : (activeTiers[code] ?? "OPTIONAL");
      return {
        code,
        name: ROLE_LABELS[code] ?? code,
        tier,
        tierLabel: INSPECTION_TIER_LABELS[tier],
      };
    })
    .sort((a, b) => TIER_ORDER[a.tier] - TIER_ORDER[b.tier]);

  const approvedRoleCodes = new Set(
    row.deliveryApprovals
      .filter((approval) => approval.decision === "APPROVE")
      .map((approval) => approval.Role.code),
  );

  let requiredTotal = 0;
  let requiredApproved = 0;
  let optionalTotal = 0;
  let optionalApproved = 0;

  for (const r of requiredRoles) {
    if (r.tier === "PRIMARY" || r.tier === "REQUIRED") {
      requiredTotal++;
      if (approvedRoleCodes.has(r.code)) {
        requiredApproved++;
      }
    } else if (r.tier === "OPTIONAL") {
      optionalTotal++;
      if (approvedRoleCodes.has(r.code)) {
        optionalApproved++;
      }
    }
  }

  const approvalSummary = {
    requiredApproved,
    requiredTotal,
    optionalApproved,
    optionalTotal,
  };

  return {
    id: row.id,
    deliveryNo: row.deliveryNo,
    schoolId: row.schoolId,
    sourceType,
    traceabilityVersion: row.traceabilityVersion ?? null,
    isDryOnly,
    supplyRequestId: row.supplyRequestId,
    requestNo: source?.requestNo ?? null,
    ...deliveryOrderTypeBatch(row),
    supplierName: row.Supplier.name,
    status: row.status,
    statusLabel: getDeliveryStatusLabel(row.status),
    expectedArrivalAt: row.expectedArrivalAt?.toISOString() ?? null,
    arrivedAt: row.arrivedAt?.toISOString() ?? null,
    receivedAt: row.receivedAt?.toISOString() ?? null,
    vehiclePlate: row.vehiclePlate,
    driverName: row.driverName ?? source?.week?.driverName ?? null,
    driverPhone: row.driverPhone ?? source?.week?.driverPhone ?? null,
    note: row.note,
    currentRole: principal.role,
    currentTier,
    canConfirmArrival,
    canInspect,
    approvalSummary,
    redeliveryRequiredCount: source ? rejectedCount : null,
    redeliveryLimit: source ? 2 : null,
    cancellationNotice:
      source && (source.status === "CANCELLED" || rejectedCount > 2)
        ? `Đơn ${source.requestNo}${source.status === "CANCELLED" ? " đã hủy phần chưa nhận" : " bị chặn nhận tiếp"}${rejectedCount > 2 ? " do tổng số lần phải giao lại vượt quá 2" : ""}. Không tiếp nhận thêm nguyên liệu của đơn này.`
        : null,
    requiredRoles,
    deliveryApprovals: row.deliveryApprovals.map((approval) => ({
      id: approval.id,
      roleCode: approval.Role.code,
      roleName: approval.Role.name,
      userName: approval.User.fullName,
      decision: approval.decision,
      reason: approval.reason,
      photoUrl: recordPhotoUrl(approval.photoPublicId),
      decidedAt: approval.decidedAt.toISOString(),
    })),
  };
}

function inspectionDetailDTO(
  row: DeliveryInspectionDetailRow,
  principal: AuthPrincipal,
  receiptIssue: string | null = null,
  schoolTiers?: Record<
    DeliveryInspectionRoleCode,
    DeliveryInspectionTierCode
  > | null,
): DeliveryInspectionDTO {
  return {
    ...inspectionDTO(row, principal, schoolTiers),
    declarationSeal: recordSeal(
      isDeclarationSealed(row.status),
      row.blockchainProofs,
      "DELIVERY_DECLARATION",
    ),
    inspectionSeal: recordSeal(
      isInspectionSealed(row.status),
      row.blockchainProofs,
      "DELIVERY_INSPECTION",
    ),
    receiptIssue,
    deliveryItems: row.deliveryItems.map((item) => ({
      id: item.id,
      ingredientName:
        item.ingredientNameSnapshot ??
        item.Ingredient?.name ??
        item.SupplyRequestItem?.IngredientEntry?.Ingredient?.name ??
        "",
      category:
        item.Ingredient?.ingredientCategory?.categoryName ??
        item.SupplyRequestItem?.IngredientEntry?.Ingredient?.ingredientCategory
          ?.categoryName ??
        null,
      actualQuantity: item.actualQuantity.toString(),
      ...(item.sampleTopUpQuantity?.gt(0)
        ? { sampleTopUpQuantity: item.sampleTopUpQuantity.toString() }
        : {}),
      unit: item.unit,
      sourceFacility: item.sourceFacilityNameSnapshot
        ? {
            id: item.sourceFacilityId ?? null,
            name: item.sourceFacilityNameSnapshot,
            facilityCode: item.sourceFacilityCodeSnapshot ?? null,
          }
        : null,
      traceUrl: item.qrUrl ?? null,
      qrImageDataUrl: null,
      ingredientLots: item.ingredientLots.map((lot) => ({
        id: lot.id,
        lotCode: lot.lotCode,
        qrToken: lot.qrToken,
        sourceFacility: lot.SourceFacility?.name ?? null,
        manufactureDate:
          lot.manufactureDate?.toISOString().slice(0, 10) ?? null,
        expiryDate: lot.expiryDate?.toISOString().slice(0, 10) ?? null,
        receivedQuantity: lot.receivedQuantity.toString(),
        unit: lot.unit,
        status: lot.status,
      })),
    })),
  };
}

/**
 * Khoảng lọc theo ngày trường (UTC+7). `at` dùng cho cột thời điểm (giờ hẹn, giờ đến…);
 * `days` dùng cho cột chỉ có ngày (`requested_delivery_date`): Prisma cắt cột @db.Date về
 * ngày UTC, nên so cột ngày với mốc 17:00Z hôm trước sẽ kéo đơn của ngày hôm trước vào.
 */
function inspectionDateRange(
  period: DeliveryInspectionQueryDTO["period"],
  now: Date,
  date?: string,
): InspectionDateRange | undefined {
  let firstDay: string;
  let dayCount = 1;
  if (date) {
    firstDay = date;
  } else {
    if (period === "ALL") return undefined;
    const schoolDay = new Date(now.getTime() + 7 * 3600000);
    firstDay = schoolDay.toISOString().slice(0, 10);
    if (period === "week") {
      firstDay = shiftIsoDate(firstDay, -((schoolDay.getUTCDay() + 6) % 7));
      dayCount = 7;
    }
  }
  const lastDay = shiftIsoDate(firstDay, dayCount);
  return {
    at: {
      gte: new Date(`${firstDay}T00:00:00+07:00`),
      lt: new Date(`${lastDay}T00:00:00+07:00`),
    },
    days: {
      gte: new Date(`${firstDay}T00:00:00Z`),
      lt: new Date(`${lastDay}T00:00:00Z`),
    },
  };
}

const dmy = (iso: string) => iso.split("-").reverse().join("/");
const shiftIsoDate = (iso: string, days: number) =>
  new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86400000)
    .toISOString()
    .slice(0, 10);

function receiptHandlingType(
  item: DeliveryInspectionDetailRow["deliveryItems"][number],
) {
  return (
    item.IngredientEntry?.handlingType ??
    item.SupplyRequestItem?.IngredientEntry?.handlingType ??
    "DIRECT_USE"
  );
}

/**
 * Đồ lưu kho phải còn hạn ít nhất `School.dryStockMinShelfDays` ngày kể từ ngày nhận, chưa cấu hình thì 7
 * (specs/school-time-windows FR-011). Chỉ đọc cấu hình trường khi chuyến có lô đồ lưu kho ghi hạn dùng.
 */
async function receiptDryStockMinShelfDays(
  tx: Parameters<typeof inspections.findDryStockMinShelfDays>[0],
  row: DeliveryInspectionDetailRow,
  schoolId: string,
): Promise<number> {
  const checksDryStockExpiry = row.deliveryItems.some(
    (item) =>
      receiptHandlingType(item) === "DRY_STOCK" &&
      item.ingredientLots.some((lot) => lot.expiryDate),
  );
  if (!checksDryStockExpiry) return DEFAULT_DRY_STOCK_MIN_SHELF_DAYS;
  return (
    (await inspections.findDryStockMinShelfDays(tx, schoolId)) ??
    DEFAULT_DRY_STOCK_MIN_SHELF_DAYS
  );
}

function assertReceipt(
  row: DeliveryInspectionDetailRow,
  schoolId: string,
  now: Date,
  dryStockMinShelfDays: number,
) {
  if (
    row.schoolId !== schoolId ||
    !row.deliveryItems.length ||
    (row.SupplyRequest &&
      (row.supplierId !== row.SupplyRequest.supplierId ||
        row.SupplyRequest.schoolId !== schoolId))
  )
    throw new HttpError(409, "Thông tin nhà cung cấp hoặc hàng chưa đúng.");
  const seenWorkflowPairs = new Set<string>();
  const today = new Date(now.getTime() + 7 * 3600000)
    .toISOString()
    .slice(0, 10);
  for (const item of row.deliveryItems) {
    if (row.workflowVersion === 2) {
      if (!item.sourceFacilityId) {
        throw new HttpError(
          409,
          "Mặt hàng giao thiếu thông tin cơ sở cung cấp",
        );
      }
      const pairKey = `${item.ingredientId}:${item.sourceFacilityId}`;
      if (seenWorkflowPairs.has(pairKey)) {
        throw new HttpError(409, "Nguyên liệu và nơi cung cấp bị trùng.");
      }
      seenWorkflowPairs.add(pairKey);
    }
    if (row.supplyRequestId !== null) {
      const sourceItem = item.SupplyRequestItem;
      if (
        !sourceItem ||
        sourceItem.supplyRequestId !== row.supplyRequestId ||
        sourceItem.IngredientEntry.schoolId !== schoolId ||
        sourceItem.IngredientEntry.Ingredient.supplierId !== row.supplierId ||
        (row.workflowVersion === 2 &&
          item.Ingredient.supplierId !== row.supplierId) ||
        !item.actualQuantity.gt(0) ||
        !item.ingredientLots.length
      )
        throw new HttpError(409, "Hàng giao không khớp đơn đặt.");
    } else {
      if (
        item.supplyRequestItemId !== null ||
        item.Ingredient.supplierId !== row.supplierId ||
        !item.IngredientEntry ||
        item.IngredientEntry.schoolId !== schoolId ||
        item.IngredientEntry.ingredientId !== item.ingredientId ||
        item.IngredientEntry.status !== "ACTIVE" ||
        !item.actualQuantity.gt(0) ||
        !item.ingredientLots.length
      )
        throw new HttpError(409, "Hàng giao không khớp danh mục của trường.");
    }
    if (row.traceabilityVersion === 1 && !item.sourceFacilityId) {
      throw new HttpError(409, "Hàng giao thiếu nơi cung cấp.");
    }
    let total = new Prisma.Decimal(0);
    for (const lot of item.ingredientLots) {
      if (
        lot.status !== "BLOCKED" ||
        !lot.availableQuantity.eq(0) ||
        !lot.receivedQuantity.gt(0) ||
        (lot.SourceFacility && lot.SourceFacility.supplierId !== row.supplierId)
      )
        throw new HttpError(409, "Lô này không thể tiếp nhận.");
      if (
        row.traceabilityVersion === 1 &&
        (!lot.sourceFacilityId ||
          lot.sourceFacilityId !== item.sourceFacilityId)
      ) {
        throw new HttpError(
          409,
          "Lô tiếp nhận phải khớp cơ sở cung cấp của mặt hàng giao",
        );
      }
      const manufacture = lot.manufactureDate?.toISOString().slice(0, 10);
      const expiry = lot.expiryDate?.toISOString().slice(0, 10);
      const lotName = lot.lotCode ? `Lô ${lot.lotCode}` : "Lô";
      if (manufacture && manufacture > today)
        throw new HttpError(
          409,
          `${lotName}: ngày sản xuất ${dmy(manufacture)} sau ngày nhận hàng ${dmy(today)}`,
        );
      if (manufacture && expiry && manufacture > expiry)
        throw new HttpError(
          409,
          `${lotName}: ngày sản xuất ${dmy(manufacture)} sau hạn dùng ${dmy(expiry)}`,
        );
      if (expiry) {
        // Đồ tươi dùng trong ngày: hạn ≥ ngày nhận. Đồ lưu kho dùng dần: còn ít nhất dryStockMinShelfDays ngày.
        const handlingType = receiptHandlingType(item);
        const minimum =
          handlingType === "DRY_STOCK"
            ? shiftIsoDate(today, dryStockMinShelfDays)
            : today;
        if (expiry < minimum)
          throw new HttpError(
            409,
            handlingType === "DRY_STOCK"
              ? `${lotName}: hạn dùng còn dưới ${dryStockMinShelfDays} ngày.`
              : `${lotName} đã hết hạn dùng (${dmy(expiry)})`,
          );
      }
      total = total.add(
        convertQuantity(lot.receivedQuantity, lot.unit, item.unit),
      );
    }
    if (!total.eq(item.actualQuantity))
      throw new HttpError(
        409,
        "Tổng lượng các lô không khớp lượng giao thực nhận",
      );
  }
}

async function verifyRequestDeliveryReceipt(
  tx: Parameters<typeof inspections.listRequestSourceItems>[0],
  row: DeliveryInspectionDetailRow,
  schoolId: string,
) {
  if (row.supplyRequestId === null) return;
  const sourceItems = await inspections.listRequestSourceItems(
    tx,
    row.supplyRequestId,
    schoolId,
    row.supplierId,
  );
  if (!sourceItems.length) {
    throw new HttpError(409, "Không tìm thấy hàng trong đơn đặt.");
  }
  const sourceById = new Map(sourceItems.map((item) => [item.id, item]));
  const grouped = new Map<
    string,
    DeliveryInspectionDetailRow["deliveryItems"]
  >();
  for (const item of row.deliveryItems) {
    if (!item.supplyRequestItemId || !item.SupplyRequestItem) {
      throw new HttpError(409, "Không tìm thấy hàng trong đơn đặt.");
    }
    const sourceItem = sourceById.get(item.supplyRequestItemId);
    if (
      !sourceItem ||
      sourceItem.IngredientEntry.schoolId !== schoolId ||
      sourceItem.IngredientEntry.Ingredient.supplierId !== row.supplierId
    ) {
      throw new HttpError(409, "Hàng giao không khớp đơn đặt.");
    }
    const list = grouped.get(item.supplyRequestItemId);
    if (list) {
      list.push(item);
    } else {
      grouped.set(item.supplyRequestItemId, [item]);
    }
  }
  const isV2Workflow = row.workflowVersion === 2;
  if (
    isV2Workflow &&
    (grouped.size !== sourceItems.length ||
      sourceItems.some((source) => !grouped.has(source.id)))
  ) {
    throw new HttpError(409, "Đơn giao phải đủ các mặt hàng đã đặt.");
  }
  const previousRows = await inspections.receivedItemsBySourceIds(
    tx,
    [...grouped.keys()],
    row.id,
  );
  const previousBySourceId = new Map<string, typeof previousRows>();
  for (const prev of previousRows) {
    if (!prev.supplyRequestItemId) continue;
    const list = previousBySourceId.get(prev.supplyRequestItemId);
    if (list) {
      list.push(prev);
    } else {
      previousBySourceId.set(prev.supplyRequestItemId, [prev]);
    }
  }
  for (const [sourceItemId, group] of grouped.entries()) {
    const sourceItem = sourceById.get(sourceItemId)!;
    const previousGroup = previousBySourceId.get(sourceItemId) ?? [];
    const received = previousGroup.reduce(
      (total, value) =>
        total.add(
          convertQuantity(value.actualQuantity, value.unit, sourceItem.unit),
        ),
      new Prisma.Decimal(0),
    );
    let currentGroup = new Prisma.Decimal(0);
    for (const item of group) {
      if (isV2Workflow) {
        if (
          item.ingredientId !== sourceItem.IngredientEntry.ingredientId ||
          item.ingredientEntryId !== sourceItem.ingredientEntryId ||
          item.unit !== sourceItem.unit
        ) {
          throw new HttpError(409, "Hàng giao không khớp đơn đặt.");
        }
        currentGroup = currentGroup.add(item.actualQuantity);
      } else {
        currentGroup = currentGroup.add(
          convertQuantity(item.actualQuantity, item.unit, sourceItem.unit),
        );
      }
    }
    const expected = sourceItem.requestedQuantity.add(
      sourceItem.sampleTopUpQuantity ?? 0,
    );
    if (isV2Workflow && !currentGroup.eq(expected)) {
      throw new HttpError(409, "Số lượng giao phải bằng số lượng đặt.");
    }
    if (received.add(currentGroup).gt(expected)) {
      throw new HttpError(409, "Số lượng nhận không được vượt số lượng đặt.");
    }
  }
}

function hasRestrictionFindMany(db: unknown): boolean {
  if (!db || typeof db !== "object") return false;
  const delegate = (db as Record<string, unknown>).supplierRestriction;
  return (
    Boolean(delegate) &&
    typeof (delegate as Record<string, unknown>).findMany === "function"
  );
}

function deliverySourceFacilityIds(row: DeliveryInspectionDetailRow): string[] {
  return [
    ...new Set(
      row.deliveryItems.flatMap((item) => [
        ...(item.sourceFacilityId ? [item.sourceFacilityId] : []),
        ...item.ingredientLots.flatMap((lot) =>
          lot.sourceFacilityId ? [lot.sourceFacilityId] : [],
        ),
      ]),
    ),
  ];
}

/**
 * Chạy trước (chỉ đọc) đúng các kiểm tra tiếp nhận của chữ ký cuối, để báo ngay
 * khi xe đến thay vì đợi bộ phận thứ 4. Trả về lý do hoặc null nếu hợp lệ.
 */
async function receiptIssue(
  tx: Parameters<typeof inspections.listRequestSourceItems>[0],
  row: DeliveryInspectionDetailRow,
  schoolId: string,
  at: Date,
): Promise<string | null> {
  if (!["ARRIVED", "PENDING_APPROVAL"].includes(row.status)) return null;
  let candidate = row;
  if (row.supplyRequestId === null) {
    const entries = await inspections.findSchoolIngredientEntries(
      tx,
      schoolId,
      row.deliveryItems.map((item) => item.ingredientId),
    );
    const byIngredient = new Map(
      entries.map((entry) => [entry.ingredientId, entry]),
    );
    if (
      row.deliveryItems.some(
        (item) => byIngredient.get(item.ingredientId)?.status !== "ACTIVE",
      )
    )
      return "Nguyên liệu chưa có trong danh mục của trường.";
    // Mô phỏng bước gắn danh mục của chữ ký cuối, không ghi DB.
    candidate = {
      ...row,
      deliveryItems: row.deliveryItems.map((item) => {
        const entry = byIngredient.get(item.ingredientId)!;
        return {
          ...item,
          ingredientEntryId: entry.id,
          IngredientEntry: {
            ...item.IngredientEntry,
            id: entry.id,
            schoolId: entry.schoolId,
            ingredientId: entry.ingredientId,
            status: entry.status,
            handlingType: entry.handlingType,
          },
        };
      }),
    };
  }
  try {
    assertReceipt(
      candidate,
      schoolId,
      at,
      await receiptDryStockMinShelfDays(tx, candidate, schoolId),
    );
    if (candidate.supplyRequestId !== null)
      await verifyRequestDeliveryReceipt(tx, candidate, schoolId);
    if (hasRestrictionFindMany(tx)) {
      await assertSourceFacilitiesNotSuspended(
        tx,
        deliverySourceFacilityIds(candidate),
        "nhập kho lô nguyên liệu",
      );
    }
    return null;
  } catch (error) {
    if (error instanceof HttpError) return error.message;
    throw error;
  }
}

/**
 * Hạn giao của đơn Đợt 1 theo tuần = ngày giao + mốc "Nhận đơn hàng đợt 1" của trường lúc tạo (giờ Việt Nam).
 * Nhà cung cấp giao đúng hoặc sớm hơn hạn; quá hạn trường không nhận (specs/batch1-weekly-shared-time FR-006).
 * Trả thông báo lỗi khi đã quá hạn, `null` khi còn hạn hoặc đơn không có hạn giao.
 */
export function deliveryDeadlineMissed(
  request: {
    weekId?: string | null;
    requestedDeliveryDate?: Date | null;
    requestedDeliveryTime?: Date | null;
  } | null,
  at: Date,
): string | null {
  if (
    !request?.weekId ||
    !request.requestedDeliveryDate ||
    !request.requestedDeliveryTime
  )
    return null;
  const date = request.requestedDeliveryDate;
  const time = request.requestedDeliveryTime;
  const deadline = new Date(
    Date.UTC(
      date.getUTCFullYear(),
      date.getUTCMonth(),
      date.getUTCDate(),
      time.getUTCHours() - 7,
      time.getUTCMinutes(),
    ),
  );
  if (at.getTime() <= deadline.getTime()) return null;
  const hhmm = time.toISOString().slice(11, 16);
  const dmy = date.toISOString().slice(0, 10).split("-").reverse().join("/");
  return `Đã quá hạn giao ${hhmm} ngày ${dmy}: trường không nhận đợt giao này.`;
}

export function createDeliveryInspectionService(
  connect: () => Promise<PrismaClient> = getPrisma,
  now = () => new Date(),
  proofs: Pick<
    typeof blockchainProofService,
    "prepareDeliveryInspected" | "scheduleAnchor"
  > = blockchainProofService,
) {
  return {
    async arrive(
      id: string,
      _body: DeliveryArrivalBodyDTO,
      _query: DeliveryArrivalQueryDTO,
      principal: AuthPrincipal,
    ): Promise<DeliveryInspectionDTO> {
      inspectionScope(principal);
      return withSchoolTransaction(
        await connect(),
        principal,
        "delivery.inspect",
        async (tx, actor, schoolId) => {
          inspectionScope(actor);
          if (!(await inspections.lock(tx, schoolId, id)))
            throw new HttpError(404, "Không tìm thấy đợt giao trong trường");
          const row = await inspections.detail(tx, schoolId, id);
          if (!row)
            throw new HttpError(404, "Không tìm thấy đợt giao trong trường");
          assertVisibleTo(row, actor);
          if (row.traceabilityVersion !== 1) {
            throw new HttpError(409, "Đợt giao cũ không hỗ trợ xác nhận.");
          }
          if (
            row.status === "CANCELLED" ||
            row.status === "CANCELLED_MEAL" ||
            row.SupplyRequest?.status === "CANCELLED"
          ) {
            throw new HttpError(409, "Đợt giao hoặc đơn đặt đã bị hủy.");
          }
          if (
            row.arrivedAt !== null &&
            ["ARRIVED", "PENDING_APPROVAL", "RECEIVED", "REJECTED"].includes(
              row.status,
            )
          ) {
            const isDryOnly = isDryDelivery(row);
            const schoolTiersRows = await inspections.findSchoolInspectionTiers(
              tx,
              schoolId,
            );
            return inspectionDetailDTO(
              row,
              actor,
              await receiptIssue(tx, row, schoolId, now()),
              isDryOnly
                ? DRY_STOCK_INSPECTION_TIERS
                : resolveSchoolTiers(schoolTiersRows),
            );
          }
          if (row.status !== "IN_TRANSIT" || row.arrivedAt !== null) {
            throw new HttpError(409, "Đợt giao này không thể xác nhận xe đến.");
          }
          const lateBy = deliveryDeadlineMissed(row.SupplyRequest, now());
          if (lateBy) throw new HttpError(409, lateBy);
          const isDryOnly = isDryDelivery(row);
          const schoolTiersRows = await inspections.findSchoolInspectionTiers(
            tx,
            schoolId,
          );
          const tiers = resolveSchoolTiers(schoolTiersRows);
          if (isDryOnly) {
            if (actor.role !== "INGREDIENT_MANAGEMENT_DEPARTMENT") {
              throw new HttpError(
                403,
                "Đồ lưu kho do Ban quản lý nguyên liệu xác nhận.",
              );
            }
          } else {
            if (tiers[actor.role as DeliveryInspectionRoleCode] !== "PRIMARY") {
              const primaryRoleCode = (
                Object.keys(tiers) as DeliveryInspectionRoleCode[]
              ).find((r) => tiers[r] === "PRIMARY");
              const primaryRoleName = primaryRoleCode
                ? ROLE_LABELS[primaryRoleCode]
                : "Người duyệt chính";
              throw new HttpError(
                403,
                `Chỉ người duyệt chính (${primaryRoleName}) được xác nhận xe đã đến`,
              );
            }
          }
          const updated = await inspections.markArrived(
            tx,
            id,
            schoolId,
            now(),
          );
          if (updated.count !== 1) {
            throw new HttpError(
              409,
              "Đợt giao vừa đổi trạng thái. Tải lại trang.",
            );
          }
          const roleCodes = DELIVERY_INSPECTION_ROLES;
          const roleRows = await inspections.findInspectionRoleIds(tx, [
            ...roleCodes,
          ]);
          const roleIdByCode = new Map(roleRows.map((r) => [r.code, r.id]));
          const effectiveTiers: Record<
            DeliveryInspectionRoleCode,
            DeliveryInspectionTierCode
          > = isDryOnly
            ? {
                SCHOOL_KITCHEN_STAFF: "OPTIONAL",
                INGREDIENT_MANAGEMENT_DEPARTMENT: "PRIMARY",
                SCHOOL_NUTRITION_OFFICER: "OPTIONAL",
                PARENTS_COMMITTEE: "OPTIONAL",
              }
            : tiers;
          const snapshotRows = roleCodes.map((code) => ({
            roleId: roleIdByCode.get(code)!,
            tier: effectiveTiers[code],
          }));
          await inspections.snapshotInspectionRoles(tx, id, snapshotRows);
          const saved = (await inspections.detail(tx, schoolId, id))!;
          return inspectionDetailDTO(
            saved,
            actor,
            await receiptIssue(tx, saved, schoolId, now()),
            effectiveTiers,
          );
        },
      );
    },
    async decide(
      id: string,
      input: DeliveryInspectionDecisionDTO,
      principal: AuthPrincipal,
      photo: RecordPhoto | null = null,
    ) {
      inspectionScope(principal);
      let proof: ProofRef | null = null;
      let roundReceipt: {
        schoolId: string;
        deliveryDate: Date;
        actorId: string;
      } | null = null;
      const result = await withSchoolTransaction(
        await connect(),
        principal,
        "delivery.inspect",
        async (tx, actor, schoolId) => {
          inspectionScope(actor);
          if (!(await inspections.lock(tx, schoolId, id)))
            throw new HttpError(404, "Không tìm thấy đợt giao trong trường");
          let row = await inspections.detail(tx, schoolId, id);
          if (!row)
            throw new HttpError(404, "Không tìm thấy đợt giao trong trường");
          const existing = row.deliveryApprovals.find(
            (approval) => approval.roleId === actor.roleId,
          );
          if (
            row.deliveryApprovals.some(
              (approval) =>
                approval.userId === actor.id &&
                approval.roleId !== actor.roleId,
            )
          ) {
            throw new HttpError(409, "Bạn đã ký với vai trò khác.");
          }
          const schoolTiersRows = await inspections.findSchoolInspectionTiers(
            tx,
            schoolId,
          );
          const schoolTiers = resolveSchoolTiers(schoolTiersRows);
          const isDryOnly = isDryDelivery(row);
          const tiers = resolveInspectionTiers(row, isDryOnly, schoolTiers);
          const actorTier = tiers[actor.role as DeliveryInspectionRoleCode];

          if (existing) {
            if (
              existing.userId !== actor.id ||
              existing.decision !== input.decision ||
              existing.reason !== input.reason ||
              (existing.photoHash ?? null) !== (photo?.photoHash ?? null)
            )
              throw new HttpError(409, "Bộ phận đã ký, không sửa được.");
            return { ...inspectionDTO(row, actor, tiers), created: false };
          }

          const hasBlockingReject = row.deliveryApprovals.some((approval) => {
            if (approval.decision !== "REJECT") return false;
            const approverTier =
              tiers[approval.Role.code as DeliveryInspectionRoleCode];
            return approverTier === "PRIMARY" || approverTier === "REQUIRED";
          });

          // Kiểm nhận đã xong (nhận hoặc từ chối) là đã niêm phong (specs/sealed-record-lock).
          assertNotSealed(isInspectionSealed(row.status));
          if (
            row.SupplyRequest?.status === "CANCELLED" ||
            (row.SupplyRequest?._count?.deliveries ?? 0) > 2 ||
            !["ARRIVED", "PENDING_APPROVAL"].includes(row.status) ||
            hasBlockingReject
          )
            throw new HttpError(
              409,
              "Đợt giao không còn được kiểm tra, tiếp nhận.",
            );
          const requiredRoles = requiredInspectionRoles(row);
          if (!requiredRoles.some((role) => role === actor.role))
            throw new HttpError(
              403,
              "Đồ lưu kho do Ban quản lý nguyên liệu kiểm tra.",
            );
          assertInspectionPhoto(actorTier, input.decision, photo);
          if (input.decision === "APPROVE") {
            // Chặn ngay chữ ký "Đạt" khi dữ liệu không thể tiếp nhận, không đợi bộ phận bắt buộc cuối.
            const issue = await receiptIssue(tx, row, schoolId, now());
            if (issue) throw new HttpError(409, issue);
            const approvedRoles = new Set(
              row.deliveryApprovals
                .filter((approval) => approval.decision === "APPROVE")
                .map((approval) => approval.Role.code),
            );
            approvedRoles.add(actor.role);
            const isDryOnly =
              requiredRoles.length === 1 &&
              requiredRoles[0] === "INGREDIENT_MANAGEMENT_DEPARTMENT";
            const isComplete = isDryOnly
              ? approvedRoles.has("INGREDIENT_MANAGEMENT_DEPARTMENT")
              : isInspectionComplete(tiers, Array.from(approvedRoles));
            if (isComplete) {
              const lots = row.deliveryItems.flatMap(
                (item) => item.ingredientLots,
              );
              await inspections.lockLots(
                tx,
                lots.map((lot) => lot.id),
              );
              row = (await inspections.detail(tx, schoolId, id))!;
              if (row.supplyRequestId === null) {
                const entries = await inspections.findSchoolIngredientEntries(
                  tx,
                  schoolId,
                  row.deliveryItems.map((item) => item.ingredientId),
                );
                const entryByIngredientId = new Map(
                  entries.map((entry) => [entry.ingredientId, entry]),
                );
                let attached = false;
                for (const item of row.deliveryItems) {
                  const entry = entryByIngredientId.get(item.ingredientId);
                  if (!entry || entry.status !== "ACTIVE") {
                    throw new HttpError(
                      409,
                      "Nguyên liệu chưa có trong danh mục của trường.",
                    );
                  }
                  if (item.ingredientEntryId !== entry.id) {
                    await inspections.attachDeliveryItemEntry(
                      tx,
                      item.id,
                      entry.id,
                    );
                    attached = true;
                  }
                }
                if (attached) {
                  row = (await inspections.detail(tx, schoolId, id))!;
                }
              }
              assertReceipt(
                row,
                schoolId,
                now(),
                await receiptDryStockMinShelfDays(tx, row, schoolId),
              );
              // TASK-10 v8: mọi chuyến của đơn đồ tươi theo đợt đều tham gia lập mẻ khi nhận hàng
              // (Đợt 1 không còn preparationStage).
              const roundDate =
                row.SupplyRequest?.orderType === "DIRECT_USE" &&
                (row.SupplyRequest.batchNo === 1 ||
                  row.SupplyRequest.batchNo === 2)
                  ? row.SupplyRequest.requestedDeliveryDate
                  : null;
              if (roundDate)
                roundReceipt = {
                  schoolId,
                  deliveryDate: roundDate,
                  actorId: actor.id,
                };
              if (roundDate) {
                await supplyRoundRepository.lock(tx, {
                  schoolId,
                  deliveryDate: roundDate,
                  batchNo: 1,
                });
                await supplyRoundRepository.lock(tx, {
                  schoolId,
                  deliveryDate: roundDate,
                  batchNo: 2,
                });
              }
              if (row.supplyRequestId !== null) {
                await verifyRequestDeliveryReceipt(tx, row, schoolId);
              }
              if (hasRestrictionFindMany(tx)) {
                await assertSourceFacilitiesNotSuspended(
                  tx,
                  deliverySourceFacilityIds(row),
                  "nhập kho lô nguyên liệu",
                );
              }
              if (
                await inspections.historyCount(
                  tx,
                  lots.map((lot) => lot.id),
                )
              )
                throw new HttpError(
                  409,
                  "Lô đã từng nhập kho. Kiểm tra lại kho.",
                );
              for (const lot of row.deliveryItems.flatMap(
                (item) => item.ingredientLots,
              )) {
                if (!(await inspections.receiveLot(tx, lot, id, actor.id)))
                  throw new HttpError(
                    409,
                    "Tồn kho lô đã thay đổi. Kiểm tra lại kho.",
                  );
              }
              await inspections.setStatus(tx, id, "RECEIVED", actor.id, now());
              // Đơn cung ứng hoàn tất khi không còn đợt giao nào đang chạy (khớp trạng thái hai phía NCC / trường)
              if (row.supplyRequestId !== null)
                await inspections.completeRequestIfDone(
                  tx,
                  row.supplyRequestId,
                );
              if (roundDate)
                await supplyRoundService.finalizeReceivedDay(
                  tx,
                  schoolId,
                  roundDate,
                  now(),
                );
            } else {
              await inspections.setStatus(
                tx,
                id,
                "PENDING_APPROVAL",
                actor.id,
                now(),
              );
            }
          } else {
            if (actorTier !== "OPTIONAL") {
              await inspections.setStatus(tx, id, "REJECTED", actor.id, now());
            }
          }
          await inspections.decide(
            tx,
            id,
            actor.id,
            actor.roleId,
            input.decision,
            input.reason,
            photo,
          );
          if (input.decision === "REJECT" && actorTier !== "OPTIONAL") {
            await inspections.blockDeliveryLots(tx, id);
            const rejectedOverLimit =
              row.supplyRequestId !== null &&
              (await inspections.rejectedCount(tx, row.supplyRequestId)) > 2;
            await supplyRoundService.onDeliveryRejected(
              tx,
              id,
              rejectedOverLimit,
            );
            if (rejectedOverLimit && row.supplyRequestId !== null) {
              await inspections.cancelRemainder(tx, row.supplyRequestId);
            }
          }
          const saved = (await inspections.detail(tx, schoolId, id))!;
          proof =
            saved.status === "RECEIVED" || saved.status === "REJECTED"
              ? await proofs.prepareDeliveryInspected(tx, id, actor.id)
              : null;
          return { ...inspectionDTO(saved, actor, tiers), created: true };
        },
      );
      proofs.scheduleAnchor(proof);
      if (roundReceipt) {
        // Sau khi commit: Đợt 1 nhận đủ hàng thì tạo mẻ, cắt mẫu; rồi xét Đợt 2 (V11, V20).
        try {
          await supplyRoundService.afterDayProgress(roundReceipt);
        } catch (error) {
          logSupplyRoundHookFailure("receipt", roundReceipt, error);
        }
      }
      return result;
    },
    async list(query: DeliveryInspectionQueryDTO, principal: AuthPrincipal) {
      const schoolId = inspectionScope(principal);
      return databaseOperation(async () => {
        const db = await connect();
        const range = inspectionDateRange(query.period, now(), query.date);
        const [rows, counts, schoolTiersRows] = await Promise.all([
          inspections.list(db, schoolId, query, range, hidesDryOnly(principal)),
          inspections.counts(
            db,
            schoolId,
            query,
            range,
            hidesDryOnly(principal),
          ),
          inspections.findSchoolInspectionTiers(db, schoolId),
        ]);
        const schoolTiers = resolveSchoolTiers(schoolTiersRows);
        const statuses = Object.fromEntries(
          counts.map((row) => [row.status, row._count._all]),
        );
        const totalItems = counts.reduce(
          (total, row) => total + row._count._all,
          0,
        );
        return {
          items: rows.map((row) => inspectionDTO(row, principal, schoolTiers)),
          pagination: {
            page: query.page,
            limit: query.limit,
            totalItems,
            hasNext: query.page * query.limit < totalItems,
          },
          stats: {
            total: totalItems,
            received: statuses.RECEIVED ?? 0,
            inTransit: statuses.IN_TRANSIT ?? 0,
            arrived: statuses.ARRIVED ?? 0,
            pending: statuses.PENDING_APPROVAL ?? 0,
            approved: statuses.APPROVED ?? 0,
            rejected: statuses.REJECTED ?? 0,
          },
        };
      });
    },
    async lookup(
      input: DeliveryInspectionLookupDTO,
      principal: AuthPrincipal,
    ): Promise<DeliveryInspectionLookupResultDTO> {
      const schoolId = inspectionScope(principal);
      const code = scannedDeliveryCode(input.code);
      return databaseOperation(async () => {
        const row = await inspections.findByScanCode(
          await connect(),
          schoolId,
          code,
          hidesDryOnly(principal),
        );
        if (!row)
          throw new HttpError(
            404,
            "Không tìm thấy xe giao của trường với mã này",
          );
        return { id: row.id, deliveryNo: row.deliveryNo };
      });
    },
    async detail(
      id: string,
      principal: AuthPrincipal,
    ): Promise<DeliveryInspectionDTO> {
      const schoolId = inspectionScope(principal);
      return databaseOperation(async () => {
        const db = await connect();
        const [row, schoolTiersRows] = await Promise.all([
          inspections.detail(db, schoolId, id),
          inspections.findSchoolInspectionTiers(db, schoolId),
        ]);
        if (!row)
          throw new HttpError(404, "Không tìm thấy đợt giao trong trường");
        assertVisibleTo(row, principal);
        const schoolTiers = resolveSchoolTiers(schoolTiersRows);
        const dto = inspectionDetailDTO(
          row,
          principal,
          await receiptIssue(db, row, schoolId, now()),
          schoolTiers,
        );
        return withLabelQrImages(dto);
      });
    },
  };
}

/** Vẽ lại đúng mã QR trên nhãn bao bì NCC (từ qr_url) để trường đối chiếu khi kiểm tra. */
async function withLabelQrImages(
  dto: DeliveryInspectionDTO,
): Promise<DeliveryInspectionDTO> {
  const items = dto.deliveryItems ?? [];
  const urls = items
    .map((item) => item.traceUrl)
    .filter((url): url is string => Boolean(url));
  if (!urls.length) return dto;
  let images: string[] = [];
  try {
    images = await renderDeliveryQrBatch(urls);
  } catch {
    // Không vẽ được ảnh thì vẫn trả chi tiết đợt giao; giao diện hiện link truy xuất.
    return dto;
  }
  const byUrl = new Map(urls.map((url, index) => [url, images[index] ?? null]));
  return {
    ...dto,
    deliveryItems: items.map((item) => ({
      ...item,
      qrImageDataUrl: item.traceUrl ? (byUrl.get(item.traceUrl) ?? null) : null,
    })),
  };
}
export const deliveryInspectionService = createDeliveryInspectionService();
export type DeliveryInspectionService = ReturnType<
  typeof createDeliveryInspectionService
>;
