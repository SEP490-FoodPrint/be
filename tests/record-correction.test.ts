import assert from "node:assert/strict";
import { test } from "node:test";
import { Prisma, type PrismaClient } from "../src/generated/prisma/client";
import { ROLES } from "../src/constants/roles";
import { classifyData } from "../src/modules/blockchain-proof/blockchain-proof.verification";
import {
  createRecordCorrectionRepository,
  type RecordCorrectionRepository,
} from "../src/modules/record-correction/record-correction.repository";
import { createRecordCorrectionService } from "../src/modules/record-correction/record-correction.service";
import {
  queueRecordCorrectionDecisionNotification,
  queueRecordCorrectionNotification,
} from "../src/modules/record-correction/record-correction.notification";
import { summaryOf } from "../src/modules/record-correction/record-correction.summary";
import {
  validateCorrectionCreate,
  validateCorrectionListQuery,
} from "../src/modules/record-correction/record-correction.validation";
import type { AuthPrincipal } from "../src/types/auth";
import { HttpError } from "../src/utils/http-error";
import { RequestValidationError } from "../src/utils/request-validation";
import type { AuditEntry } from "../src/modules/audit-log/audit-log.service";

const schoolId = "00000000-0000-4000-8000-0000000000a1";
const supplierId = "00000000-0000-4000-8000-0000000000s1";
const deliveryId = "00000000-0000-4000-8000-0000000000d1";
const itemId = "00000000-0000-4000-8000-0000000000i1";
const lotId = "00000000-0000-4000-8000-0000000000e1";
const sampleId = "00000000-0000-4000-8000-0000000000f2";
const unit1Id = "00000000-0000-4000-8000-0000000000u1";
const unit2Id = "00000000-0000-4000-8000-0000000000u2";
const facility1Id = "00000000-0000-4000-8000-0000000000c1";
const facility2Id = "00000000-0000-4000-8000-0000000000c2";
const batch1Id = "00000000-0000-4000-8000-0000000000b1";
const batch2Id = "00000000-0000-4000-8000-0000000000b2";
const dishId = "00000000-0000-4000-8000-0000000000d9";
const alloc1Id = "00000000-0000-4000-8000-0000000000m1";
const alloc2Id = "00000000-0000-4000-8000-0000000000m2";
const ingId = "00000000-0000-4000-8000-0000000000g1";
const primaryRoleId = "00000000-0000-4000-8000-0000000000r1";
const proofId = "00000000-0000-4000-8000-0000000000a9";
const sealedAt = new Date("2026-12-01T03:00:00.000Z");
const D = (value: string | number) => new Prisma.Decimal(value);

function schoolPrincipal(
  id: string,
  role: string,
  permissions: string[],
  roleId = primaryRoleId,
): AuthPrincipal {
  return {
    id,
    username: id,
    fullName: `User ${id.slice(-2)}`,
    roleId,
    role,
    orgType: "SCHOOL",
    schoolId,
    supplierId: null,
    communeFoodSafetyUnitId: null,
    permissions,
  };
}

function supplierPrincipal(
  id: string,
  role: string,
  permissions: string[],
): AuthPrincipal {
  return {
    id,
    username: id,
    fullName: `NCC ${id.slice(-2)}`,
    roleId: "00000000-0000-4000-8000-0000000000r2",
    role,
    orgType: "SUPPLIER",
    schoolId: null,
    supplierId,
    communeFoodSafetyUnitId: null,
    permissions,
  };
}

const bql = schoolPrincipal(
  "00000000-0000-4000-8000-000000000010",
  ROLES.INGREDIENT_MANAGEMENT,
  ["delivery.inspect"],
);
const kitchen = schoolPrincipal(
  "00000000-0000-4000-8000-000000000011",
  ROLES.SCHOOL_KITCHEN_STAFF,
  ["delivery.inspect", "retained_sample.update", "meal_allocation.update"],
  "00000000-0000-4000-8000-0000000000r3",
);
const board = schoolPrincipal(
  "00000000-0000-4000-8000-000000000022",
  ROLES.SCHOOL_MANAGEMENT_BOARD,
  ["record_correction.approve"],
  "00000000-0000-4000-8000-0000000000r4",
);
const supplierStaff = supplierPrincipal(
  "00000000-0000-4000-8000-000000000031",
  ROLES.INGREDIENT_SUPPLIER_STAFF,
  ["supplier_delivery_correction.request"],
);
const supplierAdmin = supplierPrincipal(
  "00000000-0000-4000-8000-000000000032",
  ROLES.INGREDIENT_SUPPLIER_ADMIN,
  [
    "supplier_delivery_correction.request",
    "supplier_delivery_correction.approve",
  ],
);

function database(
  actors: AuthPrincipal[],
  cooking: { started: boolean } = { started: false },
): PrismaClient {
  let current: AuthPrincipal = actors[0];
  const identity = (actor: AuthPrincipal) => ({
    id: actor.id,
    username: actor.username,
    fullName: actor.fullName,
    roleId: actor.roleId,
    schoolId: actor.schoolId,
    supplierId: actor.supplierId,
    communeFoodSafetyUnitId: null,
    status: "ACTIVE",
    Role: {
      code: actor.role,
      type: actor.orgType,
      rolePermissions: actor.permissions.map((code) => ({
        permission: { code, isActive: true },
      })),
    },
    permissionDenials: [],
  });
  const tx = {
    $queryRaw: () => Promise.resolve([]),
    user: {
      findUnique: (args: { where: { id: string } }) => {
        current = actors.find((a) => a.id === args.where.id) ?? current;
        return Promise.resolve(identity(current));
      },
    },
    school: { findUnique: () => Promise.resolve({ status: "ACTIVE" }) },
    supplier: { findUnique: () => Promise.resolve({ status: "ACTIVE" }) },
    // Mẻ dùng hàng của chuyến đã vào nấu (specs/supply-round-qa-fixes phần G).
    ingredientLot: {
      findFirst: () =>
        Promise.resolve(cooking.started ? { id: "lot-in-cooking" } : null),
    },
  };
  return {
    $transaction: (operation: (client: typeof tx) => Promise<unknown>) =>
      operation(tx),
  } as unknown as PrismaClient;
}

