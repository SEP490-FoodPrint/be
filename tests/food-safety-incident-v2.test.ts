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
  buildAffectedClassTree,
  buildInvestigationTree,
  buildViolatingLotTree,
  computeAllocationExposedPortions,
  classifyRelatedSchools,
  createFoodSafetyIncidentService,
  isMealWithin24HoursBefore,
  renderSchoolAlertEmail,
  resolveMealEventTime,
  selectSampleRoots,
  vietnamDateKey,
  type FoodSafetyIncidentService,
} from "../src/modules/food-safety-incident/food-safety-incident.service";
import type {
  TracePayloadV2DTO,
  TraceTreeNodeDTO,
} from "../src/modules/food-safety-incident/food-safety-incident.response.dto";
import {
  validateFoodSafetyIncidentMealOptionsQuery,
  validateSendFoodSafetyIncidentSchoolAlerts,
} from "../src/modules/food-safety-incident/food-safety-incident.validation";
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

const walkTree = (nodes: TraceTreeNodeDTO[]): TraceTreeNodeDTO[] =>
  nodes.flatMap((node) => [node, ...walkTree(node.children)]);
const serving = (
  mealAllocationId: string,
  classId: string,
  className: string,
  cookingBatchId: string,
  dishId: string,
  allocatedPortions = "25.5",
) => ({
  mealAllocationId,
  cookingBatchId,
  dishId,
  allocatedPortions,
  classId,
  className,
  mealDate: "2026-11-22",
  mealType: "LUNCH",
});

void test("incident-trace-after-publish: before the result one tree goes from class to ingredient lot, no conclusion, supplier or source", () => {
  const payload = sampleSnapshotPayload();
  const tree = buildInvestigationTree(
    payload,
    new Map([[`${schoolA}:LUNCH`, "Bữa trưa"]]),
  );
  const path: TraceTreeNodeDTO[] = [];
  for (let node: TraceTreeNodeDTO | undefined = tree[0]; node;) {
    path.push(node);
    // Món cuối theo tên là "Thịt kho", món có ghi lô.
    node = node.type === "MEAL" ? node.children.at(-1) : node.children[0];
  }
  assert.deepEqual(
    path.map((node) => [node.type, node.label]),
    [
      ["CLASS", "Lớp 1A"],
      ["MEAL", "Bữa trưa (2026-11-22)"],
      ["DISH", "Thịt kho"],
      ["COOKING_BATCH", "FP-CB-00001"],
      ["RETAINED_SAMPLE", "Không có mẫu lưu"],
      ["INGREDIENT_LOT", "Thịt heo — LOT-MEAT-01"],
    ],
  );
  assert.equal(path[0].portionCount, 30);
  assert.equal(path[3].portionCount, 18);
  assert.equal(path[4].id, `${batch1}:${dish1}`);
  assert.equal(path[4].hasRetainedSample, false);
  assert.deepEqual(
    path[1].children.map((node) => node.label),
    ["Canh cải", "Thịt kho"],
  );
  for (const node of walkTree(tree)) {
    assert.equal(node.flagged, false);
    assert.notEqual(node.type, "SUPPLIER");
    assert.notEqual(node.type, "SOURCE_FACILITY");
  }
  assert.deepEqual(buildInvestigationTree(null), []);
});

void test("incident-trace-after-publish: a dish recorded in full in two batches does not push the class above its confirmed portions", () => {
  const full = [
    { dishId: dish1, allocatedPortions: "30.00" },
    { dishId: dish1, allocatedPortions: "30.00" },
    { dishId: dish2, allocatedPortions: "30.00" },
  ];
  assert.equal(computeAllocationExposedPortions(full, 30), 30);
  // Một món chia thật cho hai mẻ vẫn cộng dồn; phát ít hơn số đã chốt thì giữ số đã phát.
  const split = [
    { dishId: dish1, allocatedPortions: "12.50" },
    { dishId: dish1, allocatedPortions: "15.00" },
  ];
  assert.equal(computeAllocationExposedPortions(split, 30), 27.5);
  assert.equal(computeAllocationExposedPortions([], 30), 0);

  const payload = sampleSnapshotPayload();
  const [allocation] = payload.allocations;
  for (const link of payload.allocationBatches) link.allocatedPortions = "30";
  allocation.totalPortions = 30;
  const [classNode] = buildInvestigationTree(payload);
  assert.equal(classNode.portionCount, 30);
});

