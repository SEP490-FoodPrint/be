import assert from "node:assert/strict";
import test from "node:test";
import { Prisma, type PrismaClient } from "../src/generated/prisma/client";
import { kitchenRepository } from "../src/modules/kitchen/kitchen.repository";
import {
  checkMealSeasoningStock,
  checkReservedStock,
} from "../src/modules/kitchen/kitchen.service";
import type {
  ActiveRestriction,
  ActiveSourceSuspension,
  AffectedStockLotRow,
  EnforcementCulpritRow,
  SupplierEnforcementActionRow,
  SupplierEnforcementRepository,
} from "../src/modules/supplier-enforcement/supplier-enforcement.repository";
import {
  createSupplierEnforcementService,
  groupAffectedSchoolsWithStock,
  renderSourceEnforcementEmail,
} from "../src/modules/supplier-enforcement/supplier-enforcement.service";
import { validateRequestEnforcement } from "../src/modules/supplier-enforcement/supplier-enforcement.validation";
import type { AuthPrincipal } from "../src/types/auth";
import { HttpError } from "../src/utils/http-error";
import { RequestValidationError } from "../src/utils/request-validation";

const NOW = new Date("2026-11-22T06:00:00.000Z");
const unitA = "80000000-0000-4000-8000-000000000001";
const unitB = "80000000-0000-4000-8000-000000000002";
const incidentA = "80000000-0000-4000-8000-000000000010";
const supplierA = "80000000-0000-4000-8000-000000000020";
const sourceA = "80000000-0000-4000-8000-000000000030";
const sourceB = "80000000-0000-4000-8000-000000000031";
const school1 = "80000000-0000-4000-8000-000000000041";
const school2 = "80000000-0000-4000-8000-000000000042";

const officerA: AuthPrincipal = {
  id: "80000000-0000-4000-8000-000000000101",
  username: "officerA",
  fullName: "Cán bộ ATTP A",
  roleId: "80000000-0000-4000-8000-000000000102",
  role: "COMMUNE_FOOD_SAFETY_OFFICER",
  orgType: "AUTHORITY",
  schoolId: null,
  supplierId: null,
  communeFoodSafetyUnitId: unitA,
  permissions: [
    "supplier_enforcement.request",
    "supplier_enforcement.suspend_source",
  ],
};

const officerB: AuthPrincipal = {
  ...officerA,
  id: "80000000-0000-4000-8000-000000000103",
  username: "officerB",
  fullName: "Cán bộ ATTP B",
  communeFoodSafetyUnitId: unitB,
};

const sysadmin: AuthPrincipal = {
  ...officerA,
  id: "80000000-0000-4000-8000-000000000104",
  username: "sysadmin",
  fullName: "System Admin",
  role: "SYSTEM_ADMIN",
  orgType: "SYSTEM",
  communeFoodSafetyUnitId: null,
  permissions: ["supplier_enforcement.decide"],
};

const status = (code: number) => (error: unknown) =>
  error instanceof HttpError && error.statusCode === code;
const invalid = (field: string) => (error: unknown) =>
  error instanceof RequestValidationError &&
  error.fields.some((item) => item.field === field);

function identityOf(principal: AuthPrincipal) {
  return {
    id: principal.id,
    username: principal.username,
    fullName: principal.fullName,
    status: "ACTIVE",
    roleId: principal.roleId,
    schoolId: principal.schoolId,
    supplierId: principal.supplierId,
    communeFoodSafetyUnitId: principal.communeFoodSafetyUnitId,
    Role: {
      code: principal.role,
      type: principal.orgType,
      rolePermissions: principal.permissions.map((code) => ({
        permission: { code, isActive: true },
      })),
    },
    permissionDenials: [],
  };
}