function world(at = "2026-12-02T12:00:00.000Z") {
  const lot = {
    id: lotId,
    lotCode: "LOT-1",
    receivedQuantity: D(10),
    availableQuantity: D(10),
    unit: "kg",
    status: "AVAILABLE",
    manufactureDate: new Date("2026-11-28T00:00:00.000Z"),
    expiryDate: new Date("2026-12-20T00:00:00.000Z"),
    sourceFacilityId: facility1Id,
    cookingBatchLots: [] as { cookingBatchId: string }[],
  };
  const state = {
    supplierDeliveryStatus: "IN_TRANSIT",
    arrivedAt: null as Date | null,
    vehiclePlate: "30A-111.11",
    driverName: "Nguyễn Văn A",
    driverPhone: "0912345678",
    sourceFacilityId: facility1Id,
    inspectionStatus: "RECEIVED" as "RECEIVED" | "REJECTED",
    primaryDecision: "APPROVE" as "APPROVE" | "REJECT",
    primaryNote: "Đạt chuẩn",
    primaryPhotoPublicId: "photo-1" as string | null,
    primaryPhotoHash: "hash-1" as string | null,
    sampleStatus: "STORED",
    sampleUnitId: unit1Id,
    sampleLocation: "Tủ 1 – Ngăn 1",
    sampleQuantity: D(120),
    sampleUnit: "g",
    sampleSampledAt: sealedAt,
    samplePhotoHash: "sample-hash-1",
    occupiedCompartments: new Set<string>(),
    alloc1Status: "DISTRIBUTED",
    alloc2Status: "DISTRIBUTED",
    alloc1Complaints: [] as { id: string }[],
    alloc1Batches: [
      { cookingBatchId: batch1Id, dishId, allocatedPortions: D(20) },
    ],
    alloc2Batches: [
      { cookingBatchId: batch2Id, dishId, allocatedPortions: D(20) },
    ],
    classAllergies: [] as { classId: string; ingredientId: string }[],
    proofStatus: "CONFIRMED" as string | null,
    cooking: { started: false },
    proofVersion: 1,
    rows: new Map<string, Record<string, unknown>>(),
    prepared: [] as string[],
    audit: [] as AuditEntry[],
    decisions: [] as {
      status: string;
      decisionNote: string | null;
      resubmitUntil: Date | null | undefined;
    }[],
  };

  let sequence = 0;
  const repo: Partial<RecordCorrectionRepository> = {
    connect: () =>
      Promise.resolve(
        database(
          [bql, kitchen, board, supplierStaff, supplierAdmin],
          state.cooking,
        ),
      ),
    lockDelivery: () => Promise.resolve(),
    lockSample: () => Promise.resolve(),
    lockMealAllocations: () => Promise.resolve(),
    readDeliveryForSupplier: () =>
      Promise.resolve({
        id: deliveryId,
        deliveryNo: "FP-DE-001",
        status: state.supplierDeliveryStatus as "IN_TRANSIT",
        arrivedAt: state.arrivedAt,
        expectedArrivalAt: sealedAt,
        vehiclePlate: state.vehiclePlate,
        driverName: state.driverName,
        driverPhone: state.driverPhone,
        updatedAt: sealedAt,
        School: { name: "Trường A" },
        Supplier: { name: "NCC A" },
        blockchainProofs: [{ id: proofId, version: 1, createdAt: sealedAt }],
        deliveryItems: [
          {
            id: itemId,
            actualQuantity: lot.receivedQuantity,
            unit: "kg",
            sourceFacilityId: state.sourceFacilityId,
            SourceFacility: {
              id: state.sourceFacilityId,
              name:
                state.sourceFacilityId === facility1Id ? "Cơ sở 1" : "Cơ sở 2",
            },
            Ingredient: { name: "Thịt lợn" },
            ingredientLots: [lot],
          },
        ],
      }) as never,
    findSupplierFacilities: (_db, _sup, ids) =>
      Promise.resolve(
        ids.map((id) => ({
          id,
          name: id === facility1Id ? "Cơ sở 1" : "Cơ sở 2",
          status: "ACTIVE" as const,
        })),
      ) as never,
    readDeliveryForInspection: () =>
      Promise.resolve({
        id: deliveryId,
        deliveryNo: "FP-DE-001",
        status: state.inspectionStatus,
        receivedAt: sealedAt,
        arrivedAt: sealedAt,
        supplyRequestId: "req-1",
        updatedAt: sealedAt,
        Supplier: { name: "NCC A" },
        deliveryApprovals: [
          {
            id: "appr-1",
            userId: bql.id,
            roleId: primaryRoleId,
            decision: state.primaryDecision,
            reason: state.primaryNote,
            photoPublicId: state.primaryPhotoPublicId,
            photoHash: state.primaryPhotoHash,
            decidedAt: sealedAt,
            Role: { code: ROLES.INGREDIENT_MANAGEMENT },
          },
        ],
        deliveryItems: [
          {
            id: itemId,
            actualQuantity: lot.receivedQuantity,
            IngredientEntry: { handlingType: "DIRECT_USE" },
            SupplyRequestItem: null,
            Ingredient: { name: "Thịt lợn" },
            ingredientLots: [lot],
          },
        ],
      }) as never,
    findSchoolInspectionTiers: () =>
      Promise.resolve([
        { tier: "PRIMARY", roleCode: ROLES.INGREDIENT_MANAGEMENT },
        { tier: "OPTIONAL", roleCode: ROLES.SCHOOL_KITCHEN_STAFF },
      ]),
    readSample: () =>
      Promise.resolve({
        id: sampleId,
        cookingBatchId: batch1Id,
        dishId,
        sampledAt: state.sampleSampledAt,
        quantity: state.sampleQuantity,
        unit: state.sampleUnit,
        storageUnitId: state.sampleUnitId,
        storageLocation: state.sampleLocation,
        photoPublicId: "sample-photo-1",
        photoHash: state.samplePhotoHash,
        status: state.sampleStatus,
        createdAt: sealedAt,
        CookingBatch: {
          schoolId,
          batchCode: "FP-CB-001",
          completedAt: new Date("2026-12-01T02:00:00.000Z"),
        },
        CookingBatchDish: { Dish: { name: "Thịt kho" } },
        storageUnit: {
          id: state.sampleUnitId,
          name: state.sampleUnitId === unit1Id ? "Tủ 1" : "Tủ 2",
        },
      }) as never,
    readStorageUnit: (_db, id) =>
      Promise.resolve({
        id,
        name: id === unit1Id ? "Tủ 1" : "Tủ 2",
        status: "ACTIVE" as const,
        capacity: 10,
        currentUsage: 1,
        compartmentCount: 12,
      }) as never,
    countStoredInUnit: () => Promise.resolve(1) as never,
    findStoredInCompartment: (_db, uId, comp) =>
      Promise.resolve(
        state.occupiedCompartments.has(`${uId}:${comp}`)
          ? { id: "other" }
          : null,
      ) as never,
    readMealDistribution: () =>
      Promise.resolve({
        mealName: "Bữa trưa",
        classAllergies: state.classAllergies,
        allocations: [
          {
            id: alloc1Id,
            status: state.alloc1Status,
            distributedAt: sealedAt,
            dailyMealPortionId: "dmp-1",
            DailyMealPortion: {
              id: "dmp-1",
              classId: "class-1",
              mealDate: new Date("2026-12-01T00:00:00.000Z"),
              totalPortions: 20,
              Class: { id: "class-1", name: "1A", gradeId: "g-1" },
              mealComplaints: state.alloc1Complaints,
              portionGroups: [],
            },
            mealAllocationBatches: state.alloc1Batches.map((b) => ({
              ...b,
              CookingBatch: {
                batchCode: b.cookingBatchId === batch1Id ? "Lô 1" : "Lô 2",
              },
              CookingBatchDish: { Dish: { name: "Thịt kho" } },
            })),
          },
          {
            id: alloc2Id,
            status: state.alloc2Status,
            distributedAt: sealedAt,
            dailyMealPortionId: "dmp-2",
            DailyMealPortion: {
              id: "dmp-2",
              classId: "class-2",
              mealDate: new Date("2026-12-01T00:00:00.000Z"),
              totalPortions: 20,
              Class: { id: "class-2", name: "1B", gradeId: "g-1" },
              mealComplaints: [],
              portionGroups: [],
            },
            mealAllocationBatches: state.alloc2Batches.map((b) => ({
              ...b,
              CookingBatch: {
                batchCode: b.cookingBatchId === batch1Id ? "Lô 1" : "Lô 2",
              },
              CookingBatchDish: { Dish: { name: "Thịt kho" } },
            })),
          },
        ],
        cookingBatches: [
          {
            id: batch1Id,
            batchCode: "Lô 1",
            status: "COMPLETED",
            plannedPortions: D(20),
            MenuDay: {
              WeeklyMenu: {
                isSchoolWide: false,
                grades: [{ gradeId: "g-1" }],
              },
            },
            dishes: [
              { dishId, plannedPortions: D(20), Dish: { name: "Thịt kho" } },
            ],
            cookingBatchLots: [
              {
                dishId,
                ingredientLotId: lotId,
                quantityUsed: D(4),
                unit: "kg",
                IngredientLot: { DeliveryItem: { ingredientId: ingId } },
              },
            ],
          },
          {
            id: batch2Id,
            batchCode: "Lô 2",
            status: "COMPLETED",
            plannedPortions: D(20),
            MenuDay: {
              WeeklyMenu: {
                isSchoolWide: false,
                grades: [{ gradeId: "g-1" }],
              },
            },
            dishes: [
              { dishId, plannedPortions: D(20), Dish: { name: "Thịt kho" } },
            ],
            cookingBatchLots: [
              {
                dishId,
                ingredientLotId: lotId,
                quantityUsed: D(4),
                unit: "kg",
                IngredientLot: { DeliveryItem: { ingredientId: ingId } },
              },
            ],
          },
        ],
      }) as never,
    latestProof: () =>
      Promise.resolve(
        state.proofStatus
          ? {
              id: proofId,
              version: state.proofVersion,
              transactionStatus: state.proofStatus as "CONFIRMED",
            }
          : null,
      ) as never,
    findPending: (_db, kind) => {
      const pending = [...state.rows.values()].find(
        (r) => r.status === "PENDING" && r.kind === kind,
      );
      return Promise.resolve(
        pending ? { id: String(pending.id) } : null,
      ) as never;
    },
    create: (_tx, data) => {
      const id = `00000000-0000-4000-8000-00000000010${++sequence}`;
      const row = {
        id,
        schoolId: data.schoolId,
        supplierId: data.supplierId,
        kind: data.kind,
        deliveryId:
          data.kind === "DELIVERY_DECLARATION" ||
          data.kind === "DELIVERY_INSPECTION"
            ? data.recordId
            : null,
        retainedFoodSampleId:
          data.kind === "RETAINED_SAMPLE" ? data.recordId : null,
        subjectDate:
          data.kind === "MEAL_DISTRIBUTION"
            ? new Date(`${data.recordId.split(":")[0]}T00:00:00.000Z`)
            : null,
        mealType:
          data.kind === "MEAL_DISTRIBUTION"
            ? data.recordId.split(":")[1]
            : null,
        cookingBatchId: null,
        changes: data.changes,
        reason: data.reason,
        status: data.status ?? "PENDING",
        requestedByUserId: data.requestedByUserId,
        requestedAt: new Date(at),
        decidedByUserId: data.decidedByUserId ?? null,
        decidedAt: data.decidedAt ?? null,
        decisionNote: null,
        requestedBy: { id: data.requestedByUserId, fullName: "Người gửi" },
        decidedBy: data.decidedByUserId
          ? { id: data.decidedByUserId, fullName: "Người duyệt" }
          : null,
        baseProof: data.baseProofId
          ? { id: data.baseProofId, version: 1 }
          : null,
        newProof: null,
        delivery: {
          deliveryNo: "FP-DE-001",
          receivedAt: sealedAt,
          updatedAt: sealedAt,
          Supplier: { name: "NCC A" },
          School: { name: "Trường A" },
        },
        retainedFoodSample:
          data.kind === "RETAINED_SAMPLE"
            ? {
                sampledAt: state.sampleSampledAt,
                storageLocation: state.sampleLocation,
                CookingBatch: null,
                CookingBatchDish: null,
              }
            : null,
        cookingBatch: null,
      };
      state.rows.set(id, row);
      return Promise.resolve(
        row as unknown as Awaited<
          ReturnType<RecordCorrectionRepository["create"]>
        >,
      );
    },
    find: (_db, id) => Promise.resolve(state.rows.get(id) ?? null) as never,
    findPhotoPublicIds: (_db, refs) =>
      Promise.resolve(
        new Map(
          refs
            .filter((r) => r.photoHash === state.primaryPhotoHash)
            .map((r) => [r.photoHash, state.primaryPhotoPublicId ?? ""]),
        ),
      ),
    decide: (_tx, id, data) => {
      const row = state.rows.get(id);
      if (!row || row.status !== "PENDING") return Promise.resolve(0);
      Object.assign(row, data);
      return Promise.resolve(1);
    },
    setNewProof: (_tx, id, newId) => {
      const row = state.rows.get(id);
      if (row)
        row.newProof = {
          id: newId,
          version: state.proofVersion + 1,
          transactionStatus: "PREPARED",
          transactionHash: null,
        };
      return Promise.resolve({ id }) as never;
    },
    applyDeclaration: (_tx, _id, changes) => {
      for (const c of changes) {
        if (c.field === "vehiclePlate" && c.to) state.vehiclePlate = c.to;
        if (c.field === "driverName") state.driverName = c.to ?? "";
        if (c.field === "driverPhone") state.driverPhone = c.to ?? "";
        if (c.field === "sourceFacilityId" && c.to)
          state.sourceFacilityId = c.to;
        if (c.field === "lotCode" && c.to) lot.lotCode = c.to;
      }
      return Promise.resolve();
    },
    applyInspectionDecision: (_tx, input) => {
      state.primaryDecision = input.nextDecision;
      state.primaryNote = input.nextNote ?? "";
      state.primaryPhotoPublicId = input.nextPhotoPublicId;
      state.primaryPhotoHash = input.nextPhotoHash;
      state.inspectionStatus = input.nextStatus;
      if (input.statusChanged) {
        lot.status = input.nextStatus === "REJECTED" ? "BLOCKED" : "AVAILABLE";
        lot.availableQuantity =
          input.nextStatus === "REJECTED" ? D(0) : lot.receivedQuantity;
      }
      return Promise.resolve();
    },
    applySampleCorrection: (_tx, input) => {
      if (input.newStorageUnitId) state.sampleUnitId = input.newStorageUnitId;
      if (input.newStorageLocation)
        state.sampleLocation = input.newStorageLocation;
      if (input.newQuantity) state.sampleQuantity = input.newQuantity;
      if (input.newSampledAt) state.sampleSampledAt = input.newSampledAt;
      return Promise.resolve();
    },
    applyMealDistributionCorrection: (_tx, entries) => {
      for (const e of entries) {
        if (e.mealAllocationId === alloc1Id) {
          state.alloc1Batches = e.batches.map((b) => ({
            cookingBatchId: b.cookingBatchId,
            dishId: b.dishId,
            allocatedPortions: b.allocatedPortions,
          }));
        }
        if (e.mealAllocationId === alloc2Id) {
          state.alloc2Batches = e.batches.map((b) => ({
            cookingBatchId: b.cookingBatchId,
            dishId: b.dishId,
            allocatedPortions: b.allocatedPortions,
          }));
        }
      }
      return Promise.resolve();
    },
  };

  const service = createRecordCorrectionService({
    repository: repo as RecordCorrectionRepository,
    proofs: {
      prepareCorrection: (_tx, kind, id) => {
        state.prepared.push(`${kind}:${id}`);
        return Promise.resolve({
          kind,
          id: `new-proof-${state.prepared.length}`,
        });
      },
      scheduleAnchor: () => {},
    },
    now: () => new Date(at),
    audit: {
      record: (_tx, _actor, _school, entry) => {
        state.audit.push(entry);
        return Promise.resolve();
      },
    },
    notifyDecision: (_tx, dto, context) => {
      state.decisions.push({
        status: dto.status,
        decisionNote: dto.decisionNote,
        resubmitUntil: context?.resubmitUntil,
      });
      return Promise.resolve(1);
    },
  });

  return { service, state, lot };
}

