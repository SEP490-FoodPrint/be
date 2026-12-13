import assert from "node:assert/strict";
import { once } from "node:events";
import test, { type TestContext } from "node:test";
import express from "express";
import type { Prisma, PrismaClient } from "../src/generated/prisma/client";
import { globalErrorHandler } from "../src/middlewares/error.middleware";
import type {
  FoodSafetyIncidentRepository,
  MealOptionCandidateRow,
  RelatedSchoolDeliveryItemRow,
  TraceTreeIncidentRow,
} from "../src/modules/food-safety-incident/food-safety-incident.repository";
import { createFoodSafetyIncidentRouter } from "../src/modules/food-safety-incident/food-safety-incident.routes";
import {
  buildTraceTreeFromSnapshot,
  classifyRelatedSchools,
  createFoodSafetyIncidentService,
  isMealWithin24HoursBefore,
  PORTION_COUNT_NOTE,
  renderSchoolAlertEmail,
  resolveMealEventTime,
  validateCulpritsAgainstSnapshot,
  vietnamDateKey,
  type FoodSafetyIncidentService,
} from "../src/modules/food-safety-incident/food-safety-incident.service";
import type { TracePayloadV2DTO } from "../src/modules/food-safety-incident/food-safety-incident.response.dto";
import {
  validateFoodSafetyIncidentMealOptionsQuery,
  validateSendFoodSafetyIncidentSchoolAlerts,
  validateUpdateFoodSafetyIncidentCulprits,
} from "../src/modules/food-safety-incident/food-safety-incident.validation";
import type { FoodSafetyInspectionRepository } from "../src/modules/food-safety-inspection/food-safety-inspection.repository";
import { createFoodSafetyInspectionService } from "../src/modules/food-safety-inspection/food-safety-inspection.service";
import { validateRecordFoodSafetyInspectionResult } from "../src/modules/food-safety-inspection/food-safety-inspection.validation";
import { createSchoolAlertService } from "../src/modules/school-alert/school-alert.service";
import type { AuthPrincipal } from "../src/types/auth";
import { HttpError } from "../src/utils/http-error";
import { RequestValidationError } from "../src/utils/request-validation";

const NOW = new Date("2026-11-22T08:00:00.000Z"); // 15:00 +07:00
const schoolA = "90000000-0000-4000-8000-000000000001";
const schoolB = "90000000-0000-4000-8000-000000000002";
const schoolC = "90000000-0000-4000-8000-000000000003";
const schoolD = "90000000-0000-4000-8000-000000000004";
const unitId = "90000000-0000-4000-8000-000000000010";
const incidentId = "90000000-0000-4000-8000-000000000020";
const inspectionId = "90000000-0000-4000-8000-000000000021";
const class1A = "90000000-0000-4000-8000-000000000031";
const class1B = "90000000-0000-4000-8000-000000000032";
const alloc1 = "90000000-0000-4000-8000-000000000041";
const alloc2 = "90000000-0000-4000-8000-000000000042";
const dish1 = "90000000-0000-4000-8000-000000000051";
const dish2 = "90000000-0000-4000-8000-000000000052";
const batch1 = "90000000-0000-4000-8000-000000000061";
const batch2 = "90000000-0000-4000-8000-000000000062";
const lot1 = "90000000-0000-4000-8000-000000000071";
const lot2 = "90000000-0000-4000-8000-000000000072";
const ingredient1 = "90000000-0000-4000-8000-000000000081";
const ingredient2 = "90000000-0000-4000-8000-000000000082";
const supplier1 = "90000000-0000-4000-8000-000000000091";
const supplier2 = "90000000-0000-4000-8000-000000000092";
const source1 = "90000000-0000-4000-8000-000000000101";
const delivery1 = "90000000-0000-4000-8000-000000000111";
const delivery2 = "90000000-0000-4000-8000-000000000112";

const officer: AuthPrincipal = {
  id: "90000000-0000-4000-8000-000000000201",
  username: "officer",
  fullName: "Cán bộ ATTP",
  roleId: "90000000-0000-4000-8000-000000000202",
  role: "COMMUNE_FOOD_SAFETY_OFFICER",
  orgType: "AUTHORITY",
  schoolId: null,
  supplierId: null,
  communeFoodSafetyUnitId: unitId,
  permissions: [
    "food_safety_incident.view",
    "food_safety_inspection.manage",
    "food_safety_incident.view_related_schools",
    "food_safety_incident.alert_schools",
    "school_alert.view",
  ],
};

const board: AuthPrincipal = {
  id: "90000000-0000-4000-8000-000000000203",
  username: "board",
  fullName: "Hiệu trưởng A",
  roleId: "90000000-0000-4000-8000-000000000204",
  role: "SCHOOL_MANAGEMENT_BOARD",
  orgType: "SCHOOL",
  schoolId: schoolA,
  supplierId: null,
  communeFoodSafetyUnitId: null,
  permissions: [
    "food_safety_incident.view",
    "food_safety_incident.create",
    "food_safety_incident.manage",
    "food_safety_incident.forward",
    "school_alert.view",
  ],
};

