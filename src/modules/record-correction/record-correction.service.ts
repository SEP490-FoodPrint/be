import { Prisma } from "../../generated/prisma/client";
import type { AuthPrincipal } from "../../types/auth";
import {
  assertPermission,
  withSchoolTransaction,
} from "../../utils/authorization";
import { HttpError } from "../../utils/http-error";
import { summaryOf } from "./record-correction.summary";
import {
  auditLogWriter,
  type AuditEntry,
  type AuditLogWriter,
} from "../audit-log/audit-log.service";
import { convertQuantity } from "../../utils/quantity-conversion";
import {
  blockchainProofService,
  type ProofRef,
} from "../blockchain-proof/blockchain-proof.service";
import type {
  RecordCorrectionCreateRequestDTO,
  RecordCorrectionListQueryRequestDTO,
  RecordCorrectionRecordParamsRequestDTO,
} from "./record-correction.request.dto";
import type {
  RecordCorrectionHistoryResponseDTO,
  RecordCorrectionKind,
  RecordCorrectionResponseDTO,
  RecordCorrectionSummaryResponseDTO,
  RecordCorrectionStatus,
} from "./record-correction.response.dto";
import {
  createRecordCorrectionRepository,
  type CorrectionRow,
  type RecordCorrectionRepository,
  type StoredChange,
} from "./record-correction.repository";

/** Ban Giám hiệu chốt 08/12/2026: yêu cầu điều chỉnh trong 7 ngày kể từ lúc niêm phong. */
export const CORRECTION_WINDOW_DAYS = 7;
export const APPROVE_PERMISSION = "record_correction.approve";
/** Người gửi yêu cầu là vai trò đã ghi bản ghi gốc. */
export const REQUEST_PERMISSION: Record<RecordCorrectionKind, string> = {
  DELIVERY_INSPECTION: "delivery.inspect",
  COOKING_BATCH: "cooking_batch.complete",
};

const KIND_LABELS: Record<RecordCorrectionKind, string> = {
  DELIVERY_INSPECTION: "Kiểm nhận",
  COOKING_BATCH: "Mẻ nấu",
};
const FIELD_LABELS: Record<StoredChange["field"], string> = {
  receivedQuantity: "Số lượng nhận",
  manufactureDate: "Ngày sản xuất",
  expiryDate: "Hạn sử dụng",
  quantityUsed: "Lượng dùng",
};
const PROOF_KIND = {
  DELIVERY_INSPECTION: "deliveries",
  COOKING_BATCH: "cooking-batches",
} as const;

const DAY_MS = 86_400_000;
const day = (value: Date | null) =>
  value ? value.toISOString().slice(0, 10) : null;
const dmy = (value: Date) =>
  new Intl.DateTimeFormat("vi-VN", {
    dateStyle: "short",
    timeZone: "Asia/Ho_Chi_Minh",
  }).format(value);
const amount = (value: Prisma.Decimal | string) =>
  new Prisma.Decimal(value).toString();
const dateOf = (value: string | null) =>
  value === null ? null : new Date(`${value}T00:00:00.000Z`);

type ProofService = Pick<
  typeof blockchainProofService,
  "prepareCorrection" | "scheduleAnchor"
>;

export type RecordCorrectionServiceOptions = {
  repository?: RecordCorrectionRepository;
  proofs?: ProofService;
  now?: () => Date;
  audit?: AuditLogWriter;
};

type Tx = Prisma.TransactionClient;
type Delivery = NonNullable<
  Awaited<ReturnType<RecordCorrectionRepository["readDelivery"]>>
>;
type Batch = NonNullable<
  Awaited<ReturnType<RecordCorrectionRepository["readCookingBatch"]>>
>;

/** Stock after a change; DEPLETED/AVAILABLE follow it, other lot states stay as they are. */
function nextLotStatus(
  status: string,
  available: Prisma.Decimal,
): "AVAILABLE" | "DEPLETED" | null {
  if (status === "AVAILABLE" && available.isZero()) return "DEPLETED";
  if (status === "DEPLETED" && available.isPositive()) return "AVAILABLE";
  return null;
}