void test("incident-trace-after-publish: classes sharing the batch are added to the reported ones; other batches and duplicates are not", () => {
  const payload = sampleSnapshotPayload();
  const roots = selectSampleRoots(payload, {
    assessments: [
      {
        cookingBatchId: batch1,
        dishId: dish1,
        status: "HAS_ISSUE",
        description: "Phát hiện vi khuẩn",
        ingredientLotIds: [lot1],
      },
      {
        cookingBatchId: batch2,
        dishId: dish1,
        status: "NO_ISSUE",
        description: null,
        ingredientLotIds: [],
      },
    ],
  });
  assert.equal(roots.length, 1);
  const tree = buildAffectedClassTree(
    payload,
    roots,
    [
      // Suất ăn trong phiếu cũng có ở dữ liệu phân bổ: lấy theo snapshot (18), không nhân đôi.
      serving(alloc1, class1A, "Lớp 1A (đổi tên)", batch1, dish1, "99"),
      serving(alloc2, class1B, "Lớp 1B", batch1, dish1),
      // Cùng món nhưng khác mẻ.
      serving(alloc2, "class-1c", "Lớp 1C", batch2, dish1),
    ],
    new Map([[`${schoolA}:LUNCH`, "Bữa trưa"]]),
  );
  const [sample] = tree;
  const [batch] = sample.children;
  const [dish] = batch.children;
  const [meal] = dish.children;
  assert.deepEqual(
    [sample, batch, dish, meal].map((node) => [
      node.type,
      node.children.length,
    ]),
    [
      ["RETAINED_SAMPLE", 1],
      ["COOKING_BATCH", 1],
      ["DISH", 1],
      ["MEAL", 2],
    ],
  );
  assert.equal(sample.assessmentStatus, "HAS_ISSUE");
  assert.equal(sample.assessmentDescription, "Phát hiện vi khuẩn");
  assert.equal(sample.flagged, true);
  assert.equal(batch.label, "FP-CB-00001");
  assert.equal(dish.label, "Thịt kho");
  assert.equal(meal.label, "Bữa trưa (2026-11-22)");
  assert.deepEqual(
    meal.children.map((node) => [
      node.type,
      node.id,
      node.label,
      node.portionCount,
      node.reported,
    ]),
    [
      ["CLASS", class1A, "Lớp 1A", 18, true],
      ["CLASS", class1B, "Lớp 1B", 25.5, false],
    ],
  );
});

void test("incident-trace-after-publish: lots of one ingredient merge into one node; each supplier keeps its own lots", () => {
  const payload = sampleSnapshotPayload();
  const [meat] = payload.ingredientLots;
  const extra = (id: string, lotCode: string, supplierId: string) => {
    payload.ingredientLots.push({
      ...meat,
      id,
      lotCode,
      supplierId,
      sourceFacilityId: supplierId === supplier1 ? source1 : null,
    });
    payload.lotUsages.push({
      cookingBatchId: batch1,
      dishId: dish1,
      ingredientLotId: id,
      quantityUsed: "1.000",
      unit: "kg",
    });
  };
  extra("lot-same-supplier", "LOT-MEAT-00", supplier1);
  extra("lot-other-supplier", "LOT-MEAT-09", supplier2);
  extra("lot-cleared", "LOT-MEAT-CLEARED", supplier2);
  const roots = selectSampleRoots(payload, {
    assessments: [
      {
        cookingBatchId: batch1,
        dishId: dish1,
        status: "HAS_ISSUE",
        description: "Phát hiện vi khuẩn",
        ingredientLotIds: [lot1, "lot-same-supplier", "lot-other-supplier"],
      },
    ],
  });
  const tree = buildViolatingLotTree(payload, roots, {
    hasAssessments: true,
    suspendedSourceFacilityIds: new Set([source1]),
  });
  assert.equal(tree.length, 1);
  assert.equal(tree[0].children.length, 1);
  const [ingredient] = tree[0].children;
  assert.equal(ingredient.type, "INGREDIENT");
  assert.equal(ingredient.id, ingredient1);
  assert.equal(ingredient.label, "Thịt heo");
  assert.equal(ingredient.flagged, true);
  const codes = (node: TraceTreeNodeDTO) =>
    node.lots?.map((lot) => lot.lotCode);
  assert.deepEqual(codes(ingredient), [
    "LOT-MEAT-00",
    "LOT-MEAT-01",
    "LOT-MEAT-09",
  ]);
  assert.deepEqual(ingredient.lots?.[1], {
    id: lot1,
    lotCode: "LOT-MEAT-01",
    quantityUsed: "3.000",
    unit: "kg",
    expiryDate: "2026-11-24",
  });
  assert.deepEqual(
    ingredient.children.map((node) => [node.id, codes(node)]),
    [
      [supplier2, ["LOT-MEAT-09"]],
      [supplier1, ["LOT-MEAT-00", "LOT-MEAT-01"]],
    ],
  );
  // NCC không ghi nguồn cung: dừng ở NCC. Hai lô cùng nguồn cung: một nút.
  assert.deepEqual(ingredient.children[0].children, []);
  assert.equal(ingredient.children[1].children.length, 1);
  const [source] = ingredient.children[1].children;
  assert.equal(source.type, "SOURCE_FACILITY");
  assert.equal(source.label, "Trang trại Minh Tâm (SF-001)");
  assert.equal(source.suspended, true);
  assert.doesNotMatch(JSON.stringify(tree), /LOT-MEAT-CLEARED/);
});