const teacher: AuthPrincipal = {
  ...board,
  id: "90000000-0000-4000-8000-000000000205",
  username: "teacher",
  fullName: "GVCN 1A",
  role: "HOMEROOM_TEACHER",
  permissions: ["food_safety_incident.view", "food_safety_incident.report"],
};

const supplierAdmin: AuthPrincipal = {
  id: "90000000-0000-4000-8000-000000000206",
  username: "supplier",
  fullName: "Quản trị NCC",
  roleId: "90000000-0000-4000-8000-000000000207",
  role: "INGREDIENT_SUPPLIER_ADMIN",
  orgType: "SUPPLIER",
  schoolId: null,
  supplierId: supplier1,
  communeFoodSafetyUnitId: null,
  permissions: ["food_safety_incident.view"],
};

const status = (code: number) => (error: unknown) =>
  error instanceof HttpError && error.statusCode === code;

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

function fakeClient(actor: AuthPrincipal) {
  return {
    $transaction<T>(
      op: (tx: Prisma.TransactionClient) => Promise<T>,
    ): Promise<T> {
      return op({
        $queryRaw: () => Promise.resolve([]),
        school: { findUnique: () => Promise.resolve({ status: "ACTIVE" }) },
        user: { findUnique: () => Promise.resolve(identityOf(actor)) },
      } as unknown as Prisma.TransactionClient);
    },
  } as unknown as PrismaClient;
}

function sampleSnapshotPayload(): TracePayloadV2DTO {
  return {
    incident: { id: incidentId, code: "FP-IC-77777", schoolId: schoolA },
    allocations: [
      {
        id: alloc1,
        dailyMealPortionId: "90000000-0000-4000-8000-000000000301",
        classId: class1A,
        className: "Lớp 1A",
        mealDate: "2026-11-22",
        mealType: "LUNCH",
        totalPortions: 30,
        status: "DISTRIBUTED",
        distributedAt: "2026-11-22T04:30:00.000Z",
        finalizedAt: null,
      },
    ],
    cookingBatches: [
      {
        id: batch1,
        batchCode: "FP-CB-00001",
        menuDayId: "90000000-0000-4000-8000-000000000302",
        mealType: "LUNCH",
        status: "COMPLETED",
        completedAt: "2026-11-22T04:00:00.000Z",
      },
      {
        id: batch2,
        batchCode: "FP-CB-00002",
        menuDayId: "90000000-0000-4000-8000-000000000302",
        mealType: "LUNCH",
        status: "COMPLETED",
        completedAt: "2026-11-22T04:00:00.000Z",
      },
    ],
    allocationBatches: [
      // Dish 1 (Thịt kho) split across 2 batches (18 + 12 = 30)
      {
        mealAllocationId: alloc1,
        cookingBatchId: batch1,
        dishId: dish1,
        dishName: "Thịt kho",
        allocatedPortions: "18.000",
      },
      {
        mealAllocationId: alloc1,
        cookingBatchId: batch2,
        dishId: dish1,
        dishName: "Thịt kho",
        allocatedPortions: "12.000",
      },
      // Dish 2 (Canh cải) = 30 portions (same meal -> should not double-count class exposed portions!)
      {
        mealAllocationId: alloc1,
        cookingBatchId: batch2,
        dishId: dish2,
        dishName: "Canh cải",
        allocatedPortions: "30.000",
      },
    ],
    lotUsages: [
      {
        cookingBatchId: batch1,
        dishId: dish1,
        ingredientLotId: lot1,
        quantityUsed: "3.000",
        unit: "kg",
      },
      {
        cookingBatchId: batch2,
        dishId: dish2,
        ingredientLotId: lot2,
        quantityUsed: "2.000",
        unit: "kg",
      },
    ],
    ingredientLots: [
      {
        id: lot1,
        lotCode: "LOT-MEAT-01",
        ingredientId: ingredient1,
        ingredientName: "Thịt heo",
        supplierId: supplier1,
        deliveryId: delivery1,
        deliveryNo: "FP-DE-10001",
        sourceFacilityId: source1,
        manufactureDate: "2026-11-21",
        expiryDate: "2026-11-24",
        unit: "kg",
      },
      {
        id: lot2,
        lotCode: "LOT-VEG-02",
        ingredientId: ingredient2,
        ingredientName: "Rau cải",
        supplierId: supplier2,
        deliveryId: delivery2,
        deliveryNo: "FP-DE-10002",
        sourceFacilityId: null, // No source facility -> branch stops at SUPPLIER
        manufactureDate: null,
        expiryDate: null,
        unit: "kg",
      },
    ],
    suppliers: [
      { id: supplier1, name: "NCC Thịt Sạch" },
      { id: supplier2, name: "NCC Rau Quả" },
    ],
    sourceFacilities: [
      {
        id: source1,
        supplierId: supplier1,
        name: "Trang trại Minh Tâm",
        facilityCode: "SF-001",
      },
    ],
    retainedSamples: [],
    potentialExposedPortionCount: 30,
    evidenceFiles: [],
  };
}

