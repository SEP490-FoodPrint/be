import assert from "node:assert/strict";
import { test } from "node:test";
import type { AuthPrincipal } from "../src/types/auth";
import { getSchoolOverview } from "../src/modules/school-overview/school-overview.service";
import type { getPrisma } from "../src/utils/database";

const principal: AuthPrincipal = {
  id: "user",
  username: "board",
  fullName: "Board",
  roleId: "role",
  role: "SCHOOL_MANAGEMENT_BOARD",
  orgType: "SCHOOL",
  schoolId: "own-school",
  supplierId: null,
  communeFoodSafetyUnitId: null,
  permissions: [
    "dashboard.view",
    "menu.view",
    "meal_complaint.view",
    "supplier_relationship.manage",
    "food_safety_incident.view",
    "record_correction.approve",
  ],
};

void test("overview rejects missing permission and non-school identities before DB access", async () => {
  const connect = (): ReturnType<typeof getPrisma> =>
    Promise.reject(new Error("Database must not be accessed"));
  await assert.rejects(
    getSchoolOverview({ ...principal, permissions: [] }, connect),
    { statusCode: 403 },
  );
  await assert.rejects(
    getSchoolOverview({ ...principal, schoolId: null }, connect),
    { statusCode: 403 },
  );
  await assert.rejects(
    getSchoolOverview({ ...principal, orgType: "SYSTEM" }, connect),
    { statusCode: 403 },
  );
});

function fixture() {
  const queries: Record<string, unknown>[] = [];
  const read =
    (table: string, value: unknown) => (query: Record<string, unknown>) => {
      queries.push({ table, ...query });
      return Promise.resolve(value);
    };
  const db = {
    school: {
      findUniqueOrThrow: read("school", { id: "own-school", name: "School" }),
    },
    weeklyMenu: {
      findMany: read("menus", [{ id: "menu", status: "PENDING_APPROVAL" }]),
    },
    mealComplaint: {
      findMany: read(
        "complaints",
        Array.from({ length: 3 }, () => ({
          complaintType: "OTHER",
          Complaint: { status: "NEW" },
        })),
      ),
    },
    schoolSupplierRelationship: {
      groupBy: read("suppliers", [{ status: "ACTIVE", _count: { _all: 2 } }]),
    },
    foodSafetyIncident: { findMany: read("incidents", [{ id: "incident" }]) },
    recordCorrection: {
      groupBy: read("corrections", [
        {
          kind: "RETAINED_SAMPLE",
          status: "PENDING",
          _count: { _all: 2 },
          _min: { requestedAt: new Date("2026-12-01T00:00:00.000Z") },
        },
      ]),
    },
    $transaction: (operations: Promise<unknown>[]) => Promise.all(operations),
  } as unknown as Awaited<ReturnType<typeof getPrisma>>;
  return { queries, connect: () => Promise.resolve(db) };
}

void test("overview scopes every data source to the authenticated school and serializes counts", async () => {
  const { queries, connect } = fixture();
  const result = await getSchoolOverview(principal, connect);
  assert.equal(queries.length, 6);
  for (const query of queries) {
    if (query.table === "school")
      assert.deepEqual(query.where, { id: "own-school" });
    else if (query.table === "corrections")
      assert.deepEqual(query.where, {
        schoolId: "own-school",
        status: "PENDING",
      });
    else if (query.table === "complaints")
      assert.deepEqual(query.where, { schoolId: "own-school" });
    else assert.deepEqual(query.where, { schoolId: "own-school" });
  }
  assert.deepEqual(result.complaints, [
    { status: "NEW", type: "OTHER", count: 3 },
  ]);
  assert.deepEqual(result.suppliers, [{ status: "ACTIVE", count: 2 }]);
  assert.deepEqual(result.corrections, {
    byStatus: { PENDING: 2, APPROVED: 0, REJECTED: 0, WITHDRAWN: 0 },
    pendingByKind: {
      DELIVERY_DECLARATION: 0,
      DELIVERY_INSPECTION: 0,
      RETAINED_SAMPLE: 2,
      MEAL_DISTRIBUTION: 0,
    },
    oldestPendingAt: "2026-12-01T00:00:00.000Z",
  });
});

