import { Prisma, type PrismaClient } from "../../generated/prisma/client";
import type { AuthPrincipal } from "../../types/auth";
import {
  assertPermission,
  authorizationTransaction,
  loadPrincipal,
  withSchoolTransaction,
} from "../../utils/authorization";
import { HttpError } from "../../utils/http-error";
import {
  DELIVERY_COOKING_STARTED_MESSAGE,
  deliveryCookingStarted,
} from "../../utils/delivery-cooking";
import { formatStorageUnitLabel } from "../../utils/storage-unit-label";
import {
  auditLogService,
  type AuditEntry,
  type AuditLogWriter,
} from "../audit-log/audit-log.service";
import {
  blockchainProofService,
  type ProofRef,
} from "../blockchain-proof/blockchain-proof.service";
import {
  DRY_STOCK_INSPECTION_TIERS,
  resolveSchoolTiers,
  type DeliveryInspectionRoleCode,
} from "../../constants/delivery-inspection";
import {
  createRecordCorrectionRepository,
  type CorrectionKind,
  type CorrectionRow,
  type CorrectionScope,
  type RecordCorrectionRepository,
  type StoredChange,
} from "./record-correction.repository";
import type {
  RecordCorrectionCreateRequestDTO,
  RecordCorrectionListQueryRequestDTO,
  RecordCorrectionRecordParamsRequestDTO,
} from "./record-correction.request.dto";
import type {
  RecordCorrectionChangeResponseDTO,
  RecordCorrectionHistoryResponseDTO,
  RecordCorrectionKind,
  RecordCorrectionResponseDTO,
  RecordCorrectionStatus,
  RecordCorrectionSummaryResponseDTO,
} from "./record-correction.response.dto";
import { summaryOf } from "./record-correction.summary";
import { recordPhotoUrl, type RecordPhoto } from "../../utils/record-photo";
import {
  queueRecordCorrectionDecisionNotification,
  queueRecordCorrectionNotification,
  type CorrectionDecisionContext,
  type CorrectionNotificationTarget,
} from "./record-correction.notification";

/** Yêu cầu điều chỉnh chỉ gửi được trong 2 ngày kể từ lúc niêm phong. */
export const CORRECTION_WINDOW_DAYS = 2;
export const APPROVE_PERMISSION = "record_correction.approve";
export const SUPPLIER_REQUEST_PERMISSION =
  "supplier_delivery_correction.request";
export const SUPPLIER_APPROVE_PERMISSION =
  "supplier_delivery_correction.approve";

/** Người gửi yêu cầu cho các quy trình thuộc trường học. */
export const REQUEST_PERMISSION: Record<
  "DELIVERY_INSPECTION" | "RETAINED_SAMPLE" | "MEAL_DISTRIBUTION",
  string
> = {
  DELIVERY_INSPECTION: "delivery.inspect",
  RETAINED_SAMPLE: "retained_sample.update",
  MEAL_DISTRIBUTION: "meal_allocation.update",
};

const KIND_LABELS: Record<RecordCorrectionKind, string> = {
  DELIVERY_DECLARATION: "Khai báo giao hàng",
  DELIVERY_INSPECTION: "Duyệt hàng / Kiểm nhận",
  RETAINED_SAMPLE: "Lưu mẫu thức ăn",
  MEAL_DISTRIBUTION: "Phân bổ suất ăn",
  COOKING_BATCH: "Mẻ nấu",
};

const PROOF_KIND = {
  DELIVERY_DECLARATION: "delivery-declarations",
  DELIVERY_INSPECTION: "deliveries",
  RETAINED_SAMPLE: "retained-samples",
  MEAL_DISTRIBUTION: "meal-distributions",
  COOKING_BATCH: "cooking-batches",
} as const;

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DISTRIBUTION_ID_RE = /^\d{4}-\d{2}-\d{2}:.+$/;

const day = (value: Date | null) =>
  value ? value.toISOString().slice(0, 10) : null;
const dmy = (value: Date) =>
  new Intl.DateTimeFormat("vi-VN", {
    dateStyle: "short",
    timeZone: "Asia/Ho_Chi_Minh",
  }).format(value);
const vnDateTime = (value: Date) =>
  new Intl.DateTimeFormat("vi-VN", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: "Asia/Ho_Chi_Minh",
  }).format(value);
const amount = (value: Prisma.Decimal | string | number) =>
  new Prisma.Decimal(value).toString();
const decisionLabel = (value: string | null) =>
  value === "APPROVE"
    ? "Đạt chuẩn"
    : value === "REJECT"
      ? "Không đạt"
      : (value ?? "—");

const MIN_SAMPLE: Record<string, number> = {
  g: 100,
  gam: 100,
  gram: 100,
  ml: 150,
  "đơn vị": 1,
};

type ProofService = Pick<
  typeof blockchainProofService,
  "prepareCorrection" | "scheduleAnchor"
>;

export type RecordCorrectionNotifier = (
  tx: Prisma.TransactionClient,
  correction: RecordCorrectionResponseDTO,
  target: CorrectionNotificationTarget,
) => Promise<number>;

export type RecordCorrectionDecisionNotifier = (
  tx: Prisma.TransactionClient,
  correction: RecordCorrectionResponseDTO,
  context?: CorrectionDecisionContext,
) => Promise<number>;

export type RecordCorrectionServiceOptions = {
  repository?: RecordCorrectionRepository;
  proofs?: ProofService;
  now?: () => Date;
  audit?: AuditLogWriter;
  notify?: RecordCorrectionNotifier | null;
  notifyDecision?: RecordCorrectionDecisionNotifier | null;
};

type Tx = Prisma.TransactionClient;

function assertWithinWindow(sealedAt: Date | null, now: Date) {
  if (!sealedAt)
    throw new HttpError(409, "Bản ghi chưa có thời điểm niêm phong.");
  if (now.getTime() - sealedAt.getTime() > CORRECTION_WINDOW_DAYS * DAY_MS)
    throw new HttpError(
      409,
      `Đã quá ${CORRECTION_WINDOW_DAYS} ngày kể từ lúc niêm phong (${dmy(sealedAt)}), không gửi yêu cầu điều chỉnh được nữa.`,
    );
}

// Statuses in which a supplier may still correct the delivery declaration.
const DECLARATION_CORRECTABLE_STATUSES = new Set([
  "IN_TRANSIT",
  "ARRIVED",
  "PENDING_APPROVAL",
  "APPROVED",
  "RECEIVED",
  "REJECTED",
]);

type StepThreeLot = {
  receivedQuantity: Prisma.Decimal;
  availableQuantity: Prisma.Decimal;
  status: string;
  cookingBatchLots: unknown[];
};

// "Bước 3 đã bắt đầu": a lot of the delivery was put into a cooking batch or
// stock already left the lot. Blocked lots (rejected deliveries) hold 0 stock
// by design, so only usable lots are checked for consumption.
function stepThreeStarted(lots: StepThreeLot[]): boolean {
  return lots.some(
    (l) =>
      l.cookingBatchLots.length > 0 ||
      (l.status !== "BLOCKED" &&
        !l.availableQuantity.equals(l.receivedQuantity)),
  );
}

function assertDeclarationCorrectable(delivery: { status: string }) {
  if (!DECLARATION_CORRECTABLE_STATUSES.has(delivery.status))
    throw new HttpError(
      409,
      "Chuyến giao chưa khai báo hoặc đã hủy, không thể điều chỉnh khai báo.",
    );
  // Lô đã vào mẻ (lập mẻ) hay đã giữ kho vẫn sửa khai báo được; chỉ chặn khi mẻ đã vào nấu
  // (`deliveryCookingStarted`, specs/supply-round-qa-fixes phần G).
}

/**
 * Đổi nguồn cung chỉ được đổi sang một cơ sở khác, không tách một nguồn thành nhiều nguồn: các dòng hàng cùng
 * nguyên liệu và cùng nguồn cũ phải đổi về cùng một cơ sở (specs/supply-round-qa-fixes FR-G006).
 */
export function assertNoSourceSplit(
  items: readonly {
    id: string;
    ingredientEntryId?: string | null;
    sourceFacilityId: string | null;
    Ingredient?: { name: string } | null;
  }[],
  changes: readonly { deliveryItemId: string; sourceFacilityId?: string }[],
) {
  const next = new Map(
    changes
      .filter((change) => change.sourceFacilityId !== undefined)
      .map((change) => [change.deliveryItemId, change.sourceFacilityId!]),
  );
  const groups = new Map<string, { name: string; targets: Set<string> }>();
  for (const item of items) {
    if (!item.sourceFacilityId) continue;
    const ingredient =
      item.ingredientEntryId ?? item.Ingredient?.name ?? item.id;
    const key = `${ingredient}|${item.sourceFacilityId}`;
    const group = groups.get(key) ?? {
      name: item.Ingredient?.name ?? "nguyên liệu",
      targets: new Set<string>(),
    };
    group.targets.add(next.get(item.id) ?? item.sourceFacilityId);
    groups.set(key, group);
  }
  for (const group of groups.values())
    if (group.targets.size > 1)
      throw new HttpError(
        409,
        `Không tách một nguồn cung thành nhiều nguồn: các dòng ${group.name} cùng nguồn phải đổi sang cùng một cơ sở.`,
      );
}

async function withSupplierTransaction<T>(
  db: PrismaClient,
  principal: AuthPrincipal,
  permission: string,
  operation: (tx: Tx, actor: AuthPrincipal, supplierId: string) => Promise<T>,
): Promise<T> {
  assertPermission(principal, permission);
  if (principal.orgType !== "SUPPLIER" || !principal.supplierId)
    throw new HttpError(403, "Thao tác yêu cầu phạm vi nhà cung cấp");
  return authorizationTransaction(db, async (tx) => {
    const actor = await loadPrincipal(principal.id, tx);
    assertPermission(actor, permission);
    if (
      actor.orgType !== "SUPPLIER" ||
      !actor.supplierId ||
      actor.supplierId !== principal.supplierId
    )
      throw new HttpError(403, "Phạm vi tài khoản đã thay đổi");
    await tx.$queryRaw`SELECT id FROM foodprint.suppliers WHERE id = ${actor.supplierId}::uuid FOR UPDATE`;
    const supplier = await tx.supplier.findUnique({
      where: { id: actor.supplierId },
      select: { status: true },
    });
    if (supplier?.status !== "ACTIVE")
      throw new HttpError(409, "Nhà cung cấp không còn hoạt động");
    return operation(tx, actor, actor.supplierId);
  });
}