void test("từ chối COOKING_BATCH và yêu cầu lý do", () => {
  assert.throws(
    () =>
      validateCorrectionCreate({
        kind: "COOKING_BATCH",
        recordId: batch1Id,
        reason: "Sửa mẻ",
        changes: [],
      }),
    RequestValidationError,
  );
  assert.throws(
    () =>
      validateCorrectionCreate({
        kind: "DELIVERY_INSPECTION",
        recordId: deliveryId,
        reason: "   ",
        decision: "REJECT",
        inspectionNote: "Hỏng",
      }),
    RequestValidationError,
  );
  assert.throws(
    () =>
      validateCorrectionCreate({
        kind: "DELIVERY_INSPECTION",
        recordId: deliveryId,
        reason: "Đổi sang không đạt",
        decision: "REJECT",
      }),
    RequestValidationError,
  );
});

void test("thời hạn 2 ngày: quá 2 ngày kể từ lúc niêm phong bị chặn", async () => {
  const { service } = world("2026-12-03T03:00:01.000Z"); // 2 ngày + 1 giây sau sealedAt
  await assert.rejects(
    service.create(
      {
        kind: "DELIVERY_INSPECTION",
        recordId: deliveryId,
        reason: "Xin duyệt lại",
        decision: "REJECT",
        inspectionNote: "Phát hiện dập nát",
      },
      bql,
    ),
    (err: unknown) =>
      err instanceof HttpError &&
      err.statusCode === 409 &&
      err.message.includes("Đã quá 2 ngày"),
  );
});