function deliveryLots(delivery: Delivery) {
  return new Map(
    delivery.deliveryItems.flatMap((item) =>
      item.ingredientLots.map((lot) => [
        lot.id,
        { ...lot, itemId: item.id, ingredient: item.Ingredient.name },
      ]),
    ),
  );
}

const batchLotKey = (ingredientLotId: string, dishId: string) =>
  `${ingredientLotId}:${dishId}`;

function batchLots(batch: Batch) {
  return new Map(
    batch.cookingBatchLots.map((lot) => [
      batchLotKey(lot.ingredientLotId, lot.dishId),
      lot,
    ]),
  );
}

/** Read the sealed record, refusing anything a correction cannot apply to. */
function assertCorrectable(
  status: string,
  sealedStatus: string,
  sealedAt: Date | null,
  now: Date,
  kind: RecordCorrectionKind,
) {
  if (status !== sealedStatus)
    throw new HttpError(
      409,
      kind === "DELIVERY_INSPECTION"
        ? status === "REJECTED"
          ? "Phiếu đã từ chối không có hàng nhập kho để điều chỉnh."
          : "Phiếu chưa kiểm nhận xong, hãy sửa trực tiếp trên phiếu."
        : "Mẻ chưa hoàn thành, hãy sửa trực tiếp trên mẻ.",
    );
  if (!sealedAt)
    throw new HttpError(409, "Bản ghi chưa có thời điểm niêm phong.");
  if (now.getTime() - sealedAt.getTime() > CORRECTION_WINDOW_DAYS * DAY_MS)
    throw new HttpError(
      409,
      `Đã quá ${CORRECTION_WINDOW_DAYS} ngày kể từ lúc niêm phong (${dmy(sealedAt)}), không gửi yêu cầu điều chỉnh được nữa.`,
    );
}

/** Kiểm nhận: turns the request into stored changes, checking each against the lot now. */
function inspectionChanges(
  delivery: Delivery,
  input: Extract<
    RecordCorrectionCreateRequestDTO,
    { kind: "DELIVERY_INSPECTION" }
  >["changes"],
): StoredChange[] {
  const lots = deliveryLots(delivery);
  const seen = new Set<string>();
  const changes: StoredChange[] = [];
  for (const change of input) {
    const lot = lots.get(change.lotId);
    if (!lot) throw new HttpError(400, "Lô không thuộc phiếu giao này.");
    if (seen.has(lot.id))
      throw new HttpError(400, `Lô ${lot.lotCode} xuất hiện hai lần.`);
    seen.add(lot.id);
    const label = `${lot.lotCode} · ${lot.ingredient}`;
    const push = (
      field: StoredChange["field"],
      from: string | null,
      to: string | null,
      unit: string | null,
    ) => {
      if (from !== to)
        changes.push({
          target: { lotId: lot.id, dishId: null },
          label,
          dishName: null,
          field,
          fieldLabel: FIELD_LABELS[field],
          from,
          to,
          unit,
        });
    };
    if (change.receivedQuantity !== undefined) {
      if (lot.status === "DISPOSED")
        throw new HttpError(
          409,
          `Lô ${lot.lotCode} đã huỷ, không sửa số lượng.`,
        );
      const to = new Prisma.Decimal(change.receivedQuantity);
      const used = lot.receivedQuantity.sub(lot.availableQuantity);
      if (to.lt(used))
        throw new HttpError(
          409,
          `Lô ${lot.lotCode} đã dùng ${amount(used)} ${lot.unit}, không giảm số lượng nhận xuống dưới mức này.`,
        );
      push(
        "receivedQuantity",
        amount(lot.receivedQuantity),
        amount(to),
        lot.unit,
      );
    }
    const manufacture =
      change.manufactureDate === undefined
        ? day(lot.manufactureDate)
        : change.manufactureDate;
    const expiry =
      change.expiryDate === undefined ? day(lot.expiryDate) : change.expiryDate;
    if (manufacture && expiry && expiry < manufacture)
      throw new HttpError(
        400,
        `Lô ${lot.lotCode}: hạn sử dụng phải sau ngày sản xuất.`,
      );
    if (change.manufactureDate !== undefined)
      push("manufactureDate", day(lot.manufactureDate), manufacture, null);
    if (change.expiryDate !== undefined)
      push("expiryDate", day(lot.expiryDate), expiry, null);
  }
  return changes;
}