function setup(
  options: {
    culprits?: EnforcementCulpritRow[];
    stockLots?: AffectedStockLotRow[];
    existingSuspension?: ActiveSourceSuspension | null;
    targetUnit?: string;
  } = {},
) {
  let seq = 0;
  let actor = officerA;
  const queuedEmails: {
    recipientEmail: string;
    subject: string;
    text: string;
    html: string;
  }[] = [];
  const restrictions: {
    id: string;
    supplierId: string;
    incidentId: string | null;
    sourceFacilityId: string | null;
    restrictionType: "SOURCE_SUSPENDED" | "PAUSE_INTAKE" | "ACCOUNT_LOCKED";
    sourceActionId: string;
    isActive: boolean;
    liftedByActionId: string | null;
    issuingUnitId: string;
  }[] = [];
  if (options.existingSuspension) {
    restrictions.push({
      id: options.existingSuspension.id,
      supplierId: supplierA,
      incidentId: options.existingSuspension.incidentId,
      sourceFacilityId: sourceA,
      restrictionType: "SOURCE_SUSPENDED",
      sourceActionId: options.existingSuspension.sourceActionId ?? "act-0",
      isActive: true,
      liftedByActionId: null,
      issuingUnitId: options.existingSuspension.issuingUnitId ?? unitA,
    });
  }
  const actions: SupplierEnforcementActionRow[] = [];

  const client = {
    $transaction<T>(
      op: (tx: Prisma.TransactionClient) => Promise<T>,
    ): Promise<T> {
      return op({
        user: { findUnique: () => Promise.resolve(identityOf(actor)) },
      } as unknown as Prisma.TransactionClient);
    },
  } as unknown as PrismaClient;

  const repo = {
    connect: () => Promise.resolve(client),
    lockIncident: () => Promise.resolve(),
    lockSupplier: () => Promise.resolve(),
    lockAction: () => Promise.resolve(),
    findOfficerTarget: (_db: unknown, id: string, unit: string) =>
      Promise.resolve(
        id === incidentA && unit === (options.targetUnit ?? unitA)
          ? { id: incidentA, schoolId: school1, status: "INSPECTION_COMPLETED" }
          : null,
      ),
    findIncidentCulprits: () =>
      Promise.resolve(
        options.culprits ?? [
          {
            nodeType: "SOURCE_FACILITY",
            ingredientLotId: null,
            supplierId: null,
            sourceFacilityId: sourceA,
          },
        ],
      ),
    findSourceFacility: (_tx: unknown, sfId: string, supId: string) =>
      Promise.resolve(
        sfId === sourceA && supId === supplierA
          ? {
              id: sourceA,
              supplierId: supplierA,
              name: "Trang trại Minh Tâm",
              facilityCode: "SF-001",
            }
          : null,
      ),
    findActiveSourceSuspension: (_tx: unknown, sfId: string) => {
      const found = restrictions.find(
        (r) =>
          r.sourceFacilityId === sfId &&
          r.restrictionType === "SOURCE_SUSPENDED" &&
          r.isActive,
      );
      return Promise.resolve(
        found
          ? {
              id: found.id,
              incidentId: found.incidentId,
              sourceActionId: found.sourceActionId,
              issuingUnitId: found.issuingUnitId,
            }
          : null,
      );
    },
    findAffectedStockLots: () => Promise.resolve(options.stockLots ?? []),
    findSupplierAdminRecipients: () =>
      Promise.resolve([
        {
          id: "sup-admin-1",
          fullName: "Giám đốc NCC A",
          email: "admin@ncca.vn",
        },
      ]),
    enqueueEmails: (_tx: unknown, rows: typeof queuedEmails) => {
      queuedEmails.push(...rows);
      return Promise.resolve();
    },
    createImmediateAction: (
      _tx: unknown,
      data: {
        incidentId: string;
        supplierId: string;
        sourceFacilityId: string;
        actionType: "SUSPEND_SOURCE" | "RESTORE_SOURCE";
        actorUserId: string;
        requestReason: string;
        executionNote: string;
        at: Date;
      },
    ): Promise<SupplierEnforcementActionRow> => {
      const row: SupplierEnforcementActionRow = {
        id: `80000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`,
        sourceFacilityId: data.sourceFacilityId,
        actionType: data.actionType,
        requestReason: data.requestReason,
        decisionStatus: "APPROVED",
        decidedAt: data.at,
        decisionNote: data.requestReason,
        executionStatus: "APPLIED",
        executedAt: data.at,
        executionNote: data.executionNote,
        createdAt: data.at,
        updatedAt: data.at,
        Incident: {
          id: data.incidentId,
          code: "FP-IC-99999",
          title: "Sự cố Trường Tiểu học Bí Mật",
          status: "INSPECTION_COMPLETED",
        },
        Supplier: { id: data.supplierId, name: "NCC A" },
        SourceFacility: {
          id: data.sourceFacilityId,
          name: "Trang trại Minh Tâm",
          facilityCode: "SF-001",
        },
        EvidenceInspection: null,
        requestedByUser: {
          id: actor.id,
          fullName: actor.fullName,
          roleCode: actor.role,
        },
        decidedByUser: {
          id: actor.id,
          fullName: actor.fullName,
          roleCode: actor.role,
        },
      };
      actions.push(row);
      return Promise.resolve(row);
    },
    createRestriction: (
      _tx: unknown,
      data: {
        supplierId: string;
        incidentId: string;
        sourceFacilityId?: string | null;
        restrictionType: "SOURCE_SUSPENDED" | "PAUSE_INTAKE" | "ACCOUNT_LOCKED";
        sourceActionId: string;
      },
    ) => {
      const id = `r-${++seq}`;
      restrictions.push({
        id,
        supplierId: data.supplierId,
        incidentId: data.incidentId,
        sourceFacilityId: data.sourceFacilityId ?? null,
        restrictionType: data.restrictionType,
        sourceActionId: data.sourceActionId,
        isActive: true,
        liftedByActionId: null,
        issuingUnitId: actor.communeFoodSafetyUnitId ?? unitA,
      });
      return Promise.resolve(id);
    },
    liftRestrictions: (
      _tx: unknown,
      ids: readonly string[],
      actionId: string,
    ) => {
      let count = 0;
      for (const r of restrictions) {
        if (ids.includes(r.id) && r.isActive) {
          r.isActive = false;
          r.liftedByActionId = actionId;
          count++;
        }
      }
      return Promise.resolve(count);
    },
    activeRestrictions: (
      _db: unknown,
      supplierId: string,
      incidentId?: string,
      types?: readonly string[],
    ): Promise<ActiveRestriction[]> =>
      Promise.resolve(
        restrictions
          .filter(
            (r) =>
              r.supplierId === supplierId &&
              r.isActive &&
              (!incidentId || r.incidentId === incidentId) &&
              (!types?.length || types.includes(r.restrictionType)),
          )
          .map((r) => ({
            id: r.id,
            incidentId: r.incidentId,
            sourceFacilityId: r.sourceFacilityId,
            sourceFacilityName: r.sourceFacilityId
              ? "Trang trại Minh Tâm"
              : null,
            sourceFacilityCode: r.sourceFacilityId ? "SF-001" : null,
            restrictionType: r.restrictionType,
            activatedAt: NOW,
            lockedAccountCount: 0,
          })),
      ),
    hasPending: () => Promise.resolve(false),
    findEvidence: () => Promise.resolve(null),
    createAction: () => Promise.resolve(null),
  } as unknown as SupplierEnforcementRepository;

  const service = createSupplierEnforcementService(
    repo,
    () => Promise.resolve(client),
    () => NOW,
  );

  return {
    service,
    restrictions,
    actions,
    queuedEmails,
    as(p: AuthPrincipal) {
      actor = p;
    },
  };
}

