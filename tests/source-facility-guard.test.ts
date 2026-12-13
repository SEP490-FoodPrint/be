import assert from "node:assert/strict";
import { test } from "node:test";
import { Prisma, type PrismaClient } from "../src/generated/prisma/client";
import { ORG_TYPES, ROLES } from "../src/constants/roles";
import type { AuthPrincipal } from "../src/types/auth";
import { HttpError } from "../src/utils/http-error";
import { generateDeliveryQrToken } from "../src/utils/qr-code";
import {
  assertSourceFacilitiesAllowedForSupply,
  assertSourceFacilitiesNotSuspended,
  findContractApprovedSourcesByIngredient,
  findSuspendedSourceFacilityIds,
  MISSING_CONTRACT_APPROVED_SOURCES_MESSAGE,
  UNAPPROVED_CONTRACT_SOURCE_MESSAGE,
  type SourceGuardDb,
} from "../src/utils/source-facility-guard";
import { createSupplyWeekService } from "../src/modules/supply-week/supply-week.service";
import type {
  SupplyWeekRepository,
  SupplyWeekRow,
} from "../src/modules/supply-week/supply-week.repository";
import { createSupplierOrderService } from "../src/modules/supplier-order/supplier-order.service";
import {
  supplierOrderRepository,
  type SupplierOrderRepository,
} from "../src/modules/supplier-order/supplier-order.repository";
import { createDeliveryInspectionService } from "../src/modules/delivery/delivery.service";

const D = Prisma.Decimal;
const uid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const SCHOOL_ID = uid(10);
const SUPPLIER_ID = uid(20);
const INGREDIENT_ID = uid(30);
const ENTRY_ID = uid(31);
const FACILITY_APPROVED = uid(40);
const FACILITY_UNAPPROVED = uid(41);
const FACILITY_SUSPENDED = uid(42);
const WEEK_ID = uid(50);
const REQUEST_ID = uid(51);
const REQUEST_ITEM_ID = uid(52);
const DELIVERY_ID = uid(60);
const DELIVERY_ITEM_ID = uid(61);
const LOT_ID = uid(62);

const supplierActor: AuthPrincipal = {
  id: uid(101),
  username: "ncc-admin",
  fullName: "Admin NCC",
  roleId: uid(201),
  role: ROLES.INGREDIENT_SUPPLIER_ADMIN,
  orgType: ORG_TYPES.SUPPLIER,
  schoolId: null,
  supplierId: SUPPLIER_ID,
  communeFoodSafetyUnitId: null,
  permissions: [
    "supply_request.view",
    "supply_request.accept",
    "delivery.manage",
  ],
};

const schoolInspector: AuthPrincipal = {
  id: uid(102),
  username: "bqlnl",
  fullName: "Ban QL Nguyên liệu",
  roleId: uid(202),
  role: ROLES.INGREDIENT_MANAGEMENT,
  orgType: ORG_TYPES.SCHOOL,
  schoolId: SCHOOL_ID,
  supplierId: null,
  communeFoodSafetyUnitId: null,
  permissions: ["delivery.view", "delivery.inspect"],
};

function makeGuardDb(options: {
  suspended?: Array<{ id: string; name?: string; code?: string | null }>;
  approvedByIngredient?: Record<string, string[]> | null;
}): SourceGuardDb {
  const suspended = options.suspended ?? [];
  return {
    supplierRestriction: {
      findMany: (args: { where: { sourceFacilityId?: { in?: string[] } } }) => {
        const ids = new Set(args.where.sourceFacilityId?.in ?? []);
        return Promise.resolve(
          suspended
            .filter((item) => ids.has(item.id))
            .map((item) => ({
              sourceFacilityId: item.id,
              SourceFacility: {
                name: item.name ?? "Cơ sở bị đình chỉ",
                facilityCode: item.code ?? "FP-SF-00099",
              },
            })),
        );
      },
    },
    supplierContract: {
      findFirst: (args: {
        where: { schoolId: string; supplierId: string; status: string };
      }) => {
        if (
          args.where.schoolId !== SCHOOL_ID ||
          args.where.supplierId !== SUPPLIER_ID ||
          args.where.status !== "ACTIVE"
        ) {
          return Promise.resolve(null);
        }
        if (options.approvedByIngredient === null) {
          return Promise.resolve(null);
        }
        const map = options.approvedByIngredient ?? {};
        return Promise.resolve({
          id: uid(700),
          items: Object.entries(map).map(([ingredientId, facilityIds]) => ({
            ingredientId,
            approvedSources: facilityIds.map((sourceFacilityId) => ({
              sourceFacilityId,
            })),
          })),
        });
      },
    },
  } as unknown as SourceGuardDb;
}