void test("incident-trace-after-publish: legacy incidents without assessments derive roots from culprits; no culprit or no snapshot gives empty trees", () => {
  const payload = sampleSnapshotPayload();
  const culprits = [
    {
      nodeType: "SOURCE_FACILITY" as const,
      ingredientLotId: null,
      supplierId: null,
      sourceFacilityId: source1,
    },
  ];
  const roots = selectSampleRoots(payload, { culprits });
  assert.deepEqual(
    roots.map((root) => [root.cookingBatchId, root.dishId]),
    [[batch1, dish1]],
  );
  const [sample] = buildViolatingLotTree(payload, roots, {
    culprits,
  });
  assert.equal(sample.assessmentStatus, null);
  const [supplier] = sample.children[0].children;
  assert.equal(supplier.id, supplier1);
  assert.equal(supplier.flagged, false);
  assert.equal(supplier.children[0].flagged, true);

  assert.deepEqual(selectSampleRoots(payload, {}), []);
  assert.deepEqual(selectSampleRoots(null, {}), []);
  assert.deepEqual(buildAffectedClassTree(null, [], []), []);
  assert.deepEqual(buildViolatingLotTree(null, [], {}), []);
});

void test("getTraceTree: school roles get 409 until the result is published, ATTP and System Admin keep access, SUPPLIER 403, out of scope 404", async () => {
  const row = {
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
        payload: sampleSnapshotPayload(),
        payloadVersion: 2,
        hashAlgorithm: "KECCAK-256",
        payloadHash: "0xabc",
        createdAt: NOW,
        createdByUser: { id: board.id, fullName: board.fullName },
      },
    ],
    sampleAssessments: [],
  } as unknown as TraceTreeIncidentRow;
  let found: TraceTreeIncidentRow | null = row;
  const servingCalls: { schoolId: string; keys: string[] }[] = [];
  const service = createFoodSafetyIncidentService(
    {
      findIncidentForTraceTree: () => Promise.resolve(found),
      findBatchDishServings: (
        _db: unknown,
        schoolId: string,
        items: readonly { cookingBatchId: string; dishId: string }[],
      ) => {
        servingCalls.push({
          schoolId,
          keys: items.map((item) => `${item.cookingBatchId}:${item.dishId}`),
        });
        return Promise.resolve([
          {
            mealAllocationId: alloc2,
            cookingBatchId: batch1,
            dishId: dish1,
            allocatedPortions: 20,
            MealAllocation: {
              DailyMealPortion: {
                mealDate: new Date("2026-11-22T00:00:00.000Z"),
                schoolMeal: { code: "LUNCH" },
                Class: { id: class1B, name: "Lớp 1B" },
              },
            },
          },
        ]);
      },
      findSuspendedSupplierIds: () => Promise.resolve(new Set<string>()),
      findSuspendedSourceFacilityIds: () => Promise.resolve(new Set<string>()),
      findSchoolMealNames: () => Promise.resolve(new Map<string, string>()),
    } as unknown as FoodSafetyIncidentRepository,
    () => Promise.resolve(fakeClient(board)),
    () => NOW,
  );
  const parent: AuthPrincipal = { ...teacher, role: "PARENTS_COMMITTEE" };
  const systemAdmin: AuthPrincipal = {
    ...officer,
    role: "SYSTEM_ADMIN",
    orgType: "SYSTEM",
    communeFoodSafetyUnitId: null,
  };

  await assert.rejects(
    service.getTraceTree(incidentId, supplierAdmin),
    status(403),
  );
  for (const incidentStatus of [
    "PENDING_SCHOOL_REVIEW",
    "SUBMITTED_TO_AUTHORITY",
    "AUTHORITY_ACKNOWLEDGED",
    "UNDER_INSPECTION",
    "CANCELLED_BY_SCHOOL",
  ] as const) {
    row.status = incidentStatus;
    for (const actor of [board, teacher, parent])
      await assert.rejects(
        service.getTraceTree(incidentId, actor),
        status(409),
        `${actor.role} ${incidentStatus}`,
      );
  }
  assert.equal(servingCalls.length, 0, "bị chặn thì không đọc phân bổ");

  row.status = "UNDER_INSPECTION";
  for (const actor of [officer, systemAdmin]) {
    const tree = await service.getTraceTree(incidentId, actor);
    assert.equal(tree.culpritsVisible, false);
    assert.deepEqual(tree.culprits, []);
    assert.deepEqual(
      tree.investigationTree.map((node) => [node.type, node.label]),
      [["CLASS", "Lớp 1A"]],
    );
    assert.deepEqual(tree.affectedClassTree, []);
    assert.deepEqual(tree.violatingLotTree, []);
    assert.equal(tree.exposedPortionCount, 30);
  }
  assert.equal(servingCalls.length, 0, "cây điều tra chỉ đọc snapshot");

  row.status = "INSPECTION_COMPLETED";
  servingCalls.length = 0;
  for (const actor of [board, teacher, parent, officer]) {
    const tree = await service.getTraceTree(incidentId, actor);
    assert.equal(tree.culpritsVisible, true);
    assert.equal(tree.culprits.length, 1);
    assert.deepEqual(tree.investigationTree, []);
    assert.equal(tree.affectedClassTree.length, 1);
    assert.deepEqual(
      walkTree(tree.affectedClassTree)
        .filter((node) => node.type === "CLASS")
        .map((node) => [node.label, node.reported]),
      [
        ["Lớp 1A", true],
        ["Lớp 1B", false],
      ],
    );
    assert.equal(tree.violatingLotTree[0].children[0].type, "INGREDIENT");
    // Số suất của phiếu không tính lớp ngoài phiếu.
    assert.equal(tree.exposedPortionCount, 30);
  }
  assert.deepEqual(servingCalls[0], {
    schoolId: schoolA,
    keys: [`${batch1}:${dish1}`],
  });

  found = null;
  await assert.rejects(service.getTraceTree(incidentId, board), status(404));
});