/** Stock the lot gives up when its usage in the batch grows; negative gives stock back. */
function usageStockDelta(
  lot: Batch["cookingBatchLots"][number],
  to: Prisma.Decimal,
) {
  const delta = convertQuantity(
    to.sub(lot.quantityUsed),
    lot.unit,
    lot.IngredientLot.unit,
  );
  if (delta.decimalPlaces() > 3)
    throw new HttpError(
      400,
      `Lô ${lot.IngredientLot.lotCode}: lượng quy đổi vượt quá 3 chữ số thập phân.`,
    );
  return delta;
}

/** Mẻ nấu: same, for the usage of each lot in each dish. */
function cookingChanges(
  batch: Batch,
  input: Extract<
    RecordCorrectionCreateRequestDTO,
    { kind: "COOKING_BATCH" }
  >["changes"],
): StoredChange[] {
  const lots = batchLots(batch);
  const seen = new Set<string>();
  const changes: StoredChange[] = [];
  for (const change of input) {
    const key = batchLotKey(change.ingredientLotId, change.dishId);
    const lot = lots.get(key);
    if (!lot) throw new HttpError(400, "Lô không thuộc món của mẻ này.");
    if (seen.has(key))
      throw new HttpError(
        400,
        `Lô ${lot.IngredientLot.lotCode} xuất hiện hai lần cho cùng món.`,
      );
    seen.add(key);
    const to = new Prisma.Decimal(change.quantityUsed);
    const delta = usageStockDelta(lot, to);
    if (delta.gt(lot.IngredientLot.availableQuantity))
      throw new HttpError(
        409,
        `Lô ${lot.IngredientLot.lotCode} chỉ còn ${amount(lot.IngredientLot.availableQuantity)} ${lot.IngredientLot.unit}, không đủ để tăng lượng dùng.`,
      );
    const from = amount(lot.quantityUsed);
    if (from !== amount(to))
      changes.push({
        target: { lotId: lot.ingredientLotId, dishId: lot.dishId },
        label: `${lot.IngredientLot.lotCode} · ${lot.IngredientLot.DeliveryItem.Ingredient.name}`,
        dishName: lot.CookingBatchDish.Dish.name,
        field: "quantityUsed",
        fieldLabel: FIELD_LABELS.quantityUsed,
        from,
        to: amount(to),
        unit: lot.unit,
      });
  }
  return changes;
}

function storedChanges(value: Prisma.JsonValue): StoredChange[] {
  return Array.isArray(value) ? (value as unknown as StoredChange[]) : [];
}

function recordIdOf(row: CorrectionRow) {
  return (row.deliveryId ?? row.cookingBatchId)!;
}

function recordLabelOf(row: {
  delivery: CorrectionRow["delivery"];
  cookingBatch: CorrectionRow["cookingBatch"];
}) {
  if (row.delivery)
    return `${row.delivery.deliveryNo} · ${row.delivery.Supplier.name}`;
  if (row.cookingBatch)
    return [
      row.cookingBatch.batchCode,
      row.cookingBatch.dishes.map((dish) => dish.Dish.name).join(", "),
    ]
      .filter(Boolean)
      .join(" · ");
  return "";
}