void test("GĐ3 validation: sourceFacilityId required for SUSPEND_SOURCE/RESTORE_SOURCE and forbidden for supplier-level actions", () => {
  assert.throws(
    () =>
      validateRequestEnforcement({
        supplierId: supplierA,
        actionType: "SUSPEND_SOURCE",
        reason: "Đình chỉ nguồn cung nghi ô nhiễm",
      }),
    invalid("sourceFacilityId"),
  );
  assert.throws(
    () =>
      validateRequestEnforcement({
        supplierId: supplierA,
        actionType: "RESTORE_SOURCE",
        reason: "Gỡ đình chỉ sau kiểm tra đạt chuẩn",
      }),
    invalid("sourceFacilityId"),
  );
  assert.throws(
    () =>
      validateRequestEnforcement({
        supplierId: supplierA,
        sourceFacilityId: sourceA,
        actionType: "PAUSE_INTAKE",
        reason: "Tạm dừng tiếp nhận đơn của NCC",
      }),
    invalid("sourceFacilityId"),
  );
  const valid = validateRequestEnforcement({
    supplierId: supplierA,
    sourceFacilityId: sourceA,
    actionType: "SUSPEND_SOURCE",
    reason: "Đình chỉ nguồn cung nghi ô nhiễm",
  });
  assert.equal(valid.sourceFacilityId, sourceA);
});