void test("source-facility-guard: blocks suspended (409), empty contract sources (409), unapproved source (409), and respects ENFORCE_CONTRACT_APPROVED_SOURCES=false", async () => {
  // 1. Suspended source -> 409 with label
  const suspendedDb = makeGuardDb({
    suspended: [
      { id: FACILITY_SUSPENDED, name: "Trang trại X", code: "FP-SF-00009" },
    ],
    approvedByIngredient: { [INGREDIENT_ID]: [FACILITY_SUSPENDED] },
  });
  await assert.rejects(
    () =>
      assertSourceFacilitiesNotSuspended(
        suspendedDb,
        [FACILITY_SUSPENDED],
        "nhập kho lô nguyên liệu",
      ),
    (err: unknown) => {
      assert(err instanceof HttpError);
      assert.equal(err.statusCode, 409);
      assert.match(err.message, /Trang trại X \(FP-SF-00009\)/);
      assert.match(err.message, /nhập kho lô nguyên liệu/);
      return true;
    },
  );
  const foundSuspended = await findSuspendedSourceFacilityIds(suspendedDb, [
    FACILITY_APPROVED,
    FACILITY_SUSPENDED,
  ]);
  assert.deepEqual([...foundSuspended], [FACILITY_SUSPENDED]);

  // 2. Empty approvedSources on contract -> 409 exact message
  const emptyContractDb = makeGuardDb({
    approvedByIngredient: { [INGREDIENT_ID]: [] },
  });
  await assert.rejects(
    () =>
      assertSourceFacilitiesAllowedForSupply(emptyContractDb, {
        schoolId: SCHOOL_ID,
        supplierId: SUPPLIER_ID,
        items: [
          {
            ingredientId: INGREDIENT_ID,
            sourceFacilityIds: [FACILITY_APPROVED],
          },
        ],
      }),
    (err: unknown) => {
      assert(err instanceof HttpError);
      assert.equal(err.statusCode, 409);
      assert.equal(err.message, MISSING_CONTRACT_APPROVED_SOURCES_MESSAGE);
      return true;
    },
  );

  // 3. Unapproved facility when contract has other approved source -> 409
  const approvedContractDb = makeGuardDb({
    approvedByIngredient: { [INGREDIENT_ID]: [FACILITY_APPROVED] },
  });
  await assert.rejects(
    () =>
      assertSourceFacilitiesAllowedForSupply(approvedContractDb, {
        schoolId: SCHOOL_ID,
        supplierId: SUPPLIER_ID,
        items: [
          {
            ingredientId: INGREDIENT_ID,
            sourceFacilityIds: [FACILITY_UNAPPROVED],
          },
        ],
      }),
    (err: unknown) => {
      assert(err instanceof HttpError);
      assert.equal(err.statusCode, 409);
      assert.equal(err.message, UNAPPROVED_CONTRACT_SOURCE_MESSAGE);
      return true;
    },
  );

  // 4. Approved + non-suspended facility -> allowed
  await assertSourceFacilitiesAllowedForSupply(approvedContractDb, {
    schoolId: SCHOOL_ID,
    supplierId: SUPPLIER_ID,
    items: [
      {
        ingredientId: INGREDIENT_ID,
        sourceFacilityIds: [FACILITY_APPROVED],
      },
    ],
  });
  const approvedMap = await findContractApprovedSourcesByIngredient(
    approvedContractDb,
    SCHOOL_ID,
    SUPPLIER_ID,
  );
  assert.deepEqual(
    [...(approvedMap.get(INGREDIENT_ID) ?? [])],
    [FACILITY_APPROVED],
  );

  // 5. ENFORCE_CONTRACT_APPROVED_SOURCES=false allows unapproved/empty contract, STILL blocks suspended
  const previousFlag = process.env.ENFORCE_CONTRACT_APPROVED_SOURCES;
  process.env.ENFORCE_CONTRACT_APPROVED_SOURCES = "false";
  try {
    await assertSourceFacilitiesAllowedForSupply(emptyContractDb, {
      schoolId: SCHOOL_ID,
      supplierId: SUPPLIER_ID,
      items: [
        {
          ingredientId: INGREDIENT_ID,
          sourceFacilityIds: [FACILITY_UNAPPROVED],
        },
      ],
    });
    await assert.rejects(
      () =>
        assertSourceFacilitiesAllowedForSupply(suspendedDb, {
          schoolId: SCHOOL_ID,
          supplierId: SUPPLIER_ID,
          items: [
            {
              ingredientId: INGREDIENT_ID,
              sourceFacilityIds: [FACILITY_SUSPENDED],
            },
          ],
        }),
      (err: unknown) => {
        assert(err instanceof HttpError);
        assert.equal(err.statusCode, 409);
        return true;
      },
    );
  } finally {
    if (previousFlag === undefined) {
      delete process.env.ENFORCE_CONTRACT_APPROVED_SOURCES;
    } else {
      process.env.ENFORCE_CONTRACT_APPROVED_SOURCES = previousFlag;
    }
  }
});