void test("quy trình 1 (giao hàng): nhân viên NCC gửi -> admin NCC duyệt; admin NCC sửa tự duyệt ngay", async () => {
  const { service, state, lot } = world();
  const pending = await service.create(
    {
      kind: "DELIVERY_DECLARATION",
      recordId: deliveryId,
      reason: "Đổi biển số, cơ sở và mã lô",
      vehiclePlate: "30A-999.99",
      items: [
        {
          deliveryItemId: itemId,
          sourceFacilityId: facility2Id,
          lots: [{ lotId, lotCode: "LOT-1B" }],
        },
      ],
    },
    supplierStaff,
  );
  assert.equal(pending.status, "PENDING");
  assert.equal(state.vehiclePlate, "30A-111.11");

  const approved = await service.approve(pending.id, supplierAdmin);
  assert.equal(approved.status, "APPROVED");
  assert.equal(state.vehiclePlate, "30A-999.99");
  assert.equal(state.sourceFacilityId, facility2Id);
  assert.equal(lot.lotCode, "LOT-1B");
  assert.equal(lot.receivedQuantity.toString(), "10");
  assert.deepEqual(state.prepared, [`delivery-declarations:${deliveryId}`]);

  // Admin NCC sửa trực tiếp -> tự thông qua ngay không cần duyệt chính mình
  const autoApproved = await service.create(
    {
      kind: "DELIVERY_DECLARATION",
      recordId: deliveryId,
      reason: "Admin cập nhật SĐT tài xế",
      driverPhone: "0987654321",
    },
    supplierAdmin,
  );
  assert.equal(autoApproved.status, "APPROVED");
  assert.equal(state.driverPhone, "0987654321");
  assert.equal(state.prepared.length, 2);

  // Xe đã tới, trường đã kiểm nhận xong nhưng chưa nấu -> vẫn sửa được
  state.arrivedAt = new Date("2026-12-02T01:00:00.000Z");
  state.supplierDeliveryStatus = "RECEIVED";
  const afterArrival = await service.create(
    {
      kind: "DELIVERY_DECLARATION",
      recordId: deliveryId,
      reason: "Sửa tài xế sau khi giao",
      driverName: "Trần Văn B",
    },
    supplierAdmin,
  );
  assert.equal(afterArrival.status, "APPROVED");
  assert.equal(state.driverName, "Trần Văn B");

  // Phần G: lô đã vào mẻ (lập mẻ) hay đã giữ kho mà bếp chưa bắt đầu nấu -> vẫn sửa được.
  lot.cookingBatchLots.push({ cookingBatchId: batch1Id });
  lot.availableQuantity = D(4);
  const beforeCooking = await service.create(
    {
      kind: "DELIVERY_DECLARATION",
      recordId: deliveryId,
      reason: "Sửa trước khi nấu",
      vehiclePlate: "30A-000.00",
    },
    supplierAdmin,
  );
  assert.equal(beforeCooking.status, "APPROVED");

  // Nhân viên gửi yêu cầu, sau đó bếp bắt đầu nấu -> admin duyệt bị chặn.
  const staffPending = await service.create(
    {
      kind: "DELIVERY_DECLARATION",
      recordId: deliveryId,
      reason: "Nhân viên sửa tài xế",
      driverName: "Lê Văn C",
    },
    supplierStaff,
  );
  assert.equal(staffPending.status, "PENDING");
  state.cooking.started = true;
  await assert.rejects(service.approve(staffPending.id, supplierAdmin), {
    statusCode: 409,
    message: /đã vào nấu/,
  });

  // Mẻ đã vào nấu -> chặn tạo yêu cầu mới (kể cả admin).
  await assert.rejects(
    service.create(
      {
        kind: "DELIVERY_DECLARATION",
        recordId: deliveryId,
        reason: "Sửa muộn",
        vehiclePlate: "30A-000.01",
      },
      supplierAdmin,
    ),
    { statusCode: 409, message: /đã vào nấu/ },
  );
  state.cooking.started = false;
  lot.cookingBatchLots.length = 0;
  lot.availableQuantity = D(10);

  state.supplierDeliveryStatus = "CANCELLED";
  await assert.rejects(
    service.create(
      {
        kind: "DELIVERY_DECLARATION",
        recordId: deliveryId,
        reason: "Sửa chuyến đã hủy",
        vehiclePlate: "30A-000.00",
      },
      supplierAdmin,
    ),
    { statusCode: 409 },
  );
});