void test("GĐ3 D15: SUSPEND_SOURCE requires SOURCE_FACILITY culprit; PAUSE_INTAKE requires direct SUPPLIER culprit", async () => {
  // Only SOURCE_FACILITY is marked -> PAUSE_INTAKE on supplierA must fail 409!
  const f1 = setup({
    culprits: [
      {
        nodeType: "SOURCE_FACILITY",
        ingredientLotId: null,
        supplierId: null,
        sourceFacilityId: sourceA,
      },
    ],
  });
  await assert.rejects(
    f1.service.request(
      incidentA,
      validateRequestEnforcement({
        supplierId: supplierA,
        actionType: "PAUSE_INTAKE",
        reason: "Đề nghị tạm dừng nhà cung cấp",
      }),
      officerA,
    ),
    status(409),
  );

  // Only SUPPLIER is marked -> SUSPEND_SOURCE on sourceA must fail 409!
  const f2 = setup({
    culprits: [
      {
        nodeType: "SUPPLIER",
        ingredientLotId: null,
        supplierId: supplierA,
        sourceFacilityId: null,
      },
    ],
  });
  await assert.rejects(
    f2.service.request(
      incidentA,
      validateRequestEnforcement({
        supplierId: supplierA,
        sourceFacilityId: sourceA,
        actionType: "SUSPEND_SOURCE",
        reason: "Đình chỉ cơ sở nguồn cung",
      }),
      officerA,
    ),
    status(409),
  );

  // Source facility belonging to another supplier / unknown -> 400
  await assert.rejects(
    f1.service.request(
      incidentA,
      validateRequestEnforcement({
        supplierId: supplierA,
        sourceFacilityId: sourceB,
        actionType: "SUSPEND_SOURCE",
        reason: "Đình chỉ cơ sở không thuộc NCC",
      }),
      officerA,
    ),
    invalid("sourceFacilityId"),
  );
});

