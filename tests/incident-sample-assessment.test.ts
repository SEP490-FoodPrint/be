import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import test, { type TestContext } from "node:test";
import express from "express";
import type { Prisma, PrismaClient } from "../src/generated/prisma/client";
import { globalErrorHandler } from "../src/middlewares/error.middleware";
import type {
  FoodSafetyIncidentRepository,
  RelatedSchoolDeliveryItemRow,
  TraceTreeIncidentRow,
} from "../src/modules/food-safety-incident/food-safety-incident.repository";
import type {
  TracePayloadV2DTO,
  TraceTreeNodeDTO,
} from "../src/modules/food-safety-incident/food-safety-incident.response.dto";
import {
  buildTraceTreeFromSnapshot,
  classifyRelatedSchools,
  createFoodSafetyIncidentService,
} from "../src/modules/food-safety-incident/food-safety-incident.service";
import type {
  IncidentSampleAssessmentRepository,
  StoredAssessments,
} from "../src/modules/incident-sample-assessment/incident-sample-assessment.repository";
import { createIncidentSampleAssessmentRouter } from "../src/modules/incident-sample-assessment/incident-sample-assessment.routes";
import {
  buildAssessmentScope,
  buildFoodTrace,
  checkAssessmentsAgainstScope,
  computeMealConclusions,
  createIncidentSampleAssessmentService,
  deriveIssueTargets,
  diffSupplierLots,
  findBlockedSanctionTargets,
  normalizeInput,
  normalizeStored,
  type IncidentSampleAssessmentService,
} from "../src/modules/incident-sample-assessment/incident-sample-assessment.service";
import { validateUpdateIncidentSampleAssessments } from "../src/modules/incident-sample-assessment/incident-sample-assessment.validation";
import type { AuthPrincipal } from "../src/types/auth";
import { HttpError } from "../src/utils/http-error";
import { RequestValidationError } from "../src/utils/request-validation";

const NOW = new Date("2026-11-25T03:00:00.000Z");
const schoolA = "a0000000-0000-4000-8000-000000000001";
const unitId = "a0000000-0000-4000-8000-000000000002";
const incidentId = "a0000000-0000-4000-8000-000000000003";
const inspectionId = "a0000000-0000-4000-8000-000000000004";
const class1A = "a0000000-0000-4000-8000-000000000011";
const allocLunch = "a0000000-0000-4000-8000-000000000021";
const allocSnack = "a0000000-0000-4000-8000-000000000022";
const mealLunch = "a0000000-0000-4000-8000-000000000031";
const mealSnack = "a0000000-0000-4000-8000-000000000032";
const batch1 = "a0000000-0000-4000-8000-000000000041";
const batch2 = "a0000000-0000-4000-8000-000000000042";
const batch3 = "a0000000-0000-4000-8000-000000000043";
const dish1 = "a0000000-0000-4000-8000-000000000051";
const dish2 = "a0000000-0000-4000-8000-000000000052";
const dish3 = "a0000000-0000-4000-8000-000000000053";
const lot1 = "a0000000-0000-4000-8000-000000000061";
const lot2 = "a0000000-0000-4000-8000-000000000062";
const lot3 = "a0000000-0000-4000-8000-000000000063";
const supplier1 = "a0000000-0000-4000-8000-000000000071";
const supplier2 = "a0000000-0000-4000-8000-000000000072";
const source1 = "a0000000-0000-4000-8000-000000000081";
const delivery1 = "a0000000-0000-4000-8000-000000000091";
const delivery2 = "a0000000-0000-4000-8000-000000000092";
const sample1 = "a0000000-0000-4000-8000-000000000101";
const sample2 = "a0000000-0000-4000-8000-000000000102";
const DAY = "2026-11-22";

const officer: AuthPrincipal = {
  id: "a0000000-0000-4000-8000-000000000201",
  username: "officer",
  fullName: "Cán bộ ATTP",
  roleId: "a0000000-0000-4000-8000-000000000202",
  role: "COMMUNE_FOOD_SAFETY_OFFICER",
  orgType: "AUTHORITY",
  schoolId: null,
  supplierId: null,
  communeFoodSafetyUnitId: unitId,
  permissions: ["food_safety_incident.view", "food_safety_inspection.manage"],
};
const board: AuthPrincipal = {
  ...officer,
  id: "a0000000-0000-4000-8000-000000000203",
  role: "SCHOOL_MANAGEMENT_BOARD",
  orgType: "SCHOOL",
  schoolId: schoolA,
  communeFoodSafetyUnitId: null,
  permissions: ["food_safety_incident.view", "food_safety_incident.manage"],
};
const teacher: AuthPrincipal = {
  ...board,
  id: "a0000000-0000-4000-8000-000000000204",
  role: "HOMEROOM_TEACHER",
  permissions: ["food_safety_incident.view", "food_safety_incident.report"],
};

const status = (code: number) => (error: unknown) =>
  error instanceof HttpError && error.statusCode === code;
const invalid =
  (...fields: string[]) =>
  (error: unknown) =>
    error instanceof RequestValidationError &&
    fields.every((field) => error.fields.some((item) => item.field === field));
const hashEmail = (email: string) =>
  createHash("sha256").update(email).digest("hex").slice(0, 16);

const schoolMeals = [
  { id: mealSnack, code: "SNACK", name: "Bữa xế", sortOrder: 2 },
  { id: mealLunch, code: "LUNCH", name: "Bữa trưa", sortOrder: 1 },
];

/**
 * Bữa trưa: Thịt kho (mẻ 1, lô thịt) + Canh cải (mẻ 2, lô thịt + lô rau);
 * bữa xế: Chè đậu (mẻ 3, lô đậu, không có mẫu lưu). Lô thịt dùng ở hai mẫu.
 */