function recordIdOf(row: CorrectionRow): string {
  if (row.kind === "MEAL_DISTRIBUTION")
    return `${day(row.subjectDate) ?? ""}:${row.mealType ?? ""}`;
  return row.deliveryId ?? row.retainedFoodSampleId ?? row.cookingBatchId ?? "";
}

function recordLabelOf(row: CorrectionRow): string {
  if (row.kind === "DELIVERY_DECLARATION" && row.delivery)
    return `${row.delivery.deliveryNo} · ${row.delivery.School?.name ?? row.delivery.Supplier.name}`;
  if (row.delivery)
    return `${row.delivery.deliveryNo} · ${row.delivery.Supplier.name}`;
  if (row.retainedFoodSample)
    return [
      row.retainedFoodSample.CookingBatch.batchCode,
      row.retainedFoodSample.CookingBatchDish.Dish.name,
    ]
      .filter(Boolean)
      .join(" · ");
  if (row.kind === "MEAL_DISTRIBUTION")
    return `${row.mealType ?? ""} · ${row.subjectDate ? dmy(row.subjectDate) : ""}`;
  if (row.cookingBatch)
    return [
      row.cookingBatch.batchCode,
      row.cookingBatch.dishes.map((dish) => dish.Dish.name).join(", "),
    ]
      .filter(Boolean)
      .join(" · ");
  return "";
}

function sealedAtOf(row: CorrectionRow): string | null {
  if (row.kind === "DELIVERY_DECLARATION")
    return row.baseProof
      ? null
      : (row.delivery?.updatedAt?.toISOString() ?? null);
  if (row.delivery?.receivedAt) return row.delivery.receivedAt.toISOString();
  if (row.retainedFoodSample?.sampledAt)
    return row.retainedFoodSample.sampledAt.toISOString();
  if (row.cookingBatch?.completedAt)
    return row.cookingBatch.completedAt.toISOString();
  return null;
}

function storedChanges(value: Prisma.JsonValue): StoredChange[] {
  return Array.isArray(value) ? (value as unknown as StoredChange[]) : [];
}

function metaText(change: StoredChange, key: string): string | null {
  const value = change.meta?.[key];
  return typeof value === "string" && value ? value : null;
}

/**
 * Ảnh trước và sau của một thay đổi ảnh (specs/correction-photo-preview), để người duyệt nhìn
 * thấy ảnh thật. Yêu cầu gửi trước khi `meta.previousPhotoPublicId` được lưu thì tra ảnh cũ
 * theo mã băm (`legacyPhotos`).
 */
/** Link xem ảnh; lỗi cấu hình kho ảnh thì chỉ mất ảnh xem trước, không hỏng cả danh sách. */
function photoUrl(publicId: string | null): string | null {
  try {
    return recordPhotoUrl(publicId);
  } catch {
    return null;
  }
}

function withPhotoUrls(
  change: StoredChange,
  legacyPhotos?: ReadonlyMap<string, string>,
): RecordCorrectionChangeResponseDTO {
  if (change.field !== "photoHash") return change;
  const previous =
    metaText(change, "previousPhotoPublicId") ??
    (change.from ? (legacyPhotos?.get(change.from) ?? null) : null);
  return {
    ...change,
    fromPhotoUrl: change.from ? photoUrl(previous) : null,
    toPhotoUrl: change.to ? photoUrl(metaText(change, "photoPublicId")) : null,
  };
}

function toDTO(
  row: CorrectionRow,
  actor: AuthPrincipal,
  approvalBlockedReason: string | null = null,
  legacyPhotos?: ReadonlyMap<string, string>,
): RecordCorrectionResponseDTO {
  const isSupplier = row.kind === "DELIVERY_DECLARATION";
  const canApprove = isSupplier
    ? actor.permissions.includes(SUPPLIER_APPROVE_PERMISSION)
    : actor.permissions.includes(APPROVE_PERMISSION);
  const canDecide =
    row.status === "PENDING" &&
    canApprove &&
    (isSupplier || row.requestedByUserId !== actor.id);
  const canWithdraw =
    row.status === "PENDING" && row.requestedByUserId === actor.id;
  const kind = row.kind as RecordCorrectionKind;

  return {
    id: row.id,
    kind,
    kindLabel: KIND_LABELS[kind] ?? row.kind,
    recordId: recordIdOf(row),
    recordLabel: recordLabelOf(row),
    sealedAt: sealedAtOf(row),
    status: row.status as RecordCorrectionStatus,
    reason: row.reason,
    changes: storedChanges(row.changes).map((change) =>
      withPhotoUrls(change, legacyPhotos),
    ),
    requestedBy: row.requestedBy,
    requestedAt: row.requestedAt.toISOString(),
    decidedBy: row.decidedBy,
    decidedAt: row.decidedAt ? row.decidedAt.toISOString() : null,
    decisionNote: row.decisionNote,
    baseProof: row.baseProof,
    newProof: row.newProof
      ? {
          id: row.newProof.id,
          version: row.newProof.version,
          transactionStatus: row.newProof.transactionStatus,
          transactionHash: row.newProof.transactionHash,
        }
      : null,
    approvalBlockedReason,
    allowedActions: [
      ...(canDecide && !approvalBlockedReason ? (["APPROVE"] as const) : []),
      ...(canDecide ? (["REJECT"] as const) : []),
      ...(canWithdraw ? (["WITHDRAW"] as const) : []),
    ],
  };
}

function auditOf(
  row: CorrectionRow,
  action: "SUBMIT" | "APPROVE" | "REJECT" | "WITHDRAW",
  verb: string,
  reason: string | null,
): AuditEntry {
  const label = recordLabelOf(row);
  const entityCode =
    row.delivery?.deliveryNo ??
    row.retainedFoodSample?.CookingBatch.batchCode ??
    row.cookingBatch?.batchCode ??
    (row.kind === "MEAL_DISTRIBUTION"
      ? `${day(row.subjectDate) ?? ""}:${row.mealType ?? ""}`
      : null);
  return {
    action,
    entityType: "RECORD_CORRECTION",
    entityId: row.id,
    entityCode,
    summary: `${verb} điều chỉnh ${KIND_LABELS[row.kind as RecordCorrectionKind] ?? row.kind}: ${label}`,
    changes: storedChanges(row.changes).map((change) => ({
      field: `${change.label}:${change.field}`,
      label: `${change.label} · ${change.fieldLabel}`,
      before: change.fromDisplay ?? change.from,
      after: change.toDisplay ?? change.to,
    })),
    reason,
    // Gửi, duyệt, từ chối, rút của cùng một yêu cầu nối với nhau ("Cùng hồ sơ").
    correlationId: row.id,
  };
}

function scopeOf(principal: AuthPrincipal): CorrectionScope {
  if (principal.orgType === "SUPPLIER" && principal.supplierId)
    return { supplierId: principal.supplierId };
  if (principal.orgType === "SCHOOL" && principal.schoolId)
    return { schoolId: principal.schoolId };
  throw new HttpError(
    403,
    "Thao tác yêu cầu phạm vi trường học hoặc nhà cung cấp",
  );
}

function assertRecordIdFormat(kind: RecordCorrectionKind, recordId: string) {
  if (kind === "MEAL_DISTRIBUTION") {
    if (!DISTRIBUTION_ID_RE.test(recordId))
      throw new HttpError(
        400,
        "Mã phân bổ bữa ăn phải có dạng YYYY-MM-DD:MEAL",
      );
    return;
  }
  if (!UUID_RE.test(recordId))
    throw new HttpError(400, "Mã bản ghi phải là UUID hợp lệ");
}

