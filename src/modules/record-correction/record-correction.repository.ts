import { Prisma } from "../../generated/prisma/client";
import type { PrismaClient } from "../../generated/prisma/client";
import { getPrisma } from "../../utils/database";
import { mealCodeWhere } from "../../utils/school-meal-code";
import { mergeSameSourceBatches } from "../supply-round/batch-source-merge";

type Db = PrismaClient | Prisma.TransactionClient;

export type CorrectionKind =
  | "DELIVERY_DECLARATION"
  | "DELIVERY_INSPECTION"
  | "RETAINED_SAMPLE"
  | "MEAL_DISTRIBUTION"
  | "COOKING_BATCH";

const userSelect = { select: { id: true, fullName: true } } as const;

export const correctionSelect = {
  id: true,
  schoolId: true,
  supplierId: true,
  kind: true,
  deliveryId: true,
  cookingBatchId: true,
  retainedFoodSampleId: true,
  subjectDate: true,
  mealType: true,
  changes: true,
  reason: true,
  status: true,
  requestedByUserId: true,
  requestedAt: true,
  decidedByUserId: true,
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
      updatedAt: true,
      Supplier: { select: { name: true } },
      School: { select: { name: true } },
    },
  },
  retainedFoodSample: {
    select: {
      sampledAt: true,
      storageLocation: true,
      CookingBatch: { select: { batchCode: true } },
      CookingBatchDish: { select: { Dish: { select: { name: true } } } },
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

/** One stored change: a single field of one record/lot/allocation. */
export type StoredChange = {
  target: {
    deliveryItemId?: string | null;
    lotId?: string | null;
    dishId?: string | null;
    mealAllocationId?: string | null;
    storageUnitId?: string | null;
    roleId?: string | null;
  };
  label: string;
  dishName: string | null;
  field:
    | "vehiclePlate"
    | "driverName"
    | "driverPhone"
    | "sourceFacilityId"
    | "lotCode"
    | "receivedQuantity"
    | "manufactureDate"
    | "expiryDate"
    | "decision"
    | "inspectionNote"
    | "photoHash"
    | "storageUnitId"
    | "storageLocation"
    | "quantity"
    | "sampledAt"
    | "mealAllocation"
    | "quantityUsed";
  fieldLabel: string;
  from: string | null;
  to: string | null;
  unit: string | null;
  fromDisplay?: string | null;
  toDisplay?: string | null;
  meta?: Record<string, unknown> | null;
};

export type CorrectionScope = { schoolId?: string; supplierId?: string };

function parseDistributionRecordId(recordId: string): {
  subjectDate: Date;
  mealType: string;
} {
  const [dateStr, mealType] = recordId.split(":");
  return {
    subjectDate: new Date(`${dateStr}T00:00:00.000Z`),
    mealType: mealType ?? "",
  };
}

function subjectWhere(
  kind: CorrectionKind,
  recordId: string,
  schoolId?: string,
) {
  switch (kind) {
    case "DELIVERY_DECLARATION":
    case "DELIVERY_INSPECTION":
      return { deliveryId: recordId };
    case "RETAINED_SAMPLE":
      return { retainedFoodSampleId: recordId };
    case "MEAL_DISTRIBUTION": {
      const { subjectDate, mealType } = parseDistributionRecordId(recordId);
      return {
        ...(schoolId ? { schoolId } : {}),
        subjectDate,
        mealType,
      };
    }
    case "COOKING_BATCH":
      return { cookingBatchId: recordId };
  }
}

/** Bộ lọc danh sách: trạng thái, loại và từ khóa. */
function listWhere(
  query: { status?: string; kind?: CorrectionKind; q?: string },
  scope: CorrectionScope,
  onlyRequestedBy: string | null,
): Prisma.RecordCorrectionWhereInput {
  const contains = (value: string) => ({
    contains: value,
    mode: "insensitive" as const,
  });
  return {
    ...(scope.schoolId ? { schoolId: scope.schoolId } : {}),
    ...(scope.supplierId ? { supplierId: scope.supplierId } : {}),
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
            { delivery: { School: { name: contains(query.q) } } },
            {
              retainedFoodSample: {
                CookingBatch: { batchCode: contains(query.q) },
              },
            },
            {
              retainedFoodSample: {
                CookingBatchDish: { Dish: { name: contains(query.q) } },
              },
            },
            { mealType: contains(query.q) },
          ],
        }
      : {}),
  };
}

