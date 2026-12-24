import { shortList } from "../../utils/short-list";
import { createHash, randomUUID } from "node:crypto";
import { supplyRoundService } from "../supply-round/supply-round.service";
import { readPublicTraceOrigin } from "../../config/env";
import { Prisma } from "../../generated/prisma/client";
import {
  blockchainProofService,
  recordSeal,
  type BlockchainProofService,
  type ProofRef,
} from "../blockchain-proof/blockchain-proof.service";
import type { AuthPrincipal } from "../../types/auth";
import { databaseOperation, loadPrincipal } from "../../utils/authorization";
import {
  getDeliveryStatusLabel,
  resolveSupplierDeliveryNextAction,
} from "../../utils/delivery-status";
import { HttpError } from "../../utils/http-error";
import { deliveryCookingStarted } from "../../utils/delivery-cooking";
import {
  isDeclarationSealed,
  sealedError,
} from "../blockchain-proof/sealed-record";
import { convertQuantity } from "../../utils/quantity-conversion";
import { listWindow, readListPage } from "../../utils/list-query";
import {
  buildDeliveryTraceUrl,
  generateDeliveryQrToken,
  renderDeliveryQrBatch,
} from "../../utils/qr-code";
import {
  hasSupplierOrderManagePermission,
  hasSupplierOrderReadPermission,
  supplierOrderLabelScope,
  supplierOrderManagementScope,
  supplierOrderReadScope,
  supplierOrderSourceOptionScope,
} from "../../utils/resource-access";
import {
  assertSourceFacilitiesAllowedForSupply,
  assertSourceFacilitiesNotSuspended,
  findContractApprovedSourcesByIngredient,
  findSuspendedSourceFacilityIds,
  type SourceGuardDb,
  type SupplySourceCheckItem,
} from "../../utils/source-facility-guard";
import { createIntakeAccessService } from "../account-lifecycle/intake-access.service";
import { requiresSupplyRoundSampleStep } from "../school-time-window/batch1-meal";
import { loadBatch1MealIngredientIds } from "../supply-order/batch1-full-meals";
import { DEFAULT_DRY_STOCK_MIN_SHELF_DAYS } from "../school-time-window/school-process";
import {
  supplierOrderRepository,
  supplierTopUpRepository,
  type SupplierOrderDb,
  type SupplierOrderDetailRecord,
  type SupplierOrderIngredientOptionRecord,
  type SupplierOrderRepository,
  type SupplierOrderSchoolOptionRecord,
  type SupplierOrderSourceFacilityOptionRecord,
  type SupplierOrderSummaryRecord,
} from "./supplier-order.repository";
import type {
  CreateFromRequestBodyDTO,
  CreateStandaloneBodyDTO,
  CreateSupplierOrderBodyDTO,
  CreateSupplierOrderRequestDTO,
  DispatchSupplierOrderBodyDTO,
  SupplierIngredientOptionsQueryDTO,
  SupplierOrderDetailParamsDTO,
  SupplierOrderLabelsQueryDTO,
  SupplierOrderListQueryDTO,
  SupplierSchoolOptionsQueryDTO,
  SupplierSourceFacilityOptionsQueryDTO,
} from "./supplier-order.request.dto";
import type {
  DeliveryLabelListResponseDTO,
  SupplierIngredientOptionDTO,
  SupplierIngredientOptionListResponseDTO,
  SupplierOrderCreateResultDTO,
  SupplierOrderDetailDTO,
  SupplierOrderItemDTO,
  SupplierOrderListResponseDTO,
  SupplierOrderSourceType,
  SupplierOrderSummaryDTO,
  SupplierSchoolOptionDTO,
  SupplierSchoolOptionListResponseDTO,
  SupplierSourceFacilityOptionDTO,
  SupplierSourceFacilityOptionListResponseDTO,
} from "./supplier-order.response.dto";

type Dependencies = {
  /** Anchors the dispatch declaration (UC-50, UC-51) after commit. */
  proofs?: Pick<
    BlockchainProofService,
    "prepareDeliveryDeclared" | "scheduleAnchor"
  >;
  transaction?: <T>(
    fn: (tx: Prisma.TransactionClient) => Promise<T>,
  ) => Promise<T>;
  /** Current time source; injectable so tests can pin "now" for dispatch ETA checks. */
  now?: () => Date;
  guard?: Pick<ReturnType<typeof createIntakeAccessService>, "assertAccess"> &
    Partial<
      Pick<
        ReturnType<typeof createIntakeAccessService>,
        "assertDeliveryContinuation"
      >
    >;
  verifyActor?: (
    db: SupplierOrderDb,
    principal: AuthPrincipal,
  ) => Promise<AuthPrincipal>;
  publicTraceOrigin?: string;
  readOrigin?: () => string;
  generateToken?: () => string;
  renderQrBatch?: (urls: readonly string[]) => Promise<string[]>;
  assertSourceAllowed?: (
    db: SourceGuardDb,
    input: {
      schoolId: string;
      supplierId: string;
      items: readonly SupplySourceCheckItem[];
      actionDescription?: string;
    },
  ) => Promise<void>;
};

function hasDbDelegateMethod(
  db: unknown,
  key: "supplierRestriction" | "supplierContract",
  method: "findMany" | "findFirst",
): boolean {
  if (!db || typeof db !== "object") return false;
  const delegate = (db as Record<string, unknown>)[key];
  return (
    Boolean(delegate) &&
    typeof (delegate as Record<string, unknown>)[method] === "function"
  );
}

async function defaultAssertSupplierOrderSourceAllowed(
  db: SourceGuardDb,
  input: {
    schoolId: string;
    supplierId: string;
    items: readonly SupplySourceCheckItem[];
    actionDescription?: string;
  },
): Promise<void> {
  const hasRestriction = hasDbDelegateMethod(
    db,
    "supplierRestriction",
    "findMany",
  );
  const hasContract = hasDbDelegateMethod(db, "supplierContract", "findFirst");
  if (hasRestriction && hasContract) {
    await assertSourceFacilitiesAllowedForSupply(db, input);
    return;
  }
  if (hasRestriction) {
    await assertSourceFacilitiesNotSuspended(
      db,
      input.items.flatMap((item) => item.sourceFacilityIds),
      input.actionDescription,
    );
  }
}

interface PreparedQrCandidate {
  qrToken: string;
  qrUrl: string;
}

function resolveSourceType(
  creationMode: "REQUEST" | "STANDALONE" | null,
  supplyRequestId: string | null,
): SupplierOrderSourceType {
  if (creationMode === "STANDALONE") return "STANDALONE";
  if (creationMode === "REQUEST") return "REQUEST";
  return supplyRequestId ? "REQUEST" : "STANDALONE";
}

function mapSupplierOrderItem(
  item: SupplierOrderDetailRecord["deliveryItems"][number],
): SupplierOrderItemDTO {
  return {
    id: item.id,
    ingredientId: item.ingredientId,
    ingredientName: item.ingredientNameSnapshot ?? item.Ingredient.name,
    ingredientEntryId: item.ingredientEntryId,
    supplyRequestItemId: item.supplyRequestItemId,
    sourceFacility:
      item.sourceFacilityId !== null && item.sourceFacilityNameSnapshot !== null
        ? {
            id: item.sourceFacilityId,
            name: item.sourceFacilityNameSnapshot,
            facilityCode: item.sourceFacilityCodeSnapshot,
          }
        : null,
    traceUrl: item.qrUrl ?? null,
    actualQuantity: item.actualQuantity.toString(),
    ...(item.sampleTopUpQuantity?.gt(0)
      ? { sampleTopUpQuantity: item.sampleTopUpQuantity.toString() }
      : {}),
    unit: item.unit,
    note: item.note,
  };
}