void test("GĐ1: 24-hour meal window in Asia/Ho_Chi_Minh (+07:00) handles distributedAt, servingEnd fallback, default 12:00 and exact boundaries", () => {
  const occurredAt = new Date("2026-11-22T14:00:00+07:00");
  // Exact 24h before -> included
  assert.equal(
    isMealWithin24HoursBefore(
      new Date("2026-11-21T14:00:00+07:00"),
      occurredAt,
    ),
    true,
  );
  // 24h + 1ms before -> excluded
  assert.equal(
    isMealWithin24HoursBefore(
      new Date("2026-11-21T13:59:59.999+07:00"),
      occurredAt,
    ),
    false,
  );
  // After occurredAt -> excluded
  assert.equal(
    isMealWithin24HoursBefore(
      new Date("2026-11-22T14:00:01+07:00"),
      occurredAt,
    ),
    false,
  );
  // Priority: distributedAt wins
  const dist = new Date("2026-11-22T11:30:00+07:00");
  assert.equal(
    resolveMealEventTime({
      distributedAt: dist,
      mealDate: new Date("2026-11-21T00:00:00.000Z"),
      servingEnd: new Date("1970-01-01T10:00:00.000Z"),
    }).getTime(),
    dist.getTime(),
  );
  // Fallback: mealDate + servingEnd (+07:00)
  assert.equal(
    resolveMealEventTime({
      distributedAt: null,
      mealDate: new Date("2026-11-22T00:00:00.000Z"),
      servingStart: new Date("1970-01-01T11:00:00.000Z"),
      servingEnd: new Date("1970-01-01T12:15:00.000Z"),
    }).toISOString(),
    new Date("2026-11-22T12:15:00+07:00").toISOString(),
  );
  // Fallback: mealDate + 12:00 (+07:00) when no serving time configured
  assert.equal(
    resolveMealEventTime({
      distributedAt: null,
      mealDate: new Date("2026-11-22T00:00:00.000Z"),
      servingStart: null,
      servingEnd: null,
    }).toISOString(),
    new Date("2026-11-22T12:00:00+07:00").toISOString(),
  );
  // Vietnam date key crosses midnight properly (UTC 18:00 Nov 21 = 01:00 Nov 22 VN)
  assert.equal(
    vietnamDateKey(new Date("2026-11-21T18:00:00.000Z")),
    "2026-11-22",
  );
});

void test("GĐ1: GET /meal-options validates query, enforces homeroom scope, filters 24h window and maps dishes", async () => {
  const parsed = validateFoodSafetyIncidentMealOptionsQuery({
    classIds: `${class1A},${class1B},${class1A}`,
    occurredAt: "2026-11-22T14:00:00+07:00",
  });
  assert.deepEqual(parsed.classIds, [class1A, class1B]);

  const inWindow: MealOptionCandidateRow = {
    id: alloc1,
    dailyMealPortionId: "90000000-0000-4000-8000-000000000310",
    status: "DISTRIBUTED",
    distributedAt: new Date("2026-11-22T11:45:00+07:00"),
    createdAt: new Date("2026-11-22T11:00:00+07:00"),
    DailyMealPortion: {
      id: "90000000-0000-4000-8000-000000000310",
      classId: class1A,
      mealDate: new Date("2026-11-22T00:00:00.000Z"),
      totalPortions: 30,
      Class: { id: class1A, name: "Lớp 1A" },
      schoolMeal: {
        code: "LUNCH",
        name: "Bữa trưa",
        servingStart: null,
        servingEnd: null,
      },
    },
    mealAllocationBatches: [
      {
        dishId: dish1,
        cookingBatchId: batch1,
        allocatedPortions: { toString: () => "30.00" },
        CookingBatchDish: { Dish: { name: "Thịt kho" } },
      },
    ],
  } as unknown as MealOptionCandidateRow;

  const outOfWindow: MealOptionCandidateRow = {
    ...inWindow,
    id: alloc2,
    distributedAt: new Date("2026-11-21T10:00:00+07:00"), // > 24h before 2026-11-22T14:00+07:00
  };

  const repo = {
    findActiveClasses: (_db: unknown, ids: readonly string[]) =>
      Promise.resolve(ids.map((id) => ({ id }))),
    findCurrentHomeroomClassIds: () => Promise.resolve([class1A]), // only 1A, not 1B
    findMealAllocationCandidates: () =>
      Promise.resolve([inWindow, outOfWindow]),
  } as unknown as FoodSafetyIncidentRepository;

  const service = createFoodSafetyIncidentService(
    repo,
    () => Promise.resolve(fakeClient(board)),
    () => NOW,
  );

  // BGH can query both classes, only inWindow meal is returned
  const result = await service.getMealOptions(parsed, board);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].mealAllocationId, alloc1);
  assert.equal(result.items[0].dishes[0].dishName, "Thịt kho");
  assert.equal(result.items[0].dishes[0].allocatedPortions, 30);

  // GVCN requesting class1B (not homeroom) -> 403
  await assert.rejects(service.getMealOptions(parsed, teacher), status(403));

  // Officer (not SCHOOL org) -> 403
  await assert.rejects(
    service.getMealOptions(parsed, {
      ...officer,
      permissions: ["food_safety_incident.report"],
    }),
    status(403),
  );
});