function toDTO(
  row: CorrectionRow,
  viewer: AuthPrincipal,
): RecordCorrectionResponseDTO {
  const kind = row.kind as RecordCorrectionKind;
  const pending = row.status === "PENDING";
  const mine = row.requestedByUserId === viewer.id;
  const allowedActions: RecordCorrectionResponseDTO["allowedActions"] = [];
  if (pending && !mine && viewer.permissions.includes(APPROVE_PERMISSION))
    allowedActions.push("APPROVE", "REJECT");
  if (pending && mine) allowedActions.push("WITHDRAW");
  const sealedAt = row.delivery?.receivedAt ?? row.cookingBatch?.completedAt;
  return {
    id: row.id,
    kind,
    kindLabel: KIND_LABELS[kind],
    recordId: recordIdOf(row),
    recordLabel: recordLabelOf(row),
    sealedAt: sealedAt?.toISOString() ?? null,
    status: row.status as RecordCorrectionStatus,
    reason: row.reason,
    changes: storedChanges(row.changes).map((change) => ({
      target: { lotId: change.target.lotId, dishId: change.target.dishId },
      label: change.label,
      dishName: change.dishName,
      field: change.field,
      fieldLabel: change.fieldLabel,
      from: change.from,
      to: change.to,
      unit: change.unit,
    })),
    requestedBy: {
      id: row.requestedBy.id,
      fullName: row.requestedBy.fullName,
    },
    requestedAt: row.requestedAt.toISOString(),
    decidedBy: row.decidedBy
      ? { id: row.decidedBy.id, fullName: row.decidedBy.fullName }
      : null,
    decidedAt: row.decidedAt?.toISOString() ?? null,
    decisionNote: row.decisionNote,
    baseProof: row.baseProof
      ? { id: row.baseProof.id, version: row.baseProof.version }
      : null,
    newProof: row.newProof
      ? {
          id: row.newProof.id,
          version: row.newProof.version,
          transactionStatus: row.newProof.transactionStatus,
          transactionHash: row.newProof.transactionHash,
        }
      : null,
    allowedActions,
  };
}

/** Dòng nhật ký (BC-07) cho một thao tác trên yêu cầu điều chỉnh. */
function auditOf(
  row: CorrectionRow,
  action: AuditEntry["action"],
  verb: string,
  reason: string | null,
): AuditEntry {
  const kind = row.kind as RecordCorrectionKind;
  const record = recordLabelOf(row);
  const withUnit = (value: string | null, unit: string | null) =>
    value === null ? null : unit ? `${value} ${unit}` : value;
  return {
    action,
    entityType: "RECORD_CORRECTION",
    entityId: row.id,
    entityCode: row.delivery?.deliveryNo ?? row.cookingBatch?.batchCode ?? null,
    summary: `${verb} điều chỉnh ${KIND_LABELS[kind].toLowerCase()}${record ? ` ${record}` : ""}`,
    changes: storedChanges(row.changes).map((change) => ({
      field: `${change.target.lotId}:${change.target.dishId ?? ""}:${change.field}`,
      label: [change.label, change.dishName, change.fieldLabel]
        .filter(Boolean)
        .join(" · "),
      before: withUnit(change.from, change.unit),
      after: withUnit(change.to, change.unit),
    })),
    reason,
    correlationId: row.id,
  };
}

function schoolOf(principal: AuthPrincipal) {
  if (principal.orgType !== "SCHOOL" || !principal.schoolId)
    throw new HttpError(403, "Thao tác yêu cầu phạm vi trường đã xác thực");
  return principal.schoolId;
}