void test("quy trình 2 (duyệt hàng): chỉ người chính gửi; Đạt -> Không đạt chặn khi đã xuất nấu; Không đạt -> Đạt lúc nào cũng được", async () => {
  const { service, state, lot } = world();
  await assert.rejects(
    service.create(
      {
        kind: "DELIVERY_INSPECTION",
        recordId: deliveryId,
        reason: "Không phải người chính",
        decision: "REJECT",
        inspectionNote: "Lỗi",
      },
      kitchen,
    ),
    { statusCode: 403 },
  );

  // Chặn nếu lô đã xuất nấu
  lot.cookingBatchLots.push({ cookingBatchId: batch1Id });
  await assert.rejects(
    service.create(
      {
        kind: "DELIVERY_INSPECTION",
        recordId: deliveryId,
        reason: "Đã nấu rồi",
        decision: "REJECT",
        inspectionNote: "Lỗi",
      },
      bql,
    ),
    { statusCode: 409, message: /đã xuất nấu/ },
  );
  lot.cookingBatchLots.length = 0;

  // Đổi Đạt -> Không đạt -> BGH duyệt
  const req = await service.create(
    {
      kind: "DELIVERY_INSPECTION",
      recordId: deliveryId,
      reason: "Kiểm lại phát hiện ôi",
      decision: "REJECT",
      inspectionNote: "Thịt không đạt",
    },
    bql,
  );
  assert.equal(req.status, "PENDING");
  await service.approve(req.id, board);
  assert.equal(state.inspectionStatus, "REJECTED");
  assert.equal(lot.status, "BLOCKED");
  assert.equal(lot.availableQuantity.toString(), "0");
  assert.deepEqual(state.prepared, [`deliveries:${deliveryId}`]);

  // Không đạt -> Đạt: không phụ thuộc bước 3 hay chuyến giao thay thế
  const back = await service.create(
    {
      kind: "DELIVERY_INSPECTION",
      recordId: deliveryId,
      reason: "Xin duyệt lại sang Đạt",
      decision: "APPROVE",
      inspectionNote: "Đạt",
    },
    bql,
  );
  await service.approve(back.id, board);
  assert.equal(state.inspectionStatus, "RECEIVED");
  assert.equal(lot.status, "AVAILABLE");
  assert.equal(lot.availableQuantity.toString(), "10");
});

void test("yêu cầu chờ duyệt mà bước sau đã bắt đầu: báo không còn duyệt được, chỉ còn từ chối", async () => {
  const { service, lot } = world();
  const req = await service.create(
    {
      kind: "DELIVERY_INSPECTION",
      recordId: deliveryId,
      reason: "Kiểm lại phát hiện ôi",
      decision: "REJECT",
      inspectionNote: "Thịt không đạt",
    },
    bql,
  );
  const open = await service.get(req.id, board);
  assert.equal(open.approvalBlockedReason, null);
  assert.deepEqual(open.allowedActions, ["APPROVE", "REJECT"]);

  // Bếp xuất lô vào mẻ nấu trong lúc yêu cầu còn chờ.
  lot.cookingBatchLots.push({ cookingBatchId: batch1Id });
  const blocked = await service.get(req.id, board);
  assert.match(blocked.approvalBlockedReason ?? "", /đã xuất nấu/);
  assert.deepEqual(blocked.allowedActions, ["REJECT"]);
  // Người gửi cũng thấy lý do, và vẫn rút được.
  const mine = await service.get(req.id, bql);
  assert.match(mine.approvalBlockedReason ?? "", /đã xuất nấu/);
  assert.deepEqual(mine.allowedActions, ["WITHDRAW"]);
  await assert.rejects(service.approve(req.id, board), {
    statusCode: 409,
    message: /đã xuất nấu/,
  });

  const rejected = await service.reject(req.id, "Lô đã nấu", board);
  assert.equal(rejected.status, "REJECTED");
  assert.equal(rejected.approvalBlockedReason, null);
});