void test("GĐ1: router exposes GET /meal-options before /:id and removes POST /:id/allocations", async (context: TestContext) => {
  let calledMealOptions = false;
  const stubService = {
    getMealOptions: () => {
      calledMealOptions = true;
      return Promise.resolve({ items: [] });
    },
    getOne: () => {
      throw new Error("Should not hit /:id for /meal-options");
    },
  } as unknown as FoodSafetyIncidentService;

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.auth = board;
    next();
  });
  app.use(
    "/api/food-safety-incidents",
    createFoodSafetyIncidentRouter(stubService, (_req, _res, next) => next()),
  );
  app.use(globalErrorHandler);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  context.after(
    () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
        server.closeAllConnections();
      }),
  );
  const addr = server.address();
  assert(addr && typeof addr !== "string");

  const mealRes = await fetch(
    `http://127.0.0.1:${addr.port}/api/food-safety-incidents/meal-options?classIds=${class1A}&occurredAt=${encodeURIComponent("2026-11-22T14:00:00+07:00")}`,
  );
  assert.equal(mealRes.status, 200);
  assert.equal(calledMealOptions, true);

  // POST /:id/allocations must no longer exist (404)
  const allocRes = await fetch(
    `http://127.0.0.1:${addr.port}/api/food-safety-incidents/${incidentId}/allocations`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mealAllocationIds: [alloc1] }),
    },
  );
  assert.equal(allocRes.status, 404);
});

void test("GĐ2: buildTraceTreeFromSnapshot builds 7 levels, deduplicates meal portions, propagates flagged, hides when culpritsVisible=false, attaches suspended", () => {
  const payload = sampleSnapshotPayload();
  const culprits = [
    {
      nodeType: "SOURCE_FACILITY" as const,
      ingredientLotId: null,
      supplierId: null,
      sourceFacilityId: source1,
    },
  ];

  // Visible view (ATTP or after INSPECTION_COMPLETED)
  const visible = buildTraceTreeFromSnapshot(payload, {
    culprits,
    culpritsVisible: true,
    suspendedSourceFacilityIds: new Set([source1]),
    suspendedSupplierIds: new Set([supplier2]),
    mealNames: new Map([[`${schoolA}:LUNCH`, "Bữa trưa"]]),
  });

  // 1 class node -> exposedPortionCount = 30 (dish1: 18+12=30, dish2: 30 -> max = 30, no double counting!)
  assert.equal(visible.exposedPortionCount, 30);
  assert.equal(visible.nodes.length, 1);
  const classNode = visible.nodes[0];
  assert.equal(classNode.type, "CLASS");
  assert.equal(classNode.portionCount, 30);
  assert.equal(classNode.flagged, true); // propagated from source1!

  const mealNode = classNode.children[0];
  assert.equal(mealNode.type, "MEAL");
  assert.equal(mealNode.label, "Bữa trưa (2026-11-22)");
  assert.equal(mealNode.flagged, true);

  // Dish 2 ("Canh cải") -> batch2 -> lot2 (no sourceFacility) -> supplier2 (suspended=true, flagged=false)
  const canhNode = mealNode.children.find((d) => d.id === dish2)!;
  assert.equal(canhNode.flagged, false);
  const lot2Node = canhNode.children[0].children[0];
  assert.equal(lot2Node.type, "INGREDIENT_LOT");
  const sup2Node = lot2Node.children[0];
  assert.equal(sup2Node.type, "SUPPLIER");
  assert.equal(sup2Node.suspended, true);
  assert.equal(sup2Node.children.length, 0); // stops at SUPPLIER when sourceFacilityId is null

  // Dish 1 ("Thịt kho") -> batch1 (portionCount=18) -> lot1 -> supplier1 -> source1 (directCulprit=true, flagged=true, suspended=true)
  const thitNode = mealNode.children.find((d) => d.id === dish1)!;
  assert.equal(thitNode.flagged, true);
  const batch1Node = thitNode.children.find((b) => b.id === batch1)!;
  assert.equal(batch1Node.portionCount, 18);
  assert.equal(batch1Node.flagged, true);
  const lot1Node = batch1Node.children[0];
  const sup1Node = lot1Node.children[0];
  const src1Node = sup1Node.children[0];
  assert.equal(src1Node.type, "SOURCE_FACILITY");
  assert.equal(src1Node.directCulprit, true);
  assert.equal(src1Node.flagged, true);
  assert.equal(src1Node.suspended, true);
  assert.equal(sup1Node.directCulprit, false);
  assert.equal(sup1Node.flagged, true);

  // Hidden view (school/teacher/parent BEFORE INSPECTION_COMPLETED)
  const hidden = buildTraceTreeFromSnapshot(payload, {
    culprits,
    culpritsVisible: false,
    suspendedSourceFacilityIds: new Set([source1]),
  });
  const walkAll = (nodes: typeof hidden.nodes): typeof hidden.nodes =>
    nodes.flatMap((n) => [n, ...walkAll(n.children)]);
  for (const node of walkAll(hidden.nodes)) {
    assert.equal(node.flagged, false);
    assert.equal(node.directCulprit, false);
  }
});