export function createRecordCorrectionService(
  options: RecordCorrectionServiceOptions = {},
) {
  const repository = options.repository ?? createRecordCorrectionRepository();
  const proofs = options.proofs ?? blockchainProofService;
  const now = options.now ?? (() => new Date());
  const audit = options.audit ?? auditLogWriter;

  /** Locks and reads the record a correction is about, in the school of the actor. */
  async function loadRecord(
    tx: Tx,
    kind: RecordCorrectionKind,
    recordId: string,
    schoolId: string,
  ) {
    if (kind === "DELIVERY_INSPECTION") {
      await repository.lockDelivery(tx, recordId);
      const delivery = await repository.readDelivery(tx, recordId, schoolId);
      if (!delivery)
        throw new HttpError(404, "Không tìm thấy phiếu giao của trường");
      return { kind, delivery } as const;
    }
    await repository.lockCookingBatch(tx, recordId);
    const batch = await repository.readCookingBatch(tx, recordId, schoolId);
    if (!batch) throw new HttpError(404, "Không tìm thấy mẻ nấu của trường");
    return { kind, batch } as const;
  }

  /** Writes each change and its stock movement; any conflict undoes the whole approval. */
  async function apply(
    tx: Tx,
    record: Awaited<ReturnType<typeof loadRecord>>,
    changes: StoredChange[],
    correctionId: string,
    actorId: string,
  ) {
    const note = `Điều chỉnh đã duyệt ${correctionId}`;
    if (record.kind === "DELIVERY_INSPECTION") {
      const lots = deliveryLots(record.delivery);
      const byLot = new Map<string, StoredChange[]>();
      for (const change of changes)
        byLot.set(change.target.lotId, [
          ...(byLot.get(change.target.lotId) ?? []),
          change,
        ]);
      for (const [lotId, fields] of byLot) {
        const lot = lots.get(lotId);
        if (!lot)
          throw new HttpError(409, "Lô của yêu cầu không còn trên phiếu.");
        const quantity = fields.find((f) => f.field === "receivedQuantity");
        const manufacture = fields.find((f) => f.field === "manufactureDate");
        const expiry = fields.find((f) => f.field === "expiryDate");
        const to = quantity ? new Prisma.Decimal(quantity.to!) : null;
        const delta = to ? to.sub(lot.receivedQuantity) : new Prisma.Decimal(0);
        const ok = await repository.correctLotReceipt(tx, {
          lotId,
          deliveryItemId: lot.itemId,
          delta,
          receivedQuantity: to,
          manufactureDate: manufacture ? dateOf(manufacture.to) : undefined,
          expiryDate: expiry ? dateOf(expiry.to) : undefined,
          nextStatus: to
            ? nextLotStatus(lot.status, lot.availableQuantity.add(delta))
            : null,
        });
        if (!ok)
          throw new HttpError(
            409,
            `Tồn kho lô ${lot.lotCode} vừa thay đổi, không áp dụng được điều chỉnh.`,
          );
        await repository.stockMovement(tx, {
          lotId,
          quantity: delta,
          unit: lot.unit,
          actorId,
          correctionId,
          note,
        });
      }
      return;
    }
    const lots = batchLots(record.batch);
    for (const change of changes) {
      const lot = lots.get(
        batchLotKey(change.target.lotId, change.target.dishId ?? ""),
      );
      if (!lot) throw new HttpError(409, "Lô của yêu cầu không còn trong mẻ.");
      const to = new Prisma.Decimal(change.to!);
      const stockDelta = usageStockDelta(lot, to);
      const ok = await repository.correctBatchLotUsage(tx, {
        cookingBatchId: record.batch.id,
        dishId: lot.dishId,
        ingredientLotId: lot.ingredientLotId,
        quantityUsed: to,
        stockDelta,
        nextStatus: nextLotStatus(
          lot.IngredientLot.status,
          lot.IngredientLot.availableQuantity.sub(stockDelta),
        ),
      });
      if (!ok)
        throw new HttpError(
          409,
          `Lô ${lot.IngredientLot.lotCode} không còn đủ tồn kho để tăng lượng dùng.`,
        );
      await repository.stockMovement(tx, {
        lotId: lot.ingredientLotId,
        quantity: stockDelta.neg(),
        unit: lot.IngredientLot.unit,
        actorId,
        correctionId,
        note,
      });
    }
  }

  /** The values a request was built from must still be the values now (FR-003). */
  function assertUnchanged(
    record: Awaited<ReturnType<typeof loadRecord>>,
    changes: StoredChange[],
  ) {
    const stale = () =>
      new HttpError(
        409,
        "Bản ghi đã thay đổi từ lúc gửi yêu cầu. Từ chối yêu cầu này và gửi yêu cầu mới.",
      );
    if (record.kind === "DELIVERY_INSPECTION") {
      const lots = deliveryLots(record.delivery);
      for (const change of changes) {
        const lot = lots.get(change.target.lotId);
        if (!lot) throw stale();
        const now =
          change.field === "receivedQuantity"
            ? amount(lot.receivedQuantity)
            : change.field === "manufactureDate"
              ? day(lot.manufactureDate)
              : day(lot.expiryDate);
        if (now !== change.from) throw stale();
      }
      return;
    }
    const lots = batchLots(record.batch);
    for (const change of changes) {
      const lot = lots.get(
        batchLotKey(change.target.lotId, change.target.dishId ?? ""),
      );
      if (!lot || amount(lot.quantityUsed) !== change.from) throw stale();
    }
  }

  return {
    async create(
      input: RecordCorrectionCreateRequestDTO,
      principal: AuthPrincipal,
    ): Promise<RecordCorrectionResponseDTO> {
      const db = await repository.connect();
      return withSchoolTransaction(
        db,
        principal,
        REQUEST_PERMISSION[input.kind],
        async (tx, actor, schoolId) => {
          const record = await loadRecord(
            tx,
            input.kind,
            input.recordId,
            schoolId,
          );
          let changes: StoredChange[];
          if (
            record.kind === "DELIVERY_INSPECTION" &&
            input.kind === record.kind
          ) {
            assertCorrectable(
              record.delivery.status,
              "RECEIVED",
              record.delivery.receivedAt,
              now(),
              record.kind,
            );
            changes = inspectionChanges(record.delivery, input.changes);
          } else if (
            record.kind === "COOKING_BATCH" &&
            input.kind === record.kind
          ) {
            assertCorrectable(
              record.batch.status,
              "COMPLETED",
              record.batch.completedAt,
              now(),
              record.kind,
            );
            changes = cookingChanges(record.batch, input.changes);
          } else
            throw new HttpError(400, "Loại bản ghi điều chỉnh không hợp lệ");
          if (!changes.length)
            throw new HttpError(400, "Giá trị mới trùng với giá trị hiện tại.");
          if (await repository.findPending(tx, input.kind, input.recordId))
            throw new HttpError(
              409,
              "Bản ghi đang có yêu cầu điều chỉnh chờ duyệt.",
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
          const row = await repository.create(tx, {
            schoolId,
            kind: input.kind,
            recordId: input.recordId,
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
          return toDTO(row, actor);
        },
      );
    },

    async approve(
      id: string,
      principal: AuthPrincipal,
    ): Promise<RecordCorrectionResponseDTO> {
      const db = await repository.connect();
      let ref: ProofRef | null = null;
      const result = await withSchoolTransaction(
        db,
        principal,
        APPROVE_PERMISSION,
        async (tx, actor, schoolId) => {
          const row = await repository.find(tx, id, schoolId);
          if (!row)
            throw new HttpError(404, "Không tìm thấy yêu cầu điều chỉnh");
          if (row.status !== "PENDING")
            throw new HttpError(409, "Yêu cầu đã được xử lý.");
          if (row.requestedByUserId === actor.id)
            throw new HttpError(403, "Không tự duyệt yêu cầu của chính mình.");
          const kind = row.kind as RecordCorrectionKind;
          const recordId = recordIdOf(row);
          const record = await loadRecord(tx, kind, recordId, schoolId);
          const latest = await repository.latestProof(tx, kind, recordId);
          if ((latest?.id ?? null) !== (row.baseProof?.id ?? null))
            throw new HttpError(
              409,
              "Bản ghi đã có phiên bản mới từ lúc gửi yêu cầu. Từ chối yêu cầu này và gửi yêu cầu mới.",
            );
          const changes = storedChanges(row.changes);
          assertUnchanged(record, changes);
          await apply(tx, record, changes, row.id, actor.id);
          const decided = await repository.decide(tx, id, {
            status: "APPROVED",
            decidedByUserId: actor.id,
            decisionNote: null,
            decidedAt: now(),
          });
          if (decided !== 1) throw new HttpError(409, "Yêu cầu đã được xử lý.");
          ref = await proofs.prepareCorrection(
            tx,
            PROOF_KIND[kind],
            recordId,
            actor.id,
            row.reason,
          );
          if (ref) await repository.setNewProof(tx, id, ref.id);
          const updated = await repository.find(tx, id, schoolId);
          await audit.record(
            tx,
            actor,
            schoolId,
            auditOf(updated!, "APPROVE", "Duyệt", updated!.reason),
          );
          return toDTO(updated!, actor);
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
      return withSchoolTransaction(
        db,
        principal,
        APPROVE_PERMISSION,
        async (tx, actor, schoolId) => {
          const row = await repository.find(tx, id, schoolId);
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
          const rejected = (await repository.find(tx, id, schoolId))!;
          await audit.record(
            tx,
            actor,
            schoolId,
            auditOf(rejected, "REJECT", "Từ chối", note),
          );
          return toDTO(rejected, actor);
        },
      );
    },

    async withdraw(
      id: string,
      principal: AuthPrincipal,
    ): Promise<RecordCorrectionResponseDTO> {
      const schoolId = schoolOf(principal);
      const db = await repository.connect();
      const found = await repository.find(db, id, schoolId);
      if (!found || found.requestedByUserId !== principal.id)
        throw new HttpError(404, "Không tìm thấy yêu cầu điều chỉnh của bạn");
      return withSchoolTransaction(
        db,
        principal,
        REQUEST_PERMISSION[found.kind as RecordCorrectionKind],
        async (tx, actor, scope) => {
          const decided = await repository.decide(tx, id, {
            status: "WITHDRAWN",
            decidedByUserId: null,
            decisionNote: null,
            decidedAt: now(),
          });
          if (decided !== 1) throw new HttpError(409, "Yêu cầu đã được xử lý.");
          const withdrawn = (await repository.find(tx, id, scope))!;
          await audit.record(
            tx,
            actor,
            scope,
            auditOf(withdrawn, "WITHDRAW", "Rút yêu cầu", null),
          );
          return toDTO(withdrawn, actor);
        },
      );
    },

    /** Ban Giám hiệu sees every request of the school; a requester sees their own. */
    async list(
      query: RecordCorrectionListQueryRequestDTO,
      principal: AuthPrincipal,
    ) {
      const schoolId = schoolOf(principal);
      const approver = principal.permissions.includes(APPROVE_PERMISSION);
      if (!approver)
        assertPermission(principal, ...Object.values(REQUEST_PERMISSION));
      const page = query.page ?? 1;
      const limit = query.limit ?? 20;
      const db = await repository.connect();
      const where = repository.listWhere(
        query,
        schoolId,
        approver ? null : principal.id,
      );
      const [rows, total] = await Promise.all([
        repository.list(db, where, { skip: (page - 1) * limit, take: limit }),
        repository.count(db, where),
      ]);
      return {
        items: rows.map((row) => toDTO(row, principal)),
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / limit)),
          hasNext: page * limit < total,
        },
      };
    },

    /** Bộ đếm theo trạng thái và loại; người gửi chỉ đếm yêu cầu của mình. */
    async summary(
      principal: AuthPrincipal,
    ): Promise<RecordCorrectionSummaryResponseDTO> {
      const schoolId = schoolOf(principal);
      const approver = principal.permissions.includes(APPROVE_PERMISSION);
      if (!approver)
        assertPermission(principal, ...Object.values(REQUEST_PERMISSION));
      const db = await repository.connect();
      return summaryOf(
        await repository.summarize(db, {
          schoolId,
          ...(approver ? {} : { requestedByUserId: principal.id }),
        }),
      );
    },

    async get(id: string, principal: AuthPrincipal) {
      const schoolId = schoolOf(principal);
      const db = await repository.connect();
      const row = await repository.find(db, id, schoolId);
      const visible =
        row &&
        (principal.permissions.includes(APPROVE_PERMISSION) ||
          row.requestedByUserId === principal.id);
      if (!visible)
        throw new HttpError(404, "Không tìm thấy yêu cầu điều chỉnh");
      return toDTO(row, principal);
    },

    /** Every request and every proof version of one record (User Story 4). */
    async history(
      params: RecordCorrectionRecordParamsRequestDTO,
      principal: AuthPrincipal,
    ): Promise<RecordCorrectionHistoryResponseDTO> {
      const schoolId = schoolOf(principal);
      assertPermission(
        principal,
        APPROVE_PERMISSION,
        REQUEST_PERMISSION[params.kind],
      );
      const db = await repository.connect();
      const record =
        params.kind === "DELIVERY_INSPECTION"
          ? await repository.readDelivery(db, params.recordId, schoolId)
          : await repository.readCookingBatch(db, params.recordId, schoolId);
      if (!record)
        throw new HttpError(404, "Không tìm thấy bản ghi của trường");
      const [rows, proofRows] = await Promise.all([
        repository.listForRecord(db, schoolId, params.kind, params.recordId),
        repository.proofsOf(db, params.kind, params.recordId),
      ]);
      return {
        kind: params.kind,
        recordId: params.recordId,
        recordLabel:
          "deliveryNo" in record
            ? `${record.deliveryNo} · ${record.Supplier.name}`
            : recordLabelOf({
                delivery: null,
                cookingBatch: { ...record, completedAt: record.completedAt },
              }),
        corrections: rows.map((row) => toDTO(row, principal)),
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