function mapSupplierOrderSummary(
  row: SupplierOrderSummaryRecord,
  principal: AuthPrincipal,
): SupplierOrderSummaryDTO {
  return {
    id: row.id,
    deliveryNo: row.deliveryNo,
    sourceType: resolveSourceType(row.creationMode, row.supplyRequestId),
    traceabilityVersion: row.traceabilityVersion,
    workflowVersion: row.workflowVersion,
    nextAction: resolveSupplierDeliveryNextAction({
      workflowVersion: row.workflowVersion,
      status: row.status,
      supplyRequestStatus: row.SupplyRequest?.status ?? null,
      canManage: hasSupplierOrderManagePermission(principal),
      canRead: hasSupplierOrderReadPermission(principal),
    }),
    schoolId: row.schoolId,
    schoolName: row.School.name,
    supplierId: row.supplierId,
    supplyRequestId: row.supplyRequestId,
    requestNo: row.SupplyRequest?.requestNo ?? null,
    orderType: row.SupplyRequest?.orderType ?? null,
    batchNo: row.SupplyRequest?.batchNo ?? null,
    status: row.status,
    ...(row.preparationStage ? { preparationStage: row.preparationStage } : {}),
    statusLabel: getDeliveryStatusLabel(row.status),
    expectedArrivalAt: row.expectedArrivalAt?.toISOString() ?? null,
    arrivedAt: row.arrivedAt?.toISOString() ?? null,
    receivedAt: row.receivedAt?.toISOString() ?? null,
    vehiclePlate: row.vehiclePlate,
    driverName: row.driverName ?? row.SupplyRequest?.week?.driverName ?? null,
    driverPhone:
      row.driverPhone ?? row.SupplyRequest?.week?.driverPhone ?? null,
    note: row.note,
    createdByUserId: row.createdByUserId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * Chuyến giao lại (thay chuyến bị từ chối) giữ cách chia mẻ của món (specs/supply-round-qa-fixes FR-G007), theo
 * từng mặt hàng: cùng tổng lượng; không tách nguồn (số cơ sở không nhiều hơn); giữ số cơ sở thì lượng từng nguồn
 * giữ nguyên, chỉ đổi cơ sở; gộp về ít cơ sở hơn thì chỉ cần cùng tổng lượng.
 */
export function assertRedeliveryMatches(
  original: readonly {
    supplyRequestItemId: string | null;
    sourceFacilityId: string | null;
    quantity: Prisma.Decimal;
  }[],
  sources: readonly {
    supplyRequestItemId: string;
    sourceFacilityId: string;
    actualQuantity: string | number;
  }[],
  nameOf: (supplyRequestItemId: string) => string,
) {
  const sorted = (values: Prisma.Decimal[]) =>
    [...values].sort((a, b) => a.comparedTo(b)).map((v) => v.toFixed(3));
  const itemIds = new Set(
    original
      .map((item) => item.supplyRequestItemId)
      .filter((id): id is string => Boolean(id)),
  );
  for (const itemId of itemIds) {
    const before = original
      .filter((item) => item.supplyRequestItemId === itemId)
      .map((item) => item.quantity);
    const after = sources
      .filter((source) => source.supplyRequestItemId === itemId)
      .map((source) => new Prisma.Decimal(source.actualQuantity));
    const total = (values: Prisma.Decimal[]) =>
      values.reduce((sum, value) => sum.add(value), new Prisma.Decimal(0));
    const name = nameOf(itemId);
    if (!total(after).eq(total(before)))
      throw new HttpError(
        409,
        `Giao lại phải cùng lượng với chuyến bị từ chối: ${name} ${total(before).toFixed(3)}.`,
      );
    if (after.length > before.length)
      throw new HttpError(
        409,
        `Giao lại không được tách ${name} thành nhiều nguồn cung hơn chuyến bị từ chối.`,
      );
    if (
      after.length === before.length &&
      sorted(after).join("|") !== sorted(before).join("|")
    )
      throw new HttpError(
        409,
        `Giao lại phải giữ lượng của từng nguồn cung như chuyến bị từ chối (${name}); chỉ được đổi cơ sở.`,
      );
  }
}

function mapSupplierOrderDetail(
  row: SupplierOrderDetailRecord,
  principal: AuthPrincipal,
): SupplierOrderDetailDTO {
  return {
    ...mapSupplierOrderSummary(row, principal),
    declarationSeal: recordSeal(
      isDeclarationSealed(row.status),
      row.blockchainProofs,
      "DELIVERY_DECLARATION",
    ),
    items: row.deliveryItems.map(mapSupplierOrderItem),
  };
}

type TopUpLot = Awaited<
  ReturnType<typeof supplierTopUpRepository.lots>
>[number];

function plannedTopUp(lot: TopUpLot) {
  return lot.cookingBatchLots.reduce(
    (total, line) =>
      total.add(convertQuantity(line.sampleQuantity ?? 0, line.unit, lot.unit)),
    new Prisma.Decimal(0),
  );
}

type DetailRow = SupplierOrderDetailRecord;

/**
 * TASK-30 phần B: thông báo bước 2 (M1–M5) và bảng nguyên liệu ở màn khai báo xe.
 * Chuyến chưa sẵn sàng giao: dựa trên trạng thái lập mẻ theo nguyên liệu và lượng lấy thêm dự kiến;
 * chuyến đã sẵn sàng: dựa trên phần lưu mẫu hệ thống đã cộng vào dòng giao.
 */
function applySampleNotice(detail: SupplierOrderDetailDTO, row: DetailRow) {
  const name = (item: DetailRow["deliveryItems"][number]) =>
    item.ingredientNameSnapshot ?? item.Ingredient.name;
  detail.dispatchItems = row.deliveryItems.map((item) => {
    const total = new Prisma.Decimal(item.actualQuantity ?? 0);
    const extra = new Prisma.Decimal(item.sampleTopUpQuantity ?? 0);
    return {
      deliveryItemId: item.id,
      ingredientName: name(item),
      sourceFacilityName: item.sourceFacilityNameSnapshot,
      unit: item.unit,
      orderedQuantity: total.sub(extra).toString(),
      sampleTopUpQuantity: extra.toString(),
      totalQuantity: total.toString(),
    };
  });
  if (row.status !== "PREPARING") {
    detail.sampleNotice = null;
    return;
  }
  if (row.preparationStage === "READY_TO_DISPATCH") {
    const topUpLines = row.deliveryItems
      .filter((item) => new Prisma.Decimal(item.sampleTopUpQuantity ?? 0).gt(0))
      .map((item) => ({
        ingredientName: name(item),
        quantity: new Prisma.Decimal(item.sampleTopUpQuantity ?? 0).toString(),
        unit: item.unit,
      }));
    detail.sampleNotice = { kind: topUpLines.length ? "M1" : "M4", topUpLines };
    return;
  }
  const readiness = detail.topUpReadiness ?? [];
  const kind = readiness.some((entry) => entry.failed)
    ? "M5"
    : readiness.some((entry) => entry.waitingSuppliers)
      ? "M2"
      : "M3";
  detail.sampleNotice = {
    kind,
    topUpLines: (detail.topUpLots ?? []).map((lot) => ({
      ingredientName: lot.ingredientName ?? "",
      quantity: lot.sampleTopUpQuantity,
      unit: lot.unit,
    })),
  };
}

function mapSchoolOption(
  school: SupplierOrderSchoolOptionRecord,
  dueAt: Date | undefined,
): SupplierSchoolOptionDTO {
  return {
    id: school.id,
    code: school.code,
    name: school.name,
    dispatchDueAt: dueAt?.toISOString() ?? null,
  };
}

function mapIngredientOption(
  ingredient: SupplierOrderIngredientOptionRecord,
): SupplierIngredientOptionDTO {
  return {
    id: ingredient.id,
    name: ingredient.name,
    defaultUnit: ingredient.defaultUnit,
    categoryId: ingredient.categoryId,
    categoryName: ingredient.ingredientCategory?.categoryName ?? null,
  };
}

function mapSourceFacilityOption(
  facility: SupplierOrderSourceFacilityOptionRecord,
): SupplierSourceFacilityOptionDTO {
  return {
    id: facility.id,
    facilityCode: facility.facilityCode,
    name: facility.name,
  };
}

function canonicalDecimalString(value: string): string {
  return new Prisma.Decimal(value).toString();
}

function canonicalizeCreateBody(
  body: CreateSupplierOrderBodyDTO,
): CreateSupplierOrderBodyDTO {
  if (body.sourceType === "REQUEST") {
    return {
      ...body,
      sources: [...body.sources]
        .map((source) => ({
          ...source,
          actualQuantity: canonicalDecimalString(source.actualQuantity),
        }))
        .sort(
          (a, b) =>
            a.supplyRequestItemId.localeCompare(b.supplyRequestItemId) ||
            a.sourceFacilityId.localeCompare(b.sourceFacilityId),
        ),
    };
  }
  return {
    ...body,
    items: [...body.items]
      .map((item) => ({
        ...item,
        actualQuantity: canonicalDecimalString(item.actualQuantity),
      }))
      .sort(
        (a, b) =>
          a.ingredientId.localeCompare(b.ingredientId) ||
          a.sourceFacilityId.localeCompare(b.sourceFacilityId),
      ),
  };
}

function lotDatesFingerprint(line: {
  manufactureDate?: string | null;
  expiryDate?: string | null;
}) {
  return {
    ...(line.manufactureDate ? { manufactureDate: line.manufactureDate } : {}),
    ...(line.expiryDate ? { expiryDate: line.expiryDate } : {}),
  };
}

interface LotDateLine {
  name: string;
  handlingType: string | null;
  manufactureDate?: string | null;
  expiryDate?: string | null;
}

/**
 * Ngày của lô khi NCC tạo chuyến giao: đồ lưu kho (DRY_STOCK) bắt buộc có ngày sản xuất và hạn dùng;
 * ngày sản xuất không được sau hôm nay (giờ VN). Đồ tươi không bắt buộc.
 * Đồ lưu kho phải còn hạn ít nhất `dryStockMinShelfDays` ngày — ngưỡng của trường nhận hàng
 * (specs/school-time-windows FR-011).
 */
function assertLotDates(lines: LotDateLine[], dryStockMinShelfDays: number) {
  const missing = lines
    .filter(
      (line) =>
        line.handlingType === "DRY_STOCK" &&
        (!line.manufactureDate || !line.expiryDate),
    )
    .map((line) => line.name);
  if (missing.length)
    throw new HttpError(
      422,
      `Nhập ngày sản xuất và hạn dùng: ${shortList([...new Set(missing)])}`,
    );
  const today = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
  const future = lines
    .filter((line) => line.manufactureDate && line.manufactureDate > today)
    .map((line) => line.name);
  if (future.length)
    throw new HttpError(
      422,
      `Ngày sản xuất không được sau hôm nay: ${shortList([...new Set(future)])}`,
    );
  const beforeManufacture = lines
    .filter(
      (line) =>
        line.manufactureDate &&
        line.expiryDate &&
        line.expiryDate < line.manufactureDate,
    )
    .map((line) => line.name);
  if (beforeManufacture.length)
    throw new HttpError(
      422,
      `Hạn dùng phải từ ngày sản xuất trở đi: ${shortList([...new Set(beforeManufacture)])}`,
    );
  const expired = lines
    .filter((line) => line.expiryDate && line.expiryDate < today)
    .map((line) => line.name);
  if (expired.length)
    throw new HttpError(
      422,
      `Đã hết hạn dùng: ${shortList([...new Set(expired)])}`,
    );
  const dryMinimumExpiry = new Date(
    Date.parse(`${today}T00:00:00.000Z`) + dryStockMinShelfDays * 86400000,
  )
    .toISOString()
    .slice(0, 10);
  const shortShelfLife = lines
    .filter(
      (line) =>
        line.handlingType === "DRY_STOCK" &&
        line.expiryDate &&
        line.expiryDate < dryMinimumExpiry,
    )
    .map((line) => line.name);
  if (shortShelfLife.length)
    throw new HttpError(
      422,
      `Hạn dùng phải còn ${dryStockMinShelfDays} ngày: ${shortList([...new Set(shortShelfLife)])}`,
    );
}

const lotDate = (value?: string | null) =>
  value ? new Date(`${value}T00:00:00.000Z`) : null;

function buildCreationFingerprint(body: CreateSupplierOrderBodyDTO): string {
  const payload =
    body.sourceType === "REQUEST"
      ? {
          version: 3,
          mode: body.sourceType,
          note: body.note,
          supplyRequestId: body.supplyRequestId,
          sources: body.sources.map((source) => ({
            supplyRequestItemId: source.supplyRequestItemId,
            sourceFacilityId: source.sourceFacilityId,
            actualQuantity: canonicalDecimalString(source.actualQuantity),
            ...lotDatesFingerprint(source),
          })),
        }
      : {
          version: 3,
          mode: body.sourceType,
          note: body.note,
          schoolId: body.schoolId,
          items: body.items.map((item) => ({
            ingredientId: item.ingredientId,
            sourceFacilityId: item.sourceFacilityId,
            actualQuantity: canonicalDecimalString(item.actualQuantity),
            unit: item.unit,
            ...lotDatesFingerprint(item),
          })),
        };
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

function buildCreateReplayResult(
  existing: SupplierOrderDetailRecord,
  actor: AuthPrincipal,
  fingerprint: string,
): SupplierOrderCreateResultDTO {
  if (existing.workflowVersion === null) {
    throw new HttpError(409, "Đơn này đã được gửi. Tải lại trang.");
  }
  if (existing.creationFingerprint !== fingerprint) {
    throw new HttpError(409, "Đơn này đã được gửi. Tải lại trang.");
  }
  return { ...mapSupplierOrderDetail(existing, actor), created: false };
}

function getPrismaPgCause(error: unknown): Record<string, unknown> | null {
  if (!error || typeof error !== "object") return null;
  if ("meta" in error && error.meta && typeof error.meta === "object") {
    const adapterError = (error.meta as { driverAdapterError?: unknown })
      .driverAdapterError;
    if (
      adapterError &&
      typeof adapterError === "object" &&
      "cause" in adapterError &&
      adapterError.cause &&
      typeof adapterError.cause === "object"
    ) {
      return adapterError.cause as Record<string, unknown>;
    }
  }
  if ("cause" in error && error.cause && typeof error.cause === "object") {
    return error.cause as Record<string, unknown>;
  }
  return null;
}

function getUniqueConstraintName(error: unknown): string | null {
  const cause = getPrismaPgCause(error);
  if (typeof cause?.constraint === "string") return cause.constraint;
  if (
    error &&
    typeof error === "object" &&
    "meta" in error &&
    error.meta &&
    typeof error.meta === "object" &&
    Array.isArray((error.meta as { target?: unknown }).target)
  ) {
    return (error.meta as { target: string[] }).target.join("_");
  }
  return null;
}

function isUniqueConstraintError(error: unknown): boolean {
  if (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2002"
  ) {
    return true;
  }
  const cause = getPrismaPgCause(error);
  return cause?.originalCode === "23505" || cause?.code === "23505";
}

function isTransientLockError(error: unknown): boolean {
  if (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2034"
  ) {
    return true;
  }
  const cause = getPrismaPgCause(error);
  const code = cause?.originalCode ?? cause?.code;
  return code === "40001" || code === "40P01";
}

export function createSupplierOrderService(
  repository: SupplierOrderRepository = supplierOrderRepository,
  dependencies?: Dependencies,
) {
  const transaction =
    dependencies?.transaction ??
    (async <T>(fn: (tx: Prisma.TransactionClient) => Promise<T>) => {
      const db = await databaseOperation(() => repository.connect());
      for (let attempt = 0; ; attempt++) {
        try {
          return await db.$transaction(fn, {
            isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
            maxWait: 20_000,
            timeout: 30_000,
          });
        } catch (error) {
          if (error instanceof HttpError || isUniqueConstraintError(error)) {
            throw error;
          }
          if (attempt < 2 && isTransientLockError(error)) {
            continue;
          }
          console.error("Database operation failed");
          throw new HttpError(503, "Chưa tạo được đơn giao. Vui lòng thử lại.");
        }
      }
    });
  const proofs = dependencies?.proofs ?? blockchainProofService;
  const now = dependencies?.now ?? (() => new Date());
  const guard = dependencies?.guard ?? createIntakeAccessService();
  const fallbackGuard = dependencies?.guard?.assertDeliveryContinuation
    ? null
    : createIntakeAccessService();
  const assertDeliveryContinuation = (
    tx: Prisma.TransactionClient,
    principal: AuthPrincipal,
    command: Parameters<
      ReturnType<typeof createIntakeAccessService>["assertDeliveryContinuation"]
    >[2],
  ) =>
    guard.assertDeliveryContinuation
      ? guard.assertDeliveryContinuation(tx, principal, command)
      : fallbackGuard!.assertDeliveryContinuation(tx, principal, command);
  const verifyActor =
    dependencies?.verifyActor ??
    (async (db: SupplierOrderDb, principal: AuthPrincipal) => {
      const liveActor = await loadPrincipal(principal.id, db);
      if (
        !liveActor ||
        liveActor.id !== principal.id ||
        liveActor.orgType !== principal.orgType ||
        liveActor.supplierId !== principal.supplierId ||
        liveActor.role !== principal.role ||
        liveActor.roleId !== principal.roleId ||
        liveActor.schoolId !== principal.schoolId ||
        liveActor.communeFoodSafetyUnitId !== principal.communeFoodSafetyUnitId
      ) {
        throw new HttpError(403, "Phạm vi tài khoản đã thay đổi");
      }
      supplierOrderManagementScope(liveActor);
      return liveActor;
    });
  const resolveOrigin = () =>
    dependencies?.readOrigin
      ? dependencies.readOrigin()
      : (dependencies?.publicTraceOrigin ?? readPublicTraceOrigin());
  const generateToken = dependencies?.generateToken ?? generateDeliveryQrToken;
  const renderQrBatch =
    dependencies?.renderQrBatch ??
    ((urls: readonly string[]) => renderDeliveryQrBatch(urls));
  const assertSourceAllowed =
    dependencies?.assertSourceAllowed ??
    defaultAssertSupplierOrderSourceAllowed;

  async function prepareQrCandidates(
    count: number,
  ): Promise<PreparedQrCandidate[]> {
    if (count <= 0) return [];
    const origin = resolveOrigin();
    const candidates = Array.from({ length: count }, () => {
      const qrToken = generateToken();
      return {
        qrToken,
        qrUrl: buildDeliveryTraceUrl(origin, qrToken),
      };
    });
    try {
      await renderQrBatch(candidates.map((candidate) => candidate.qrUrl));
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(
        503,
        "Không thể tạo ảnh mã QR cho đơn giao hàng. Vui lòng thử lại sau.",
      );
    }
    return candidates;
  }

  async function resolveAndValidateSourceFacilities(
    tx: Prisma.TransactionClient,
    supplierId: string,
    sourceFacilityIds: readonly string[],
  ) {
    const uniqueFacilityIds = [...new Set(sourceFacilityIds)];
    await repository.lockSourceFacilities(tx, supplierId, uniqueFacilityIds);
    const facilities = await repository.findSourceFacilitiesByIds(
      tx,
      uniqueFacilityIds,
    );
    const facilityById = new Map(
      facilities.map((facility) => [facility.id, facility]),
    );
    for (const sourceFacilityId of sourceFacilityIds) {
      const facility = facilityById.get(sourceFacilityId);
      if (!facility || facility.supplierId !== supplierId) {
        throw new HttpError(
          404,
          "Không tìm thấy cơ sở cung cấp thuộc nhà cung cấp",
        );
      }
      if (facility.status !== "ACTIVE") {
        throw new HttpError(409, "Cơ sở cung cấp đang ngừng hoạt động");
      }
    }
    return facilityById;
  }

  function reserveNextDeliveryNo(
    tx: Prisma.TransactionClient,
  ): Promise<string> {
    return repository.allocateDeliveryNo(tx);
  }

  async function createFromRequest(
    tx: Prisma.TransactionClient,
    principal: AuthPrincipal,
    idempotencyKey: string,
    fingerprint: string,
    body: CreateFromRequestBodyDTO,
    candidates: readonly PreparedQrCandidate[],
  ): Promise<SupplierOrderCreateResultDTO> {
    const sourceFacilityIds = body.sources.map(
      (source) => source.sourceFacilityId,
    );
    const actor = await guard.assertAccess(tx, principal, {
      operation: "START_ORDER_PROCESSING",
      orderId: body.supplyRequestId,
      requiredPermission: "delivery.manage",
      sourceFacilityIds,
    });
    const liveScope = supplierOrderManagementScope(actor);

    const requestRow = await repository.findSupplyRequestForCreation(
      tx,
      body.supplyRequestId,
    );
    if (!requestRow || requestRow.supplierId !== liveScope.supplierId) {
      throw new HttpError(
        404,
        "Không tìm thấy yêu cầu cung ứng thuộc nhà cung cấp",
      );
    }
    if (
      requestRow.status !== "ACCEPTED" &&
      requestRow.status !== "IN_PROGRESS"
    ) {
      throw new HttpError(
        409,
        "Trạng thái yêu cầu cung ứng không hợp lệ để tạo đơn giao",
      );
    }
    if (await repository.hasDeliveryForRequest(tx, requestRow.id)) {
      throw new HttpError(409, "Yêu cầu cung ứng này đã có đợt giao");
    }
    if (body.replacesDeliveryId && repository.findReplacementTarget) {
      const target = await repository.findReplacementTarget(
        tx,
        body.replacesDeliveryId,
      );
      if (
        !target ||
        target.creationMode !== "REQUEST" ||
        target.supplyRequestId !== requestRow.id ||
        target.status !== "REJECTED" ||
        target.alreadyReplaced
      ) {
        throw new HttpError(409, "Chuyến này đã giao lại hoặc không hợp lệ.");
      }
      if (target.items?.length)
        assertRedeliveryMatches(target.items, body.sources, (itemId) => {
          const item = requestRow.supplyRequestItems.find(
            (row) => row.id === itemId,
          );
          return item?.IngredientEntry.Ingredient?.name ?? "nguyên liệu";
        });
    }
    if (requestRow.supplyRequestItems.length === 0) {
      throw new HttpError(
        409,
        "Yêu cầu cung ứng không có dòng nguyên liệu nào",
      );
    }

    const requestItemById = new Map(
      requestRow.supplyRequestItems.map((item) => [item.id, item]),
    );
    const groupedByRequestItem = new Map<
      string,
      CreateFromRequestBodyDTO["sources"]
    >();
    const seenIngredientFacilityPairs = new Set<string>();
    for (const allocation of body.sources) {
      const requestItem = requestItemById.get(allocation.supplyRequestItemId);
      if (!requestItem) {
        throw new HttpError(409, "Đơn giao phải đủ các mặt hàng đã đặt.");
      }
      const group = groupedByRequestItem.get(requestItem.id) ?? [];
      group.push(allocation);
      groupedByRequestItem.set(requestItem.id, group);

      const ingredientFacilityKey = `${requestItem.IngredientEntry.ingredientId}:${allocation.sourceFacilityId}`;
      if (seenIngredientFacilityPairs.has(ingredientFacilityKey)) {
        throw new HttpError(409, "Nguyên liệu và nơi cung cấp bị trùng.");
      }
      seenIngredientFacilityPairs.add(ingredientFacilityKey);
    }

    if (
      groupedByRequestItem.size !== requestRow.supplyRequestItems.length ||
      requestRow.supplyRequestItems.some(
        (item) => !groupedByRequestItem.has(item.id),
      )
    ) {
      throw new HttpError(409, "Đơn giao phải đủ các mặt hàng đã đặt.");
    }

    for (const requestItem of requestRow.supplyRequestItems) {
      const allocations = groupedByRequestItem.get(requestItem.id)!;
      const totalAllocated = allocations.reduce(
        (sum, allocation) =>
          sum.add(new Prisma.Decimal(allocation.actualQuantity)),
        new Prisma.Decimal(0),
      );
      if (!totalAllocated.eq(requestItem.requestedQuantity)) {
        throw new HttpError(409, "Số lượng giao phải bằng số lượng đặt.");
      }
    }

    const lotLines = body.sources.map((allocation): LotDateLine => {
      const requestItem = requestItemById.get(allocation.supplyRequestItemId)!;
      return {
        name: requestItem.IngredientEntry.Ingredient.name,
        handlingType: requestItem.IngredientEntry.handlingType,
        manufactureDate: allocation.manufactureDate,
        expiryDate: allocation.expiryDate,
      };
    });
    assertLotDates(
      lotLines,
      await dryStockMinShelfDaysFor(tx, requestRow.schoolId, lotLines),
    );
    const facilityById = await resolveAndValidateSourceFacilities(
      tx,
      liveScope.supplierId,
      sourceFacilityIds,
    );
    const requestCheckByIngredient = new Map<
      string,
      {
        ingredientId: string;
        ingredientName: string;
        sourceFacilityIds: Set<string>;
      }
    >();
    for (const allocation of body.sources) {
      const requestItem = requestItemById.get(allocation.supplyRequestItemId)!;
      const ingId = requestItem.IngredientEntry.ingredientId;
      const entry = requestCheckByIngredient.get(ingId) ?? {
        ingredientId: ingId,
        ingredientName: requestItem.IngredientEntry.Ingredient.name,
        sourceFacilityIds: new Set<string>(),
      };
      entry.sourceFacilityIds.add(allocation.sourceFacilityId);
      requestCheckByIngredient.set(ingId, entry);
    }
    await assertSourceAllowed(tx, {
      schoolId: requestRow.schoolId,
      supplierId: liveScope.supplierId,
      items: [...requestCheckByIngredient.values()].map((item) => ({
        ingredientId: item.ingredientId,
        ingredientName: item.ingredientName,
        sourceFacilityIds: [...item.sourceFacilityIds],
      })),
      actionDescription: "lập phiếu giao hàng",
    });
    const deliveryNo = await reserveNextDeliveryNo(tx);
    // Đợt 2 nấu riêng hoặc Đợt 1 nấu riêng có nguyên liệu thuộc món bữa Đợt 1 đi luồng 4 bước (D1, D2).
    const checksRoundSampleStep =
      requestRow.orderType === "DIRECT_USE" &&
      Boolean(requestRow.requestedDeliveryDate) &&
      (requestRow.batchNo === 1 || requestRow.batchNo === 2);
    const cookingMode = checksRoundSampleStep
      ? ((
          await tx.school.findUnique({
            where: { id: requestRow.schoolId },
            select: { cookingMode: true },
          })
        )?.cookingMode ?? null)
      : null;
    const batch1MealIngredientEntryIds =
      checksRoundSampleStep &&
      requestRow.batchNo === 1 &&
      cookingMode === "SEPARATE_BY_LOT"
        ? await loadBatch1MealIngredientIds(
            tx,
            requestRow.schoolId,
            requestRow.requestedDeliveryDate!,
          )
        : new Set<string>();
    const needsSampleStep = requiresSupplyRoundSampleStep({
      orderType: requestRow.orderType,
      batchNo: requestRow.batchNo,
      cookingMode,
      requestedDeliveryDate: requestRow.requestedDeliveryDate,
      requestIngredientEntryIds: requestRow.supplyRequestItems.map(
        (item) => item.ingredientEntryId,
      ),
      batch1MealIngredientEntryIds,
    });

    const created = await repository.createDeliveryWithItems(tx, {
      deliveryNo,
      creationMode: "REQUEST",
      creationKey: idempotencyKey,
      creationFingerprint: fingerprint,
      traceabilityVersion: 1,
      workflowVersion: 2,
      ...(needsSampleStep
        ? { preparationStage: "LOTS_DECLARED" as const }
        : {}),
      schoolId: requestRow.schoolId,
      supplierId: liveScope.supplierId,
      supplyRequestId: requestRow.id,
      replacesDeliveryId: body.replacesDeliveryId ?? null,
      createdByUserId: actor.id,
      expectedArrivalAt: null,
      vehiclePlate: null,
      note: body.note,
      status: "PREPARING",
      items: body.sources.map((allocation, idx) => {
        const requestItem = requestItemById.get(
          allocation.supplyRequestItemId,
        )!;
        const facility = facilityById.get(allocation.sourceFacilityId)!;
        const candidate = candidates[idx];
        return {
          id: randomUUID(),
          supplyRequestItemId: requestItem.id,
          ingredientId: requestItem.IngredientEntry.ingredientId,
          ingredientEntryId: requestItem.ingredientEntryId,
          sourceFacilityId: facility.id,
          sourceFacilityNameSnapshot: facility.name,
          sourceFacilityCodeSnapshot: facility.facilityCode,
          ingredientNameSnapshot: requestItem.IngredientEntry.Ingredient.name,
          qrToken: candidate.qrToken,
          qrUrl: candidate.qrUrl,
          actualQuantity: new Prisma.Decimal(allocation.actualQuantity),
          unit: requestItem.unit,
          note: requestItem.note,
          manufactureDate: lotDate(allocation.manufactureDate),
          expiryDate: lotDate(allocation.expiryDate),
        };
      }),
    });

    if (requestRow.status === "ACCEPTED") {
      const updatedCount = await repository.markSupplyRequestInProgress(
        tx,
        requestRow.id,
      );
      if (updatedCount !== 1) {
        throw new HttpError(
          409,
          "Trạng thái yêu cầu cung ứng đã thay đổi trước khi hoàn tất",
        );
      }
    }

    return { ...mapSupplierOrderDetail(created, actor), created: true };
  }

  /**
   * Ngưỡng hạn dùng của trường nhận chuyến giao: `School.dryStockMinShelfDays`, chưa cấu hình thì mặc định.
   * Chỉ đọc khi có lô đồ lưu kho ghi hạn dùng; `schoolId` là trường của đơn/chuyến đã qua kiểm quyền.
   */
  async function dryStockMinShelfDaysFor(
    tx: Prisma.TransactionClient,
    schoolId: string,
    lines: readonly LotDateLine[],
  ): Promise<number> {
    const checksDryStockExpiry = lines.some(
      (line) => line.handlingType === "DRY_STOCK" && line.expiryDate,
    );
    if (!checksDryStockExpiry) return DEFAULT_DRY_STOCK_MIN_SHELF_DAYS;
    return (
      (await repository.findSchoolDryStockMinShelfDays(tx, schoolId)) ??
      DEFAULT_DRY_STOCK_MIN_SHELF_DAYS
    );
  }

  async function createStandalone(
    tx: Prisma.TransactionClient,
    principal: AuthPrincipal,
    idempotencyKey: string,
    fingerprint: string,
    body: CreateStandaloneBodyDTO,
    candidates: readonly PreparedQrCandidate[],
  ): Promise<SupplierOrderCreateResultDTO> {
    const ingredientIds = [
      ...new Set(body.items.map((item) => item.ingredientId)),
    ];
    const sourceFacilityIds = body.items.map((item) => item.sourceFacilityId);
    const actor = await guard.assertAccess(tx, principal, {
      operation: "SUPPLIER_CREATE_STANDALONE_DELIVERY",
      schoolId: body.schoolId,
      ingredientIds,
      sourceFacilityIds,
    });
    const liveScope = supplierOrderManagementScope(actor);

    const seenPairs = new Set<string>();
    for (const item of body.items) {
      const pairKey = `${item.ingredientId}:${item.sourceFacilityId}`;
      if (seenPairs.has(pairKey)) {
        throw new HttpError(409, "Nguyên liệu và nơi cung cấp bị trùng.");
      }
      seenPairs.add(pairKey);
    }

    const ingredients = await repository.findIngredientsByIds(
      tx,
      ingredientIds,
    );
    const ingredientById = new Map(
      ingredients.map((ingredient) => [ingredient.id, ingredient]),
    );
    for (const item of body.items) {
      const ingredient = ingredientById.get(item.ingredientId);
      if (!ingredient || ingredient.supplierId !== liveScope.supplierId) {
        throw new HttpError(
          404,
          "Không tìm thấy nguyên liệu thuộc nhà cung cấp",
        );
      }
      if (ingredient.status !== "ACTIVE") {
        throw new HttpError(409, "Nguyên liệu đang ngừng hoạt động");
      }
      if (item.unit !== ingredient.defaultUnit) {
        throw new HttpError(409, "Dùng đúng đơn vị của nguyên liệu.");
      }
    }

    const facilityById = await resolveAndValidateSourceFacilities(
      tx,
      liveScope.supplierId,
      sourceFacilityIds,
    );
    const standaloneCheckByIngredient = new Map<
      string,
      {
        ingredientId: string;
        ingredientName: string;
        sourceFacilityIds: Set<string>;
      }
    >();
    for (const item of body.items) {
      const entry = standaloneCheckByIngredient.get(item.ingredientId) ?? {
        ingredientId: item.ingredientId,
        ingredientName: ingredientById.get(item.ingredientId)!.name,
        sourceFacilityIds: new Set<string>(),
      };
      entry.sourceFacilityIds.add(item.sourceFacilityId);
      standaloneCheckByIngredient.set(item.ingredientId, entry);
    }
    await assertSourceAllowed(tx, {
      schoolId: body.schoolId,
      supplierId: liveScope.supplierId,
      items: [...standaloneCheckByIngredient.values()].map((item) => ({
        ingredientId: item.ingredientId,
        ingredientName: item.ingredientName,
        sourceFacilityIds: [...item.sourceFacilityIds],
      })),
      actionDescription: "lập phiếu giao hàng",
    });

    const activeEntries = await repository.findIngredientEntriesForSchool(
      tx,
      body.schoolId,
      ingredientIds,
    );
    const entryByIngredientId = new Map(
      activeEntries.map((entry) => [entry.ingredientId, entry.id]),
    );
    const handlingByIngredientId = new Map(
      activeEntries.map((entry) => [entry.ingredientId, entry.handlingType]),
    );
    const lotLines = body.items.map((item): LotDateLine => ({
      name: ingredientById.get(item.ingredientId)!.name,
      handlingType: handlingByIngredientId.get(item.ingredientId) ?? null,
      manufactureDate: item.manufactureDate,
      expiryDate: item.expiryDate,
    }));
    // Trường nhận chuyến độc lập là schoolId đã qua guard SUPPLIER_CREATE_STANDALONE_DELIVERY.
    assertLotDates(
      lotLines,
      await dryStockMinShelfDaysFor(tx, body.schoolId, lotLines),
    );
    const deliveryNo = await reserveNextDeliveryNo(tx);

    const created = await repository.createDeliveryWithItems(tx, {
      deliveryNo,
      creationMode: "STANDALONE",
      creationKey: idempotencyKey,
      creationFingerprint: fingerprint,
      traceabilityVersion: 1,
      workflowVersion: 2,
      schoolId: body.schoolId,
      supplierId: liveScope.supplierId,
      supplyRequestId: null,
      createdByUserId: actor.id,
      expectedArrivalAt: null,
      vehiclePlate: null,
      note: body.note,
      status: "PREPARING",
      items: body.items.map((item, idx) => {
        const ingredient = ingredientById.get(item.ingredientId)!;
        const facility = facilityById.get(item.sourceFacilityId)!;
        const candidate = candidates[idx];
        return {
          id: randomUUID(),
          supplyRequestItemId: null,
          ingredientId: item.ingredientId,
          ingredientEntryId: entryByIngredientId.get(item.ingredientId) ?? null,
          sourceFacilityId: facility.id,
          sourceFacilityNameSnapshot: facility.name,
          sourceFacilityCodeSnapshot: facility.facilityCode,
          ingredientNameSnapshot: ingredient.name,
          qrToken: candidate.qrToken,
          qrUrl: candidate.qrUrl,
          actualQuantity: new Prisma.Decimal(item.actualQuantity),
          unit: item.unit,
          note: null,
          manufactureDate: lotDate(item.manufactureDate),
          expiryDate: lotDate(item.expiryDate),
        };
      }),
    });

    return { ...mapSupplierOrderDetail(created, actor), created: true };
  }

  return {
    async create(
      input: CreateSupplierOrderRequestDTO,
      principal: AuthPrincipal,
    ): Promise<SupplierOrderCreateResultDTO> {
      const scope = supplierOrderManagementScope(principal);
      const canonicalBody = canonicalizeCreateBody(input.body);
      const fingerprint = buildCreationFingerprint(canonicalBody);

      const db = await databaseOperation(() => repository.connect());
      const liveActor = await verifyActor(db, principal);
      const preExisting = await databaseOperation(() =>
        repository.findByCreationKey(
          db,
          scope.supplierId,
          liveActor.id,
          input.idempotencyKey,
        ),
      );
      if (preExisting) {
        return buildCreateReplayResult(preExisting, liveActor, fingerprint);
      }

      const candidates = await prepareQrCandidates(
        canonicalBody.sourceType === "REQUEST"
          ? canonicalBody.sources.length
          : canonicalBody.items.length,
      );

      try {
        const result = await transaction(async (tx) => {
          const existing = await repository.findByCreationKey(
            tx,
            scope.supplierId,
            liveActor.id,
            input.idempotencyKey,
          );
          if (existing) {
            const actorInTx = await verifyActor(tx, principal);
            return buildCreateReplayResult(existing, actorInTx, fingerprint);
          }

          if (canonicalBody.sourceType === "REQUEST") {
            return createFromRequest(
              tx,
              principal,
              input.idempotencyKey,
              fingerprint,
              canonicalBody,
              candidates,
            );
          }

          return createStandalone(
            tx,
            principal,
            input.idempotencyKey,
            fingerprint,
            canonicalBody,
            candidates,
          );
        });
        if (
          result.orderType === "DIRECT_USE" &&
          (result.batchNo === 1 || result.batchNo === 2) &&
          result.preparationStage === "LOTS_DECLARED" &&
          repository === supplierOrderRepository
        ) {
          try {
            await supplyRoundService.onLotsDeclared(result.id);
          } catch (error) {
            // Kho mở lại trang kế hoạch đợt hôm nay sẽ tự đồng bộ lại (POST /supply-rounds/sync).
            console.warn("Supply round hook could not reconcile declaration", {
              deliveryId: result.id,
              schoolId: result.schoolId,
              name: error instanceof Error ? error.name : "unknown",
              message:
                error instanceof HttpError ? error.message : "internal error",
            });
          }
        }
        return result;
      } catch (error) {
        if (!isUniqueConstraintError(error)) throw error;
        const resolved = await databaseOperation(async () => {
          const catchDb = await repository.connect();
          const actorInCatch = await verifyActor(catchDb, principal);
          const replay = await repository.findByCreationKey(
            catchDb,
            scope.supplierId,
            actorInCatch.id,
            input.idempotencyKey,
          );
          return replay ? { replay, actorInCatch } : null;
        });
        if (resolved) {
          return buildCreateReplayResult(
            resolved.replay,
            resolved.actorInCatch,
            fingerprint,
          );
        }
        const constraint = getUniqueConstraintName(error);
        if (
          constraint === "uq_deliveries_request_mode" ||
          constraint === "uq_deliveries_request_active" ||
          (canonicalBody.sourceType === "REQUEST" && !constraint)
        ) {
          throw new HttpError(409, "Yêu cầu cung ứng này đã có đợt giao");
        }
        throw new HttpError(503, "Chưa tạo được đơn giao. Vui lòng thử lại.");
      }
    },

    async listSchoolOptions(
      query: SupplierSchoolOptionsQueryDTO,
      principal: AuthPrincipal,
    ): Promise<SupplierSchoolOptionListResponseDTO> {
      const scope = supplierOrderManagementScope(principal);
      const db = await databaseOperation(() => repository.connect());
      const window = listWindow(query);
      const page = await readListPage(
        () =>
          repository.listSchoolOptions(db, {
            supplierId: scope.supplierId,
            skip: window.skip,
            take: window.take,
            ...(query.search ? { search: query.search } : {}),
          }),
        query,
      );
      const dueBySchool = await repository.listDispatchDueAtBySchool(
        db,
        page.items.map((school) => school.id),
        now(),
      );
      return {
        items: page.items.map((school) =>
          mapSchoolOption(school, dueBySchool.get(school.id)),
        ),
        pagination: page.pagination,
      };
    },

    async listIngredientOptions(
      query: SupplierIngredientOptionsQueryDTO,
      principal: AuthPrincipal,
    ): Promise<SupplierIngredientOptionListResponseDTO> {
      const scope = supplierOrderManagementScope(principal);
      const db = await databaseOperation(() => repository.connect());
      const window = listWindow({ page: query.page, limit: query.limit });
      const approvedByIngredient =
        query.schoolId &&
        hasDbDelegateMethod(db, "supplierContract", "findFirst")
          ? await findContractApprovedSourcesByIngredient(
              db,
              query.schoolId,
              scope.supplierId,
            )
          : null;
      const contractIngredientIds = approvedByIngredient
        ? [...approvedByIngredient.keys()]
        : undefined;
      if (contractIngredientIds && contractIngredientIds.length === 0) {
        return {
          items: [],
          pagination: {
            page: query.page,
            limit: query.limit,
            hasNext: false,
          },
        };
      }
      const page = await readListPage(
        () =>
          repository.listIngredientOptions(db, {
            supplierId: scope.supplierId,
            ...(contractIngredientIds
              ? { ingredientIds: contractIngredientIds }
              : {}),
            skip: window.skip,
            take: window.take,
          }),
        { page: query.page, limit: query.limit },
      );
      return {
        items: page.items.map((ingredient) => {
          const base = mapIngredientOption(ingredient);
          if (!approvedByIngredient) return base;
          const approved = approvedByIngredient.get(ingredient.id);
          return {
            ...base,
            approvedSourceIds: approved ? [...approved] : [],
            missingApprovedSources: !approved || approved.size === 0,
          };
        }),
        pagination: page.pagination,
      };
    },

    async listSourceFacilityOptions(
      query: SupplierSourceFacilityOptionsQueryDTO,
      principal: AuthPrincipal,
    ): Promise<SupplierSourceFacilityOptionListResponseDTO> {
      const scope = supplierOrderSourceOptionScope(principal);
      const db = await databaseOperation(() => repository.connect());
      const window = listWindow({ page: query.page, limit: query.limit });
      const approvedSet =
        query.schoolId &&
        query.ingredientId &&
        hasDbDelegateMethod(db, "supplierContract", "findFirst")
          ? ((
              await findContractApprovedSourcesByIngredient(
                db,
                query.schoolId,
                scope.supplierId,
              )
            ).get(query.ingredientId) ?? new Set<string>())
          : null;
      const effectiveScope =
        approvedSet && query.approvedOnly
          ? { ...scope, id: { in: [...approvedSet] } }
          : scope;
      const page = await readListPage(
        () =>
          repository.listSourceFacilityOptions(db, {
            scope: effectiveScope,
            skip: window.skip,
            take: window.take,
          }),
        { page: query.page, limit: query.limit },
      );
      const suspendedIds = hasDbDelegateMethod(
        db,
        "supplierRestriction",
        "findMany",
      )
        ? await findSuspendedSourceFacilityIds(
            db,
            page.items.map((facility) => facility.id),
          )
        : null;
      return {
        items: page.items.map((facility) => ({
          ...mapSourceFacilityOption(facility),
          ...(suspendedIds !== null
            ? { suspended: suspendedIds.has(facility.id) }
            : {}),
          ...(approvedSet !== null
            ? { approved: approvedSet.has(facility.id) }
            : {}),
        })),
        ...(approvedSet !== null
          ? { missingApprovedSources: approvedSet.size === 0 }
          : {}),
        pagination: page.pagination,
      };
    },

    async listLabels(
      params: SupplierOrderDetailParamsDTO,
      query: SupplierOrderLabelsQueryDTO,
      principal: AuthPrincipal,
    ): Promise<DeliveryLabelListResponseDTO> {
      const scope = supplierOrderLabelScope(principal);
      const db = await databaseOperation(() => repository.connect());
      const delivery = await databaseOperation(() =>
        repository.findDeliveryForLabels(db, scope, params.id),
      );
      if (!delivery) {
        throw new HttpError(
          404,
          "Không tìm thấy đơn giao hàng thuộc nhà cung cấp",
        );
      }
      if (delivery.traceabilityVersion !== 1) {
        throw new HttpError(409, "Đơn cũ chưa có nhãn QR.");
      }

      const window = listWindow(query);
      const page = await readListPage(
        () =>
          repository.listDeliveryLabelItems(db, {
            deliveryId: delivery.id,
            skip: window.skip,
            take: window.take,
          }),
        query,
      );

      for (const item of page.items) {
        if (!item.qrUrl || !item.sourceFacilityNameSnapshot) {
          throw new HttpError(409, "Đơn cũ chưa có nhãn QR.");
        }
      }

      const traceUrls = page.items.map((item) => item.qrUrl as string);
      let qrImages: string[];
      try {
        qrImages = traceUrls.length > 0 ? await renderQrBatch(traceUrls) : [];
      } catch {
        throw new HttpError(503, "Không thể tạo ảnh mã QR cho nhãn giao hàng");
      }
      if (qrImages.length !== page.items.length) {
        throw new HttpError(503, "Không thể tạo ảnh mã QR cho nhãn giao hàng");
      }

      return {
        items: page.items.map((item, idx) => ({
          deliveryItemId: item.id,
          deliveryNo: delivery.deliveryNo,
          supplierName: delivery.Supplier.name,
          ingredientName: item.ingredientNameSnapshot ?? item.Ingredient.name,
          actualQuantity: item.actualQuantity.toString(),
          unit: item.unit,
          sourceFacility: {
            name: item.sourceFacilityNameSnapshot!,
            facilityCode: item.sourceFacilityCodeSnapshot,
          },
          lotCodes: item.ingredientLots.map((lot) => lot.lotCode),
          traceUrl: item.qrUrl!,
          qrImageDataUrl: qrImages[idx],
        })),
        pagination: page.pagination,
      };
    },

    async list(
      query: SupplierOrderListQueryDTO,
      principal: AuthPrincipal,
    ): Promise<SupplierOrderListResponseDTO> {
      const scope = supplierOrderReadScope(principal);
      const db = await databaseOperation(() => repository.connect());
      const window = listWindow(query);
      const page = await readListPage(
        () =>
          repository.listManagementDeliveries(db, {
            scope,
            skip: window.skip,
            take: window.take,
            sourceType: query.sourceType,
            status: query.status,
          }),
        query,
      );
      return {
        items: page.items.map((row) => mapSupplierOrderSummary(row, principal)),
        pagination: page.pagination,
      };
    },

    async detail(
      params: SupplierOrderDetailParamsDTO,
      principal: AuthPrincipal,
    ): Promise<SupplierOrderDetailDTO> {
      const scope = supplierOrderReadScope(principal);
      const row = await databaseOperation(async () =>
        repository.findManagementDeliveryById(
          await repository.connect(),
          scope,
          params.id,
        ),
      );
      if (!row) {
        throw new HttpError(
          404,
          "Không tìm thấy đơn giao hàng thuộc nhà cung cấp",
        );
      }
      const detail = mapSupplierOrderDetail(row, principal);
      const db = await repository.connect();
      if (repository.findDetailLots && detail.items.length > 0) {
        const lotRows = await repository.findDetailLots(
          db,
          detail.items.map((item) => item.id),
        );
        const lotsByItem = new Map<
          string,
          SupplierOrderDetailDTO["items"][number]["lots"]
        >();
        for (const lot of lotRows) {
          const list = lotsByItem.get(lot.deliveryItemId) ?? [];
          list.push({
            id: lot.id,
            lotCode: lot.lotCode,
            receivedQuantity: lot.receivedQuantity.toString(),
            unit: lot.unit,
            manufactureDate: lot.manufactureDate
              ? lot.manufactureDate.toISOString().slice(0, 10)
              : null,
            expiryDate: lot.expiryDate
              ? lot.expiryDate.toISOString().slice(0, 10)
              : null,
          });
          lotsByItem.set(lot.deliveryItemId, list);
        }
        detail.items = detail.items.map((item) => ({
          ...item,
          lots: lotsByItem.get(item.id) ?? [],
        }));
      }
      // Phần G: FE ẩn nút "Điều chỉnh khai báo" khi mẻ dùng hàng của chuyến đã vào nấu.
      detail.cookingStarted = await deliveryCookingStarted(db, params.id);
      if (row.status === "PREPARING" && row.expectedArrivalAt === null) {
        const dueAt = await repository.findDispatchDueAt(db, params.id, now());
        detail.dispatchDueAt = dueAt?.toISOString() ?? null;
      }
      if (
        row.preparationStage &&
        row.preparationStage !== "READY_TO_DISPATCH" &&
        row.status === "PREPARING"
      ) {
        // V24: NCC thấy lượng cần thêm ngay khi món đã lập mẻ, theo nguyên liệu đã sẵn sàng.
        const readiness = await supplyRoundService.deliveryTopUpStatus(
          db,
          params.id,
        );
        const ready = new Set(
          readiness
            .filter((row) => row.ready)
            .map((row) => row.ingredientEntryId),
        );
        const lots = await supplierTopUpRepository.lots(
          db,
          params.id,
          scope,
          row.preparationStage !== "TOP_UP_PENDING",
        );
        detail.topUpReadiness = readiness;
        detail.topUpLots = lots.flatMap((lot) => {
          const quantity = plannedTopUp(lot);
          const entryId = lot.DeliveryItem.ingredientEntryId;
          return quantity.gt(0) &&
            (row.preparationStage === "TOP_UP_PENDING" ||
              (entryId !== null && ready.has(entryId)))
            ? [
                {
                  ingredientLotId: lot.id,
                  lotCode: lot.lotCode,
                  unit: lot.unit,
                  sampleTopUpQuantity: quantity.toString(),
                  deliveryItemId: lot.DeliveryItem.id,
                  ingredientEntryId: entryId,
                  ingredientName:
                    lot.DeliveryItem.ingredientNameSnapshot ??
                    lot.DeliveryItem.Ingredient.name,
                  sourceFacilityName:
                    lot.DeliveryItem.sourceFacilityNameSnapshot,
                },
              ]
            : [];
        });
      }
      if (row.preparationStage) applySampleNotice(detail, row);
      return detail;
    },

    async dispatch(
      params: SupplierOrderDetailParamsDTO,
      body: DispatchSupplierOrderBodyDTO,
      principal: AuthPrincipal,
    ): Promise<SupplierOrderDetailDTO> {
      supplierOrderManagementScope(principal);
      let expectedArrivalAt = new Date(body.expectedArrivalAt);
      // Giờ giao xong do BGH cấu hình (luồng lưu mẫu); nếu có thì thay giờ NCC gửi lên.
      let derivedFromConfig = false;

      const matchesMetadata = (
        currentExpectedArrival: Date | null,
        currentPlate: string | null,
      ) =>
        currentExpectedArrival !== null &&
        currentPlate !== null &&
        currentExpectedArrival.getTime() === expectedArrivalAt.getTime() &&
        currentPlate === body.vehiclePlate;

      let proof: ProofRef | null = null;
      const result = await transaction(async (tx) => {
        proof = null;
        const continuation = await assertDeliveryContinuation(tx, principal, {
          deliveryId: params.id,
          requiredPermission: "delivery.manage",
          isReplay: (delivery) =>
            delivery.workflowVersion === 2 &&
            delivery.status !== "PREPARING" &&
            delivery.expectedArrivalAt !== null &&
            delivery.vehiclePlate !== null,
        });
        const liveScope = supplierOrderManagementScope(continuation.actor);
        const configuredDueAt = await repository.findDispatchDueAt(
          tx,
          params.id,
          now(),
        );
        derivedFromConfig = configuredDueAt !== null;
        if (configuredDueAt) expectedArrivalAt = configuredDueAt;

        if (continuation.replayed) {
          if (
            !matchesMetadata(
              continuation.delivery.expectedArrivalAt,
              continuation.delivery.vehiclePlate,
            )
          ) {
            // Khai báo đã niêm phong khi bắt đầu giao (specs/sealed-record-lock).
            throw sealedError();
          }
          const existing = await repository.findManagementDeliveryById(
            tx,
            liveScope,
            params.id,
          );
          if (!existing) {
            throw new HttpError(
              404,
              "Không tìm thấy đơn giao hàng thuộc nhà cung cấp",
            );
          }
          return mapSupplierOrderDetail(existing, continuation.actor);
        }

        if (
          continuation.delivery.workflowVersion !== 2 ||
          continuation.delivery.traceabilityVersion !== 1
        ) {
          throw new HttpError(409, "Đơn cũ không hỗ trợ bước này.");
        }
        if (continuation.delivery.status === "CANCELLED") {
          throw new HttpError(
            409,
            "Đơn giao hàng đã bị hủy trước khi bắt đầu giao",
          );
        }
        if (
          continuation.delivery.status !== "PREPARING" ||
          continuation.delivery.expectedArrivalAt !== null ||
          continuation.delivery.vehiclePlate !== null
        ) {
          throw new HttpError(
            409,
            "Đơn giao hàng không ở trạng thái đang chuẩn bị để bắt đầu giao",
          );
        }
        // Chỉ chặn ở lần bắt đầu giao đầu tiên; replay idempotent với cùng giờ đã lưu vẫn hợp lệ dù giờ đó đã qua.
        if (
          !derivedFromConfig &&
          expectedArrivalAt.getTime() <= now().getTime()
        ) {
          throw new HttpError(
            422,
            "Giờ dự kiến đến phải sau thời điểm hiện tại",
          );
        }

        const updatedCount = await repository.dispatchDelivery(tx, {
          scope: liveScope,
          deliveryId: params.id,
          expectedArrivalAt,
          vehiclePlate: body.vehiclePlate,
          driverName: body.driverName,
          driverPhone: body.driverPhone,
        });

        const current = await repository.findManagementDeliveryById(
          tx,
          liveScope,
          params.id,
        );
        if (!current) {
          throw new HttpError(
            404,
            "Không tìm thấy đơn giao hàng thuộc nhà cung cấp",
          );
        }

        if (updatedCount !== 1) {
          if (
            current.workflowVersion === 2 &&
            current.status !== "PREPARING" &&
            matchesMetadata(current.expectedArrivalAt, current.vehiclePlate)
          ) {
            return mapSupplierOrderDetail(current, continuation.actor);
          }
          if (
            current.workflowVersion !== 2 ||
            current.traceabilityVersion !== 1
          ) {
            throw new HttpError(409, "Đơn cũ không hỗ trợ bước này.");
          }
          if (
            current.status === "CANCELLED" &&
            (current.expectedArrivalAt === null ||
              current.vehiclePlate === null)
          ) {
            throw new HttpError(
              409,
              "Đơn giao hàng đã bị hủy trước khi bắt đầu giao",
            );
          }
          throw new HttpError(
            409,
            "Trạng thái đơn giao hàng đã thay đổi trong lúc xử lý",
          );
        }

        proof = await proofs.prepareDeliveryDeclared(
          tx,
          params.id,
          continuation.actor.id,
        );
        return mapSupplierOrderDetail(current, continuation.actor);
      });
      proofs.scheduleAnchor(proof);
      return result;
    },
  };
}

export const supplierOrderService = createSupplierOrderService();
export type SupplierOrderService = ReturnType<
  typeof createSupplierOrderService
>;