void test("GĐ2: getTraceTree allows GVCN/BGH/ATTP, hides culprits before completion for school, blocks SUPPLIER with 403", async () => {
  const payload = sampleSnapshotPayload();
  const row: TraceTreeIncidentRow = {
    id: incidentId,
    code: "FP-IC-77777",
    schoolId: schoolA,
    status: "UNDER_INSPECTION",
    reportedSymptomaticCount: 5,
    culprits: [
      {
        id: "c1",
        nodeType: "SUPPLIER",
        ingredientLotId: null,
        supplierId: supplier1,
        sourceFacilityId: null,
        note: "Nghi ngờ",
        markedAt: NOW,
      },
    ],
    traceSnapshots: [
      {
        id: "s1",
        incidentId,
        version: 1,
        completeness: "COMPLETE",
        missingReasons: [],
        payload,
        payloadVersion: 2,
        hashAlgorithm: "KECCAK-256",
        payloadHash: "0xabc",
        createdAt: NOW,
        createdByUser: { id: board.id, fullName: board.fullName },
      },
    ],
  } as unknown as TraceTreeIncidentRow;

  const repo = {
    findIncidentForTraceTree: () => Promise.resolve(row),
    findSuspendedSupplierIds: () => Promise.resolve(new Set<string>()),
    findSuspendedSourceFacilityIds: () => Promise.resolve(new Set<string>()),
    findSchoolMealNames: () => Promise.resolve(new Map<string, string>()),
  } as unknown as FoodSafetyIncidentRepository;

  const service = createFoodSafetyIncidentService(
    repo,
    () => Promise.resolve(fakeClient(board)),
    () => NOW,
  );

  // Supplier -> 403
  await assert.rejects(
    service.getTraceTree(incidentId, supplierAdmin),
    status(403),
  );

  // Teacher (school role) while UNDER_INSPECTION -> sees tree, culpritsVisible=false
  const teacherTree = await service.getTraceTree(incidentId, teacher);
  assert.equal(teacherTree.culpritsVisible, false);
  assert.deepEqual(teacherTree.culprits, []);
  assert.equal(teacherTree.nodes[0].flagged, false);
  assert.equal(teacherTree.portionCountNote, PORTION_COUNT_NOTE);

  // Officer while UNDER_INSPECTION -> culpritsVisible=true
  const officerTree = await service.getTraceTree(incidentId, officer);
  assert.equal(officerTree.culpritsVisible, true);
  assert.equal(officerTree.culprits.length, 1);
  assert.equal(officerTree.nodes[0].flagged, true);
});

void test("GĐ2: PUT /:id/culprits validates targets against snapshot and rejects CLOSED/CANCELLED", async () => {
  const payload = sampleSnapshotPayload();
  // Direct pure validator check
  validateCulpritsAgainstSnapshot(
    [{ nodeType: "SOURCE_FACILITY", targetId: source1 }],
    payload,
  );
  assert.throws(
    () =>
      validateCulpritsAgainstSnapshot(
        [
          {
            nodeType: "SUPPLIER",
            targetId: "90000000-0000-4000-8000-000000009999",
          },
        ],
        payload,
      ),
    RequestValidationError,
  );

  let incidentStatus = "UNDER_INSPECTION";
  const saved: unknown[] = [];
  const repo = {
    lockIncident: () => Promise.resolve(),
    findOfficerTarget: () =>
      Promise.resolve({
        id: incidentId,
        code: "FP-IC-77777",
        schoolId: schoolA,
        status: incidentStatus,
        recipientCommuneFoodSafetyUnitId: unitId,
      }),
    findLatestSnapshot: () => Promise.resolve({ payload }),
    replaceCulprits: (_tx: unknown, _id: string, items: unknown[]) => {
      saved.push(...items);
      return Promise.resolve([
        {
          id: "c-new",
          nodeType: "INGREDIENT_LOT",
          ingredientLotId: lot1,
          supplierId: null,
          sourceFacilityId: null,
          note: "Lô dương tính",
          markedAt: NOW,
        },
      ]);
    },
  } as unknown as FoodSafetyIncidentRepository;

  const service = createFoodSafetyIncidentService(
    repo,
    () => Promise.resolve(fakeClient(officer)),
    () => NOW,
  );

  const body = validateUpdateFoodSafetyIncidentCulprits({
    culprits: [
      { nodeType: "INGREDIENT_LOT", targetId: lot1, note: "Lô dương tính" },
    ],
  });
  const updated = await service.updateCulprits(incidentId, body, officer);
  assert.equal(updated.culprits.length, 1);
  assert.equal(saved.length, 1);

  incidentStatus = "CLOSED";
  await assert.rejects(
    service.updateCulprits(incidentId, body, officer),
    status(409),
  );
});