void test("supply-week accept enforces suspended source and contract approved sources, and detail exposes missingApprovedSources", async () => {
  const deliveryDate = new Date("2026-12-07T00:00:00.000Z");
  const weekRow: SupplyWeekRow = {
    id: WEEK_ID,
    code: "FP-WR-00001",
    schoolId: SCHOOL_ID,
    supplierId: SUPPLIER_ID,
    weekStartDate: deliveryDate,
    note: null,
    vehiclePlate: null,
    driverName: null,
    driverPhone: null,
    acceptedAt: null,
    createdAt: new Date("2026-12-03T03:00:00.000Z"),
    school: { id: SCHOOL_ID, name: "Trường A" },
    supplier: { id: SUPPLIER_ID, name: "NCC A" },
    acceptedByUser: null,
    sources: [],
    requests: [
      {
        id: REQUEST_ID,
        requestNo: "FP-WR-00001-20261207",
        status: "SENT",
        note: null,
        requestedDeliveryDate: deliveryDate,
        requestedDeliveryTime: new Date("1970-01-01T06:30:00.000Z"),
        supplyRequestItems: [
          {
            ingredientEntryId: ENTRY_ID,
            requestedQuantity: new D(5),
            unit: "kg",
            IngredientEntry: {
              ingredientId: INGREDIENT_ID,
              Ingredient: { name: "Rau cải" },
            },
          },
        ],
        deliveries: [],
      },
    ],
  };

  function buildService(guardOpts: Parameters<typeof makeGuardDb>[0]) {
    const guardDb = makeGuardDb(guardOpts);
    const tx = {
      ...guardDb,
      user: {
        findUnique: () =>
          Promise.resolve({
            id: supplierActor.id,
            username: supplierActor.username,
            fullName: supplierActor.fullName,
            status: "ACTIVE",
            roleId: supplierActor.roleId,
            roleCode: supplierActor.role,
            schoolId: null,
            supplierId: SUPPLIER_ID,
            communeFoodSafetyUnitId: null,
            Role: {
              id: supplierActor.roleId,
              code: supplierActor.role,
              type: ORG_TYPES.SUPPLIER,
              rolePermissions: supplierActor.permissions.map((code) => ({
                permission: { code, isActive: true },
              })),
            },
            permissionDenials: [],
          }),
      },
    } as unknown as Prisma.TransactionClient;

    const db = {
      ...tx,
      $transaction: async <T>(
        fn: (client: Prisma.TransactionClient) => Promise<T>,
      ) => fn(tx),
    } as unknown as PrismaClient;

    const repo = {
      connect: () => Promise.resolve(db),
      countPendingItems: () => Promise.resolve(1),
      find: () => Promise.resolve(weekRow),
      lockSchool: () => Promise.resolve(),
      lockWeek: () => Promise.resolve(),
      pendingRequests: () =>
        Promise.resolve([
          {
            id: REQUEST_ID,
            schoolId: SCHOOL_ID,
            status: "SENT" as const,
            requestedDeliveryDate: deliveryDate,
            supplyRequestItems: [
              {
                id: REQUEST_ITEM_ID,
                ingredientEntryId: ENTRY_ID,
                requestedQuantity: new D(5),
                unit: "kg",
                note: null,
                IngredientEntry: {
                  ingredientId: INGREDIENT_ID,
                  Ingredient: { name: "Rau cải" },
                },
              },
            ],
          },
        ]),
      weekEntryIds: () => Promise.resolve([ENTRY_ID]),
      upsertSources: () => Promise.resolve(),
      markWeekAccepted: () => Promise.resolve({ id: WEEK_ID }),
    } as unknown as SupplyWeekRepository;

    return createSupplyWeekService({
      repository: repo,
      connect: () => Promise.resolve(db),
      now: () => new Date("2026-12-03T03:00:00.000Z"),
      readOrigin: () => "https://trace.test",
      generateToken: () => generateDeliveryQrToken(),
      renderQrBatch: () => Promise.resolve(["img"]),
      guard: { assertAccess: () => Promise.resolve(supplierActor) },
      acceptRequest: () => Promise.resolve(1),
      deliveries: {
        lockSourceFacilities: () => Promise.resolve(),
        findSourceFacilitiesByIds: (_tx, ids) =>
          Promise.resolve(
            ids.map((id) => ({
              id,
              supplierId: SUPPLIER_ID,
              facilityCode: "FP-SF-00001",
              name: "Cơ sở A",
              status: "ACTIVE" as const,
            })),
          ),
        allocateDeliveryNo: () => Promise.resolve("FP-DE-00001"),
        createDeliveryWithItems: () => Promise.resolve({} as never),
        markSupplyRequestInProgress: () => Promise.resolve(1),
        dispatchDelivery: () => Promise.resolve(1),
      },
    });
  }

  // Empty contract approved sources -> 409 exact message & detail flag = true
  const emptySvc = buildService({
    approvedByIngredient: { [INGREDIENT_ID]: [] },
  });
  const detailEmpty = await emptySvc.detail(supplierActor, { id: WEEK_ID });
  assert.equal(detailEmpty.missingApprovedSources, true);
  assert.equal(detailEmpty.items[0].missingApprovedSources, true);

  await assert.rejects(
    () =>
      emptySvc.accept(
        supplierActor,
        { id: WEEK_ID },
        {
          vehiclePlate: "29C-12345",
          driverName: "Nguyễn Văn A",
          driverPhone: "0912345678",
          sources: [
            {
              ingredientEntryId: ENTRY_ID,
              sourceFacilityId: FACILITY_APPROVED,
            },
          ],
        },
      ),
    (err: unknown) => {
      assert(err instanceof HttpError);
      assert.equal(err.statusCode, 409);
      assert.equal(err.message, MISSING_CONTRACT_APPROVED_SOURCES_MESSAGE);
      return true;
    },
  );

  // Suspended source -> 409
  const suspendedSvc = buildService({
    suspended: [{ id: FACILITY_SUSPENDED, name: "Nguồn Đình Chỉ" }],
    approvedByIngredient: { [INGREDIENT_ID]: [FACILITY_SUSPENDED] },
  });
  await assert.rejects(
    () =>
      suspendedSvc.accept(
        supplierActor,
        { id: WEEK_ID },
        {
          vehiclePlate: "29C-12345",
          driverName: "Nguyễn Văn A",
          driverPhone: "0912345678",
          sources: [
            {
              ingredientEntryId: ENTRY_ID,
              sourceFacilityId: FACILITY_SUSPENDED,
            },
          ],
        },
      ),
    (err: unknown) => {
      assert(err instanceof HttpError);
      assert.equal(err.statusCode, 409);
      assert.match(err.message, /đình chỉ/);
      return true;
    },
  );

  // Approved + non-suspended source -> succeeds
  const okSvc = buildService({
    approvedByIngredient: { [INGREDIENT_ID]: [FACILITY_APPROVED] },
  });
  const accepted = await okSvc.accept(
    supplierActor,
    { id: WEEK_ID },
    {
      vehiclePlate: "29C-12345",
      driverName: "Nguyễn Văn A",
      driverPhone: "0912345678",
      sources: [
        { ingredientEntryId: ENTRY_ID, sourceFacilityId: FACILITY_APPROVED },
      ],
    },
  );
  assert.equal(accepted.missingApprovedSources, false);
});