void test("quy trình 3 (lưu mẫu): sửa tủ/ngăn/số lượng mẫu STORED -> BGH duyệt; chặn ngăn đang có mẫu", async () => {
  const { service, state } = world();
  state.occupiedCompartments.add(`${unit2Id}:Ngăn 4`);
  await assert.rejects(
    service.create(
      {
        kind: "RETAINED_SAMPLE",
        recordId: sampleId,
        reason: "Chuyển sang ngăn đã có mẫu",
        storageUnitId: unit2Id,
        storageLocation: "Ngăn 4",
      },
      kitchen,
    ),
    { statusCode: 409 },
  );

  const req = await service.create(
    {
      kind: "RETAINED_SAMPLE",
      recordId: sampleId,
      reason: "Chuyển sang tủ 2 ngăn 5 và cập nhật 150g",
      storageUnitId: unit2Id,
      storageLocation: "Ngăn 5",
      quantity: "150",
    },
    kitchen,
  );
  await service.approve(req.id, board);
  assert.equal(state.sampleUnitId, unit2Id);
  assert.equal(state.sampleLocation, "Tủ 2 – Ngăn 5");
  assert.equal(state.sampleQuantity.toString(), "150");
  assert.deepEqual(state.prepared, [`retained-samples:${sampleId}`]);
  // Nhật ký gửi và duyệt cùng loại "Điều chỉnh hồ sơ" và nối với nhau qua id yêu cầu.
  const logged = state.audit.filter((entry) => entry.entityId === req.id);
  assert.deepEqual(
    logged.map((entry) => entry.action),
    ["SUBMIT", "APPROVE"],
  );
  for (const entry of logged) {
    assert.equal(entry.entityType, "RECORD_CORRECTION");
    assert.equal(entry.correlationId, req.id);
  }
  assert.deepEqual(
    state.decisions.map((d) => d.status),
    ["APPROVED"],
  );
});

void test("BGH từ chối -> báo người gửi kèm lý do và hạn gửi lại (lúc niêm phong + 2 ngày); gửi lại được ngay", async () => {
  const { service, state } = world();
  const first = await service.create(
    {
      kind: "RETAINED_SAMPLE",
      recordId: sampleId,
      reason: "Ghi nhầm ngăn",
      storageUnitId: unit2Id,
      storageLocation: "Ngăn 5",
    },
    kitchen,
  );
  await service.reject(first.id, "Ngăn 5 không phải tủ lạnh", board);
  assert.equal(state.decisions.length, 1);
  assert.equal(state.decisions[0].status, "REJECTED");
  assert.equal(state.decisions[0].decisionNote, "Ngăn 5 không phải tủ lạnh");
  assert.equal(
    state.decisions[0].resubmitUntil?.toISOString(),
    new Date(sealedAt.getTime() + 2 * 86_400_000).toISOString(),
  );

  // Bị từ chối không khóa bản ghi: người gửi sửa và gửi lại trong thời hạn
  const again = await service.create(
    {
      kind: "RETAINED_SAMPLE",
      recordId: sampleId,
      reason: "Ghi nhầm ngăn, chuyển ngăn 6",
      storageUnitId: unit2Id,
      storageLocation: "Ngăn 6",
    },
    kitchen,
  );
  assert.equal(again.status, "PENDING");
});

void test("email kết quả duyệt: gửi người gửi khi duyệt/từ chối, kèm lý do và hạn gửi lại", async () => {
  const previousClientUrl = process.env.CLIENT_URL;
  process.env.CLIENT_URL = "http://localhost:3001";
  const queued: {
    menuEventKey: string;
    recipientEmail: string;
    subject: string;
    html: string;
    text: string;
  }[] = [];
  let requester: { email: string | null; fullName: string } | null = {
    email: "Bep@School.edu.vn",
    fullName: "Nhân viên bếp",
  };
  const fakeTx = {
    user: { findFirst: () => Promise.resolve(requester) },
    emailOutbox: {
      createMany: ({ data }: { data: typeof queued }) => {
        queued.push(...data);
        return Promise.resolve({ count: data.length });
      },
    },
  } as unknown as Prisma.TransactionClient;
  const rejected = {
    id: "00000000-0000-4000-8000-000000000997",
    kind: "RETAINED_SAMPLE" as const,
    kindLabel: "Lưu mẫu thức ăn",
    recordId: sampleId,
    recordLabel: "Mẫu Cơm trắng",
    sealedAt: null,
    status: "REJECTED" as const,
    reason: "Ghi nhầm ngăn",
    changes: [],
    requestedBy: {
      id: "00000000-0000-4000-8000-0000000000k1",
      fullName: "Nhân viên bếp",
    },
    requestedAt: "2026-12-15T03:00:00.000Z",
    decidedBy: {
      id: "00000000-0000-4000-8000-0000000000b1",
      fullName: "Hiệu trưởng",
    },
    decidedAt: "2026-12-15T09:00:00.000Z",
    decisionNote: "Ngăn 5 không phải tủ lạnh",
    baseProof: null,
    newProof: null,
    approvalBlockedReason: null,
    allowedActions: [],
  };
  const now = new Date("2026-12-16T09:00:00.000Z");

  try {
    assert.equal(
      await queueRecordCorrectionDecisionNotification(fakeTx, rejected, {
        resubmitUntil: new Date("2026-12-17T03:00:00.000Z"),
        now,
      }),
      1,
    );
    assert.equal(queued[0].recipientEmail, "bep@school.edu.vn");
    assert.match(queued[0].subject, /Lưu mẫu thức ăn bị từ chối/);
    assert.match(queued[0].text, /Lý do từ chối/);
    assert.match(queued[0].text, /Ngăn 5 không phải tủ lạnh/);
    assert.match(queued[0].text, /trước 10:00/);
    assert.match(queued[0].text, /17\/12\/2026/);
    assert.match(queued[0].html, /http:\/\/localhost:3001\/school\/samples/);

    // Quá hạn: báo hết thời hạn, không hứa gửi lại
    await queueRecordCorrectionDecisionNotification(
      fakeTx,
      { ...rejected, id: "00000000-0000-4000-8000-000000000996" },
      { resubmitUntil: new Date("2026-12-16T08:00:00.000Z"), now },
    );
    assert.match(queued[1].text, /Đã hết thời hạn/);

    // Duyệt: không có dòng lý do từ chối
    await queueRecordCorrectionDecisionNotification(fakeTx, {
      ...rejected,
      id: "00000000-0000-4000-8000-000000000995",
      status: "APPROVED",
      decisionNote: null,
    });
    assert.match(queued[2].subject, /đã được duyệt/);
    assert.doesNotMatch(queued[2].text, /Lý do từ chối/);

    // Bỏ qua: còn chờ duyệt, người gửi tự quyết, người gửi ngừng hoạt động
    assert.equal(
      await queueRecordCorrectionDecisionNotification(fakeTx, {
        ...rejected,
        status: "PENDING",
        decidedBy: null,
      }),
      0,
    );
    assert.equal(
      await queueRecordCorrectionDecisionNotification(fakeTx, {
        ...rejected,
        decidedBy: rejected.requestedBy,
      }),
      0,
    );
    requester = null;
    assert.equal(
      await queueRecordCorrectionDecisionNotification(fakeTx, rejected),
      0,
    );
    assert.equal(queued.length, 3);
  } finally {
    if (previousClientUrl === undefined) delete process.env.CLIENT_URL;
    else process.env.CLIENT_URL = previousClientUrl;
  }
});