void test("GĐ2: inspection recordResult saves culprits and enqueues branded emails to active BGH + reporter", async () => {
  const payload = sampleSnapshotPayload();
  const savedCulprits: unknown[] = [];
  const queuedEmails: {
    recipientEmail: string;
    subject: string;
    text: string;
  }[] = [];

  const repo = {
    lockIncident: () => Promise.resolve(),
    findOfficerTarget: () =>
      Promise.resolve({
        id: incidentId,
        schoolId: schoolA,
        status: "UNDER_INSPECTION",
        source: "PARENT_REPORT",
      }),
    findInspection: () =>
      Promise.resolve({ id: inspectionId, status: "PLANNED" }),
    snapshotPayloads: () => Promise.resolve([payload]),
    findLatestSnapshotPayload: () => Promise.resolve(payload),
    suppliersByIds: () =>
      Promise.resolve([{ id: supplier1, name: "NCC Thịt Sạch" }]),
    schoolSuppliers: () => Promise.resolve([]),
    recordResult: () => Promise.resolve(1),
    createFindings: () => Promise.resolve(),
    replaceCulprits: (_tx: unknown, _id: string, culprits: unknown[]) => {
      savedCulprits.push(...culprits);
      return Promise.resolve();
    },
    addResultAttachments: () => Promise.resolve(),
    countInspections: () => Promise.resolve({ planned: 0, completed: 1 }),
    moveIncident: () => Promise.resolve(1),
    recordHistory: () => Promise.resolve(),
    findResultEmailContext: () =>
      Promise.resolve({
        code: "FP-IC-77777",
        title: "Sự cố bữa trưa",
        schoolName: "Trường Tiểu học A",
        recipients: [
          { fullName: "Hiệu trưởng A", email: "bgh@truonga.edu.vn" },
          { fullName: "Phụ huynh B", email: "ph@truonga.edu.vn" },
        ],
      }),
    enqueueEmails: (_tx: unknown, rows: typeof queuedEmails) => {
      queuedEmails.push(...rows);
      return Promise.resolve();
    },
    readInspection: () =>
      Promise.resolve({
        id: inspectionId,
        incidentId,
        status: "COMPLETED",
        teamDescription: JSON.stringify([
          { fullName: "Nguyễn Văn An", jobTitle: "Trưởng đoàn" },
        ]),
        scheduledAt: NOW,
        resultSummary: "Phát hiện lô thịt heo nhiễm khuẩn",
        overallConclusion: null,
        completedAt: NOW,
        createdAt: NOW,
        findings: [],
        attachments: [],
      }),
  } as unknown as FoodSafetyInspectionRepository;

  const validated = validateRecordFoodSafetyInspectionResult({
    resultSummary: "Phát hiện lô thịt heo nhiễm khuẩn",
    atFaultSupplierIds: JSON.stringify([supplier1]),
    culprits: JSON.stringify([
      { nodeType: "SOURCE_FACILITY", targetId: source1, note: "Nguồn ô nhiễm" },
    ]),
    files: [
      {
        buffer: Buffer.from("%PDF-1.4\n"),
        size: 9,
        mimeType: "application/pdf",
        originalName: "ket-qua.pdf",
      },
    ],
  });

  const inspectionService = createFoodSafetyInspectionService(
    repo,
    () => Promise.resolve(fakeClient(officer)),
    () => NOW,
    {
      upload: () => Promise.resolve(),
      remove: () => Promise.resolve(),
      url: (p) => `signed:${p}`,
    },
  );

  const res = await inspectionService.recordResult(
    incidentId,
    inspectionId,
    validated,
    officer,
  );
  assert.equal(res.incidentStatus, "INSPECTION_COMPLETED");
  assert.equal(savedCulprits.length, 1);
  assert.equal(queuedEmails.length, 2);
  assert.deepEqual(
    queuedEmails.map((m) => m.recipientEmail),
    ["bgh@truonga.edu.vn", "ph@truonga.edu.vn"],
  );
  assert.match(queuedEmails[0].subject, /FP-IC-77777/);
});