void test("GĐ3: SUSPEND_SOURCE takes immediate effect, returns affectedSchoolsWithStock and sends D17-compliant email; RESTORE_SOURCE restricted to issuing unit", async () => {
  const f = setup({
    stockLots: [
      {
        id: "lot-1",
        lotCode: "LOT-001",
        availableQuantity: "12.500",
        unit: "kg",
        ingredientName: "Thịt heo",
        schoolId: school2,
        schoolName: "Trường Tiểu học B",
      },
      {
        id: "lot-2",
        lotCode: "LOT-002",
        availableQuantity: "5.000",
        unit: "kg",
        ingredientName: "Sườn heo",
        schoolId: school2,
        schoolName: "Trường Tiểu học B",
      },
    ],
  });

  // Missing suspend_source permission -> 403
  await assert.rejects(
    f.service.request(
      incidentA,
      validateRequestEnforcement({
        supplierId: supplierA,
        sourceFacilityId: sourceA,
        actionType: "SUSPEND_SOURCE",
        reason: "Đình chỉ do mẫu không đạt an toàn",
      }),
      { ...officerA, permissions: ["supplier_enforcement.request"] },
    ),
    status(403),
  );

  // Suspend succeeds immediately -> APPROVED + APPLIED + SOURCE_SUSPENDED restriction
  const suspended = await f.service.request(
    incidentA,
    validateRequestEnforcement({
      supplierId: supplierA,
      sourceFacilityId: sourceA,
      actionType: "SUSPEND_SOURCE",
      reason: "Đình chỉ do mẫu không đạt an toàn",
    }),
    officerA,
  );
  assert.equal(suspended.decisionStatus, "APPROVED");
  assert.equal(suspended.executionStatus, "APPLIED");
  assert.equal(suspended.sourceFacilityId, sourceA);
  assert.equal(suspended.sourceFacilityName, "Trang trại Minh Tâm");
  assert.equal(suspended.sourceFacilityCode, "SF-001");
  assert.equal(f.restrictions.length, 1);
  assert.equal(f.restrictions[0].restrictionType, "SOURCE_SUSPENDED");
  assert.equal(f.restrictions[0].isActive, true);
  assert.deepEqual(suspended.affectedSchoolsWithStock, [
    {
      schoolId: school2,
      schoolName: "Trường Tiểu học B",
      lotCount: 2,
      lots: [
        {
          id: "lot-1",
          lotCode: "LOT-001",
          ingredientName: "Thịt heo",
          availableQuantity: "12.500",
          unit: "kg",
        },
        {
          id: "lot-2",
          lotCode: "LOT-002",
          ingredientName: "Sườn heo",
          availableQuantity: "5.000",
          unit: "kg",
        },
      ],
    },
  ]);

  // D17: email sent to supplier admin MUST NOT contain incident code or school name
  assert.equal(f.queuedEmails.length, 1);
  assert.equal(f.queuedEmails[0].recipientEmail, "admin@ncca.vn");
  assert.match(f.queuedEmails[0].text, /Trang trại Minh Tâm \(SF-001\)/);
  assert.doesNotMatch(f.queuedEmails[0].text, /FP-IC-99999/);
  assert.doesNotMatch(f.queuedEmails[0].text, /Trường Tiểu học Bí Mật/);

  // Duplicate suspend while active -> 409
  await assert.rejects(
    f.service.request(
      incidentA,
      validateRequestEnforcement({
        supplierId: supplierA,
        sourceFacilityId: sourceA,
        actionType: "SUSPEND_SOURCE",
        reason: "Đình chỉ lại lần hai",
      }),
      officerA,
    ),
    status(409),
  );

  // Restore by officer of DIFFERENT unit -> 403
  const otherUnitFixture = setup({
    targetUnit: unitB,
    existingSuspension: {
      id: "r-existing",
      incidentId: incidentA,
      sourceActionId: "act-1",
      issuingUnitId: unitA,
    },
  });
  otherUnitFixture.as(officerB);
  await assert.rejects(
    otherUnitFixture.service.request(
      incidentA,
      validateRequestEnforcement({
        supplierId: supplierA,
        sourceFacilityId: sourceA,
        actionType: "RESTORE_SOURCE",
        reason: "Đơn vị khác muốn gỡ đình chỉ",
      }),
      officerB,
    ),
    status(403),
  );

  // Restore by issuing unit officerA -> lifts restriction immediately + queues restore email
  const restored = await f.service.request(
    incidentA,
    validateRequestEnforcement({
      supplierId: supplierA,
      sourceFacilityId: sourceA,
      actionType: "RESTORE_SOURCE",
      reason: "Đã khắc phục và đạt kết quả kiểm nghiệm lại",
    }),
    officerA,
  );
  assert.equal(restored.decisionStatus, "APPROVED");
  assert.equal(restored.executionStatus, "APPLIED");
  assert.equal(f.restrictions[0].isActive, false);
  assert.equal(f.queuedEmails.length, 2);
  assert.match(f.queuedEmails[1].subject, /gỡ đình chỉ/i);
  assert.doesNotMatch(f.queuedEmails[1].text, /FP-IC-99999/);

  // System Admin cannot call SUSPEND_SOURCE directly -> 403
  await assert.rejects(
    f.service.request(
      incidentA,
      validateRequestEnforcement({
        supplierId: supplierA,
        sourceFacilityId: sourceA,
        actionType: "SUSPEND_SOURCE",
        reason: "Admin không phải ATTP",
      }),
      sysadmin,
    ),
    status(403),
  );

  // Pure helper checks
  assert.equal(groupAffectedSchoolsWithStock([]).length, 0);
  const directMail = renderSourceEnforcementEmail({
    actionType: "SUSPEND_SOURCE",
    recipientName: "NCC",
    sourceFacilityName: "Cơ sở X",
    sourceFacilityCode: null,
    reason: "Không đạt chuẩn",
    effectiveAt: NOW,
  });
  assert.match(directMail.text, /Cơ sở X/);
});