void test("quy trình 4 (phân bổ): đổi phân bổ giữa 2 lớp -> BGH duyệt; chặn khi lớp đã xác nhận nhận suất hoặc có khiếu nại", async () => {
  const { service, state } = world();
  const req = await service.create(
    {
      kind: "MEAL_DISTRIBUTION",
      subjectDate: "2026-12-01",
      mealType: "LUNCH",
      reason: "Đổi 10 suất từ Lô 1 sang Lô 2 giữa lớp 1A và 1B",
      allocations: [
        {
          mealAllocationId: alloc1Id,
          batches: [
            { cookingBatchId: batch1Id, dishId, allocatedPortions: 10 },
            { cookingBatchId: batch2Id, dishId, allocatedPortions: 10 },
          ],
        },
        {
          mealAllocationId: alloc2Id,
          batches: [
            { cookingBatchId: batch1Id, dishId, allocatedPortions: 10 },
            { cookingBatchId: batch2Id, dishId, allocatedPortions: 10 },
          ],
        },
      ],
    },
    kitchen,
  );
  await service.approve(req.id, board);
  assert.equal(state.alloc1Batches.length, 2);
  assert.deepEqual(state.prepared, [
    `meal-distributions:${schoolId}:2026-12-01`,
  ]);

  // Lớp đã xác nhận nhận suất -> chặn
  state.alloc1Status = "FINALIZED";
  await assert.rejects(
    service.create(
      {
        kind: "MEAL_DISTRIBUTION",
        subjectDate: "2026-12-01",
        mealType: "LUNCH",
        reason: "Sửa lại lần 2",
        allocations: [
          {
            mealAllocationId: alloc1Id,
            batches: [
              { cookingBatchId: batch1Id, dishId, allocatedPortions: 20 },
            ],
          },
        ],
      },
      kitchen,
    ),
    { statusCode: 409, message: /đã xác nhận nhận suất/ },
  );
});

void test("kiểm chứng, bộ lọc, tổng hợp cho 4 quy trình", () => {
  const invalid = classifyData({
    recomputedHash: "0xabc",
    onChainHash: "0xabc",
    storedHash: "0xabc",
    basis: "LIVE_DATA",
    changedFields: [],
    transactionCheck: "CONFIRMED",
    chainUnreachable: false,
    unapprovedCorrection: true,
  });
  assert.equal(invalid.dataResult, "INVALID_PROOF");

  const listWhere = createRecordCorrectionRepository().listWhere;
  assert.deepEqual(listWhere({}, { schoolId }, null), { schoolId });
  assert.deepEqual(
    validateCorrectionListQuery({ kind: "MEAL_DISTRIBUTION", page: "2" }),
    { kind: "MEAL_DISTRIBUTION", page: 2 },
  );
  assert.throws(
    () => validateCorrectionListQuery({ kind: "COOKING_BATCH" }),
    RequestValidationError,
  );

  const summary = summaryOf([
    {
      kind: "DELIVERY_INSPECTION",
      status: "PENDING",
      _count: { _all: 1 },
      _min: { requestedAt: new Date("2026-12-02T01:00:00.000Z") },
    },
    {
      kind: "RETAINED_SAMPLE",
      status: "PENDING",
      _count: { _all: 2 },
      _min: { requestedAt: new Date("2026-12-02T02:00:00.000Z") },
    },
  ]);
  assert.equal(summary.pendingByKind.DELIVERY_INSPECTION, 1);
  assert.equal(summary.pendingByKind.RETAINED_SAMPLE, 2);
  assert.equal(summary.pendingByKind.MEAL_DISTRIBUTION, 0);
});