void test("supplier-order create and options enforce suspended + contract approved sources", async () => {
  const guardDb = makeGuardDb({
    suspended: [{ id: FACILITY_SUSPENDED, name: "Nguồn Đình Chỉ" }],
    approvedByIngredient: { [INGREDIENT_ID]: [FACILITY_APPROVED] },
  });

  const mockRepo: SupplierOrderRepository = {
    ...supplierOrderRepository,
    connect: () => Promise.resolve(guardDb as unknown as PrismaClient),
    findByCreationKey: () => Promise.resolve(null),
    findIngredientsByIds: () =>
      Promise.resolve([
        {
          id: INGREDIENT_ID,
          supplierId: SUPPLIER_ID,
          name: "Rau cải",
          defaultUnit: "kg",
          status: "ACTIVE" as const,
        },
      ]),
    lockSourceFacilities: () => Promise.resolve(),
    findSourceFacilitiesByIds: (_tx, ids) =>
      Promise.resolve(
        ids.map((id) => ({
          id,
          supplierId: SUPPLIER_ID,
          facilityCode: "FP-SF-00001",
          name: "Cơ sở A",
          status: "ACTIVE" as const,
        })),
      ),
    findIngredientEntriesForSchool: () =>
      Promise.resolve([
        {
          id: ENTRY_ID,
          ingredientId: INGREDIENT_ID,
          handlingType: "DIRECT_USE",
        },
      ]),
    findSchoolDryStockMinShelfDays: () => Promise.resolve(null),
    allocateDeliveryNo: () => Promise.resolve("FP-DE-00001"),
    listSourceFacilityOptions: () =>
      Promise.resolve([
        {
          id: FACILITY_APPROVED,
          facilityCode: "FP-SF-00001",
          name: "Đã duyệt",
        },
        {
          id: FACILITY_UNAPPROVED,
          facilityCode: "FP-SF-00002",
          name: "Chưa duyệt",
        },
        {
          id: FACILITY_SUSPENDED,
          facilityCode: "FP-SF-00003",
          name: "Đình chỉ",
        },
      ]),
  };

  const service = createSupplierOrderService(mockRepo, {
    transaction: (fn) => fn(guardDb),
    verifyActor: (_db, actor) => Promise.resolve(actor),
    guard: { assertAccess: () => Promise.resolve(supplierActor) },
    readOrigin: () => "https://trace.test",
    generateToken: () => generateDeliveryQrToken(),
    renderQrBatch: () => Promise.resolve(["img"]),
  });

  // 1. Options mark approved + suspended + missingApprovedSources
  const opts = await service.listSourceFacilityOptions(
    {
      page: 1,
      limit: 20,
      schoolId: SCHOOL_ID,
      ingredientId: INGREDIENT_ID,
      approvedOnly: undefined,
    },
    supplierActor,
  );
  assert.equal(opts.missingApprovedSources, false);
  assert.deepEqual(
    opts.items.map((i) => ({
      id: i.id,
      approved: i.approved,
      suspended: i.suspended,
    })),
    [
      { id: FACILITY_APPROVED, approved: true, suspended: false },
      { id: FACILITY_UNAPPROVED, approved: false, suspended: false },
      { id: FACILITY_SUSPENDED, approved: false, suspended: true },
    ],
  );

  // 2. Standalone creation with unapproved facility -> 409
  await assert.rejects(
    () =>
      service.create(
        {
          idempotencyKey: uid(901),
          body: {
            sourceType: "STANDALONE",
            schoolId: SCHOOL_ID,
            note: null,
            items: [
              {
                ingredientId: INGREDIENT_ID,
                sourceFacilityId: FACILITY_UNAPPROVED,
                actualQuantity: "5",
                unit: "kg",
                manufactureDate: null,
                expiryDate: null,
              },
            ],
          },
        },
        supplierActor,
      ),
    (err: unknown) => {
      assert(err instanceof HttpError);
      assert.equal(err.statusCode, 409);
      assert.equal(err.message, UNAPPROVED_CONTRACT_SOURCE_MESSAGE);
      return true;
    },
  );

  // 3. Standalone creation with suspended facility -> 409
  await assert.rejects(
    () =>
      service.create(
        {
          idempotencyKey: uid(902),
          body: {
            sourceType: "STANDALONE",
            schoolId: SCHOOL_ID,
            note: null,
            items: [
              {
                ingredientId: INGREDIENT_ID,
                sourceFacilityId: FACILITY_SUSPENDED,
                actualQuantity: "5",
                unit: "kg",
                manufactureDate: null,
                expiryDate: null,
              },
            ],
          },
        },
        supplierActor,
      ),
    (err: unknown) => {
      assert(err instanceof HttpError);
      assert.equal(err.statusCode, 409);
      assert.match(err.message, /đình chỉ/);
      return true;
    },
  );
});