void test("GĐ3 D16 Kitchen: blocks creating cooking batch or using reserved/seasoning lot from a suspended source facility with HTTP 409", async () => {
  const suspendedRestriction = [
    {
      sourceFacilityId: sourceA,
      SourceFacility: { name: "Trang trại Minh Tâm", facilityCode: "SF-001" },
    },
  ];
  const lotId = "80000000-0000-4000-8000-000000000501";
  const dishId = "80000000-0000-4000-8000-000000000502";
  const menuDayId = "80000000-0000-4000-8000-000000000503";

  // 1. kitchenRepository.createPlannedChild blocks suspended source facility before creating batch
  let batchCreated = false;
  const mockCreateTx = {
    ingredientLot: {
      findMany: () =>
        Promise.resolve([
          {
            sourceFacilityId: sourceA,
            DeliveryItem: { sourceFacilityId: sourceA },
          },
        ]),
    },
    supplierRestriction: {
      findMany: () => Promise.resolve(suspendedRestriction),
    },
    cookingBatch: {
      create: () => {
        batchCreated = true;
        return Promise.resolve({ id: "cb-1" });
      },
    },
  } as unknown as Prisma.TransactionClient;

  await assert.rejects(
    kitchenRepository.createPlannedChild(
      mockCreateTx,
      {
        schoolId: school1,
        menuDayId,
        schoolMealId: "meal-1",
        serviceDate: new Date("2026-11-22T00:00:00.000Z"),
        batchGroupId: "grp-1",
        batchCode: "FP-CB-00001",
        cookingModeApplied: "COMBINE_LOTS",
        createdByUserId: "u-1",
      },
      [
        {
          dishId,
          ingredientLotId: lotId,
          quantityUsed: "2.000",
          unit: "kg",
        },
      ],
    ),
    (err: unknown) =>
      err instanceof HttpError &&
      err.statusCode === 409 &&
      err.message.includes("Trang trại Minh Tâm (SF-001)"),
  );
  assert.equal(batchCreated, false);

  // 2. checkReservedStock blocks batch using lot from suspended source facility
  const mockReservedTx = {
    $queryRaw: () => Promise.resolve([]),
    $queryRawUnsafe: () => Promise.resolve([]),
    menuDay: {
      findUniqueOrThrow: () =>
        Promise.resolve({ menuDate: new Date("2026-11-22T00:00:00.000Z") }),
    },
    ingredientLot: {
      findMany: () =>
        Promise.resolve([
          {
            id: lotId,
            unit: "kg",
            availableQuantity: new Prisma.Decimal(10),
            status: "AVAILABLE",
            sourceFacilityId: sourceA,
            DeliveryItem: { sourceFacilityId: sourceA },
          },
        ]),
    },
    supplierRestriction: {
      findMany: () => Promise.resolve(suspendedRestriction),
    },
  } as unknown as Prisma.TransactionClient;

  await assert.rejects(
    checkReservedStock(
      mockReservedTx,
      {
        id: "cb-1",
        menuDayId,
        plannedPortions: 30,
        cookingBatchLots: [
          {
            dishId,
            ingredientLotId: lotId,
            quantityUsed: new Prisma.Decimal(2),
            sampleQuantity: new Prisma.Decimal(0),
            unit: "kg",
          },
        ],
      } as unknown as Parameters<typeof checkReservedStock>[1],
      school1,
    ),
    status(409),
  );

  // 3. checkMealSeasoningStock blocks seasoning lot from suspended source facility
  const mockSeasoningTx = {
    $queryRaw: () => Promise.resolve([]),
    $queryRawUnsafe: () => Promise.resolve([]),
    menuMealSeasoningLot: {
      findMany: () =>
        Promise.resolve([
          {
            id: "sl-1",
            ingredientLotId: lotId,
            usedAt: null,
            quantityUsed: new Prisma.Decimal(0.1),
            unit: "kg",
          },
        ]),
    },
    menuDay: {
      findUniqueOrThrow: () =>
        Promise.resolve({ menuDate: new Date("2026-11-22T00:00:00.000Z") }),
    },
    ingredientLot: {
      findMany: () =>
        Promise.resolve([
          {
            id: lotId,
            unit: "kg",
            availableQuantity: new Prisma.Decimal(5),
            sourceFacilityId: sourceA,
            DeliveryItem: { sourceFacilityId: sourceA },
          },
        ]),
    },
    supplierRestriction: {
      findMany: () => Promise.resolve(suspendedRestriction),
    },
  } as unknown as Prisma.TransactionClient;

  await assert.rejects(
    checkMealSeasoningStock(
      mockSeasoningTx,
      { menuDayId, mealType: "LUNCH" },
      school1,
    ),
    status(409),
  );
});
