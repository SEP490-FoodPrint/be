import { Prisma } from "../../generated/prisma/client";
import type { PrismaClient } from "../../generated/prisma/client";
import { getPrisma } from "../../utils/database";

type Db = PrismaClient | Prisma.TransactionClient;

export type CorrectionKind = "DELIVERY_INSPECTION" | "COOKING_BATCH";

const userSelect = { select: { id: true, fullName: true } } as const;

export const correctionSelect = {
  id: true,
  schoolId: true,
  kind: true,
  deliveryId: true,
  cookingBatchId: true,
  changes: true,
  reason: true,
  status: true,
  requestedByUserId: true,
  requestedAt: true,
  decidedAt: true,
  decisionNote: true,
  requestedBy: userSelect,
  decidedBy: userSelect,
  baseProof: { select: { id: true, version: true } },
  newProof: {
    select: {
      id: true,
      version: true,
      transactionStatus: true,
      transactionHash: true,
    },
  },
  delivery: {
    select: {
      deliveryNo: true,
      receivedAt: true,
      Supplier: { select: { name: true } },
    },
  },
  cookingBatch: {
    select: {
      batchCode: true,
      completedAt: true,
      dishes: { select: { Dish: { select: { name: true } } } },
    },
  },
} as const satisfies Prisma.RecordCorrectionSelect;

export type CorrectionRow = Prisma.RecordCorrectionGetPayload<{
  select: typeof correctionSelect;
}>;

/** One stored change: a single field of one lot, with the names it had when sent. */
export type StoredChange = {
  target: { lotId: string; dishId: string | null };
  label: string;
  dishName: string | null;
  field: "receivedQuantity" | "manufactureDate" | "expiryDate" | "quantityUsed";
  fieldLabel: string;
  from: string | null;
  to: string | null;
  unit: string | null;
};

const subjectWhere = (kind: CorrectionKind, recordId: string) =>
  kind === "DELIVERY_INSPECTION"
    ? { deliveryId: recordId }
    : { cookingBatchId: recordId };

/** Bộ lọc danh sách: trạng thái, loại và từ khóa (số phiếu, mã mẻ, NCC, người gửi, lý do). */
function listWhere(
  query: { status?: string; kind?: CorrectionKind; q?: string },
  schoolId: string,
  onlyRequestedBy: string | null,
): Prisma.RecordCorrectionWhereInput {
  const contains = (value: string) => ({
    contains: value,
    mode: "insensitive" as const,
  });
  return {
    schoolId,
    ...(query.status ? { status: query.status } : {}),
    ...(query.kind ? { kind: query.kind } : {}),
    ...(onlyRequestedBy ? { requestedByUserId: onlyRequestedBy } : {}),
    ...(query.q
      ? {
          OR: [
            { reason: contains(query.q) },
            { requestedBy: { fullName: contains(query.q) } },
            { delivery: { deliveryNo: contains(query.q) } },
            { delivery: { Supplier: { name: contains(query.q) } } },
            { cookingBatch: { batchCode: contains(query.q) } },
            {
              cookingBatch: {
                dishes: { some: { Dish: { name: contains(query.q) } } },
              },
            },
          ],
        }
      : {}),
  };
}