void test("GĐ2: classifyRelatedSchools ranks SAME_LOT > SAME_SOURCE_SAME_DAY > SAME_SUPPLIER_SAME_DAY, deduplicates per school and excludes source school", () => {
  const incidentLots = [
    {
      lotCode: "LOT-MEAT-01",
      ingredientId: ingredient1,
      supplierId: supplier1,
      sourceFacilityId: source1,
      deliveryDate: "2026-11-22",
    },
  ];
  const makeDeliveryItem = (input: {
    id: string;
    schoolId: string;
    schoolName: string;
    supplierId: string;
    supplierName: string;
    ingredientId: string;
    ingredientName: string;
    sourceFacilityId: string | null;
    sourceName: string | null;
    lotCode: string;
    receivedAt: Date;
  }): RelatedSchoolDeliveryItemRow => ({
    id: input.id,
    ingredientId: input.ingredientId,
    ingredientNameSnapshot: input.ingredientName,
    sourceFacilityId: input.sourceFacilityId,
    sourceFacilityNameSnapshot: input.sourceName,
    Ingredient: { name: input.ingredientName },
    SourceFacility: input.sourceFacilityId
      ? {
          id: input.sourceFacilityId,
          name: input.sourceName ?? "",
          facilityCode: "SF-001",
        }
      : null,
    Delivery: {
      id: `del-${input.id}`,
      schoolId: input.schoolId,
      supplierId: input.supplierId,
      receivedAt: input.receivedAt,
      arrivedAt: null,
      createdAt: input.receivedAt,
      School: {
        id: input.schoolId,
        name: input.schoolName,
        location: {
          name: "Phường 1",
          parent: { name: "TP.HCM", parent: null },
        },
      },
      Supplier: { id: input.supplierId, name: input.supplierName },
    },
    ingredientLots: [
      {
        id: `lot-${input.id}`,
        lotCode: input.lotCode,
        sourceFacilityId: input.sourceFacilityId,
        SourceFacility: input.sourceFacilityId
          ? {
              id: input.sourceFacilityId,
              name: input.sourceName ?? "",
              facilityCode: "SF-001",
            }
          : null,
      },
    ],
  });

  const sameDay = new Date("2026-11-22T02:00:00.000Z"); // 09:00 +07:00 Nov 22
  const candidates: RelatedSchoolDeliveryItemRow[] = [
    // Source school A -> must be excluded!
    makeDeliveryItem({
      id: "1",
      schoolId: schoolA,
      schoolName: "Trường Nguồn A",
      supplierId: supplier1,
      supplierName: "NCC Thịt Sạch",
      ingredientId: ingredient1,
      ingredientName: "Thịt heo",
      sourceFacilityId: source1,
      sourceName: "Trang trại Minh Tâm",
      lotCode: "LOT-MEAT-01",
      receivedAt: sameDay,
    }),
    // School B: matches BOTH SAME_SUPPLIER_SAME_DAY and SAME_LOT -> must keep narrowest SAME_LOT once!
    makeDeliveryItem({
      id: "2",
      schoolId: schoolB,
      schoolName: "Trường Liên Đới B",
      supplierId: supplier1,
      supplierName: "NCC Thịt Sạch",
      ingredientId: ingredient2,
      ingredientName: "Xương ống",
      sourceFacilityId: null,
      sourceName: null,
      lotCode: "OTHER-LOT",
      receivedAt: sameDay,
    }),
    makeDeliveryItem({
      id: "3",
      schoolId: schoolB,
      schoolName: "Trường Liên Đới B",
      supplierId: supplier1,
      supplierName: "NCC Thịt Sạch",
      ingredientId: ingredient1,
      ingredientName: "Thịt heo",
      sourceFacilityId: source1,
      sourceName: "Trang trại Minh Tâm",
      lotCode: "LOT-MEAT-01",
      receivedAt: sameDay,
    }),
    // School C: SAME_SOURCE_SAME_DAY (different lotCode, same source1 & same day)
    makeDeliveryItem({
      id: "4",
      schoolId: schoolC,
      schoolName: "Trường Liên Đới C",
      supplierId: supplier1,
      supplierName: "NCC Thịt Sạch",
      ingredientId: ingredient1,
      ingredientName: "Thịt heo",
      sourceFacilityId: source1,
      sourceName: "Trang trại Minh Tâm",
      lotCode: "LOT-MEAT-99",
      receivedAt: sameDay,
    }),
    // School D: SAME_SUPPLIER_SAME_DAY (different source, same supplier1 & same day)
    makeDeliveryItem({
      id: "5",
      schoolId: schoolD,
      schoolName: "Trường Liên Đới D",
      supplierId: supplier1,
      supplierName: "NCC Thịt Sạch",
      ingredientId: ingredient2,
      ingredientName: "Sườn heo",
      sourceFacilityId: null,
      sourceName: null,
      lotCode: "LOT-RIB-01",
      receivedAt: sameDay,
    }),
  ];

  const classified = classifyRelatedSchools(schoolA, incidentLots, candidates, [
    { targetSchoolId: schoolB, alertCount: 2, lastAlertedAt: NOW },
  ]);
  assert.deepEqual(
    classified.map((item) => ({
      schoolId: item.schoolId,
      matchLevel: item.matchLevel,
      alertCount: item.alertCount,
    })),
    [
      { schoolId: schoolB, matchLevel: "SAME_LOT", alertCount: 2 },
      { schoolId: schoolC, matchLevel: "SAME_SOURCE_SAME_DAY", alertCount: 0 },
      {
        schoolId: schoolD,
        matchLevel: "SAME_SUPPLIER_SAME_DAY",
        alertCount: 0,
      },
    ],
  );
  assert.equal(classified[0].wardName, "Phường 1");
  assert.equal(classified[0].provinceName, "TP.HCM");
});