function payload(): TracePayloadV2DTO {
  const allocation = (id: string, mealType: string, dmp: string) => ({
    id,
    dailyMealPortionId: dmp,
    classId: class1A,
    className: "Lớp 1A",
    mealDate: DAY,
    mealType,
    totalPortions: 30,
    status: "DISTRIBUTED",
    distributedAt: null,
    finalizedAt: null,
  });
  const batch = (id: string, code: string, mealType: string) => ({
    id,
    batchCode: code,
    menuDayId: "a0000000-0000-4000-8000-000000000300",
    mealType,
    status: "COMPLETED",
    completedAt: null,
  });
  const link = (alloc: string, cb: string, dish: string, name: string) => ({
    mealAllocationId: alloc,
    cookingBatchId: cb,
    dishId: dish,
    dishName: name,
    allocatedPortions: "30.000",
  });
  const usage = (cb: string, dish: string, lot: string) => ({
    cookingBatchId: cb,
    dishId: dish,
    ingredientLotId: lot,
    quantityUsed: "1.000",
    unit: "kg",
  });
  const lot = (
    id: string,
    code: string,
    name: string,
    supplierId: string,
    deliveryId: string,
    sourceFacilityId: string | null,
  ) => ({
    id,
    lotCode: code,
    ingredientId: `${id.slice(0, -3)}999`,
    ingredientName: name,
    supplierId,
    deliveryId,
    deliveryNo: `DN-${code}`,
    sourceFacilityId,
    manufactureDate: null,
    expiryDate: null,
    unit: "kg",
  });
  const sample = (id: string, cb: string, dish: string, state: string) => ({
    id,
    cookingBatchId: cb,
    dishId: dish,
    sampledAt: "2026-11-22T04:00:00.000Z",
    status: state,
    quantity: null,
    unit: null,
    storageLocation: null,
    photoHash: null,
  });
  return {
    incident: { id: incidentId, code: "FP-IC-77777", schoolId: schoolA },
    allocations: [
      allocation(allocLunch, "LUNCH", "a0000000-0000-4000-8000-000000000301"),
      allocation(allocSnack, "SNACK", "a0000000-0000-4000-8000-000000000302"),
    ],
    cookingBatches: [
      batch(batch1, "FP-CB-00001", "LUNCH"),
      batch(batch2, "FP-CB-00002", "LUNCH"),
      batch(batch3, "FP-CB-00003", "SNACK"),
    ],
    allocationBatches: [
      link(allocLunch, batch1, dish1, "Thịt kho"),
      link(allocLunch, batch2, dish2, "Canh cải"),
      link(allocSnack, batch3, dish3, "Chè đậu"),
    ],
    lotUsages: [
      usage(batch1, dish1, lot1),
      usage(batch2, dish2, lot1),
      usage(batch2, dish2, lot2),
      usage(batch3, dish3, lot3),
    ],
    ingredientLots: [
      lot(lot1, "LOT-MEAT-01", "Thịt heo", supplier1, delivery1, source1),
      lot(lot2, "LOT-VEG-02", "Rau cải", supplier2, delivery2, null),
      lot(lot3, "LOT-BEAN-03", "Đậu xanh", supplier2, delivery2, null),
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
    retainedSamples: [
      sample(sample1, batch1, dish1, "STORED"),
      sample(sample2, batch2, dish2, "DISPOSED"),
    ],
    potentialExposedPortionCount: 30,
    evidenceFiles: [],
  };
}

const ISSUE = "Mẫu canh phát hiện vi khuẩn E.coli vượt ngưỡng";
const KITCHEN = "Chè để ngoài tủ mát quá 6 giờ trước khi chia";

/** Lô thịt "Có vấn đề" ở mẫu canh nhưng "Không có vấn đề" ở mẫu thịt kho; bữa xế chỉ có lỗi bếp. */
const scenario = {
  sampleAssessments: [
    {
      cookingBatchId: batch1,
      dishId: dish1,
      status: "NO_ISSUE" as const,
      ingredientLotIds: [] as string[],
      description: null,
    },
    {
      cookingBatchId: batch2,
      dishId: dish2,
      status: "HAS_ISSUE" as const,
      ingredientLotIds: [lot1],
      description: ISSUE,
    },
    {
      cookingBatchId: batch3,
      dishId: dish3,
      status: "NO_ISSUE" as const,
      ingredientLotIds: [] as string[],
      description: null,
    },
  ],
  mealAssessments: [
    {
      mealDate: DAY,
      schoolMealId: mealSnack,
      kitchenFaultDescription: KITCHEN,
    },
  ],
};

const allNoIssue = {
  sampleAssessments: scenario.sampleAssessments.map((item) => ({
    ...item,
    status: "NO_ISSUE" as const,
    ingredientLotIds: [] as string[],
    description: null,
  })),
  mealAssessments: [] as typeof scenario.mealAssessments,
};

function walk(nodes: TraceTreeNodeDTO[]): TraceTreeNodeDTO[] {
  return nodes.flatMap((node) => [node, ...walk(node.children)]);
}

function findPath(
  nodes: TraceTreeNodeDTO[],
  ...ids: string[]
): TraceTreeNodeDTO {
  let current: TraceTreeNodeDTO | undefined;
  let level = nodes;
  for (const id of ids) {
    current = level.find((node) => node.id === id);
    assert.ok(current, `missing node ${id}`);
    level = current.children;
  }
  return current!;
}

void test("validation: sampleAssessments/mealAssessments normalize, reject duplicates, wrong HAS_ISSUE/NO_ISSUE shape and unknown fields", () => {
  const parsed = validateUpdateIncidentSampleAssessments({
    sampleAssessments: [
      {
        cookingBatchId: batch1,
        dishId: dish1,
        status: "NO_ISSUE",
        ingredientLotIds: [],
        description: "   ",
      },
      {
        cookingBatchId: batch2,
        dishId: dish2,
        status: "HAS_ISSUE",
        ingredientLotIds: [lot1.toUpperCase()],
        description: `  ${ISSUE}  `,
      },
    ],
    mealAssessments: [
      {
        mealDate: DAY,
        schoolMealId: mealSnack,
        kitchenFaultDescription: ` ${KITCHEN} `,
      },
    ],
  });
  assert.deepEqual(parsed, {
    sampleAssessments: [
      {
        cookingBatchId: batch1,
        dishId: dish1,
        status: "NO_ISSUE",
        ingredientLotIds: [],
        description: null,
      },
      {
        cookingBatchId: batch2,
        dishId: dish2,
        status: "HAS_ISSUE",
        ingredientLotIds: [lot1],
        description: ISSUE,
      },
    ],
    mealAssessments: [
      {
        mealDate: DAY,
        schoolMealId: mealSnack,
        kitchenFaultDescription: KITCHEN,
      },
    ],
  });

  const item = (extra: Record<string, unknown>) => ({
    cookingBatchId: batch2,
    dishId: dish2,
    ...extra,
  });
  const cases: [Record<string, unknown>, string][] = [
    [
      item({ status: "HAS_ISSUE", description: ISSUE }),
      "sampleAssessments.0.ingredientLotIds",
    ],
    [
      item({
        status: "HAS_ISSUE",
        ingredientLotIds: [lot1, lot1],
        description: ISSUE,
      }),
      "sampleAssessments.0.ingredientLotIds",
    ],
    [
      item({ status: "HAS_ISSUE", ingredientLotIds: [lot1] }),
      "sampleAssessments.0.description",
    ],
    [
      item({
        status: "HAS_ISSUE",
        ingredientLotIds: [lot1],
        description: "ngắn",
      }),
      "sampleAssessments.0.description",
    ],
    [
      item({
        status: "HAS_ISSUE",
        ingredientLotIds: [lot1],
        description: "x".repeat(2001),
      }),
      "sampleAssessments.0.description",
    ],
    [
      item({ status: "NO_ISSUE", ingredientLotIds: [lot1] }),
      "sampleAssessments.0.ingredientLotIds",
    ],
    [
      item({ status: "NO_ISSUE", description: ISSUE }),
      "sampleAssessments.0.description",
    ],
    [item({ status: "UNKNOWN" }), "sampleAssessments.0.status"],
    [
      item({ status: "NO_ISSUE", culprit: true }),
      "sampleAssessments.0.culprit",
    ],
  ];
  for (const [sample, field] of cases)
    assert.throws(
      () =>
        validateUpdateIncidentSampleAssessments({
          sampleAssessments: [sample],
          mealAssessments: [],
        }),
      invalid(field),
      field,
    );
  // Trùng mục / trùng bữa báo theo chỉ số; nhiều lỗi được trả cùng lúc.
  assert.throws(
    () =>
      validateUpdateIncidentSampleAssessments({
        sampleAssessments: [
          item({ status: "NO_ISSUE" }),
          item({ status: "NO_ISSUE" }),
        ],
        mealAssessments: [
          {
            mealDate: DAY,
            schoolMealId: mealSnack,
            kitchenFaultDescription: KITCHEN,
          },
          {
            mealDate: DAY,
            schoolMealId: mealSnack,
            kitchenFaultDescription: KITCHEN,
          },
        ],
      }),
    invalid("sampleAssessments.1", "mealAssessments.1"),
  );
  for (const [meal, field] of [
    [
      {
        mealDate: "2026-02-30",
        schoolMealId: mealSnack,
        kitchenFaultDescription: KITCHEN,
      },
      "mealAssessments.0.mealDate",
    ],
    [
      {
        mealDate: DAY,
        schoolMealId: mealSnack,
        kitchenFaultDescription: "ngắn",
      },
      "mealAssessments.0.kitchenFaultDescription",
    ],
    [
      {
        mealDate: DAY,
        schoolMealId: "khong-phai-uuid",
        kitchenFaultDescription: KITCHEN,
      },
      "mealAssessments.0.schoolMealId",
    ],
  ] as const)
    assert.throws(
      () =>
        validateUpdateIncidentSampleAssessments({
          sampleAssessments: [],
          mealAssessments: [meal],
        }),
      invalid(field),
    );
  assert.throws(
    () => validateUpdateIncidentSampleAssessments({}),
    invalid("sampleAssessments", "mealAssessments"),
  );
  assert.throws(
    () =>
      validateUpdateIncidentSampleAssessments({
        sampleAssessments: [],
        mealAssessments: [],
        atFaultSupplierIds: [],
      }),
    invalid("atFaultSupplierIds"),
  );
});

void test("scope (E1): one item per (cooking batch, dish), grouped by the school's meal, with retained sample and lots", () => {
  const scope = buildAssessmentScope(payload(), schoolMeals);
  assert.deepEqual(
    scope.meals.map((meal) => [meal.key, meal.mealName]),
    [
      [`${DAY}:${mealLunch}`, "Bữa trưa"],
      [`${DAY}:${mealSnack}`, "Bữa xế"],
    ],
  );
  const [lunch, snack] = scope.meals;
  assert.deepEqual(
    lunch.items.map((item) => [item.dishName, item.cookingBatchCode]),
    [
      ["Canh cải", "FP-CB-00002"],
      ["Thịt kho", "FP-CB-00001"],
    ],
  );
  assert.deepEqual(lunch.items[0].retainedSample, {
    id: sample2,
    status: "DISPOSED",
  });
  assert.deepEqual(
    lunch.items[0].lots.map((lot) => lot.ingredientName),
    ["Rau cải", "Thịt heo"],
  );
  assert.deepEqual(lunch.items[1].retainedSample, {
    id: sample1,
    status: "STORED",
  });
  assert.equal(snack.items[0].retainedSample, null);
  assert.equal(scope.items.size, 3);
  assert.deepEqual(buildAssessmentScope(null, schoolMeals), {
    meals: [],
    items: new Map(),
  });
  // Không tra được bữa của trường theo mã → 503 (không đoán).
  assert.throws(
    () => buildAssessmentScope(payload(), schoolMeals.slice(1)),
    status(503),
  );
});

void test("scope check: missing, extra, foreign lot and foreign meal are reported with field paths", () => {
  const scope = buildAssessmentScope(payload(), schoolMeals);
  assert.deepEqual(checkAssessmentsAgainstScope(scope, scenario), []);
  const issues = checkAssessmentsAgainstScope(scope, {
    sampleAssessments: [
      scenario.sampleAssessments[0],
      { ...scenario.sampleAssessments[1], ingredientLotIds: [lot1, lot3] },
      { ...scenario.sampleAssessments[2], cookingBatchId: batch1 },
    ],
    mealAssessments: [
      {
        mealDate: "2026-11-23",
        schoolMealId: mealLunch,
        kitchenFaultDescription: KITCHEN,
      },
    ],
  });
  assert.deepEqual(
    issues.map((issue) => issue.field),
    [
      "sampleAssessments.1.ingredientLotIds.1",
      "sampleAssessments.2",
      "sampleAssessments",
      "mealAssessments.0",
    ],
  );
  assert.match(issues[2].message, /Chè đậu \(mẻ FP-CB-00003\)/);
});

void test("conclusions (E7), derived targets, sanction guard (Q1) and supplier lot diff (Q2)", () => {
  const scope = buildAssessmentScope(payload(), schoolMeals);
  const next = normalizeInput(scenario);
  assert.deepEqual(
    [...computeMealConclusions(scope, next)],
    [
      [`${DAY}:${mealLunch}`, "HAS_ISSUE"],
      [`${DAY}:${mealSnack}`, "HAS_ISSUE"],
    ],
  );
  assert.deepEqual(
    [...computeMealConclusions(scope, normalizeInput(allNoIssue)).values()],
    ["NO_ISSUE", "NO_ISSUE"],
  );
  assert.deepEqual(
    [
      ...computeMealConclusions(
        scope,
        normalizeStored({ samples: [], meals: [] }),
      ).values(),
    ],
    [null, null],
  );
  assert.deepEqual(deriveIssueTargets(scope, next), {
    lotIds: [lot1],
    supplierIds: [supplier1],
    sourceFacilityIds: [source1],
  });
  const none = { supplierIds: [], sourceFacilityIds: [] };
  assert.deepEqual(
    findBlockedSanctionTargets(
      {
        restrictions: [
          {
            supplierId: supplier1,
            sourceFacilityId: null,
            restrictionType: "PAUSE_INTAKE",
          },
          {
            supplierId: supplier1,
            sourceFacilityId: source1,
            restrictionType: "SOURCE_SUSPENDED",
          },
        ],
        pendingActions: [{ supplierId: supplier2, actionType: "LOCK_ACCOUNT" }],
      },
      none,
    ),
    { supplierIds: [supplier1, supplier2], sourceFacilityIds: [source1] },
  );
  assert.deepEqual(
    findBlockedSanctionTargets(
      {
        restrictions: [
          {
            supplierId: supplier1,
            sourceFacilityId: null,
            restrictionType: "ACCOUNT_LOCKED",
          },
          {
            supplierId: supplier1,
            sourceFacilityId: source1,
            restrictionType: "SOURCE_SUSPENDED",
          },
        ],
        pendingActions: [],
      },
      deriveIssueTargets(scope, next),
    ),
    none,
  );
  const moved = normalizeInput({
    ...scenario,
    sampleAssessments: scenario.sampleAssessments.map((item) =>
      item.dishId === dish2 ? { ...item, ingredientLotIds: [lot2] } : item,
    ),
  });
  assert.deepEqual(diffSupplierLots(scope, next, moved), [
    { supplierId: supplier1, lotIds: [] },
    { supplierId: supplier2, lotIds: [lot2] },
  ]);
  assert.deepEqual(diffSupplierLots(scope, next, normalizeInput(scenario)), []);
});

void test("trace tree (E11, E12): RETAINED_SAMPLE level, path-based flags for a lot used in two samples, kitchen fault flags only meal and class", () => {
  const assessments = {
    samples: scenario.sampleAssessments.map((item) => ({
      cookingBatchId: item.cookingBatchId,
      dishId: item.dishId,
      status: item.status,
      description: item.description,
      ingredientLotIds: item.ingredientLotIds,
    })),
    meals: [
      {
        mealDate: DAY,
        mealCode: "LUNCH",
        kitchenFault: false,
        description: null,
      },
      {
        mealDate: DAY,
        mealCode: "SNACK",
        kitchenFault: true,
        description: KITCHEN,
      },
    ],
  };
  // Culprit cũ (NCC rau) bị bỏ qua khi phiếu đã có dòng xác nhận.
  const legacyCulprits = [
    {
      nodeType: "SUPPLIER" as const,
      ingredientLotId: null,
      supplierId: supplier2,
      sourceFacilityId: null,
    },
  ];
  const { nodes } = buildTraceTreeFromSnapshot(payload(), {
    culprits: legacyCulprits,
    culpritsVisible: true,
    assessments,
  });
  const classNode = nodes[0];
  assert.equal(classNode.flagged, true);
  const [lunch, snack] = classNode.children;
  assert.equal(lunch.id, allocLunch);
  assert.equal(lunch.flagged, true);
  assert.equal(lunch.kitchenFault, false);

  // Thịt kho: mẫu "Không có vấn đề" → lô thịt dưới nhánh này không đỏ.
  const meatSample = findPath([lunch], allocLunch, dish1, batch1, sample1);
  assert.equal(meatSample.type, "RETAINED_SAMPLE");
  assert.equal(meatSample.label, "Mẫu lưu — Đã lưu");
  assert.equal(meatSample.assessmentStatus, "NO_ISSUE");
  assert.equal(meatSample.flagged, false);
  assert.equal(meatSample.children[0].id, lot1);
  assert.equal(meatSample.children[0].flagged, false);
  assert.equal(findPath([lunch], allocLunch, dish1).flagged, false);

  // Canh cải: mẫu "Có vấn đề" chọn lô thịt → chỉ nhánh lô thịt (NCC, nguồn cung) đỏ.
  const soupSample = findPath([lunch], allocLunch, dish2, batch2, sample2);
  assert.equal(soupSample.retainedSampleStatus, "DISPOSED");
  assert.equal(soupSample.hasRetainedSample, true);
  assert.equal(soupSample.assessmentStatus, "HAS_ISSUE");
  assert.equal(soupSample.assessmentDescription, ISSUE);
  assert.equal(soupSample.flagged, true);
  assert.equal(soupSample.directCulprit, true);
  const meatInSoup = soupSample.children.find((node) => node.id === lot1)!;
  assert.equal(meatInSoup.flagged, true);
  assert.equal(meatInSoup.directCulprit, true);
  assert.equal(meatInSoup.children[0].flagged, true); // NCC thịt
  assert.equal(meatInSoup.children[0].directCulprit, false);
  assert.equal(meatInSoup.children[0].children[0].flagged, true); // nguồn cung
  const vegInSoup = soupSample.children.find((node) => node.id === lot2)!;
  assert.equal(vegInSoup.flagged, false);
  assert.equal(vegInSoup.children[0].flagged, false); // NCC rau không đỏ dù là culprit cũ
  assert.equal(findPath([lunch], allocLunch, dish2, batch2).flagged, true);

  // Bữa xế: chỉ lỗi bếp → bữa và lớp đỏ, món/mẻ/mẫu/lô không đỏ.
  assert.equal(snack.flagged, true);
  assert.equal(snack.kitchenFault, true);
  assert.equal(snack.kitchenFaultDescription, KITCHEN);
  const beanSample = findPath([snack], allocSnack, dish3, batch3);
  assert.equal(beanSample.flagged, false);
  assert.equal(beanSample.children.length, 1);
  assert.equal(beanSample.children[0].id, `${batch3}:${dish3}`);
  assert.equal(beanSample.children[0].label, "Không có mẫu lưu");
  assert.equal(beanSample.children[0].hasRetainedSample, false);
  for (const node of walk(snack.children)) assert.equal(node.flagged, false);

  // E14: người xem chưa được thấy → không đỏ, không trạng thái xác nhận, vẫn thấy nhãn mẫu lưu.
  const hidden = buildTraceTreeFromSnapshot(payload(), {
    culprits: legacyCulprits,
    culpritsVisible: false,
    assessments,
  });
  for (const node of walk(hidden.nodes)) {
    assert.equal(node.flagged, false);
    if (node.type === "RETAINED_SAMPLE") {
      assert.equal(node.assessmentStatus, null);
      assert.equal(node.assessmentDescription, null);
    }
    if (node.type === "MEAL") {
      assert.equal(node.kitchenFault, null);
      assert.equal(node.kitchenFaultDescription, null);
    }
  }
  assert.equal(
    findPath(hidden.nodes, class1A, allocLunch, dish2, batch2, sample2)
      .retainedSampleStatus,
    "DISPOSED",
  );
});

void test("getTraceTree (E14): reporter sees no assessment before the result, sees it after INSPECTION_COMPLETED", async () => {
  const rowOf = (incidentStatus: string) =>
    ({
      id: incidentId,
      code: "FP-IC-77777",
      schoolId: schoolA,
      status: incidentStatus,
      reportedSymptomaticCount: 4,
      culprits: [],
      traceSnapshots: [
        {
          id: "s1",
          incidentId,
          version: 1,
          completeness: "COMPLETE",
          missingReasons: [],
          payload: payload(),
          payloadVersion: 2,
          hashAlgorithm: "KECCAK-256",
          payloadHash: "0xabc",
          createdAt: NOW,
          createdByUser: { id: board.id, fullName: board.fullName },
        },
      ],
      sampleAssessments: [
        {
          cookingBatchId: batch2,
          dishId: dish2,
          status: "HAS_ISSUE",
          description: ISSUE,
          lots: [{ ingredientLotId: lot1 }],
        },
      ],
      mealAssessments: [
        {
          mealDate: new Date(`${DAY}T00:00:00.000Z`),
          kitchenFault: true,
          kitchenFaultDescription: KITCHEN,
          schoolMeal: { code: "SNACK" },
        },
      ],
    }) as unknown as TraceTreeIncidentRow;
  let current = rowOf("UNDER_INSPECTION");
  const service = createFoodSafetyIncidentService(
    {
      findIncidentForTraceTree: () => Promise.resolve(current),
      findSuspendedSupplierIds: () => Promise.resolve(new Set<string>()),
      findSuspendedSourceFacilityIds: () => Promise.resolve(new Set<string>()),
      findSchoolMealNames: () => Promise.resolve(new Map<string, string>()),
    } as unknown as FoodSafetyIncidentRepository,
    () => Promise.resolve({} as PrismaClient),
    () => NOW,
  );
  const before = await service.getTraceTree(incidentId, teacher);
  for (const node of walk(before.nodes)) {
    assert.equal(node.flagged, false);
    if (node.type === "RETAINED_SAMPLE")
      assert.equal(node.assessmentStatus, null);
    if (node.type === "MEAL") assert.equal(node.kitchenFault, null);
  }
  const officerView = await service.getTraceTree(incidentId, officer);
  assert.equal(
    findPath(officerView.nodes, class1A, allocLunch, dish2, batch2, sample2)
      .assessmentStatus,
    "HAS_ISSUE",
  );
  current = rowOf("INSPECTION_COMPLETED");
  const after = await service.getTraceTree(incidentId, teacher);
  const snack = findPath(after.nodes, class1A, allocSnack);
  assert.equal(snack.kitchenFault, true);
  assert.equal(snack.flagged, true);
});

void test("food trace (E16-E19): all lots before the result; after it NO_ISSUE meal empty, kitchen-only meal shows the fault, issue meal shows selected lots", () => {
  const scope = buildAssessmentScope(payload(), schoolMeals);
  const deliveries = new Map([
    [
      delivery1,
      {
        receivedAt: new Date("2026-11-22T01:00:00.000Z"),
        arrivedAt: null,
        createdAt: NOW,
      },
    ],
  ]);
  const before = buildFoodTrace(
    scope,
    normalizeInput(scenario),
    false,
    deliveries,
  );
  assert.equal(before.hasResult, false);
  assert.deepEqual(
    before.meals.map((meal) => [
      meal.conclusion,
      meal.kitchenFault,
      meal.items.length,
    ]),
    [
      [null, null, 3],
      [null, null, 1],
    ],
  );
  assert.deepEqual(before.meals[0].items[0], {
    ingredientName: "Rau cải",
    lotCode: "LOT-VEG-02",
    dishName: "Canh cải",
    cookingBatchCode: "FP-CB-00002",
    delivery: null,
    supplier: { id: supplier2, name: "NCC Rau Quả" },
    sourceFacility: null,
  });

  // (1) bữa NO_ISSUE → items rỗng; (2) chỉ lỗi bếp → kitchenFault + items rỗng.
  const after = buildFoodTrace(
    scope,
    normalizeInput(scenario),
    true,
    deliveries,
  );
  const [lunch, snack] = after.meals;
  assert.equal(snack.conclusion, "HAS_ISSUE");
  assert.deepEqual(snack.kitchenFault, { description: KITCHEN });
  assert.deepEqual(snack.items, []);
  // (3) bữa có mẫu "Có vấn đề": chỉ lô bị chọn của mục đó.
  assert.equal(lunch.conclusion, "HAS_ISSUE");
  assert.equal(lunch.kitchenFault, null);
  assert.deepEqual(lunch.items, [
    {
      ingredientName: "Thịt heo",
      lotCode: "LOT-MEAT-01",
      dishName: "Canh cải",
      cookingBatchCode: "FP-CB-00002",
      delivery: {
        code: "DN-LOT-MEAT-01",
        deliveredAt: "2026-11-22T01:00:00.000Z",
      },
      supplier: { id: supplier1, name: "NCC Thịt Sạch" },
      sourceFacility: {
        id: source1,
        name: "Trang trại Minh Tâm",
        facilityCode: "SF-001",
      },
    },
  ]);
  const clean = buildFoodTrace(
    scope,
    normalizeInput(allNoIssue),
    true,
    deliveries,
  );
  assert.deepEqual(
    clean.meals.map((meal) => [meal.conclusion, meal.items.length]),
    [
      ["NO_ISSUE", 0],
      ["NO_ISSUE", 0],
    ],
  );
  const both = buildFoodTrace(
    scope,
    normalizeInput({
      ...scenario,
      mealAssessments: [
        {
          mealDate: DAY,
          schoolMealId: mealLunch,
          kitchenFaultDescription: KITCHEN,
        },
      ],
    }),
    true,
    deliveries,
  );
  assert.deepEqual(both.meals[0].kitchenFault, { description: KITCHEN });
  assert.equal(both.meals[0].items.length, 1);
  assert.equal(both.meals[1].conclusion, "NO_ISSUE");
  // Phiếu cũ có kết quả nhưng chưa có dòng xác nhận: không lọc, không kết luận.
  const legacy = buildFoodTrace(
    scope,
    normalizeStored({ samples: [], meals: [] }),
    true,
    deliveries,
  );
  assert.deepEqual(
    legacy.meals.map((meal) => [meal.conclusion, meal.items.length]),
    [
      [null, 3],
      [null, 1],
    ],
  );
});

type Captured = {
  replaced: Record<string, unknown>[];
  culprits: unknown[];
  findings: unknown[];
  emails: {
    menuEventKey: string;
    recipientEmail: string;
    subject: string;
    text: string;
  }[];
};

function storedFrom(
  input: typeof scenario,
  revision: number,
): StoredAssessments {
  return {
    samples: input.sampleAssessments.map((item) => ({
      cookingBatchId: item.cookingBatchId,
      dishId: item.dishId,
      status: item.status,
      description: item.description,
      inspectionId,
      revision,
      ingredientLotIds: item.ingredientLotIds,
    })),
    meals: [mealLunch, mealSnack].map((schoolMealId) => {
      const fault = input.mealAssessments.find(
        (meal) => meal.schoolMealId === schoolMealId,
      );
      return {
        mealDate: new Date(`${DAY}T00:00:00.000Z`),
        schoolMealId,
        kitchenFault: Boolean(fault),
        kitchenFaultDescription: fault?.kitchenFaultDescription ?? null,
        revision,
      };
    }),
  };
}

function assessmentSetup(
  options: {
    incidentStatus?: string;
    stored?: StoredAssessments;
    sanctions?: Awaited<
      ReturnType<IncidentSampleAssessmentRepository["findIncidentSanctions"]>
    >;
    completedInspectionId?: string | null;
  } = {},
) {
  const captured: Captured = {
    replaced: [],
    culprits: [],
    findings: [],
    emails: [],
  };
  const incident = {
    id: incidentId,
    code: "FP-IC-77777",
    title: "Nhiều học sinh đau bụng sau bữa trưa",
    schoolId: schoolA,
    status: options.incidentStatus ?? "INSPECTION_COMPLETED",
    School: { name: "Trường Tiểu học A" },
  };
  const repository = {
    lockIncident: () => Promise.resolve(),
    findIncident: () => Promise.resolve(incident),
    findOfficerIncident: (_db: unknown, _id: string, unit: string) =>
      Promise.resolve(unit === unitId ? incident : null),
    findScopedIncident: () => Promise.resolve(incident),
    findLatestSnapshotPayload: () => Promise.resolve(payload()),
    findSchoolMeals: () => Promise.resolve(schoolMeals),
    findAssessments: () =>
      Promise.resolve(options.stored ?? { samples: [], meals: [] }),
    findLatestCompletedInspectionId: () =>
      Promise.resolve(
        options.completedInspectionId === undefined
          ? inspectionId
          : options.completedInspectionId,
      ),
    findIncidentSanctions: () =>
      Promise.resolve(
        options.sanctions ?? { restrictions: [], pendingActions: [] },
      ),
    replaceAssessments: (_tx: unknown, data: Record<string, unknown>) => {
      captured.replaced.push(data);
      return Promise.resolve();
    },
    replaceDerivedCulprits: (_tx: unknown, _id: string, targets: unknown) => {
      captured.culprits.push(targets);
      return Promise.resolve();
    },
    syncDerivedFindings: (_tx: unknown, id: string, supplierIds: string[]) => {
      captured.findings.push({ inspectionId: id, supplierIds });
      return Promise.resolve();
    },
    findDeliveryInfo: () =>
      Promise.resolve([
        {
          id: delivery1,
          receivedAt: new Date("2026-11-22T01:00:00.000Z"),
          arrivedAt: null,
          createdAt: NOW,
          School: { name: "Trường Tiểu học A" },
        },
        {
          id: delivery2,
          receivedAt: null,
          arrivedAt: new Date("2026-11-21T23:30:00.000Z"),
          createdAt: NOW,
          School: { name: "Trường Tiểu học A" },
        },
      ]),
    findResultRecipients: () =>
      Promise.resolve([
        { fullName: "Hiệu trưởng A", email: "bgh@truonga.edu.vn" },
        { fullName: "Phụ huynh Nguyễn Thị B", email: "ph@truonga.edu.vn" },
      ]),
    findSupplierAdminRecipients: (_db: unknown, ids: string[]) =>
      Promise.resolve(
        [
          {
            supplierId: supplier1,
            fullName: "Quản trị NCC Thịt",
            email: "admin@thit.vn",
          },
          {
            supplierId: supplier2,
            fullName: "Quản trị NCC Rau",
            email: "admin@rau.vn",
          },
        ].filter((row) => ids.includes(row.supplierId)),
      ),
    enqueueEmails: (_tx: unknown, rows: Captured["emails"]) => {
      captured.emails.push(...rows);
      return Promise.resolve();
    },
  } as unknown as IncidentSampleAssessmentRepository;
  const client = {
    $transaction<T>(op: (tx: Prisma.TransactionClient) => Promise<T>) {
      return op({
        $queryRaw: () => Promise.resolve([]),
        user: {
          findUnique: () =>
            Promise.resolve({
              id: officer.id,
              username: officer.username,
              fullName: officer.fullName,
              status: "ACTIVE",
              roleId: officer.roleId,
              schoolId: null,
              supplierId: null,
              communeFoodSafetyUnitId: unitId,
              Role: {
                code: officer.role,
                type: officer.orgType,
                rolePermissions: officer.permissions.map((code) => ({
                  permission: { code, isActive: true },
                })),
              },
              permissionDenials: [],
            }),
        },
      } as unknown as Prisma.TransactionClient);
    },
  } as unknown as PrismaClient;
  const service = createIncidentSampleAssessmentService(
    repository,
    () => Promise.resolve(client),
    () => NOW,
  );
  return { service, captured, tx: {} as Prisma.TransactionClient };
}

void test("save on result: writes the whole set, derives culprits + AT_FAULT findings, emails BGH/reporter and only suppliers with selected lots (E22)", async () => {
  const f = assessmentSetup({ incidentStatus: "UNDER_INSPECTION" });
  await f.service.saveWithinTransaction(f.tx, {
    incidentId,
    inspectionId,
    actorId: officer.id,
    at: NOW,
    mode: "RESULT",
    resultSummary: "Xác định nguyên nhân do lô thịt heo nhiễm khuẩn",
    ...scenario,
  });
  const replaced = f.captured.replaced[0];
  assert.equal(replaced.revision, 1);
  assert.equal(replaced.inspectionId, inspectionId);
  assert.deepEqual(
    (replaced.samples as { retainedFoodSampleId: string | null }[]).map(
      (row) => row.retainedFoodSampleId,
    ),
    [sample1, sample2, null],
  );
  assert.deepEqual(replaced.meals, [
    { mealDate: DAY, schoolMealId: mealLunch, kitchenFaultDescription: null },
    {
      mealDate: DAY,
      schoolMealId: mealSnack,
      kitchenFaultDescription: KITCHEN,
    },
  ]);
  assert.deepEqual(f.captured.culprits, [
    { lotIds: [lot1], supplierIds: [supplier1], sourceFacilityIds: [source1] },
  ]);
  assert.deepEqual(f.captured.findings, [
    { inspectionId, supplierIds: [supplier1] },
  ]);

  const keys = f.captured.emails.map((mail) => mail.menuEventKey);
  assert.deepEqual(keys, [
    `inspection-result/${inspectionId}/${hashEmail("bgh@truonga.edu.vn")}`,
    `inspection-result/${inspectionId}/${hashEmail("ph@truonga.edu.vn")}`,
    `inspection-result-supplier/${inspectionId}/${supplier1}/${hashEmail("admin@thit.vn")}/1`,
  ]);
  const boardMail = f.captured.emails[0];
  assert.match(boardMail.subject, /FP-IC-77777/);
  assert.match(boardMail.text, /Bữa trưa ngày 22\/11\/2026: Có vấn đề/);
  assert.match(
    boardMail.text,
    /Bữa xế ngày 22\/11\/2026: Có vấn đề \(có lỗi chế biến/,
  );
  const supplierMail = f.captured.emails[2];
  for (const expected of [
    "Thịt heo",
    "LOT-MEAT-01",
    "22/11/2026",
    "Trường Tiểu học A",
    ISSUE,
  ])
    assert.ok(supplierMail.text.includes(expected), expected);
  for (const hidden of [
    "FP-IC-77777",
    "Nhiều học sinh đau bụng",
    "Phụ huynh Nguyễn Thị B",
    "Xác định nguyên nhân",
  ])
    assert.ok(!supplierMail.text.includes(hidden), hidden);
  assert.ok(
    !f.captured.emails.some((mail) => mail.recipientEmail === "admin@rau.vn"),
  );

  // Thiếu mục / lô ngoài món → 400, không ghi gì.
  const bad = assessmentSetup({ incidentStatus: "UNDER_INSPECTION" });
  await assert.rejects(
    bad.service.saveWithinTransaction(bad.tx, {
      incidentId,
      inspectionId,
      actorId: officer.id,
      at: NOW,
      mode: "RESULT",
      resultSummary: null,
      sampleAssessments: scenario.sampleAssessments.slice(0, 2),
      mealAssessments: [],
    }),
    invalid("sampleAssessments"),
  );
  assert.deepEqual(bad.captured.replaced, []);
});

void test("edit (PUT): replaces the set with a new revision, keeps first inspection, emails changed suppliers only and BGH only on conclusion change", async () => {
  const moved = {
    ...scenario,
    sampleAssessments: scenario.sampleAssessments.map((item) =>
      item.dishId === dish2 ? { ...item, ingredientLotIds: [lot2] } : item,
    ),
  };
  const f = assessmentSetup({
    stored: storedFrom(scenario, 1),
    completedInspectionId: "a0000000-0000-4000-8000-000000000999",
  });
  const response = await f.service.update(incidentId, moved, officer);
  assert.equal(response.editable, true);
  assert.equal(response.hasResult, true);
  assert.deepEqual(
    response.meals[0].items.find((item) => item.dishId === dish2)?.assessment,
    { status: "HAS_ISSUE", ingredientLotIds: [lot2], description: ISSUE },
  );
  assert.deepEqual(response.meals[1].kitchenFault, { description: KITCHEN });
  assert.equal(f.captured.replaced[0].revision, 2);
  assert.equal(f.captured.replaced[0].inspectionId, inspectionId);
  assert.deepEqual(f.captured.culprits, [
    { lotIds: [lot2], supplierIds: [supplier2], sourceFacilityIds: [] },
  ]);
  assert.deepEqual(f.captured.findings, [
    {
      inspectionId: "a0000000-0000-4000-8000-000000000999",
      supplierIds: [supplier2],
    },
  ]);
  // Kết luận các bữa không đổi → không gửi lại BGH; NCC thịt nhận email "đã được điều chỉnh".
  assert.deepEqual(
    f.captured.emails.map((mail) => mail.menuEventKey),
    [
      `inspection-result-supplier/${inspectionId}/${supplier1}/${hashEmail("admin@thit.vn")}/2`,
      `inspection-result-supplier/${inspectionId}/${supplier2}/${hashEmail("admin@rau.vn")}/2`,
    ],
  );
  assert.match(f.captured.emails[0].subject, /đã được điều chỉnh/);
  assert.match(f.captured.emails[1].text, /Rau cải, lô LOT-VEG-02/);

  const cleared = assessmentSetup({ stored: storedFrom(scenario, 1) });
  await cleared.service.update(incidentId, allNoIssue, officer);
  const boardKeys = cleared.captured.emails
    .map((mail) => mail.menuEventKey)
    .filter((key) => key.startsWith("inspection-result/"));
  assert.deepEqual(boardKeys, [
    `inspection-result/${inspectionId}/${hashEmail("bgh@truonga.edu.vn")}/2`,
    `inspection-result/${inspectionId}/${hashEmail("ph@truonga.edu.vn")}/2`,
  ]);
  assert.match(cleared.captured.emails[0].subject, /điều chỉnh/);
  assert.match(
    cleared.captured.emails[0].text,
    /Bữa trưa ngày 22\/11\/2026: Không có vấn đề/,
  );
});

void test("edit guards: 409 when dropping a sanctioned supplier/source (Q1) or outside INSPECTION_COMPLETED; officer of the receiving unit only", async () => {
  for (const sanctions of [
    {
      restrictions: [
        {
          supplierId: supplier1,
          sourceFacilityId: null,
          restrictionType: "PAUSE_INTAKE",
        },
      ],
      pendingActions: [],
    },
    {
      restrictions: [],
      pendingActions: [{ supplierId: supplier1, actionType: "LOCK_ACCOUNT" }],
    },
    {
      restrictions: [
        {
          supplierId: supplier1,
          sourceFacilityId: source1,
          restrictionType: "SOURCE_SUSPENDED",
        },
      ],
      pendingActions: [],
    },
  ]) {
    const f = assessmentSetup({ stored: storedFrom(scenario, 1), sanctions });
    await assert.rejects(
      f.service.update(incidentId, allNoIssue, officer),
      (error: unknown) =>
        status(409)(error) && /Cần gỡ chế tài/.test((error as Error).message),
    );
    assert.deepEqual(f.captured.replaced, []);
    assert.deepEqual(f.captured.emails, []);
  }
  // Giữ đối tượng đang bị chế tài → được lưu.
  const kept = assessmentSetup({
    stored: storedFrom(scenario, 1),
    sanctions: {
      restrictions: [
        {
          supplierId: supplier1,
          sourceFacilityId: null,
          restrictionType: "ACCOUNT_LOCKED",
        },
      ],
      pendingActions: [],
    },
  });
  await kept.service.update(incidentId, scenario, officer);
  assert.equal(kept.captured.replaced.length, 1);

  for (const incidentStatus of ["UNDER_INSPECTION", "CLOSED"]) {
    const f = assessmentSetup({ incidentStatus });
    await assert.rejects(
      f.service.update(incidentId, scenario, officer),
      status(409),
    );
  }
  const legacy = assessmentSetup({ completedInspectionId: null });
  await assert.rejects(
    legacy.service.update(incidentId, scenario, officer),
    status(409),
  );
  const f = assessmentSetup();
  await assert.rejects(
    f.service.update(incidentId, scenario, board),
    status(403),
  );
  await assert.rejects(f.service.getOptions(incidentId, board), status(403));
  await assert.rejects(
    f.service.getOptions(incidentId, {
      ...officer,
      communeFoodSafetyUnitId: "a0000000-0000-4000-8000-000000000888",
    }),
    status(404),
  );
});

void test("options: scope with stored assessments; editable while UNDER_INSPECTION or INSPECTION_COMPLETED", async () => {
  const fresh = assessmentSetup({ incidentStatus: "UNDER_INSPECTION" });
  const options = await fresh.service.getOptions(incidentId, officer);
  assert.equal(options.editable, true);
  assert.equal(options.hasResult, false);
  assert.deepEqual(options.meals[0], {
    mealDate: DAY,
    schoolMealId: mealLunch,
    mealName: "Bữa trưa",
    kitchenFault: null,
    items: [
      {
        cookingBatchId: batch2,
        cookingBatchCode: "FP-CB-00002",
        dishId: dish2,
        dishName: "Canh cải",
        retainedSample: { id: sample2, status: "DISPOSED" },
        lots: [
          {
            ingredientLotId: lot2,
            ingredientName: "Rau cải",
            lotCode: "LOT-VEG-02",
          },
          {
            ingredientLotId: lot1,
            ingredientName: "Thịt heo",
            lotCode: "LOT-MEAT-01",
          },
        ],
        assessment: null,
      },
      {
        cookingBatchId: batch1,
        cookingBatchCode: "FP-CB-00001",
        dishId: dish1,
        dishName: "Thịt kho",
        retainedSample: { id: sample1, status: "STORED" },
        lots: [
          {
            ingredientLotId: lot1,
            ingredientName: "Thịt heo",
            lotCode: "LOT-MEAT-01",
          },
        ],
        assessment: null,
      },
    ],
  });
  const closed = assessmentSetup({
    incidentStatus: "CLOSED",
    stored: storedFrom(scenario, 3),
  });
  const done = await closed.service.getOptions(incidentId, officer);
  assert.equal(done.editable, false);
  assert.equal(done.hasResult, true);
  assert.deepEqual(done.meals[1].kitchenFault, { description: KITCHEN });
  assert.deepEqual(done.meals[0].items[0].assessment, {
    status: "HAS_ISSUE",
    ingredientLotIds: [lot1],
    description: ISSUE,
  });
});

void test("related schools (E15): linkedToIssue only after the result, linked schools first", () => {
  const makeItem = (
    id: string,
    schoolId: string,
    schoolName: string,
    supplierId: string,
    lotCode: string,
  ): RelatedSchoolDeliveryItemRow => ({
    id,
    ingredientId: `ing-${lotCode}`,
    ingredientNameSnapshot: lotCode,
    sourceFacilityId: null,
    sourceFacilityNameSnapshot: null,
    Ingredient: { name: lotCode },
    SourceFacility: null,
    Delivery: {
      id: `del-${id}`,
      schoolId,
      supplierId,
      receivedAt: new Date("2026-11-22T02:00:00.000Z"),
      arrivedAt: null,
      createdAt: NOW,
      School: { id: schoolId, name: schoolName, location: null },
      Supplier: { id: supplierId, name: supplierId },
    },
    ingredientLots: [
      {
        id: `lot-${id}`,
        lotCode,
        sourceFacilityId: null,
        SourceFacility: null,
      },
    ],
  });
  const seeds = [
    {
      lotCode: "LOT-MEAT-01",
      ingredientId: "ing-LOT-MEAT-01",
      supplierId: supplier1,
      sourceFacilityId: null,
      deliveryDate: DAY,
      selected: true,
    },
    {
      lotCode: "LOT-VEG-02",
      ingredientId: "ing-LOT-VEG-02",
      supplierId: supplier2,
      sourceFacilityId: null,
      deliveryDate: DAY,
      selected: false,
    },
  ];
  const candidates = [
    makeItem("1", "school-b", "Trường B", supplier2, "LOT-VEG-02"),
    makeItem("2", "school-c", "Trường C", supplier1, "LOT-MEAT-01"),
  ];
  const before = classifyRelatedSchools(schoolA, seeds, candidates);
  assert.deepEqual(
    before.map((item) => [item.schoolName, item.linkedToIssue]),
    [
      ["Trường B", false],
      ["Trường C", false],
    ],
  );
  const after = classifyRelatedSchools(schoolA, seeds, candidates, [], {
    hasResult: true,
  });
  assert.deepEqual(
    after.map((item) => [item.schoolName, item.linkedToIssue]),
    [
      ["Trường C", true],
      ["Trường B", false],
    ],
  );
});

void test("routes: options/edit need food_safety_inspection.manage, PUT body validated with field paths, food-trace uses the incident resource", async (context: TestContext) => {
  const calls: string[] = [];
  const service = {
    getOptions: () => {
      calls.push("options");
      return Promise.resolve({ editable: true, hasResult: false, meals: [] });
    },
    update: () => {
      calls.push("update");
      return Promise.resolve({ editable: true, hasResult: true, meals: [] });
    },
    getFoodTrace: () => {
      calls.push("food-trace");
      return Promise.resolve({ hasResult: false, meals: [] });
    },
  } as unknown as IncidentSampleAssessmentService;
  let actor = officer;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.auth = actor;
    next();
  });
  app.use(
    "/api/food-safety-incidents",
    createIncidentSampleAssessmentRouter(service, (_req, _res, next) => next()),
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
  const base = `http://127.0.0.1:${addr.port}/api/food-safety-incidents/${incidentId}`;

  const options = await fetch(`${base}/sample-assessment-options`);
  assert.equal(options.status, 200);
  assert.equal(options.headers.get("cache-control"), "private, no-store");
  const rejected = await fetch(`${base}/sample-assessments`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      sampleAssessments: [
        {
          cookingBatchId: batch1,
          dishId: dish1,
          status: "HAS_ISSUE",
          ingredientLotIds: [lot1],
        },
      ],
      mealAssessments: [],
    }),
  });
  assert.equal(rejected.status, 400);
  const body = (await rejected.json()) as {
    error: { fields: { field: string }[] };
  };
  assert.deepEqual(
    body.error.fields.map((item) => item.field),
    ["sampleAssessments.0.description"],
  );
  const updated = await fetch(`${base}/sample-assessments`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(allNoIssue),
  });
  assert.equal(updated.status, 200);
  assert.equal((await fetch(`${base}/food-trace`)).status, 200);
  assert.deepEqual(calls, ["options", "update", "food-trace"]);

  actor = board;
  assert.equal((await fetch(`${base}/sample-assessment-options`)).status, 403);
  assert.equal((await fetch(`${base}/food-trace`)).status, 200);
});