export function createRecordCorrectionRepository() {
  return {
    connect: getPrisma,
    listWhere,

    /** Locks the delivery row so two approvals of the same record run one after the other. */
    async lockDelivery(tx: Prisma.TransactionClient, id: string) {
      await tx.$queryRaw`SELECT id FROM foodprint.deliveries WHERE id = ${id}::uuid FOR UPDATE`;
    },
    async lockCookingBatch(tx: Prisma.TransactionClient, id: string) {
      await tx.$queryRaw`SELECT id FROM foodprint.cooking_batches WHERE id = ${id}::uuid FOR UPDATE`;
    },

    readDelivery(db: Db, id: string, schoolId: string) {
      return db.delivery.findFirst({
        where: { id, schoolId },
        select: {
          id: true,
          deliveryNo: true,
          status: true,
          receivedAt: true,
          Supplier: { select: { name: true } },
          deliveryItems: {
            select: {
              id: true,
              actualQuantity: true,
              Ingredient: { select: { name: true } },
              ingredientLots: {
                select: {
                  id: true,
                  lotCode: true,
                  receivedQuantity: true,
                  availableQuantity: true,
                  unit: true,
                  status: true,
                  manufactureDate: true,
                  expiryDate: true,
                },
              },
            },
          },
        },
      });
    },

    readCookingBatch(db: Db, id: string, schoolId: string) {
      return db.cookingBatch.findFirst({
        where: { id, schoolId },
        select: {
          id: true,
          batchCode: true,
          status: true,
          completedAt: true,
          dishes: { select: { Dish: { select: { name: true } } } },
          cookingBatchLots: {
            select: {
              ingredientLotId: true,
              dishId: true,
              quantityUsed: true,
              sampleQuantity: true,
              unit: true,
              CookingBatchDish: {
                select: { Dish: { select: { name: true } } },
              },
              IngredientLot: {
                select: {
                  id: true,
                  lotCode: true,
                  availableQuantity: true,
                  unit: true,
                  status: true,
                  DeliveryItem: {
                    select: { Ingredient: { select: { name: true } } },
                  },
                },
              },
            },
          },
        },
      });
    },

    /** Newest proof of the record; a correction always builds on it. */
    latestProof(db: Db, kind: CorrectionKind, recordId: string) {
      return db.blockchainProof.findFirst({
        where: {
          entityType: kind === "DELIVERY_INSPECTION" ? kind : "COOKING_BATCH",
          ...subjectWhere(kind, recordId),
        },
        select: { id: true, version: true, transactionStatus: true },
        orderBy: { version: "desc" },
      });
    },

    findPending(db: Db, kind: CorrectionKind, recordId: string) {
      return db.recordCorrection.findFirst({
        where: { status: "PENDING", ...subjectWhere(kind, recordId) },
        select: { id: true },
      });
    },

    async create(
      tx: Prisma.TransactionClient,
      data: {
        schoolId: string;
        kind: CorrectionKind;
        recordId: string;
        baseProofId: string | null;
        changes: StoredChange[];
        reason: string;
        requestedByUserId: string;
      },
    ) {
      return tx.recordCorrection.create({
        data: {
          schoolId: data.schoolId,
          kind: data.kind,
          ...subjectWhere(data.kind, data.recordId),
          baseProofId: data.baseProofId,
          changes: data.changes as unknown as Prisma.InputJsonValue,
          reason: data.reason,
          requestedByUserId: data.requestedByUserId,
        },
        select: correctionSelect,
      });
    },

    find(db: Db, id: string, schoolId: string) {
      return db.recordCorrection.findFirst({
        where: { id, schoolId },
        select: correctionSelect,
      });
    },

    list(
      db: Db,
      where: Prisma.RecordCorrectionWhereInput,
      window: { skip: number; take: number },
    ) {
      return db.recordCorrection.findMany({
        where,
        select: correctionSelect,
        orderBy: [{ requestedAt: "desc" }, { id: "asc" }],
        ...window,
      });
    },

    count(db: Db, where: Prisma.RecordCorrectionWhereInput) {
      return db.recordCorrection.count({ where });
    },

    /** Requests per kind and status, with the oldest request time of each group. */
    summarize(db: Db, where: Prisma.RecordCorrectionWhereInput) {
      return db.recordCorrection.groupBy({
        by: ["kind", "status"],
        where,
        _count: { _all: true },
        _min: { requestedAt: true },
      });
    },

    listForRecord(
      db: Db,
      schoolId: string,
      kind: CorrectionKind,
      recordId: string,
    ) {
      return db.recordCorrection.findMany({
        where: { schoolId, kind, ...subjectWhere(kind, recordId) },
        select: correctionSelect,
        orderBy: [{ requestedAt: "desc" }, { id: "asc" }],
        take: 100,
      });
    },

    proofsOf(db: Db, kind: CorrectionKind, recordId: string) {
      return db.blockchainProof.findMany({
        where: {
          entityType: kind === "DELIVERY_INSPECTION" ? kind : "COOKING_BATCH",
          ...subjectWhere(kind, recordId),
        },
        select: {
          id: true,
          version: true,
          changeReason: true,
          transactionStatus: true,
          transactionHash: true,
          createdAt: true,
        },
        orderBy: { version: "desc" },
      });
    },

    /** Moves a PENDING request on; 0 means someone else decided it first. */
    async decide(
      tx: Prisma.TransactionClient,
      id: string,
      data: {
        status: "APPROVED" | "REJECTED" | "WITHDRAWN";
        decidedByUserId: string | null;
        decisionNote: string | null;
        decidedAt: Date;
      },
    ) {
      const result = await tx.recordCorrection.updateMany({
        where: { id, status: "PENDING" },
        data,
      });
      return result.count;
    },

    setNewProof(tx: Prisma.TransactionClient, id: string, proofId: string) {
      return tx.recordCorrection.update({
        where: { id },
        data: { newProofId: proofId },
        select: { id: true },
      });
    },

    /**
     * Writes the corrected receipt of one lot. Stock moves by the same delta; the
     * condition on `availableQuantity` makes a concurrent use fail instead of going negative.
     */
    async correctLotReceipt(
      tx: Prisma.TransactionClient,
      input: {
        lotId: string;
        deliveryItemId: string;
        delta: Prisma.Decimal;
        receivedQuantity: Prisma.Decimal | null;
        manufactureDate: Date | null | undefined;
        expiryDate: Date | null | undefined;
        nextStatus: "AVAILABLE" | "DEPLETED" | null;
      },
    ) {
      const quantityChanged = input.receivedQuantity !== null;
      const changed = await tx.ingredientLot.updateMany({
        where: {
          id: input.lotId,
          ...(quantityChanged && input.delta.isNegative()
            ? { availableQuantity: { gte: input.delta.neg() } }
            : {}),
        },
        data: {
          ...(quantityChanged
            ? {
                receivedQuantity: input.receivedQuantity!,
                availableQuantity: { increment: input.delta },
              }
            : {}),
          ...(input.nextStatus ? { status: input.nextStatus } : {}),
          ...(input.manufactureDate !== undefined
            ? { manufactureDate: input.manufactureDate }
            : {}),
          ...(input.expiryDate !== undefined
            ? { expiryDate: input.expiryDate }
            : {}),
        },
      });
      if (changed.count !== 1) return false;
      if (quantityChanged && !input.delta.isZero())
        await tx.deliveryItem.update({
          where: { id: input.deliveryItemId },
          data: { actualQuantity: { increment: input.delta } },
          select: { id: true },
        });
      return true;
    },

    /** Writes the corrected usage of one lot in a batch and moves stock the other way. */
    async correctBatchLotUsage(
      tx: Prisma.TransactionClient,
      input: {
        cookingBatchId: string;
        dishId: string;
        ingredientLotId: string;
        quantityUsed: Prisma.Decimal;
        /** Extra stock taken from the lot, in the lot's unit; negative gives stock back. */
        stockDelta: Prisma.Decimal;
        nextStatus: "AVAILABLE" | "DEPLETED" | null;
      },
    ) {
      const changed = await tx.ingredientLot.updateMany({
        where: {
          id: input.ingredientLotId,
          ...(input.stockDelta.isPositive()
            ? { availableQuantity: { gte: input.stockDelta } }
            : {}),
        },
        data: {
          availableQuantity: { decrement: input.stockDelta },
          ...(input.nextStatus ? { status: input.nextStatus } : {}),
        },
      });
      if (changed.count !== 1) return false;
      await tx.cookingBatchLot.update({
        where: {
          cookingBatchId_dishId_ingredientLotId: {
            cookingBatchId: input.cookingBatchId,
            dishId: input.dishId,
            ingredientLotId: input.ingredientLotId,
          },
        },
        data: { quantityUsed: input.quantityUsed },
        select: { cookingBatchId: true },
      });
      return true;
    },

    stockMovement(
      tx: Prisma.TransactionClient,
      input: {
        lotId: string;
        quantity: Prisma.Decimal;
        unit: string;
        actorId: string;
        correctionId: string;
        note: string;
      },
    ) {
      if (input.quantity.isZero()) return Promise.resolve(null);
      return tx.inventoryTransaction.create({
        data: {
          ingredientLotId: input.lotId,
          movementType: input.quantity.isPositive()
            ? "ADJUSTMENT_IN"
            : "ADJUSTMENT_OUT",
          quantity: input.quantity.abs(),
          unit: input.unit,
          createdByUserId: input.actorId,
          referenceType: "RECORD_CORRECTION",
          referenceId: input.correctionId,
          note: input.note,
        },
        select: { id: true },
      });
    },
  };
}

export type RecordCorrectionRepository = ReturnType<
  typeof createRecordCorrectionRepository
>;