export function createRecordCorrectionService(
  options: RecordCorrectionServiceOptions = {},
) {
  const repository = options.repository ?? createRecordCorrectionRepository();
  const proofs = options.proofs ?? blockchainProofService;
  const now = options.now ?? (() => new Date());
  const audit = options.audit ?? auditLogService;
  const notify =
    options.notify === undefined
      ? options.repository
        ? null
        : queueRecordCorrectionNotification
      : options.notify;
  const notifyDecision =
    options.notifyDecision === undefined
      ? options.repository
        ? null
        : queueRecordCorrectionDecisionNotification
      : options.notifyDecision;

  /**
   * Mốc bắt đầu thời hạn điều chỉnh của bản ghi, cùng cách tính lúc gửi yêu cầu;
   * `null` khi không xác định được (email từ chối khi đó chỉ nói chung "trong thời hạn").
   */
  async function correctionWindowStart(
    tx: Tx,
    row: CorrectionRow,
    schoolId: string,
  ): Promise<Date | null> {
    if (row.kind === "RETAINED_SAMPLE")
      return row.retainedFoodSample?.sampledAt ?? null;
    if (row.kind === "COOKING_BATCH")
      return row.cookingBatch?.completedAt ?? null;
    if (row.kind === "DELIVERY_INSPECTION")
      return row.delivery?.receivedAt ?? null;
    if (row.kind === "MEAL_DISTRIBUTION" && row.subjectDate && row.mealType) {
      const data = await repository.readMealDistribution(
        tx,
        schoolId,
        row.subjectDate,
        row.mealType,
      );
      return (
        data.allocations
          .map((a) => a.distributedAt)
          .filter((d): d is Date => d !== null)
          .sort((a, b) => a.getTime() - b.getTime())[0] ?? null
      );
    }
    return null;
  }

  async function rejectContext(
    tx: Tx,
    row: CorrectionRow,
    schoolId: string,
  ): Promise<CorrectionDecisionContext> {
    const start = await correctionWindowStart(tx, row, schoolId);
    return {
      resubmitUntil: start
        ? new Date(start.getTime() + CORRECTION_WINDOW_DAYS * DAY_MS)
        : null,
      now: now(),
    };
  }

  type DeclarationDelivery = NonNullable<
    Awaited<ReturnType<RecordCorrectionRepository["readDeliveryForSupplier"]>>
  >;
  type InspectionDelivery = NonNullable<
    Awaited<ReturnType<RecordCorrectionRepository["readDeliveryForInspection"]>>
  >;
  type SampleRecord = NonNullable<
    Awaited<ReturnType<RecordCorrectionRepository["readSample"]>>
  >;
  type MealDistributionData = Awaited<
    ReturnType<RecordCorrectionRepository["readMealDistribution"]>
  >;

  async function buildDeclarationChanges(
    tx: Tx,
    supplierId: string,
    delivery: DeclarationDelivery,
    input: Extract<
      RecordCorrectionCreateRequestDTO,
      { kind: "DELIVERY_DECLARATION" }
    >,
  ): Promise<StoredChange[]> {
    assertNoSourceSplit(delivery.deliveryItems, input.items ?? []);
    const changes: StoredChange[] = [];
    if (
      input.vehiclePlate !== undefined &&
      input.vehiclePlate !== (delivery.vehiclePlate ?? null)
    ) {
      changes.push({
        target: {},
        label: delivery.deliveryNo,
        dishName: null,
        field: "vehiclePlate",
        fieldLabel: "Biển số xe",
        from: delivery.vehiclePlate ?? null,
        to: input.vehiclePlate,
        unit: null,
      });
    }
    if (
      input.driverName !== undefined &&
      input.driverName !== (delivery.driverName ?? null)
    ) {
      changes.push({
        target: {},
        label: delivery.deliveryNo,
        dishName: null,
        field: "driverName",
        fieldLabel: "Tài xế",
        from: delivery.driverName ?? null,
        to: input.driverName,
        unit: null,
      });
    }
    if (
      input.driverPhone !== undefined &&
      input.driverPhone !== (delivery.driverPhone ?? null)
    ) {
      changes.push({
        target: {},
        label: delivery.deliveryNo,
        dishName: null,
        field: "driverPhone",
        fieldLabel: "SĐT tài xế",
        from: delivery.driverPhone ?? null,
        to: input.driverPhone,
        unit: null,
      });
    }

    const itemById = new Map(delivery.deliveryItems.map((i) => [i.id, i]));
    const facilityIds = [
      ...new Set(
        (input.items ?? [])
          .map((i) => i.sourceFacilityId)
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    const facilityRows = facilityIds.length
      ? await repository.findSupplierFacilities(tx, supplierId, facilityIds)
      : [];
    const facilities = new Map(facilityRows.map((f) => [f.id, f]));
    for (const id of facilityIds) {
      const f = facilities.get(id);
      if (!f) throw new HttpError(404, "Không tìm thấy cơ sở nguồn cung.");
      if (f.status !== "ACTIVE")
        throw new HttpError(409, `Cơ sở "${f.name}" đang ngừng hoạt động.`);
    }

    const seenItems = new Set<string>();
    const seenLots = new Set<string>();
    for (const itemInput of input.items ?? []) {
      if (seenItems.has(itemInput.deliveryItemId))
        throw new HttpError(400, "Dòng hàng xuất hiện hai lần.");
      seenItems.add(itemInput.deliveryItemId);
      const item = itemById.get(itemInput.deliveryItemId);
      if (!item)
        throw new HttpError(400, "Dòng hàng không thuộc chuyến giao này.");

      if (
        itemInput.sourceFacilityId !== undefined &&
        itemInput.sourceFacilityId !== (item.sourceFacilityId ?? null)
      ) {
        const nextFacility = facilities.get(itemInput.sourceFacilityId)!;
        changes.push({
          target: { deliveryItemId: item.id },
          label: item.Ingredient.name,
          dishName: null,
          field: "sourceFacilityId",
          fieldLabel: "Cơ sở nguồn cung",
          from: item.sourceFacilityId ?? null,
          to: itemInput.sourceFacilityId,
          fromDisplay: item.SourceFacility?.name ?? "—",
          toDisplay: nextFacility.name,
          unit: null,
        });
      }

      const lotById = new Map(item.ingredientLots.map((l) => [l.id, l]));
      for (const lotInput of itemInput.lots ?? []) {
        if (seenLots.has(lotInput.lotId))
          throw new HttpError(400, "Lô hàng xuất hiện hai lần.");
        seenLots.add(lotInput.lotId);
        const lot = lotById.get(lotInput.lotId);
        if (!lot)
          throw new HttpError(400, "Lô hàng không thuộc dòng giao này.");
        const label = `${lot.lotCode} · ${item.Ingredient.name}`;

        if (
          lotInput.lotCode !== undefined &&
          lotInput.lotCode !== lot.lotCode
        ) {
          changes.push({
            target: { deliveryItemId: item.id, lotId: lot.id },
            label,
            dishName: null,
            field: "lotCode",
            fieldLabel: "Mã lô",
            from: lot.lotCode,
            to: lotInput.lotCode,
            unit: null,
          });
        }
        const mfg =
          lotInput.manufactureDate === undefined
            ? day(lot.manufactureDate)
            : lotInput.manufactureDate;
        const exp =
          lotInput.expiryDate === undefined
            ? day(lot.expiryDate)
            : lotInput.expiryDate;
        if (mfg && exp && mfg > exp)
          throw new HttpError(
            400,
            `Lô ${lot.lotCode}: hạn sử dụng phải từ ngày sản xuất trở đi.`,
          );
        if (
          lotInput.manufactureDate !== undefined &&
          lotInput.manufactureDate !== day(lot.manufactureDate)
        ) {
          changes.push({
            target: { deliveryItemId: item.id, lotId: lot.id },
            label,
            dishName: null,
            field: "manufactureDate",
            fieldLabel: "Ngày sản xuất",
            from: day(lot.manufactureDate),
            to: lotInput.manufactureDate,
            unit: null,
          });
        }
        if (
          lotInput.expiryDate !== undefined &&
          lotInput.expiryDate !== day(lot.expiryDate)
        ) {
          changes.push({
            target: { deliveryItemId: item.id, lotId: lot.id },
            label,
            dishName: null,
            field: "expiryDate",
            fieldLabel: "Hạn sử dụng",
            from: day(lot.expiryDate),
            to: lotInput.expiryDate,
            unit: null,
          });
        }
      }
    }
    return changes;
  }

  async function resolvePrimaryInspectionActor(
    tx: Tx,
    schoolId: string,
    delivery: InspectionDelivery,
    actorRole: string,
  ) {
    const isDryOnly = delivery.deliveryItems.every(
      (item) =>
        (item.IngredientEntry?.handlingType ??
          item.SupplyRequestItem?.IngredientEntry?.handlingType ??
          "DIRECT_USE") === "DRY_STOCK",
    );
    const tierRows = await repository.findSchoolInspectionTiers(tx, schoolId);
    const tiers = isDryOnly
      ? DRY_STOCK_INSPECTION_TIERS
      : resolveSchoolTiers(tierRows);
    const primaryRole = (
      Object.keys(tiers) as DeliveryInspectionRoleCode[]
    ).find((role) => tiers[role] === "PRIMARY");
    if (!primaryRole || actorRole !== primaryRole)
      throw new HttpError(
        403,
        "Chỉ người duyệt chính được gửi yêu cầu duyệt lại kiểm nhận.",
      );
    const approval = delivery.deliveryApprovals.find(
      (row) => row.Role.code === primaryRole,
    );
    if (!approval)
      throw new HttpError(
        409,
        "Chưa tìm thấy chữ ký kiểm nhận của người duyệt chính.",
      );
    return { approval, primaryTier: tiers[primaryRole] };
  }

  function assertInspectionCorrectable(
    delivery: InspectionDelivery,
    nextDecision: "APPROVE" | "REJECT",
  ) {
    if (delivery.status !== "RECEIVED" && delivery.status !== "REJECTED")
      throw new HttpError(
        409,
        "Phiếu chưa hoàn tất kiểm nhận, hãy thao tác trực tiếp trên phiếu.",
      );
    // Đạt -> Không đạt chỉ khi bước 3 chưa bắt đầu; Không đạt -> Đạt lúc nào
    // cũng được (lô bị chặn chưa từng vào mẻ nấu).
    if (
      delivery.status === "RECEIVED" &&
      nextDecision === "REJECT" &&
      stepThreeStarted(delivery.deliveryItems.flatMap((i) => i.ingredientLots))
    )
      throw new HttpError(
        409,
        "Lô hàng của phiếu đã xuất nấu hoặc đã sử dụng, không thể duyệt lại.",
      );
  }

  function buildInspectionChanges(
    delivery: InspectionDelivery,
    approval: InspectionDelivery["deliveryApprovals"][number],
    input: Extract<
      RecordCorrectionCreateRequestDTO,
      { kind: "DELIVERY_INSPECTION" }
    >,
    photo: RecordPhoto | null,
  ): StoredChange[] {
    const changes: StoredChange[] = [];
    if (input.decision !== approval.decision) {
      changes.push({
        target: { roleId: approval.roleId },
        label: delivery.deliveryNo,
        dishName: null,
        field: "decision",
        fieldLabel: "Quyết định kiểm nhận",
        from: approval.decision,
        to: input.decision,
        fromDisplay: decisionLabel(approval.decision),
        toDisplay: decisionLabel(input.decision),
        unit: null,
      });
    }
    const nextNote =
      input.inspectionNote === undefined
        ? (approval.reason ?? null)
        : input.inspectionNote || null;
    if (nextNote !== (approval.reason ?? null)) {
      changes.push({
        target: { roleId: approval.roleId },
        label: delivery.deliveryNo,
        dishName: null,
        field: "inspectionNote",
        fieldLabel: "Ghi chú kiểm nhận",
        from: approval.reason ?? null,
        to: nextNote,
        unit: null,
      });
    }
    const keepPhoto = input.keepExistingPhoto !== false;
    const nextPhotoHash = photo
      ? photo.photoHash
      : keepPhoto
        ? (approval.photoHash ?? null)
        : null;
    const nextPhotoPublicId = photo
      ? photo.photoPublicId
      : keepPhoto
        ? (approval.photoPublicId ?? null)
        : null;
    if (input.decision === "APPROVE" && !nextPhotoPublicId)
      throw new HttpError(400, "Người duyệt chính phải kèm ảnh nguyên liệu.");
    if (
      photo ||
      (!keepPhoto && (approval.photoHash || approval.photoPublicId))
    ) {
      changes.push({
        target: { roleId: approval.roleId },
        label: delivery.deliveryNo,
        dishName: null,
        field: "photoHash",
        fieldLabel: "Ảnh kiểm nhận",
        from: approval.photoHash ?? approval.photoPublicId ?? null,
        to: nextPhotoHash,
        fromDisplay: approval.photoPublicId ? "Ảnh hiện tại" : "Không có ảnh",
        toDisplay: photo
          ? "Ảnh mới đính kèm"
          : nextPhotoPublicId
            ? "Ảnh hiện tại"
            : "Xoá ảnh",
        unit: null,
        meta: {
          photoPublicId: nextPhotoPublicId,
          photoHash: nextPhotoHash,
          previousPhotoPublicId: approval.photoPublicId ?? null,
        },
      });
    }
    return changes;
  }

  async function buildSampleChanges(
    tx: Tx,
    schoolId: string,
    sample: SampleRecord,
    input: Extract<
      RecordCorrectionCreateRequestDTO,
      { kind: "RETAINED_SAMPLE" }
    >,
    photo: RecordPhoto | null,
  ): Promise<StoredChange[]> {
    const changes: StoredChange[] = [];
    const label = `${sample.CookingBatch.batchCode} · ${sample.CookingBatchDish.Dish.name}`;
    const targetUnitId = input.storageUnitId ?? sample.storageUnitId;
    if (!targetUnitId) throw new HttpError(400, "Thiếu thông tin tủ lưu mẫu.");

    const unit = await repository.readStorageUnit(tx, targetUnitId, schoolId);
    if (!unit) throw new HttpError(404, "Không tìm thấy tủ lưu mẫu.");
    if (unit.status !== "ACTIVE")
      throw new HttpError(
        409,
        `${formatStorageUnitLabel(unit.name)} không còn hoạt động.`,
      );

    const curCompartment = sample.storageLocation?.includes(" – ")
      ? sample.storageLocation.split(" – ").pop()!
      : (sample.storageLocation ?? "");
    const nextCompartment = input.storageLocation ?? curCompartment;
    const compartmentNum = Number(nextCompartment.slice(5));
    if (
      !Number.isSafeInteger(compartmentNum) ||
      compartmentNum < 1 ||
      compartmentNum > unit.compartmentCount ||
      nextCompartment !== `Ngăn ${compartmentNum}`
    ) {
      throw new HttpError(
        422,
        `${formatStorageUnitLabel(unit.name)} không có ${nextCompartment || "ngăn này"}.`,
      );
    }

    const unitChanged = targetUnitId !== sample.storageUnitId;
    const compartmentChanged = nextCompartment !== curCompartment;
    if (unitChanged) {
      const stored = Math.max(
        unit.currentUsage,
        await repository.countStoredInUnit(tx, unit.id),
      );
      if (stored >= unit.capacity)
        throw new HttpError(
          409,
          `${formatStorageUnitLabel(unit.name)} đã đầy (${stored}/${unit.capacity} mẫu).`,
        );
    }
    if (unitChanged || compartmentChanged) {
      const occupied = await repository.findStoredInCompartment(
        tx,
        unit.id,
        nextCompartment,
        sample.id,
      );
      if (occupied)
        throw new HttpError(
          409,
          `${unit.name} – ${nextCompartment} đang có mẫu khác.`,
        );
    }

    if (unitChanged) {
      changes.push({
        target: { storageUnitId: targetUnitId },
        label,
        dishName: sample.CookingBatchDish.Dish.name,
        field: "storageUnitId",
        fieldLabel: "Tủ lưu mẫu",
        from: sample.storageUnitId,
        to: targetUnitId,
        fromDisplay: sample.storageUnit?.name ?? "—",
        toDisplay: unit.name,
        unit: null,
      });
    }
    const nextFullLoc = `${unit.name} – ${nextCompartment}`;
    if (unitChanged || compartmentChanged) {
      changes.push({
        target: { storageUnitId: targetUnitId },
        label,
        dishName: sample.CookingBatchDish.Dish.name,
        field: "storageLocation",
        fieldLabel: "Ngăn lưu mẫu",
        from: sample.storageLocation,
        to: nextFullLoc,
        unit: null,
      });
    }

    if (input.quantity !== undefined) {
      const nextQty = new Prisma.Decimal(input.quantity);
      const unitName = (sample.unit ?? "").toLowerCase();
      const min = MIN_SAMPLE[unitName] ?? 1;
      if (nextQty.lt(min))
        throw new HttpError(
          400,
          `Lượng mẫu tối thiểu là ${min} ${sample.unit ?? ""}`.trim(),
        );
      const curQty = sample.quantity ? amount(sample.quantity) : null;
      if (amount(nextQty) !== curQty) {
        changes.push({
          target: {},
          label,
          dishName: sample.CookingBatchDish.Dish.name,
          field: "quantity",
          fieldLabel: "Lượng mẫu",
          from: curQty,
          to: amount(nextQty),
          unit: sample.unit,
        });
      }
    }

    if (input.sampledAt !== undefined) {
      const nextAt = new Date(input.sampledAt);
      if (
        sample.CookingBatch.completedAt &&
        (+nextAt <
          Math.floor(+sample.CookingBatch.completedAt / MINUTE_MS) *
            MINUTE_MS ||
          +nextAt > +now())
      ) {
        throw new HttpError(
          422,
          "Thời điểm lấy mẫu phải từ lúc hoàn thành mẻ đến hiện tại.",
        );
      }
      if (+nextAt !== +sample.sampledAt) {
        changes.push({
          target: {},
          label,
          dishName: sample.CookingBatchDish.Dish.name,
          field: "sampledAt",
          fieldLabel: "Thời điểm lấy mẫu",
          from: sample.sampledAt.toISOString(),
          to: nextAt.toISOString(),
          fromDisplay: vnDateTime(sample.sampledAt),
          toDisplay: vnDateTime(nextAt),
          unit: null,
        });
      }
    }

    if (photo && photo.photoHash !== sample.photoHash) {
      changes.push({
        target: {},
        label,
        dishName: sample.CookingBatchDish.Dish.name,
        field: "photoHash",
        fieldLabel: "Ảnh mẫu lưu",
        from: sample.photoHash ?? sample.photoPublicId ?? null,
        to: photo.photoHash,
        fromDisplay: sample.photoPublicId ? "Ảnh hiện tại" : "Không có ảnh",
        toDisplay: "Ảnh mới đính kèm",
        unit: null,
        meta: {
          photoPublicId: photo.photoPublicId,
          photoHash: photo.photoHash,
          previousPhotoPublicId: sample.photoPublicId ?? null,
        },
      });
    }

    return changes;
  }

  function validateAndBuildAllocationChanges(
    data: MealDistributionData,
    input: Extract<
      RecordCorrectionCreateRequestDTO,
      { kind: "MEAL_DISTRIBUTION" }
    >,
  ): { changes: StoredChange[]; sealedAt: Date | null } {
    const allocById = new Map(data.allocations.map((a) => [a.id, a]));
    const batchById = new Map(data.cookingBatches.map((b) => [b.id, b]));

    const earliestDistributed =
      data.allocations
        .map((a) => a.distributedAt)
        .filter((d): d is Date => d !== null)
        .sort((a, b) => a.getTime() - b.getTime())[0] ?? null;
    if (!earliestDistributed)
      throw new HttpError(
        409,
        "Bữa ăn chưa bàn giao, hãy sửa trực tiếp ở màn phân bổ.",
      );

    const seenAlloc = new Set<string>();
    const overrideByAlloc = new Map<
      string,
      { cookingBatchId: string; dishId: string; allocatedPortions: number }[]
    >();
    const allergyByClass = new Map<string, Set<string>>();
    for (const row of data.classAllergies) {
      const set = allergyByClass.get(row.classId) ?? new Set<string>();
      set.add(row.ingredientId);
      allergyByClass.set(row.classId, set);
    }

    for (const entry of input.allocations) {
      if (seenAlloc.has(entry.mealAllocationId))
        throw new HttpError(400, "Lớp xuất hiện hai lần trong yêu cầu.");
      seenAlloc.add(entry.mealAllocationId);
      const alloc = allocById.get(entry.mealAllocationId);
      if (!alloc)
        throw new HttpError(
          400,
          "Phân bổ của lớp không thuộc bữa và ngày đã chọn.",
        );
      if (alloc.status === "FINALIZED")
        throw new HttpError(
          409,
          `Lớp ${alloc.DailyMealPortion.Class.name} đã xác nhận nhận suất, không thể điều chỉnh.`,
        );
      if (alloc.status !== "DISTRIBUTED")
        throw new HttpError(
          409,
          `Phân bổ lớp ${alloc.DailyMealPortion.Class.name} chưa ở trạng thái đã bàn giao.`,
        );
      if (alloc.DailyMealPortion.mealComplaints.length > 0)
        throw new HttpError(
          409,
          `Lớp ${alloc.DailyMealPortion.Class.name} đã phát sinh khiếu nại suất ăn, không thể điều chỉnh.`,
        );

      const seenPair = new Set<string>();
      const dishTotals = new Map<string, number>();
      const classAllergySet =
        allergyByClass.get(alloc.DailyMealPortion.classId) ?? new Set<string>();
      const avoidedIngredients = new Set(
        alloc.DailyMealPortion.portionGroups.flatMap((pg) =>
          pg.portionGroup.avoidances.map((a) => a.ingredientEntry.ingredientId),
        ),
      );

      for (const b of entry.batches) {
        const pair = `${b.cookingBatchId}:${b.dishId}`;
        if (seenPair.has(pair))
          throw new HttpError(400, "Mẻ và món bị trùng trong cùng một lớp.");
        seenPair.add(pair);
        const batch = batchById.get(b.cookingBatchId);
        if (!batch || batch.status !== "COMPLETED")
          throw new HttpError(
            409,
            "Mẻ nấu không thuộc bữa/ngày này hoặc chưa hoàn thành.",
          );
        const dishEntry = batch.dishes.find((d) => d.dishId === b.dishId);
        if (!dishEntry)
          throw new HttpError(
            400,
            `Mẻ ${batch.batchCode} không chứa món đã chọn.`,
          );
        const weeklyMenu = batch.MenuDay?.WeeklyMenu;
        const allowedGrades =
          weeklyMenu && !weeklyMenu.isSchoolWide
            ? weeklyMenu.grades.map((g) => g.gradeId)
            : [];
        if (
          allowedGrades.length > 0 &&
          alloc.DailyMealPortion.Class.gradeId &&
          !allowedGrades.includes(alloc.DailyMealPortion.Class.gradeId)
        ) {
          throw new HttpError(
            409,
            `Mẻ ${batch.batchCode} không thuộc khối của lớp ${alloc.DailyMealPortion.Class.name}.`,
          );
        }
        const batchIngIds = batch.cookingBatchLots
          .filter((l) => l.dishId === b.dishId)
          .map((l) => l.IngredientLot.DeliveryItem.ingredientId);
        if (
          batchIngIds.some(
            (ingId) =>
              classAllergySet.has(ingId) && !avoidedIngredients.has(ingId),
          )
        ) {
          throw new HttpError(
            409,
            `Mẻ ${batch.batchCode} chứa nguyên liệu gây dị ứng cho lớp ${alloc.DailyMealPortion.Class.name}.`,
          );
        }

        dishTotals.set(
          b.dishId,
          Math.round(
            ((dishTotals.get(b.dishId) ?? 0) + b.allocatedPortions) * 100,
          ) / 100,
        );
      }

      for (const [dishId, total] of dishTotals) {
        if (Math.abs(total - alloc.DailyMealPortion.totalPortions) > 0.01)
          throw new HttpError(
            409,
            `Tổng suất phân bổ cho lớp ${alloc.DailyMealPortion.Class.name} (món ${dishId.slice(0, 8)}) phải bằng ${alloc.DailyMealPortion.totalPortions} suất.`,
          );
      }
      overrideByAlloc.set(entry.mealAllocationId, entry.batches);
    }

    // Kiểm tra tổng suất sử dụng của từng (mẻ, món) trên toàn bữa không vượt công suất mẻ.
    const usedPerBatchDish = new Map<string, number>();
    for (const alloc of data.allocations) {
      const rows =
        overrideByAlloc.get(alloc.id) ??
        alloc.mealAllocationBatches.map((b) => ({
          cookingBatchId: b.cookingBatchId,
          dishId: b.dishId,
          allocatedPortions: Number(b.allocatedPortions),
        }));
      for (const row of rows) {
        const key = `${row.cookingBatchId}:${row.dishId}`;
        usedPerBatchDish.set(
          key,
          Math.round(
            ((usedPerBatchDish.get(key) ?? 0) + row.allocatedPortions) * 100,
          ) / 100,
        );
      }
    }
    for (const [key, totalUsed] of usedPerBatchDish) {
      const [bId, dId] = key.split(":");
      const batch = batchById.get(bId);
      const dish = batch?.dishes.find((d) => d.dishId === dId);
      const cap = Number(dish?.plannedPortions ?? batch?.plannedPortions ?? 0);
      if (totalUsed - cap > 0.01)
        throw new HttpError(
          409,
          `Mẻ ${batch?.batchCode ?? bId} (${dish?.Dish.name ?? dId}) chỉ nấu ${cap} suất, không đủ phân bổ ${totalUsed} suất.`,
        );
    }

    const formatBatches = (
      rows: {
        cookingBatchId: string;
        dishId: string;
        allocatedPortions: number;
      }[],
    ) =>
      [...rows]
        .sort((a, b) =>
          `${a.cookingBatchId}:${a.dishId}`.localeCompare(
            `${b.cookingBatchId}:${b.dishId}`,
          ),
        )
        .map((r) => {
          const b = batchById.get(r.cookingBatchId);
          const d = b?.dishes.find((x) => x.dishId === r.dishId);
          return `${b?.batchCode ?? r.cookingBatchId} (${d?.Dish.name ?? r.dishId}: ${r.allocatedPortions})`;
        })
        .join(", ");

    const canonicalBatches = (
      rows: {
        cookingBatchId: string;
        dishId: string;
        allocatedPortions: number;
      }[],
    ) =>
      JSON.stringify(
        [...rows]
          .map((r) => ({
            cookingBatchId: r.cookingBatchId,
            dishId: r.dishId,
            allocatedPortions: Number(r.allocatedPortions),
          }))
          .sort((a, b) =>
            `${a.cookingBatchId}:${a.dishId}`.localeCompare(
              `${b.cookingBatchId}:${b.dishId}`,
            ),
          ),
      );

    const changes: StoredChange[] = [];
    for (const entry of input.allocations) {
      const alloc = allocById.get(entry.mealAllocationId)!;
      const beforeRows = alloc.mealAllocationBatches.map((b) => ({
        cookingBatchId: b.cookingBatchId,
        dishId: b.dishId,
        allocatedPortions: Number(b.allocatedPortions),
      }));
      const beforeCanonical = canonicalBatches(beforeRows);
      const afterCanonical = canonicalBatches(entry.batches);
      if (beforeCanonical !== afterCanonical) {
        changes.push({
          target: { mealAllocationId: alloc.id },
          label: `Lớp ${alloc.DailyMealPortion.Class.name}`,
          dishName: null,
          field: "mealAllocation",
          fieldLabel: "Phân bổ suất theo mẻ",
          from: beforeCanonical,
          to: afterCanonical,
          fromDisplay: formatBatches(beforeRows),
          toDisplay: formatBatches(entry.batches),
          unit: "suất",
          meta: {
            batches: entry.batches,
          },
        });
      }
    }
    return { changes, sealedAt: earliestDistributed };
  }

  type Reader = Parameters<RecordCorrectionRepository["find"]>[0];

  /**
   * Checks a pending NCC declaration correction can still be approved and returns the
   * write that applies it. Throws the reason it cannot. `lock` is false for the read-only
   * check behind `approvalBlockedReason`.
   */
  async function planSupplierApproval(
    db: Reader,
    row: CorrectionRow,
    supplierId: string,
    lock: boolean,
  ): Promise<() => Promise<unknown>> {
    if (row.kind !== "DELIVERY_DECLARATION")
      throw new HttpError(403, "Không có quyền duyệt loại yêu cầu này.");
    const recordId = recordIdOf(row);
    if (lock) await repository.lockDelivery(db, recordId);
    const delivery = await repository.readDeliveryForSupplier(
      db,
      recordId,
      supplierId,
    );
    if (!delivery) throw new HttpError(404, "Không tìm thấy chuyến giao.");
    assertDeclarationCorrectable(delivery);
    // Duyệt yêu cầu của nhân viên cũng chặn khi mẻ đã vào nấu (phần G).
    if (await deliveryCookingStarted(db, recordId))
      throw new HttpError(409, DELIVERY_COOKING_STARTED_MESSAGE);
    const latest = await repository.latestProof(
      db,
      "DELIVERY_DECLARATION",
      recordId,
    );
    if ((latest?.id ?? null) !== (row.baseProof?.id ?? null))
      throw new HttpError(
        409,
        "Bản ghi đã có phiên bản mới từ lúc gửi yêu cầu. Từ chối yêu cầu này và gửi yêu cầu mới.",
      );
    const changes = storedChanges(row.changes);
    // Re-verify live values haven't drifted
    const itemById = new Map(delivery.deliveryItems.map((i) => [i.id, i]));
    for (const c of changes) {
      if (
        c.field === "vehiclePlate" &&
        (delivery.vehiclePlate ?? null) !== c.from
      )
        throw new HttpError(409, "Bản ghi đã thay đổi từ lúc gửi yêu cầu.");
      if (c.field === "driverName" && (delivery.driverName ?? null) !== c.from)
        throw new HttpError(409, "Bản ghi đã thay đổi từ lúc gửi yêu cầu.");
      if (
        c.field === "driverPhone" &&
        (delivery.driverPhone ?? null) !== c.from
      )
        throw new HttpError(409, "Bản ghi đã thay đổi từ lúc gửi yêu cầu.");
      if (c.field === "sourceFacilityId") {
        const item = itemById.get(c.target.deliveryItemId ?? "");
        if (!item || (item.sourceFacilityId ?? null) !== c.from)
          throw new HttpError(409, "Bản ghi đã thay đổi từ lúc gửi yêu cầu.");
      }
      if (c.target.lotId) {
        const item = itemById.get(c.target.deliveryItemId ?? "");
        const lot = item?.ingredientLots.find((l) => l.id === c.target.lotId);
        if (!lot) throw new HttpError(409, "Lô không còn tồn tại.");
        if (c.field === "lotCode" && lot.lotCode !== c.from)
          throw new HttpError(409, "Bản ghi đã thay đổi từ lúc gửi yêu cầu.");
        if (c.field === "receivedQuantity")
          throw new HttpError(
            409,
            "Không còn điều chỉnh số lượng giao qua yêu cầu điều chỉnh. Từ chối yêu cầu này; sai số lượng xử lý bằng từ chối nguyên liệu khi kiểm nhận.",
          );
        if (
          c.field === "manufactureDate" &&
          day(lot.manufactureDate) !== c.from
        )
          throw new HttpError(409, "Bản ghi đã thay đổi từ lúc gửi yêu cầu.");
        if (c.field === "expiryDate" && day(lot.expiryDate) !== c.from)
          throw new HttpError(409, "Bản ghi đã thay đổi từ lúc gửi yêu cầu.");
      }
    }
    return () => repository.applyDeclaration(db, delivery.id, changes);
  }

  /** School side of `planSupplierApproval`: checks, then returns the write. */
  async function planSchoolApproval(
    db: Reader,
    row: CorrectionRow,
    schoolId: string,
    lock: boolean,
  ): Promise<(actorId: string) => Promise<unknown>> {
    const kind = row.kind as RecordCorrectionKind;
    if (kind === "COOKING_BATCH" || kind === "DELIVERY_DECLARATION")
      throw new HttpError(409, "Loại điều chỉnh này không còn được duyệt.");
    const recordId = recordIdOf(row);
    const latest = await repository.latestProof(db, kind, recordId, schoolId);
    if ((latest?.id ?? null) !== (row.baseProof?.id ?? null))
      throw new HttpError(
        409,
        "Bản ghi đã có phiên bản mới từ lúc gửi yêu cầu. Từ chối yêu cầu này và gửi yêu cầu mới.",
      );
    const changes = storedChanges(row.changes);
    const stale = () =>
      new HttpError(
        409,
        "Bản ghi đã thay đổi từ lúc gửi yêu cầu. Từ chối yêu cầu này và gửi yêu cầu mới.",
      );

    if (kind === "DELIVERY_INSPECTION") {
      if (lock) await repository.lockDelivery(db, recordId);
      const delivery = await repository.readDeliveryForInspection(
        db,
        recordId,
        schoolId,
      );
      if (!delivery) throw stale();
      const roleId = changes[0]?.target.roleId;
      const approval = delivery.deliveryApprovals.find(
        (a) => a.roleId === roleId,
      );
      if (!approval) throw stale();

      const decisionChange = changes.find((c) => c.field === "decision");
      const noteChange = changes.find((c) => c.field === "inspectionNote");
      const photoChange = changes.find((c) => c.field === "photoHash");

      if (decisionChange && approval.decision !== decisionChange.from)
        throw stale();
      if (noteChange && (approval.reason ?? null) !== noteChange.from)
        throw stale();
      if (
        photoChange &&
        (approval.photoHash ?? approval.photoPublicId ?? null) !==
          photoChange.from
      )
        throw stale();

      const nextDecision = (decisionChange?.to ?? approval.decision) as
        "APPROVE" | "REJECT";
      assertInspectionCorrectable(delivery, nextDecision);

      const nextStatus: "RECEIVED" | "REJECTED" =
        nextDecision === "APPROVE" ? "RECEIVED" : "REJECTED";
      const statusChanged = nextStatus !== delivery.status;
      const nextNote = noteChange ? noteChange.to : (approval.reason ?? null);
      const nextPhotoPublicId = photoChange
        ? ((photoChange.meta?.photoPublicId as string | null) ?? null)
        : (approval.photoPublicId ?? null);
      const nextPhotoHash = photoChange
        ? ((photoChange.meta?.photoHash as string | null) ?? null)
        : (approval.photoHash ?? null);

      return (actorId: string) =>
        repository.applyInspectionDecision(db, {
          deliveryId: delivery.id,
          supplyRequestId: delivery.supplyRequestId,
          approvalId: approval.id,
          nextDecision,
          nextNote,
          nextPhotoPublicId,
          nextPhotoHash,
          nextStatus,
          statusChanged,
          actorId,
          requestedByUserId: row.requestedByUserId,
          now: now(),
          correctionId: row.id,
          lots: delivery.deliveryItems.flatMap((i) => i.ingredientLots),
        });
    } else if (kind === "RETAINED_SAMPLE") {
      if (lock) await repository.lockSample(db, recordId);
      const sample = await repository.readSample(db, recordId, schoolId);
      if (!sample || sample.status !== "STORED")
        throw new HttpError(409, "Mẫu lưu không còn ở trạng thái đang lưu.");
      const unitChange = changes.find((c) => c.field === "storageUnitId");
      const locChange = changes.find((c) => c.field === "storageLocation");
      const qtyChange = changes.find((c) => c.field === "quantity");
      const atChange = changes.find((c) => c.field === "sampledAt");
      const photoChange = changes.find((c) => c.field === "photoHash");

      if (unitChange && sample.storageUnitId !== unitChange.from) throw stale();
      if (locChange && sample.storageLocation !== locChange.from) throw stale();
      if (
        qtyChange &&
        (sample.quantity ? amount(sample.quantity) : null) !== qtyChange.from
      )
        throw stale();
      if (atChange && sample.sampledAt.toISOString() !== atChange.from)
        throw stale();
      if (
        photoChange &&
        (sample.photoHash ?? sample.photoPublicId ?? null) !== photoChange.from
      )
        throw stale();

      const targetUnitId = unitChange?.to ?? sample.storageUnitId;
      if (targetUnitId && (unitChange || locChange)) {
        const unit = await repository.readStorageUnit(
          db,
          targetUnitId,
          schoolId,
        );
        if (!unit || unit.status !== "ACTIVE")
          throw new HttpError(409, "Tủ lưu mẫu đích không còn hoạt động.");
        if (unitChange) {
          const stored = Math.max(
            unit.currentUsage,
            await repository.countStoredInUnit(db, unit.id),
          );
          if (stored >= unit.capacity)
            throw new HttpError(
              409,
              `${formatStorageUnitLabel(unit.name)} đã đầy.`,
            );
        }
        const fullLoc = locChange?.to ?? sample.storageLocation ?? "";
        const comp = fullLoc.includes(" – ")
          ? fullLoc.split(" – ").pop()!
          : fullLoc;
        if (
          await repository.findStoredInCompartment(db, unit.id, comp, sample.id)
        )
          throw new HttpError(409, `${unit.name} – ${comp} đã có mẫu khác.`);
      }

      return () =>
        repository.applySampleCorrection(db, {
          sampleId: sample.id,
          oldStorageUnitId: sample.storageUnitId,
          newStorageUnitId: unitChange?.to ?? null,
          newStorageLocation: locChange?.to ?? null,
          newQuantity: qtyChange?.to ? new Prisma.Decimal(qtyChange.to) : null,
          newSampledAt: atChange?.to ? new Date(atChange.to) : null,
          newPhotoPublicId: photoChange
            ? ((photoChange.meta?.photoPublicId as string | null) ?? null)
            : undefined,
          newPhotoHash: photoChange
            ? ((photoChange.meta?.photoHash as string | null) ?? null)
            : undefined,
        });
    } else {
      const subjectDate = row.subjectDate!;
      const mealType = row.mealType!;
      if (lock) await repository.lockMealAllocations(db, schoolId, subjectDate);
      const data = await repository.readMealDistribution(
        db,
        schoolId,
        subjectDate,
        mealType,
      );
      const allocInput = changes.map((c) => ({
        mealAllocationId: c.target.mealAllocationId!,
        batches: (c.meta?.batches ?? []) as {
          cookingBatchId: string;
          dishId: string;
          allocatedPortions: number;
        }[],
      }));
      const revalidated = validateAndBuildAllocationChanges(data, {
        kind: "MEAL_DISTRIBUTION",
        subjectDate: day(subjectDate)!,
        mealType,
        reason: row.reason,
        allocations: allocInput,
      });
      for (const c of changes) {
        const cur = revalidated.changes.find(
          (x) => x.target.mealAllocationId === c.target.mealAllocationId,
        );
        if (!cur || cur.from !== c.from) throw stale();
      }

      const batchById = new Map(data.cookingBatches.map((b) => [b.id, b]));
      const materialEntries = allocInput.map((entry) => ({
        mealAllocationId: entry.mealAllocationId,
        batches: entry.batches.map((b) => {
          const batch = batchById.get(b.cookingBatchId)!;
          const dish = batch.dishes.find((d) => d.dishId === b.dishId);
          const planned = Number(
            dish?.plannedPortions ?? batch.plannedPortions ?? 1,
          );
          const lots = batch.cookingBatchLots.filter(
            (l) => l.dishId === b.dishId,
          );
          return {
            cookingBatchId: b.cookingBatchId,
            dishId: b.dishId,
            allocatedPortions: new Prisma.Decimal(b.allocatedPortions),
            materials: lots.map((lot) => {
              const perPortion = lot.quantityUsed.div(
                new Prisma.Decimal(planned || 1),
              );
              const qty = perPortion.mul(
                new Prisma.Decimal(b.allocatedPortions),
              );
              return {
                ingredientLotId: lot.ingredientLotId,
                ingredientId: lot.IngredientLot.DeliveryItem.ingredientId,
                quantityPerPortion: perPortion.toDecimalPlaces(9),
                quantity: qty.toDecimalPlaces(9),
                unit: lot.unit,
              };
            }),
          };
        }),
      }));
      return () =>
        repository.applyMealDistributionCorrection(db, materialEntries);
    }
  }

  /**
   * Why a pending request can no longer be approved, read now without locks; null when
   * it still can (specs/record-correction-approval-blocked). Approve re-checks under lock.
   */
  async function approvalBlocker(
    db: Reader,
    row: CorrectionRow,
  ): Promise<string | null> {
    if (row.status !== "PENDING") return null;
    try {
      if (row.kind === "DELIVERY_DECLARATION") {
        if (row.supplierId)
          await planSupplierApproval(db, row, row.supplierId, false);
      } else if (row.schoolId)
        await planSchoolApproval(db, row, row.schoolId, false);
      return null;
    } catch (error) {
      if (error instanceof HttpError) return error.message;
      throw error;
    }
  }

  async function toDTOs(
    db: Reader,
    rows: CorrectionRow[],
    principal: AuthPrincipal,
  ): Promise<RecordCorrectionResponseDTO[]> {
    const blocked = await Promise.all(
      rows.map((row) => approvalBlocker(db, row)),
    );
    const legacy = rows.flatMap((row) =>
      storedChanges(row.changes)
        .filter(
          (change) =>
            change.field === "photoHash" &&
            change.from &&
            !metaText(change, "previousPhotoPublicId"),
        )
        .map((change) => ({
          deliveryId: row.deliveryId,
          sampleId: row.retainedFoodSampleId,
          photoHash: change.from as string,
        })),
    );
    const legacyPhotos = legacy.length
      ? await repository.findPhotoPublicIds(db, legacy)
      : undefined;
    return rows.map((row, i) =>
      toDTO(row, principal, blocked[i], legacyPhotos),
    );
  }

  async function createSupplierCorrection(
    input: Extract<
      RecordCorrectionCreateRequestDTO,
      { kind: "DELIVERY_DECLARATION" }
    >,
    principal: AuthPrincipal,
  ): Promise<RecordCorrectionResponseDTO> {
    const db = await repository.connect();
    let ref: ProofRef | null = null;
    const result = await withSupplierTransaction(
      db,
      principal,
      SUPPLIER_REQUEST_PERMISSION,
      async (tx, actor, supplierId) => {
        await repository.lockDelivery(tx, input.recordId);
        const delivery = await repository.readDeliveryForSupplier(
          tx,
          input.recordId,
          supplierId,
        );
        if (!delivery)
          throw new HttpError(
            404,
            "Không tìm thấy chuyến giao của nhà cung cấp.",
          );
        assertDeclarationCorrectable(delivery);
        // Khai báo sửa được tới khi mẻ dùng hàng của chuyến vào nấu, không giới hạn 2 ngày
        // (specs/supply-round-qa-fixes phần G).
        if (await deliveryCookingStarted(tx, input.recordId))
          throw new HttpError(409, DELIVERY_COOKING_STARTED_MESSAGE);
        if (await repository.findPending(tx, input.kind, input.recordId))
          throw new HttpError(
            409,
            "Chuyến giao đang có yêu cầu điều chỉnh chờ duyệt.",
          );
        const latest = await repository.latestProof(
          tx,
          input.kind,
          input.recordId,
        );
        if (latest && latest.transactionStatus !== "CONFIRMED")
          throw new HttpError(
            409,
            "Bằng chứng hiện tại chưa ghi xong lên blockchain. Chờ ghi xong rồi mới điều chỉnh.",
          );
        const changes = await buildDeclarationChanges(
          tx,
          supplierId,
          delivery,
          input,
        );
        if (!changes.length)
          throw new HttpError(400, "Giá trị mới trùng với giá trị hiện tại.");

        const autoApprove = actor.permissions.includes(
          SUPPLIER_APPROVE_PERMISSION,
        );
        if (!autoApprove) {
          const row = await repository.create(tx, {
            schoolId: null,
            supplierId,
            kind: input.kind,
            recordId: input.recordId,
            baseProofId: latest?.id ?? null,
            changes,
            reason: input.reason,
            requestedByUserId: actor.id,
          });
          const dto = toDTO(row, actor);
          if (notify) await notify(tx, dto, { supplierId });
          return dto;
        }

        const approvedAt = now();
        const row = await repository.create(tx, {
          schoolId: null,
          supplierId,
          kind: input.kind,
          recordId: input.recordId,
          baseProofId: latest?.id ?? null,
          changes,
          reason: input.reason,
          requestedByUserId: actor.id,
          status: "APPROVED",
          decidedByUserId: actor.id,
          decidedAt: approvedAt,
        });
        await repository.applyDeclaration(tx, delivery.id, changes);
        ref = await proofs.prepareCorrection(
          tx,
          PROOF_KIND.DELIVERY_DECLARATION,
          delivery.id,
          actor.id,
          input.reason,
        );
        if (ref) await repository.setNewProof(tx, row.id, ref.id);
        const saved = (await repository.find(tx, row.id, { supplierId }))!;
        return toDTO(saved, actor);
      },
    );
    proofs.scheduleAnchor(ref);
    return result;
  }

  return {
    async create(
      input: RecordCorrectionCreateRequestDTO,
      principal: AuthPrincipal,
      photo: RecordPhoto | null = null,
    ): Promise<RecordCorrectionResponseDTO> {
      if (input.kind === "DELIVERY_DECLARATION")
        return createSupplierCorrection(input, principal);

      const db = await repository.connect();
      return withSchoolTransaction(
        db,
        principal,
        REQUEST_PERMISSION[input.kind],
        async (tx, actor, schoolId) => {
          let recordId: string;
          let sealedAt: Date | null;
          let changes: StoredChange[];

          if (input.kind === "DELIVERY_INSPECTION") {
            recordId = input.recordId;
            await repository.lockDelivery(tx, recordId);
            const delivery = await repository.readDeliveryForInspection(
              tx,
              recordId,
              schoolId,
            );
            if (!delivery)
              throw new HttpError(404, "Không tìm thấy phiếu giao của trường.");
            const { approval } = await resolvePrimaryInspectionActor(
              tx,
              schoolId,
              delivery,
              actor.role,
            );
            assertInspectionCorrectable(delivery, input.decision);
            sealedAt =
              delivery.receivedAt ?? approval.decidedAt ?? delivery.updatedAt;
            assertWithinWindow(sealedAt, now());
            changes = buildInspectionChanges(delivery, approval, input, photo);
          } else if (input.kind === "RETAINED_SAMPLE") {
            recordId = input.recordId;
            await repository.lockSample(tx, recordId);
            const sample = await repository.readSample(tx, recordId, schoolId);
            if (!sample)
              throw new HttpError(404, "Không tìm thấy mẫu lưu của trường.");
            if (sample.status !== "STORED")
              throw new HttpError(
                409,
                "Mẫu lưu đã tiêu hủy, không thể điều chỉnh.",
              );
            sealedAt = sample.sampledAt ?? sample.createdAt;
            assertWithinWindow(sealedAt, now());
            changes = await buildSampleChanges(
              tx,
              schoolId,
              sample,
              input,
              photo,
            );
          } else {
            recordId = `${input.subjectDate}:${input.mealType}`;
            const subjectDate = new Date(`${input.subjectDate}T00:00:00.000Z`);
            await repository.lockMealAllocations(tx, schoolId, subjectDate);
            const data = await repository.readMealDistribution(
              tx,
              schoolId,
              subjectDate,
              input.mealType,
            );
            const built = validateAndBuildAllocationChanges(data, input);
            sealedAt = built.sealedAt;
            assertWithinWindow(sealedAt, now());
            changes = built.changes;
          }

          if (!changes.length)
            throw new HttpError(400, "Giá trị mới trùng với giá trị hiện tại.");
          if (await repository.findPending(tx, input.kind, recordId, schoolId))
            throw new HttpError(
              409,
              "Bản ghi đang có yêu cầu điều chỉnh chờ duyệt.",
            );
          const latest = await repository.latestProof(
            tx,
            input.kind,
            recordId,
            schoolId,
          );
          if (latest && latest.transactionStatus !== "CONFIRMED")
            throw new HttpError(
              409,
              "Bằng chứng hiện tại chưa ghi xong lên blockchain. Chờ ghi xong rồi mới điều chỉnh.",
            );

          const row = await repository.create(tx, {
            schoolId,
            supplierId: null,
            kind: input.kind,
            recordId,
            baseProofId: latest?.id ?? null,
            changes,
            reason: input.reason,
            requestedByUserId: actor.id,
          });
          await audit.record(
            tx,
            actor,
            schoolId,
            auditOf(row, "SUBMIT", "Gửi yêu cầu", row.reason),
          );
          const dto = toDTO(row, actor);
          if (notify) await notify(tx, dto, { schoolId });
          return dto;
        },
      );
    },

    async approve(
      id: string,
      principal: AuthPrincipal,
    ): Promise<RecordCorrectionResponseDTO> {
      const db = await repository.connect();
      let ref: ProofRef | null = null;

      if (principal.orgType === "SUPPLIER") {
        const result = await withSupplierTransaction(
          db,
          principal,
          SUPPLIER_APPROVE_PERMISSION,
          async (tx, actor, supplierId) => {
            const row = await repository.find(tx, id, { supplierId });
            if (!row)
              throw new HttpError(404, "Không tìm thấy yêu cầu điều chỉnh");
            if (row.status !== "PENDING")
              throw new HttpError(409, "Yêu cầu đã được xử lý.");
            const apply = await planSupplierApproval(tx, row, supplierId, true);
            await apply();
            const decided = await repository.decide(tx, id, {
              status: "APPROVED",
              decidedByUserId: actor.id,
              decisionNote: null,
              decidedAt: now(),
            });
            if (decided !== 1)
              throw new HttpError(409, "Yêu cầu đã được xử lý.");
            ref = await proofs.prepareCorrection(
              tx,
              PROOF_KIND.DELIVERY_DECLARATION,
              recordIdOf(row),
              actor.id,
              row.reason,
            );
            if (ref) await repository.setNewProof(tx, id, ref.id);
            const updated = (await repository.find(tx, id, { supplierId }))!;
            const dto = toDTO(updated, actor);
            if (notifyDecision) await notifyDecision(tx, dto);
            return dto;
          },
        );
        proofs.scheduleAnchor(ref);
        return result;
      }

      const result = await withSchoolTransaction(
        db,
        principal,
        APPROVE_PERMISSION,
        async (tx, actor, schoolId) => {
          const row = await repository.find(tx, id, { schoolId });
          if (!row)
            throw new HttpError(404, "Không tìm thấy yêu cầu điều chỉnh");
          if (row.status !== "PENDING")
            throw new HttpError(409, "Yêu cầu đã được xử lý.");
          if (row.requestedByUserId === actor.id)
            throw new HttpError(403, "Không tự duyệt yêu cầu của chính mình.");
          const apply = await planSchoolApproval(tx, row, schoolId, true);
          await apply(actor.id);
          const kind = row.kind as RecordCorrectionKind;
          const recordId = recordIdOf(row);

          const decided = await repository.decide(tx, id, {
            status: "APPROVED",
            decidedByUserId: actor.id,
            decisionNote: null,
            decidedAt: now(),
          });
          if (decided !== 1) throw new HttpError(409, "Yêu cầu đã được xử lý.");

          const proofTargetId =
            kind === "MEAL_DISTRIBUTION"
              ? `${schoolId}:${day(row.subjectDate)!}`
              : recordId;
          ref = await proofs.prepareCorrection(
            tx,
            PROOF_KIND[kind],
            proofTargetId,
            actor.id,
            row.reason,
          );
          if (ref) await repository.setNewProof(tx, id, ref.id);
          const updated = (await repository.find(tx, id, { schoolId }))!;
          await audit.record(
            tx,
            actor,
            schoolId,
            auditOf(updated, "APPROVE", "Duyệt", updated.reason),
          );
          const dto = toDTO(updated, actor);
          if (notifyDecision) await notifyDecision(tx, dto);
          return dto;
        },
      );
      proofs.scheduleAnchor(ref);
      return result;
    },

    async reject(
      id: string,
      note: string,
      principal: AuthPrincipal,
    ): Promise<RecordCorrectionResponseDTO> {
      const db = await repository.connect();
      if (principal.orgType === "SUPPLIER") {
        return withSupplierTransaction(
          db,
          principal,
          SUPPLIER_APPROVE_PERMISSION,
          async (tx, actor, supplierId) => {
            const row = await repository.find(tx, id, { supplierId });
            if (!row)
              throw new HttpError(404, "Không tìm thấy yêu cầu điều chỉnh");
            if (row.requestedByUserId === actor.id)
              throw new HttpError(
                403,
                "Không tự từ chối yêu cầu của chính mình; hãy rút yêu cầu.",
              );
            const decided = await repository.decide(tx, id, {
              status: "REJECTED",
              decidedByUserId: actor.id,
              decisionNote: note,
              decidedAt: now(),
            });
            if (decided !== 1)
              throw new HttpError(409, "Yêu cầu đã được xử lý.");
            const rejected = (await repository.find(tx, id, { supplierId }))!;
            const dto = toDTO(rejected, actor);
            if (notifyDecision) await notifyDecision(tx, dto);
            return dto;
          },
        );
      }
      return withSchoolTransaction(
        db,
        principal,
        APPROVE_PERMISSION,
        async (tx, actor, schoolId) => {
          const row = await repository.find(tx, id, { schoolId });
          if (!row)
            throw new HttpError(404, "Không tìm thấy yêu cầu điều chỉnh");
          if (row.requestedByUserId === actor.id)
            throw new HttpError(
              403,
              "Không tự từ chối yêu cầu của chính mình; hãy rút yêu cầu.",
            );
          const decided = await repository.decide(tx, id, {
            status: "REJECTED",
            decidedByUserId: actor.id,
            decisionNote: note,
            decidedAt: now(),
          });
          if (decided !== 1) throw new HttpError(409, "Yêu cầu đã được xử lý.");
          const rejected = (await repository.find(tx, id, { schoolId }))!;
          await audit.record(
            tx,
            actor,
            schoolId,
            auditOf(rejected, "REJECT", "Từ chối", note),
          );
          const dto = toDTO(rejected, actor);
          if (notifyDecision)
            await notifyDecision(
              tx,
              dto,
              await rejectContext(tx, rejected, schoolId),
            );
          return dto;
        },
      );
    },

    async withdraw(
      id: string,
      principal: AuthPrincipal,
    ): Promise<RecordCorrectionResponseDTO> {
      const scope = scopeOf(principal);
      const db = await repository.connect();
      const found = await repository.find(db, id, scope);
      if (!found || found.requestedByUserId !== principal.id)
        throw new HttpError(404, "Không tìm thấy yêu cầu điều chỉnh của bạn");

      if (scope.supplierId) {
        return withSupplierTransaction(
          db,
          principal,
          SUPPLIER_REQUEST_PERMISSION,
          async (tx, actor, supplierId) => {
            const decided = await repository.decide(tx, id, {
              status: "WITHDRAWN",
              decidedByUserId: null,
              decisionNote: null,
              decidedAt: now(),
            });
            if (decided !== 1)
              throw new HttpError(409, "Yêu cầu đã được xử lý.");
            const withdrawn = (await repository.find(tx, id, { supplierId }))!;
            return toDTO(withdrawn, actor);
          },
        );
      }

      const kind = found.kind as
        "DELIVERY_INSPECTION" | "RETAINED_SAMPLE" | "MEAL_DISTRIBUTION";
      return withSchoolTransaction(
        db,
        principal,
        REQUEST_PERMISSION[kind],
        async (tx, actor, schoolId) => {
          const decided = await repository.decide(tx, id, {
            status: "WITHDRAWN",
            decidedByUserId: null,
            decisionNote: null,
            decidedAt: now(),
          });
          if (decided !== 1) throw new HttpError(409, "Yêu cầu đã được xử lý.");
          const withdrawn = (await repository.find(tx, id, { schoolId }))!;
          await audit.record(
            tx,
            actor,
            schoolId,
            auditOf(withdrawn, "WITHDRAW", "Rút yêu cầu", null),
          );
          return toDTO(withdrawn, actor);
        },
      );
    },

    async list(
      query: RecordCorrectionListQueryRequestDTO,
      principal: AuthPrincipal,
    ) {
      const scope = scopeOf(principal);
      const approver = scope.supplierId
        ? principal.permissions.includes(SUPPLIER_APPROVE_PERMISSION)
        : principal.permissions.includes(APPROVE_PERMISSION);
      if (!approver) {
        if (scope.supplierId)
          assertPermission(principal, SUPPLIER_REQUEST_PERMISSION);
        else assertPermission(principal, ...Object.values(REQUEST_PERMISSION));
      }
      const page = query.page ?? 1;
      const limit = query.limit ?? 20;
      const db = await repository.connect();
      const where = repository.listWhere(
        query,
        scope,
        approver ? null : principal.id,
      );
      const [rows, total] = await Promise.all([
        repository.list(db, where, { skip: (page - 1) * limit, take: limit }),
        repository.count(db, where),
      ]);
      return {
        items: await toDTOs(db, rows, principal),
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / limit)),
          hasNext: page * limit < total,
        },
      };
    },

    async summary(
      principal: AuthPrincipal,
    ): Promise<RecordCorrectionSummaryResponseDTO> {
      const scope = scopeOf(principal);
      const approver = scope.supplierId
        ? principal.permissions.includes(SUPPLIER_APPROVE_PERMISSION)
        : principal.permissions.includes(APPROVE_PERMISSION);
      if (!approver) {
        if (scope.supplierId)
          assertPermission(principal, SUPPLIER_REQUEST_PERMISSION);
        else assertPermission(principal, ...Object.values(REQUEST_PERMISSION));
      }
      const db = await repository.connect();
      return summaryOf(
        await repository.summarize(db, {
          ...(scope.schoolId ? { schoolId: scope.schoolId } : {}),
          ...(scope.supplierId ? { supplierId: scope.supplierId } : {}),
          ...(approver ? {} : { requestedByUserId: principal.id }),
        }),
      );
    },

    async get(id: string, principal: AuthPrincipal) {
      const scope = scopeOf(principal);
      const db = await repository.connect();
      const row = await repository.find(db, id, scope);
      const approver = scope.supplierId
        ? principal.permissions.includes(SUPPLIER_APPROVE_PERMISSION)
        : principal.permissions.includes(APPROVE_PERMISSION);
      const visible =
        row && (approver || row.requestedByUserId === principal.id);
      if (!visible)
        throw new HttpError(404, "Không tìm thấy yêu cầu điều chỉnh");
      return (await toDTOs(db, [row], principal))[0];
    },

    async history(
      params: RecordCorrectionRecordParamsRequestDTO,
      principal: AuthPrincipal,
    ): Promise<RecordCorrectionHistoryResponseDTO> {
      const scope = scopeOf(principal);
      assertRecordIdFormat(params.kind, params.recordId);
      const db = await repository.connect();

      let recordLabel: string;
      if (params.kind === "DELIVERY_DECLARATION") {
        if (!scope.supplierId)
          throw new HttpError(403, "Thao tác yêu cầu phạm vi nhà cung cấp.");
        assertPermission(
          principal,
          SUPPLIER_APPROVE_PERMISSION,
          SUPPLIER_REQUEST_PERMISSION,
        );
        const delivery = await repository.readDeliveryForSupplier(
          db,
          params.recordId,
          scope.supplierId,
        );
        if (!delivery)
          throw new HttpError(
            404,
            "Không tìm thấy chuyến giao của nhà cung cấp.",
          );
        recordLabel = `${delivery.deliveryNo} · ${delivery.School?.name ?? delivery.Supplier.name}`;
      } else {
        if (!scope.schoolId)
          throw new HttpError(403, "Thao tác yêu cầu phạm vi trường học.");
        assertPermission(
          principal,
          APPROVE_PERMISSION,
          REQUEST_PERMISSION[params.kind],
        );
        if (params.kind === "DELIVERY_INSPECTION") {
          const delivery = await repository.readDeliveryForInspection(
            db,
            params.recordId,
            scope.schoolId,
          );
          if (!delivery)
            throw new HttpError(404, "Không tìm thấy phiếu giao của trường.");
          recordLabel = `${delivery.deliveryNo} · ${delivery.Supplier.name}`;
        } else if (params.kind === "RETAINED_SAMPLE") {
          const sample = await repository.readSample(
            db,
            params.recordId,
            scope.schoolId,
          );
          if (!sample)
            throw new HttpError(404, "Không tìm thấy mẫu lưu của trường.");
          recordLabel = `${sample.CookingBatch.batchCode} · ${sample.CookingBatchDish.Dish.name}`;
        } else {
          const [dateStr, mealType] = params.recordId.split(":");
          const data = await repository.readMealDistribution(
            db,
            scope.schoolId,
            new Date(`${dateStr}T00:00:00.000Z`),
            mealType,
          );
          if (!data.allocations.length)
            throw new HttpError(404, "Không tìm thấy phân bổ bữa ăn.");
          recordLabel = `${data.mealName} · ${dmy(new Date(`${dateStr}T00:00:00.000Z`))}`;
        }
      }

      const [rows, proofRows] = await Promise.all([
        repository.listForRecord(
          db,
          scope,
          params.kind as CorrectionKind,
          params.recordId,
        ),
        repository.proofsOf(
          db,
          params.kind as CorrectionKind,
          params.recordId,
          scope.schoolId,
        ),
      ]);

      return {
        kind: params.kind,
        recordId: params.recordId,
        recordLabel,
        corrections: await toDTOs(db, rows, principal),
        proofs: proofRows.map((proof) => ({
          id: proof.id,
          version: proof.version,
          changeReason: proof.changeReason,
          transactionStatus: proof.transactionStatus,
          transactionHash: proof.transactionHash,
          createdAt: proof.createdAt.toISOString(),
        })),
      };
    },
  };
}

export const recordCorrectionService = createRecordCorrectionService();
export type RecordCorrectionService = ReturnType<
  typeof createRecordCorrectionService
>;