void test("specs/incident-sample-assessment: PUT /:id/culprits is removed (404)", async (context: TestContext) => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.auth = officer;
    next();
  });
  app.use(
    "/api/food-safety-incidents",
    createFoodSafetyIncidentRouter(
      {} as unknown as FoodSafetyIncidentService,
      (_req, _res, next) => next(),
    ),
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
  const res = await fetch(
    `http://127.0.0.1:${addr.port}/api/food-safety-incidents/${incidentId}/culprits`,
    {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        culprits: [{ nodeType: "INGREDIENT_LOT", targetId: lot1 }],
      }),
    },
  );
  assert.equal(res.status, 404);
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
  let incidentStatus = "INSPECTION_COMPLETED";
  let culpritLotId: string | null = lot1;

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
    findIncidentCulprits: () =>
      Promise.resolve(
        culpritLotId
          ? [
              {
                nodeType: "INGREDIENT_LOT",
                ingredientLotId: culpritLotId,
                supplierId: null,
                sourceFacilityId: null,
              },
            ]
          : [],
      ),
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
  const related = await service.getRelatedSchools(incidentId, officer);
  assert.deepEqual(
    related.items.map((item) => item.schoolId),
    [schoolB],
  );

  // Không lô nào là nguyên nhân -> không có trường liên đới
  culpritLotId = null;
  assert.deepEqual(
    (await service.getRelatedSchools(incidentId, officer)).items,
    [],
  );
  culpritLotId = lot1;

  // Chưa có kết quả -> 409 cho cả xem và gửi cảnh báo, không ghi gì
  for (const before of [
    "SUBMITTED_TO_AUTHORITY",
    "AUTHORITY_ACKNOWLEDGED",
    "UNDER_INSPECTION",
  ]) {
    incidentStatus = before;
    await assert.rejects(
      service.getRelatedSchools(incidentId, officer),
      status(409),
    );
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
  }
  assert.equal(createdAlerts.length, 1);
  assert.equal(queuedEmails.length, 1);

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