void test("dashboard permission alone cannot disclose another business module", async () => {
  const { queries, connect } = fixture();
  const result = await getSchoolOverview(
    { ...principal, permissions: ["dashboard.view"] },
    connect,
  );
  assert.equal(result.menus, null);
  assert.equal(result.complaints, null);
  assert.equal(result.suppliers, null);
  assert.equal(result.incidents, null);
  assert.equal(result.corrections, null);
  assert.equal(result.system, null);
  for (const query of queries.filter((query) => query.table !== "school")) {
    assert.deepEqual((query.where as { id: unknown }).id, { in: [] });
  }
});

void test("school administration receives system overview scoped to schoolId without business module leaks", async () => {
  const queries: Record<string, unknown>[] = [];
  const read =
    (table: string, value: unknown) => (query: Record<string, unknown>) => {
      queries.push({ table, ...query });
      return Promise.resolve(value);
    };
  const db = {
    school: {
      findUniqueOrThrow: read("school", { id: "own-school", name: "Trường A" }),
      findUnique: read("schoolProfile", {
        code: "TH-A",
        email: "a@school.vn",
        phone: "0901234567",
        address: "Hà Nội",
        boardingScale: "800 học sinh",
        status: "ACTIVE",
        cookingMode: "SEPARATE_BY_LOT",
        batch1OrderMode: "WEEKLY_AUTO",
        supplyAutoSend: true,
        dryStockMinShelfDays: 7,
      }),
    },
    weeklyMenu: { findMany: read("menus", []) },
    mealComplaint: { findMany: read("complaints", []) },
    schoolSupplierRelationship: { groupBy: read("suppliers", []) },
    foodSafetyIncident: { findMany: read("incidents", []) },
    recordCorrection: { groupBy: read("corrections", []) },
    user: {
      findMany: read("users", [
        { status: "ACTIVE", roleCode: "SCHOOL_MANAGEMENT_BOARD" },
        { status: "ACTIVE", roleCode: "HOMEROOM_TEACHER" },
        { status: "LOCKED", roleCode: "HOMEROOM_TEACHER" },
      ]),
    },
    schoolGrade: { count: read("grades", 5) },
    class: {
      aggregate: read("classes", {
        _count: { _all: 12 },
        _sum: { registeredMealPortions: 480 },
      }),
    },
    schoolMeal: { count: read("meals", 3) },
    schoolAcademicYear: {
      findFirst: read("academicYear", {
        academicYear: "2026-2027",
        startDate: new Date("2026-09-05T00:00:00.000Z"),
        endDate: new Date("2027-05-31T00:00:00.000Z"),
      }),
    },
    schoolProcessWindow: { count: read("windows", 6) },
    auditLog: { count: read("auditLogs", 14) },
    $transaction: (operations: Promise<unknown>[]) => Promise.all(operations),
  } as unknown as Awaited<ReturnType<typeof getPrisma>>;

  const adminPrincipal: AuthPrincipal = {
    ...principal,
    username: "school-admin",
    role: "SCHOOL_ADMINISTRATION",
    permissions: [
      "dashboard.view",
      "school.manage",
      "school_user.manage",
      "school_time_windows.view",
      "audit_log.view",
      "school_blockchain_policy.view",
    ],
  };

  const result = await getSchoolOverview(adminPrincipal, () =>
    Promise.resolve(db),
  );
  assert.equal(result.menus, null);
  assert.equal(result.complaints, null);
  assert.equal(result.suppliers, null);
  assert.equal(result.incidents, null);
  assert.equal(result.corrections, null);
  assert.deepEqual(result.system?.accounts, {
    total: 3,
    active: 2,
    locked: 1,
    unverified: 0,
    byRole: [
      { roleCode: "SCHOOL_MANAGEMENT_BOARD", count: 1 },
      { roleCode: "HOMEROOM_TEACHER", count: 2 },
    ],
  });
  assert.deepEqual(result.system?.structure, {
    gradeCount: 5,
    classCount: 12,
    registeredPortions: 480,
    activeMealCount: 3,
    configuredWindows: 6,
    academicYear: {
      academicYear: "2026-2027",
      startDate: "2026-09-05",
      endDate: "2027-05-31",
    },
  });
  assert.equal(result.system?.audit7dCount, 14);
});