void test("thông báo email: gửi BGH với link duyệt cho 3 quy trình trường & gửi Admin NCC khi nhân viên gửi", async () => {
  const previousClientUrl = process.env.CLIENT_URL;
  process.env.CLIENT_URL = "http://localhost:3001";
  const queued: {
    menuEventKey: string;
    recipientEmail: string;
    subject: string;
    html: string;
    text: string;
  }[] = [];
  const fakeTx = {
    school: {
      findUnique: () => Promise.resolve({ name: "Trường Tiểu Học A" }),
    },
    supplier: { findUnique: () => Promise.resolve({ name: "NCC Nông Sản A" }) },
    user: {
      findMany: () =>
        Promise.resolve([
          { email: "BGH@school.edu.vn", fullName: "Hiệu trưởng" },
          { email: "bgh@school.edu.vn", fullName: "Trùng mail" },
        ]),
    },
    emailOutbox: {
      createMany: ({ data }: { data: typeof queued }) => {
        queued.push(...data);
        return Promise.resolve({ count: data.length });
      },
    },
  } as unknown as Prisma.TransactionClient;

  try {
    const baseDto = {
      id: "00000000-0000-4000-8000-000000000999",
      kind: "DELIVERY_INSPECTION" as const,
      kindLabel: "Duyệt hàng / Kiểm nhận",
      recordId: deliveryId,
      recordLabel: "FP-DE-001 · NCC A",
      sealedAt: "2026-12-01T00:00:00.000Z",
      status: "PENDING" as const,
      reason: "Nhầm đánh giá ban đầu",
      changes: [
        {
          target: { roleId: "00000000-0000-4000-8000-0000000000r1" },
          label: "Quyết định kiểm nhận",
          dishName: null,
          field: "decision" as const,
          fieldLabel: "Quyết định kiểm nhận",
          from: "REJECT",
          to: "APPROVE",
          fromDisplay: "Không đạt chuẩn",
          toDisplay: "Đạt chuẩn",
          unit: null,
        },
      ],
      requestedBy: {
        id: "00000000-0000-4000-8000-0000000000u9",
        fullName: "Nhân viên BQL",
      },
      requestedAt: "2026-12-01T01:00:00.000Z",
      decidedBy: null,
      decidedAt: null,
      decisionNote: null,
      baseProof: null,
      newProof: null,
      approvalBlockedReason: null,
      allowedActions: [],
    };

    assert.equal(
      await queueRecordCorrectionNotification(fakeTx, baseDto, { schoolId }),
      1,
    );
    assert.equal(queued.length, 1);
    assert.equal(queued[0].recipientEmail, "bgh@school.edu.vn");
    assert.match(queued[0].subject, /Duyệt hàng \/ Kiểm nhận/);
    assert.match(
      queued[0].html,
      /http:\/\/localhost:3001\/school\/record-corrections/,
    );
    assert.match(queued[0].text, /Không đạt chuẩn → Đạt chuẩn/);

    // Bỏ qua nếu đã tự duyệt (Admin NCC tự sửa)
    assert.equal(
      await queueRecordCorrectionNotification(
        fakeTx,
        { ...baseDto, kind: "DELIVERY_DECLARATION", status: "APPROVED" },
        { supplierId },
      ),
      0,
    );
    assert.equal(queued.length, 1);

    // Nhân viên NCC gửi -> Admin NCC với link /supplier/record-corrections
    assert.equal(
      await queueRecordCorrectionNotification(
        fakeTx,
        {
          ...baseDto,
          id: "00000000-0000-4000-8000-000000000998",
          kind: "DELIVERY_DECLARATION",
          kindLabel: "Khai báo giao hàng",
          status: "PENDING",
        },
        { supplierId },
      ),
      1,
    );
    assert.equal(queued.length, 2);
    assert.match(
      queued[1].html,
      /http:\/\/localhost:3001\/supplier\/record-corrections/,
    );
  } finally {
    if (previousClientUrl === undefined) delete process.env.CLIENT_URL;
    else process.env.CLIENT_URL = previousClientUrl;
  }
});

void test("BUG-11: số suất 2 chữ số thập phân không bị sai số số thực từ chối", () => {
  const payload = (allocatedPortions: number) => ({
    kind: "MEAL_DISTRIBUTION",
    subjectDate: "2026-12-21",
    mealType: "LUNCH",
    reason: "Điều chỉnh phân bổ",
    allocations: [
      {
        mealAllocationId: "00000000-0000-4000-8000-000000000001",
        batches: [
          {
            cookingBatchId: "00000000-0000-4000-8000-000000000002",
            dishId: "00000000-0000-4000-8000-000000000003",
            allocatedPortions,
          },
        ],
      },
    ],
  });
  // 10.05 * 100 = 1005.0000000000001, 0.29 * 100 = 28.999999999999996 trong IEEE-754.
  for (const value of [10.05, 0.29, 1.15, 11.05, 18.95, 30])
    assert.doesNotThrow(
      () => validateCorrectionCreate(payload(value)),
      String(value),
    );
  for (const value of [10.055, 0.001, 1.999])
    assert.throws(
      () => validateCorrectionCreate(payload(value)),
      RequestValidationError,
      String(value),
    );
});

// specs/correction-photo-preview: người duyệt thấy ảnh thật trước và sau khi sửa.
void test("điều chỉnh ảnh kiểm nhận trả link ảnh cũ và mới; yêu cầu cũ tra ảnh cũ theo mã băm", async () => {
  const saved = { ...process.env };
  Object.assign(process.env, {
    CLOUDINARY_CLOUD_NAME: "test-cloud",
    CLOUDINARY_API_KEY: "test-key",
    CLOUDINARY_API_SECRET: "test-secret",
  });
  try {
    const { service, state } = world();
    const req = await service.create(
      {
        kind: "DELIVERY_INSPECTION",
        recordId: deliveryId,
        reason: "Chụp lại ảnh rõ hơn",
        decision: "APPROVE",
        inspectionNote: "Đạt chuẩn",
      },
      bql,
      { photoPublicId: "photo-2", photoHash: "hash-2" },
    );
    const change = req.changes.find((c) => c.field === "photoHash");
    assert.equal(change?.toDisplay, "Ảnh mới đính kèm");
    assert.match(change?.fromPhotoUrl ?? "", /photo-1/);
    assert.match(change?.toPhotoUrl ?? "", /photo-2/);
    assert.equal(change?.meta?.previousPhotoPublicId, "photo-1");

    // Yêu cầu gửi trước khi lưu previousPhotoPublicId: tra theo mã băm ảnh đang gắn.
    const row = state.rows.get(req.id) as {
      changes: { meta?: Record<string, unknown> }[];
    };
    for (const c of row.changes) delete c.meta?.previousPhotoPublicId;
    const legacy = await service.get(req.id, board);
    const legacyChange = legacy.changes.find((c) => c.field === "photoHash");
    assert.match(legacyChange?.fromPhotoUrl ?? "", /photo-1/);
    assert.match(legacyChange?.toPhotoUrl ?? "", /photo-2/);

    // Kho ảnh chưa cấu hình: chỉ mất ảnh xem trước, không lỗi.
    process.env.CLOUDINARY_API_SECRET = "replace-me";
    const noStore = await service.get(req.id, board);
    const plain = noStore.changes.find((c) => c.field === "photoHash");
    assert.equal(plain?.fromPhotoUrl, null);
    assert.equal(plain?.toDisplay, "Ảnh mới đính kèm");
  } finally {
    process.env = saved;
  }
});