void test("GĐ2: POST /:id/school-alerts issues FP-SA code, rejects unrelated schools, never leaks source school or FP-IC in email or school-alert list", async () => {
  const email = renderSchoolAlertEmail({
    recipientName: "Hiệu trưởng Trường B",
    alertCode: "FP-SA-54321",
    matchLevel: "SAME_LOT",
    matchedIngredients: ["Thịt heo"],
    matchedLots: ["LOT-MEAT-01"],
    matchedSuppliers: ["NCC Thịt Sạch"],
    matchedSourceFacilities: ["Trang trại Minh Tâm"],
    message: "Đề nghị tạm ngưng sử dụng lô LOT-MEAT-01 ngay lập tức.",
  });
  assert.match(email.subject, /FP-SA-54321/);
  assert.match(email.text, /LOT-MEAT-01/);
  assert.match(email.text, /NCC Thịt Sạch/);
  assert.doesNotMatch(email.text, /FP-IC-/);
  assert.doesNotMatch(email.html, /Trường Tiểu học A/);

  const payload = sampleSnapshotPayload();
  const queuedEmails: { recipientEmail: string; text: string; html: string }[] =
    [];
  const createdAlerts: Record<string, unknown>[] = [];
  let incidentStatus = "AUTHORITY_ACKNOWLEDGED";

  const repo = {
    lockIncident: () => Promise.resolve(),
    findOfficerTarget: () =>
      Promise.resolve({
        id: incidentId,
        code: "FP-IC-77777",
        schoolId: schoolA,
        status: incidentStatus,
        recipientCommuneFoodSafetyUnitId: unitId,
      }),
    findLatestSnapshot: () => Promise.resolve({ payload }),
    findDeliveryDates: () =>
      Promise.resolve([
        { id: delivery1, receivedAt: NOW, arrivedAt: null, createdAt: NOW },
      ]),
    findRelatedSchoolDeliveryItems: () =>
      Promise.resolve([
        {
          id: "di-b",
          ingredientId: ingredient1,
          ingredientNameSnapshot: "Thịt heo",
          sourceFacilityId: source1,
          sourceFacilityNameSnapshot: "Trang trại Minh Tâm",
          Ingredient: { name: "Thịt heo" },
          SourceFacility: {
            id: source1,
            name: "Trang trại Minh Tâm",
            facilityCode: "SF-001",
          },
          Delivery: {
            id: "del-b",
            schoolId: schoolB,
            supplierId: supplier1,
            receivedAt: NOW,
            arrivedAt: null,
            createdAt: NOW,
            School: { id: schoolB, name: "Trường Liên Đới B", location: null },
            Supplier: { id: supplier1, name: "NCC Thịt Sạch" },
          },
          ingredientLots: [
            {
              id: "lot-b",
              lotCode: "LOT-MEAT-01",
              sourceFacilityId: source1,
              SourceFacility: {
                id: source1,
                name: "Trang trại Minh Tâm",
                facilityCode: "SF-001",
              },
            },
          ],
        },
      ]),
    findIncidentAlertStats: () => Promise.resolve([]),
    findActiveSchoolBoardRecipients: () =>
      Promise.resolve([
        {
          id: "bgh-b",
          schoolId: schoolB,
          fullName: "Hiệu trưởng B",
          email: "bgh@truongb.edu.vn",
        },
      ]),
    allocateSchoolAlertCode: () => Promise.resolve("FP-SA-54321"),
    createSchoolAlert: (_tx: unknown, data: Record<string, unknown>) => {
      createdAlerts.push(data);
      return Promise.resolve({
        id: "alert-1",
        ...data,
        createdAt: NOW,
      });
    },
    enqueueEmails: (_tx: unknown, rows: typeof queuedEmails) => {
      queuedEmails.push(...rows);
      return Promise.resolve();
    },
  } as unknown as FoodSafetyIncidentRepository;

  const service = createFoodSafetyIncidentService(
    repo,
    () => Promise.resolve(fakeClient(officer)),
    () => NOW,
  );

  // Unrelated schoolC -> 400
  await assert.rejects(
    service.sendSchoolAlerts(
      incidentId,
      validateSendFoodSafetyIncidentSchoolAlerts({
        schoolIds: [schoolC],
        message: "Cảnh báo khẩn",
      }),
      officer,
    ),
    RequestValidationError,
  );

  // Valid related schoolB -> creates FP-SA alert + anonymous email
  const sent = await service.sendSchoolAlerts(
    incidentId,
    validateSendFoodSafetyIncidentSchoolAlerts({
      schoolIds: [schoolB],
      message: "Kiểm tra ngay kho thịt heo",
    }),
    officer,
  );
  assert.equal(sent.items.length, 1);
  assert.equal(sent.items[0].code, "FP-SA-54321");
  assert.equal(sent.items[0].matchLevel, "SAME_LOT");
  assert.equal(sent.items[0].status, "SENT");
  assert.equal(queuedEmails.length, 1);
  assert.doesNotMatch(queuedEmails[0].text, /FP-IC-77777/);

  // Status SUBMITTED_TO_AUTHORITY (not yet acknowledged) -> 409
  incidentStatus = "SUBMITTED_TO_AUTHORITY";
  await assert.rejects(
    service.sendSchoolAlerts(
      incidentId,
      validateSendFoodSafetyIncidentSchoolAlerts({
        schoolIds: [schoolB],
        message: "Cảnh báo",
      }),
      officer,
    ),
    status(409),
  );

  // School-alert list service maps code, matchLevel, contextSummary, targetSchoolName, sentByName
  const alertListService = createSchoolAlertService(() =>
    Promise.resolve([
      {
        id: "alert-1",
        code: "FP-SA-54321",
        incidentId,
        targetSchoolId: schoolB,
        matchLevel: "SAME_LOT",
        contextSummary: {
          matchLevel: "SAME_LOT",
          matchedLots: ["LOT-MEAT-01"],
        },
        message: "Kiểm tra ngay",
        status: "SENT",
        attemptedAt: NOW,
        sentAt: NOW,
        createdAt: NOW,
        School: { name: "Trường Liên Đới B" },
        User: { fullName: "Cán bộ ATTP" },
      },
    ]),
  );
  const listed = await alertListService.getAll({ page: 1, limit: 20 }, board);
  assert.equal(listed.items[0].code, "FP-SA-54321");
  assert.equal(listed.items[0].matchLevel, "SAME_LOT");
  assert.equal(listed.items[0].targetSchoolName, "Trường Liên Đới B");
  assert.equal(listed.items[0].sentByName, "Cán bộ ATTP");
  assert.ok(!("sourceSchoolName" in listed.items[0]));
});