export function createRecordCorrectionRepository() {
  return {
    connect: getPrisma,
    listWhere,

    async lockDelivery(tx: Prisma.TransactionClient, id: string) {
      await tx.$queryRaw`SELECT id FROM foodprint.deliveries WHERE id = ${id}::uuid FOR UPDATE`;
    },
    async lockSample(tx: Prisma.TransactionClient, id: string) {
      await tx.$queryRaw`SELECT id FROM foodprint.retained_food_samples WHERE id = ${id}::uuid FOR UPDATE`;
    },
    async lockMealAllocations(
      tx: Prisma.TransactionClient,
      schoolId: string,
      subjectDate: Date,
    ) {
      await tx.$queryRaw`
        SELECT ma.id
        FROM foodprint.meal_allocations ma
        JOIN foodprint.daily_meal_portions dmp ON dmp.id = ma.daily_meal_portion_id
        JOIN foodprint.classes c ON c.id = dmp.class_id
        WHERE c.school_id = ${schoolId}::uuid AND dmp.meal_date = ${subjectDate}::date
        FOR UPDATE
      `;
    },

    readDeliveryForSupplier(db: Db, id: string, supplierId: string) {
      return db.delivery.findFirst({
        where: { id, supplierId },
        select: {
          id: true,
          deliveryNo: true,
          status: true,
          arrivedAt: true,
          expectedArrivalAt: true,
          vehiclePlate: true,
          driverName: true,
          driverPhone: true,
          updatedAt: true,
          School: { select: { name: true } },
          Supplier: { select: { name: true } },
          blockchainProofs: {
            where: { entityType: "DELIVERY_DECLARATION" },
            select: { id: true, version: true, createdAt: true },
            orderBy: { version: "desc" },
            take: 1,
          },
          deliveryItems: {
            select: {
              id: true,
              ingredientEntryId: true,
              actualQuantity: true,
              unit: true,
              sourceFacilityId: true,
              SourceFacility: { select: { id: true, name: true } },
              Ingredient: { select: { name: true } },
              ingredientLots: {
                select: {
                  id: true,
                  lotCode: true,
                  receivedQuantity: true,
                  availableQuantity: true,
                  status: true,
                  unit: true,
                  manufactureDate: true,
                  expiryDate: true,
                  sourceFacilityId: true,
                  cookingBatchLots: {
                    select: { cookingBatchId: true },
                    take: 1,
                  },
                },
              },
            },
          },
        },
      });
    },

    findSupplierFacilities(db: Db, supplierId: string, ids: string[]) {
      return db.sourceFacility.findMany({
        where: { id: { in: ids }, supplierId },
        select: { id: true, name: true, status: true },
      });
    },

    readDeliveryForInspection(db: Db, id: string, schoolId: string) {
      return db.delivery.findFirst({
        where: { id, schoolId },
        select: {
          id: true,
          deliveryNo: true,
          status: true,
          receivedAt: true,
          arrivedAt: true,
          supplyRequestId: true,
          updatedAt: true,
          Supplier: { select: { name: true } },
          deliveryApprovals: {
            select: {
              id: true,
              userId: true,
              roleId: true,
              decision: true,
              reason: true,
              photoPublicId: true,
              photoHash: true,
              decidedAt: true,
              Role: { select: { code: true } },
            },
          },
          deliveryItems: {
            select: {
              id: true,
              actualQuantity: true,
              IngredientEntry: { select: { handlingType: true } },
              SupplyRequestItem: {
                select: {
                  IngredientEntry: { select: { handlingType: true } },
                },
              },
              Ingredient: { select: { name: true } },
              ingredientLots: {
                select: {
                  id: true,
                  lotCode: true,
                  receivedQuantity: true,
                  availableQuantity: true,
                  unit: true,
                  status: true,
                  cookingBatchLots: {
                    select: { cookingBatchId: true },
                    take: 1,
                  },
                },
              },
            },
          },
        },
      });
    },

    /**
     * publicId của ảnh hiện đang gắn trên phiếu kiểm nhận / mẫu lưu theo mã băm, cho yêu cầu
     * điều chỉnh ảnh cũ chưa lưu `previousPhotoPublicId` (specs/correction-photo-preview).
     * Khoá theo mã băm; ảnh đã bị thay thì không còn tìm thấy.
     */
    async findPhotoPublicIds(
      db: Db,
      refs: {
        deliveryId: string | null;
        sampleId: string | null;
        photoHash: string;
      }[],
    ): Promise<Map<string, string>> {
      const deliveries = refs.filter((r) => r.deliveryId);
      const samples = refs.filter((r) => r.sampleId);
      const [approvals, sampleRows] = await Promise.all([
        deliveries.length
          ? db.deliveryApproval.findMany({
              where: {
                OR: deliveries.map((r) => ({
                  deliveryId: r.deliveryId as string,
                  photoHash: r.photoHash,
                })),
              },
              select: { photoHash: true, photoPublicId: true },
            })
          : [],
        samples.length
          ? db.retainedFoodSample.findMany({
              where: {
                OR: samples.map((r) => ({
                  id: r.sampleId as string,
                  photoHash: r.photoHash,
                })),
              },
              select: { photoHash: true, photoPublicId: true },
            })
          : [],
      ]);
      const map = new Map<string, string>();
      for (const row of [...approvals, ...sampleRows])
        if (row.photoHash && row.photoPublicId)
          map.set(row.photoHash, row.photoPublicId);
      return map;
    },

    async findSchoolInspectionTiers(db: Db, schoolId: string) {
      const rows = await db.schoolDeliveryInspectionRole.findMany({
        where: { schoolId },
        select: { tier: true, Role: { select: { code: true } } },
      });
      return rows.map((r) => ({ tier: r.tier, roleCode: r.Role.code }));
    },

    readSample(db: Db, id: string, schoolId: string) {
      return db.retainedFoodSample.findFirst({
        where: { id, CookingBatch: { schoolId } },
        select: {
          id: true,
          cookingBatchId: true,
          dishId: true,
          sampledAt: true,
          quantity: true,
          unit: true,
          storageUnitId: true,
          storageLocation: true,
          photoPublicId: true,
          photoHash: true,
          status: true,
          createdAt: true,
          CookingBatch: {
            select: { schoolId: true, batchCode: true, completedAt: true },
          },
          CookingBatchDish: { select: { Dish: { select: { name: true } } } },
          storageUnit: { select: { id: true, name: true } },
        },
      });
    },

    readStorageUnit(db: Db, id: string, schoolId: string) {
      return db.sampleStorageUnit.findFirst({
        where: { id, schoolId },
        select: {
          id: true,
          name: true,
          status: true,
          capacity: true,
          currentUsage: true,
          compartmentCount: true,
        },
      });
    },

    countStoredInUnit(db: Db, storageUnitId: string) {
      return db.retainedFoodSample.count({
        where: { storageUnitId, status: "STORED" },
      });
    },

    findStoredInCompartment(
      db: Db,
      storageUnitId: string,
      storageLocation: string,
      excludeSampleId: string,
    ) {
      return db.retainedFoodSample.findFirst({
        where: {
          storageUnitId,
          status: "STORED",
          id: { not: excludeSampleId },
          OR: [
            { storageLocation },
            { storageLocation: { endsWith: ` – ${storageLocation}` } },
          ],
        },
        select: { id: true },
      });
    },

    async readMealDistribution(
      db: Db,
      schoolId: string,
      subjectDate: Date,
      mealType: string,
    ) {
      const mealWhere = mealCodeWhere(mealType);
      const [allocations, cookingBatches, classAllergies, schoolMeal] =
        await Promise.all([
          db.mealAllocation.findMany({
            where: {
              DailyMealPortion: {
                mealDate: subjectDate,
                Class: { schoolId },
                ...mealWhere,
              },
            },
            select: {
              id: true,
              status: true,
              distributedAt: true,
              dailyMealPortionId: true,
              DailyMealPortion: {
                select: {
                  id: true,
                  classId: true,
                  mealDate: true,
                  totalPortions: true,
                  Class: { select: { id: true, name: true, gradeId: true } },
                  mealComplaints: { select: { id: true }, take: 1 },
                  portionGroups: {
                    select: {
                      portionGroup: {
                        select: {
                          isDefault: true,
                          avoidances: {
                            select: {
                              ingredientEntry: {
                                select: { ingredientId: true },
                              },
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
              mealAllocationBatches: {
                select: {
                  cookingBatchId: true,
                  dishId: true,
                  allocatedPortions: true,
                  CookingBatch: { select: { batchCode: true } },
                  CookingBatchDish: {
                    select: { Dish: { select: { name: true } } },
                  },
                },
              },
            },
            orderBy: { DailyMealPortion: { Class: { name: "asc" } } },
          }),
          db.cookingBatch.findMany({
            where: { schoolId, serviceDate: subjectDate, ...mealWhere },
            select: {
              id: true,
              batchCode: true,
              status: true,
              plannedPortions: true,
              MenuDay: {
                select: {
                  WeeklyMenu: {
                    select: {
                      isSchoolWide: true,
                      grades: { select: { gradeId: true } },
                    },
                  },
                },
              },
              dishes: {
                select: {
                  dishId: true,
                  plannedPortions: true,
                  Dish: { select: { name: true } },
                },
              },
              cookingBatchLots: {
                select: {
                  dishId: true,
                  ingredientLotId: true,
                  quantityUsed: true,
                  unit: true,
                  IngredientLot: {
                    select: {
                      DeliveryItem: { select: { ingredientId: true } },
                    },
                  },
                },
              },
            },
          }),
          db.classAllergy.findMany({
            where: { Class: { schoolId } },
            select: {
              classId: true,
              IngredientEntry: { select: { ingredientId: true } },
            },
          }),
          db.schoolMeal.findFirst({
            where: { schoolId, code: mealType },
            select: { name: true },
          }),
        ]);
      return {
        allocations,
        cookingBatches,
        classAllergies: classAllergies.map((row) => ({
          classId: row.classId,
          ingredientId: row.IngredientEntry.ingredientId,
        })),
        mealName: schoolMeal?.name ?? mealType,
      };
    },

    /** Newest proof of the record; a correction always builds on it. */
    latestProof(
      db: Db,
      kind: CorrectionKind,
      recordId: string,
      schoolId?: string,
    ) {
      if (kind === "MEAL_DISTRIBUTION") {
        const { subjectDate } = parseDistributionRecordId(recordId);
        return db.blockchainProof.findFirst({
          where: {
            entityType: "MEAL_DISTRIBUTION",
            schoolId: schoolId!,
            subjectDate,
          },
          select: { id: true, version: true, transactionStatus: true },
          orderBy: { version: "desc" },
        });
      }
      const entityType =
        kind === "DELIVERY_DECLARATION"
          ? "DELIVERY_DECLARATION"
          : kind === "DELIVERY_INSPECTION"
            ? "DELIVERY_INSPECTION"
            : kind === "RETAINED_SAMPLE"
              ? "RETAINED_SAMPLE"
              : "COOKING_BATCH";
      return db.blockchainProof.findFirst({
        where: {
          entityType,
          ...(kind === "RETAINED_SAMPLE" ? { eventType: "STORED" } : {}),
          ...subjectWhere(kind, recordId, schoolId),
        },
        select: { id: true, version: true, transactionStatus: true },
        orderBy: { version: "desc" },
      });
    },

    findPending(
      db: Db,
      kind: CorrectionKind,
      recordId: string,
      schoolId?: string,
    ) {
      return db.recordCorrection.findFirst({
        where: {
          status: "PENDING",
          kind,
          ...subjectWhere(kind, recordId, schoolId),
        },
        select: { id: true },
      });
    },

    async create(
      tx: Prisma.TransactionClient,
      data: {
        schoolId: string | null;
        supplierId: string | null;
        kind: CorrectionKind;
        recordId: string;
        baseProofId: string | null;
        changes: StoredChange[];
        reason: string;
        requestedByUserId: string;
        status?: "PENDING" | "APPROVED";
        decidedByUserId?: string | null;
        decidedAt?: Date | null;
      },
    ) {
      const subject =
        data.kind === "MEAL_DISTRIBUTION"
          ? parseDistributionRecordId(data.recordId)
          : subjectWhere(data.kind, data.recordId);
      return tx.recordCorrection.create({
        data: {
          schoolId: data.schoolId,
          supplierId: data.supplierId,
          kind: data.kind,
          ...subject,
          baseProofId: data.baseProofId,
          changes: data.changes as unknown as Prisma.InputJsonValue,
          reason: data.reason,
          requestedByUserId: data.requestedByUserId,
          status: data.status ?? "PENDING",
          decidedByUserId: data.decidedByUserId ?? null,
          decidedAt: data.decidedAt ?? null,
        },
        select: correctionSelect,
      });
    },

    find(db: Db, id: string, scope: CorrectionScope) {
      return db.recordCorrection.findFirst({
        where: {
          id,
          ...(scope.schoolId ? { schoolId: scope.schoolId } : {}),
          ...(scope.supplierId ? { supplierId: scope.supplierId } : {}),
        },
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
      scope: CorrectionScope,
      kind: CorrectionKind,
      recordId: string,
    ) {
      return db.recordCorrection.findMany({
        where: {
          ...(scope.schoolId ? { schoolId: scope.schoolId } : {}),
          ...(scope.supplierId ? { supplierId: scope.supplierId } : {}),
          kind,
          ...subjectWhere(kind, recordId, scope.schoolId),
        },
        select: correctionSelect,
        orderBy: [{ requestedAt: "desc" }, { id: "asc" }],
        take: 100,
      });
    },

    proofsOf(
      db: Db,
      kind: CorrectionKind,
      recordId: string,
      schoolId?: string,
    ) {
      if (kind === "MEAL_DISTRIBUTION") {
        const { subjectDate } = parseDistributionRecordId(recordId);
        return db.blockchainProof.findMany({
          where: {
            entityType: "MEAL_DISTRIBUTION",
            schoolId: schoolId!,
            subjectDate,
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
      }
      const entityType =
        kind === "DELIVERY_DECLARATION"
          ? "DELIVERY_DECLARATION"
          : kind === "DELIVERY_INSPECTION"
            ? "DELIVERY_INSPECTION"
            : kind === "RETAINED_SAMPLE"
              ? "RETAINED_SAMPLE"
              : "COOKING_BATCH";
      return db.blockchainProof.findMany({
        where: {
          entityType,
          ...subjectWhere(kind, recordId, schoolId),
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

    async applyDeclaration(
      tx: Prisma.TransactionClient,
      deliveryId: string,
      changes: StoredChange[],
    ) {
      const deliveryData: Prisma.DeliveryUpdateInput = {};
      for (const change of changes) {
        if (change.field === "vehiclePlate")
          deliveryData.vehiclePlate = change.to;
        else if (change.field === "driverName")
          deliveryData.driverName = change.to;
        else if (change.field === "driverPhone")
          deliveryData.driverPhone = change.to;
      }
      if (Object.keys(deliveryData).length) {
        await tx.delivery.update({
          where: { id: deliveryId },
          data: deliveryData,
          select: { id: true },
        });
      }
      const itemSources = new Map<string, string>();
      const lotPatches = new Map<string, Prisma.IngredientLotUpdateInput>();
      for (const change of changes) {
        const itemId = change.target.deliveryItemId ?? null;
        const lotId = change.target.lotId ?? null;
        if (change.field === "sourceFacilityId" && itemId && change.to) {
          itemSources.set(itemId, change.to);
        }
        if (lotId) {
          const patch = lotPatches.get(lotId) ?? {};
          if (change.field === "lotCode" && change.to)
            patch.lotCode = change.to;
          if (change.field === "manufactureDate")
            patch.manufactureDate = change.to
              ? new Date(`${change.to}T00:00:00.000Z`)
              : null;
          if (change.field === "expiryDate")
            patch.expiryDate = change.to
              ? new Date(`${change.to}T00:00:00.000Z`)
              : null;
          lotPatches.set(lotId, patch);
        }
      }
      for (const [itemId, facilityId] of itemSources) {
        // Đổi nguồn cung: cập nhật cả tên/mã nguồn lưu sẵn để truy xuất, phiếu giao hiện đúng nguồn mới.
        // Mẻ nấu giữ nguyên, không lập lại (specs/supply-round-qa-fixes phần G).
        const facility = await tx.sourceFacility.findUnique({
          where: { id: facilityId },
          select: { name: true, facilityCode: true },
        });
        await tx.deliveryItem.update({
          where: { id: itemId },
          data: {
            sourceFacilityId: facilityId,
            ...(facility
              ? {
                  sourceFacilityNameSnapshot: facility.name,
                  sourceFacilityCodeSnapshot: facility.facilityCode,
                }
              : {}),
          },
          select: { id: true },
        });
        await tx.ingredientLot.updateMany({
          where: { deliveryItemId: itemId },
          data: { sourceFacilityId: facilityId },
        });
      }
      for (const [lotId, patch] of lotPatches) {
        await tx.ingredientLot.update({
          where: { id: lotId },
          data: patch,
          select: { id: true },
        });
      }
      // Đổi nguồn làm hai nguồn thành một: gộp các mẻ cùng món, cùng bữa có cùng nguồn (FR-G008).
      if (itemSources.size) await mergeSameSourceBatches(tx, deliveryId);
    },

    async applyInspectionDecision(
      tx: Prisma.TransactionClient,
      input: {
        deliveryId: string;
        supplyRequestId: string | null;
        approvalId: string;
        nextDecision: "APPROVE" | "REJECT";
        nextNote: string | null;
        nextPhotoPublicId: string | null;
        nextPhotoHash: string | null;
        nextStatus: "RECEIVED" | "REJECTED";
        statusChanged: boolean;
        actorId: string;
        requestedByUserId: string;
        now: Date;
        correctionId: string;
        lots: {
          id: string;
          receivedQuantity: Prisma.Decimal;
          availableQuantity: Prisma.Decimal;
          unit: string;
        }[];
      },
    ) {
      await tx.deliveryApproval.update({
        where: { id: input.approvalId },
        data: {
          decision: input.nextDecision,
          reason: input.nextNote,
          photoPublicId: input.nextPhotoPublicId,
          photoHash: input.nextPhotoHash,
          decidedAt: input.now,
        },
        select: { id: true },
      });
      if (!input.statusChanged) return;

      if (input.nextStatus === "REJECTED") {
        for (const lot of input.lots) {
          const updated = await tx.ingredientLot.updateMany({
            where: {
              id: lot.id,
              availableQuantity: lot.receivedQuantity,
            },
            data: { availableQuantity: 0, status: "BLOCKED" },
          });
          if (updated.count !== 1)
            throw new Error("Tồn kho lô vừa thay đổi, không thể hoàn tác.");
          await tx.inventoryTransaction.create({
            data: {
              ingredientLotId: lot.id,
              movementType: "ADJUSTMENT_OUT",
              quantity: lot.receivedQuantity,
              unit: lot.unit,
              createdByUserId: input.actorId,
              referenceType: "RECORD_CORRECTION",
              referenceId: input.correctionId,
              note: `Duyệt lại kiểm nhận sang Không đạt (${input.correctionId})`,
            },
            select: { id: true },
          });
        }
        await tx.delivery.update({
          where: { id: input.deliveryId },
          data: {
            status: "REJECTED",
            receivedAt: null,
            receivedByUserId: null,
          },
          select: { id: true },
        });
        if (input.supplyRequestId) {
          await tx.supplyRequest.updateMany({
            where: { id: input.supplyRequestId, status: "COMPLETED" },
            data: { status: "IN_PROGRESS" },
          });
        }
        return;
      }

      for (const lot of input.lots) {
        const updated = await tx.ingredientLot.updateMany({
          where: { id: lot.id, status: "BLOCKED", availableQuantity: 0 },
          data: {
            availableQuantity: lot.receivedQuantity,
            status: "AVAILABLE",
          },
        });
        if (updated.count !== 1)
          throw new Error("Trạng thái lô vừa thay đổi, không thể nhập kho.");
        await tx.inventoryTransaction.create({
          data: {
            ingredientLotId: lot.id,
            movementType: "ADJUSTMENT_IN",
            quantity: lot.receivedQuantity,
            unit: lot.unit,
            createdByUserId: input.actorId,
            referenceType: "RECORD_CORRECTION",
            referenceId: input.correctionId,
            note: `Duyệt lại kiểm nhận sang Đạt (${input.correctionId})`,
          },
          select: { id: true },
        });
      }
      await tx.delivery.update({
        where: { id: input.deliveryId },
        data: {
          status: "RECEIVED",
          receivedAt: input.now,
          receivedByUserId: input.requestedByUserId,
        },
        select: { id: true },
      });
      if (input.supplyRequestId) {
        const remaining = await tx.delivery.count({
          where: {
            supplyRequestId: input.supplyRequestId,
            status: { notIn: ["RECEIVED", "CANCELLED", "CANCELLED_MEAL"] },
          },
        });
        if (remaining === 0) {
          await tx.supplyRequest.updateMany({
            where: {
              id: input.supplyRequestId,
              status: { in: ["IN_PROGRESS", "ACCEPTED"] },
            },
            data: { status: "COMPLETED" },
          });
        }
      }
    },

    async applySampleCorrection(
      tx: Prisma.TransactionClient,
      input: {
        sampleId: string;
        oldStorageUnitId: string | null;
        newStorageUnitId: string | null;
        newStorageLocation: string | null;
        newQuantity: Prisma.Decimal | null;
        newSampledAt: Date | null;
        newPhotoPublicId: string | null | undefined;
        newPhotoHash: string | null | undefined;
      },
    ) {
      await tx.retainedFoodSample.update({
        where: { id: input.sampleId, status: "STORED" },
        data: {
          ...(input.newStorageUnitId !== null
            ? { storageUnitId: input.newStorageUnitId }
            : {}),
          ...(input.newStorageLocation !== null
            ? { storageLocation: input.newStorageLocation }
            : {}),
          ...(input.newQuantity !== null
            ? { quantity: input.newQuantity }
            : {}),
          ...(input.newSampledAt !== null
            ? { sampledAt: input.newSampledAt }
            : {}),
          ...(input.newPhotoPublicId !== undefined
            ? { photoPublicId: input.newPhotoPublicId }
            : {}),
          ...(input.newPhotoHash !== undefined
            ? { photoHash: input.newPhotoHash }
            : {}),
        },
        select: { id: true },
      });
      if (
        input.newStorageUnitId &&
        input.oldStorageUnitId &&
        input.newStorageUnitId !== input.oldStorageUnitId
      ) {
        await tx.sampleStorageUnit.updateMany({
          where: { id: input.oldStorageUnitId, currentUsage: { gt: 0 } },
          data: { currentUsage: { decrement: 1 } },
        });
        await tx.sampleStorageUnit.update({
          where: { id: input.newStorageUnitId },
          data: { currentUsage: { increment: 1 } },
          select: { id: true },
        });
      }
    },

    async applyMealDistributionCorrection(
      tx: Prisma.TransactionClient,
      entries: {
        mealAllocationId: string;
        batches: {
          cookingBatchId: string;
          dishId: string;
          allocatedPortions: Prisma.Decimal;
          materials: {
            ingredientLotId: string;
            ingredientId: string;
            quantity: Prisma.Decimal;
            quantityPerPortion: Prisma.Decimal;
            unit: string;
          }[];
        }[];
      }[],
    ) {
      for (const entry of entries) {
        await tx.mealAllocationBatch.deleteMany({
          where: { mealAllocationId: entry.mealAllocationId },
        });
        for (const batch of entry.batches) {
          await tx.mealAllocationBatch.create({
            data: {
              mealAllocationId: entry.mealAllocationId,
              cookingBatchId: batch.cookingBatchId,
              dishId: batch.dishId,
              allocatedPortions: batch.allocatedPortions,
              allocationVersion: batch.materials.length > 0 ? 2 : 1,
              ...(batch.materials.length > 0
                ? {
                    materials: {
                      create: batch.materials.map((m) => ({
                        ingredientLotId: m.ingredientLotId,
                        ingredientId: m.ingredientId,
                        quantity: m.quantity,
                        quantityPerPortion: m.quantityPerPortion,
                        unit: m.unit,
                      })),
                    },
                  }
                : {}),
            },
          });
        }
      }
    },
  };
}

export type RecordCorrectionRepository = ReturnType<
  typeof createRecordCorrectionRepository
>;