void test("delivery inspection receipt blocks suspended source (409) but allows in-progress delivery without contract approved sources (Q5)", async () => {
  function runReceiptScenario(isSuspended: boolean) {
    let receivedCalled = false;
    const now = new Date("2026-12-13T03:00:00.000Z");
    const deliveryRow = {
      id: DELIVERY_ID,
      deliveryNo: "FP-DE-00010",
      schoolId: SCHOOL_ID,
      supplierId: SUPPLIER_ID,
      creationMode: "STANDALONE",
      traceabilityVersion: 1,
      workflowVersion: 2,
      supplyRequestId: null,
      status: "ARRIVED",
      preparationStage: null,
      expectedArrivalAt: now,
      arrivedAt: now,
      receivedAt: null,
      vehiclePlate: "29C-12345",
      driverName: "Tài xế A",
      driverPhone: "0912345678",
      note: null,
      Supplier: { name: "NCC A" },
      SupplyRequest: null,
      inspectionRoles: [
        { tier: "PRIMARY", Role: { code: ROLES.INGREDIENT_MANAGEMENT } },
      ],
      deliveryApprovals: [],
      blockchainProofs: [],
      deliveryItems: [
        {
          id: DELIVERY_ITEM_ID,
          ingredientId: INGREDIENT_ID,
          ingredientEntryId: ENTRY_ID,
          supplyRequestItemId: null,
          sourceFacilityId: FACILITY_SUSPENDED,
          sourceFacilityNameSnapshot: "Cơ sở X",
          sourceFacilityCodeSnapshot: "FP-SF-00099",
          ingredientNameSnapshot: "Gạo",
          actualQuantity: new D(10),
          sampleTopUpQuantity: new D(0),
          unit: "kg",
          qrUrl: null,
          Ingredient: {
            id: INGREDIENT_ID,
            name: "Gạo",
            supplierId: SUPPLIER_ID,
            ingredientCategory: { categoryName: "Lương thực" },
          },
          IngredientEntry: {
            id: ENTRY_ID,
            schoolId: SCHOOL_ID,
            ingredientId: INGREDIENT_ID,
            status: "ACTIVE",
            handlingType: "DRY_STOCK",
          },
          SupplyRequestItem: null,
          ingredientLots: [
            {
              id: LOT_ID,
              lotCode: "FP-LO-00001",
              qrToken: null,
              sourceFacilityId: FACILITY_SUSPENDED,
              manufactureDate: new Date("2026-12-01T00:00:00.000Z"),
              expiryDate: new Date("2027-06-01T00:00:00.000Z"),
              receivedQuantity: new D(10),
              availableQuantity: new D(0),
              unit: "kg",
              status: "BLOCKED",
              SourceFacility: { name: "Cơ sở X", supplierId: SUPPLIER_ID },
            },
          ],
        },
      ],
    };

    const guardDb = makeGuardDb({
      suspended: isSuspended
        ? [{ id: FACILITY_SUSPENDED, name: "Cơ sở X", code: "FP-SF-00099" }]
        : [],
      // Empty contract approved sources -> Q5 says receipt MUST NOT block on contract sources!
      approvedByIngredient: null,
    });

    const tx = {
      ...guardDb,
      $queryRaw: () => Promise.resolve([]),
      user: {
        findUnique: () =>
          Promise.resolve({
            id: schoolInspector.id,
            username: schoolInspector.username,
            fullName: schoolInspector.fullName,
            status: "ACTIVE",
            roleId: schoolInspector.roleId,
            roleCode: schoolInspector.role,
            schoolId: SCHOOL_ID,
            supplierId: null,
            communeFoodSafetyUnitId: null,
            Role: {
              id: schoolInspector.roleId,
              code: schoolInspector.role,
              type: ORG_TYPES.SCHOOL,
              rolePermissions: schoolInspector.permissions.map((code) => ({
                permission: { code, isActive: true },
              })),
            },
            permissionDenials: [],
          }),
      },
      delivery: {
        findFirst: () => Promise.resolve(deliveryRow),
        update: () => {
          deliveryRow.status = "RECEIVED";
          return Promise.resolve(deliveryRow);
        },
      },
      school: {
        findUnique: () =>
          Promise.resolve({
            id: SCHOOL_ID,
            status: "ACTIVE",
            dryStockMinShelfDays: 7,
          }),
      },
      schoolDeliveryInspectionRole: {
        findMany: () => Promise.resolve([]),
      },
      ingredientEntry: {
        findMany: () =>
          Promise.resolve([
            {
              id: ENTRY_ID,
              schoolId: SCHOOL_ID,
              ingredientId: INGREDIENT_ID,
              status: "ACTIVE",
              handlingType: "DRY_STOCK",
            },
          ]),
      },
      inventoryTransaction: {
        count: () => Promise.resolve(0),
        create: () => Promise.resolve({ id: uid(999) }),
      },
      ingredientLot: {
        updateMany: () => {
          receivedCalled = true;
          return Promise.resolve({ count: 1 });
        },
      },
      deliveryApproval: {
        create: () => Promise.resolve({ id: uid(998) }),
      },
    } as unknown as Prisma.TransactionClient;

    const db = {
      ...tx,
      $transaction: async <T>(
        fn: (client: Prisma.TransactionClient) => Promise<T>,
      ) => fn(tx),
    } as unknown as PrismaClient;

    const service = createDeliveryInspectionService(
      () => Promise.resolve(db),
      () => now,
      {
        prepareDeliveryInspected: () => Promise.resolve(null),
        scheduleAnchor: () => undefined,
      },
    );

    return { service, wasReceived: () => receivedCalled };
  }

  // Suspended -> 409 and lot NOT received
  const blocked = runReceiptScenario(true);
  await assert.rejects(
    () =>
      blocked.service.decide(
        DELIVERY_ID,
        { decision: "APPROVE", reason: null },
        schoolInspector,
        { photoPublicId: "pub-1", photoHash: "hash-1" },
      ),
    (err: unknown) => {
      assert(err instanceof HttpError);
      assert.equal(err.statusCode, 409);
      assert.match(err.message, /đình chỉ/);
      return true;
    },
  );
  assert.equal(blocked.wasReceived(), false);

  // Not suspended (even with no contract approved sources) -> succeeds (Q5)
  const allowed = runReceiptScenario(false);
  const result = await allowed.service.decide(
    DELIVERY_ID,
    { decision: "APPROVE", reason: null },
    schoolInspector,
    { photoPublicId: "pub-1", photoHash: "hash-1" },
  );
  assert.equal(result.status, "RECEIVED");
  assert.equal(allowed.wasReceived(), true);
});
