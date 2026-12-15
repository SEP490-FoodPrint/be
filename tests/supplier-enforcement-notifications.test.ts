import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import {
  INITIAL_PERMISSIONS,
  INITIAL_ROLE_PERMISSIONS,
} from "../src/constants/permission-catalog";
import type { PrismaClient } from "../src/generated/prisma/client";
import { globalErrorHandler } from "../src/middlewares/error.middleware";
import type {
  OwnRestrictionRow,
  SupplierEnforcementRepository,
} from "../src/modules/supplier-enforcement/supplier-enforcement.repository";
import { createSupplierEnforcementRouter } from "../src/modules/supplier-enforcement/supplier-enforcement.routes";
import {
  createSupplierEnforcementService,
  renderSupplierEnforcementEmail,
  type SupplierEnforcementService,
} from "../src/modules/supplier-enforcement/supplier-enforcement.service";
import { validateOwnEnforcementListQuery } from "../src/modules/supplier-enforcement/supplier-enforcement.validation";
import type { AuthPrincipal } from "../src/types/auth";
import { HttpError } from "../src/utils/http-error";
import { RequestValidationError } from "../src/utils/request-validation";
import { listScopes } from "../src/utils/resource-access";
import { startHttp } from "./helpers/http";

// specs/supplier-enforcement-notifications: E21 (email nấc 2, 3, gỡ) và E23 (trang chế tài của NCC).
const NOW = new Date("2026-12-15T02:30:00.000Z");
const supplierId = "90000000-0000-4000-8000-000000000001";
const otherSupplierId = "90000000-0000-4000-8000-000000000002";
const sourceId = "90000000-0000-4000-8000-000000000003";
const VIEW_OWN = "supplier_enforcement.view_own";

const supplierAdmin: AuthPrincipal = {
  id: "90000000-0000-4000-8000-000000000010",
  username: "ncc-admin",
  fullName: "Quản trị NCC",
  roleId: "90000000-0000-4000-8000-000000000011",
  role: "INGREDIENT_SUPPLIER_ADMIN",
  orgType: "SUPPLIER",
  schoolId: null,
  supplierId,
  communeFoodSafetyUnitId: null,
  permissions: [VIEW_OWN],
};
const supplierStaff: AuthPrincipal = {
  ...supplierAdmin,
  id: "90000000-0000-4000-8000-000000000012",
  role: "INGREDIENT_SUPPLIER_STAFF",
};
const schoolBoard: AuthPrincipal = {
  ...supplierAdmin,
  id: "90000000-0000-4000-8000-000000000013",
  role: "SCHOOL_MANAGEMENT_BOARD",
  orgType: "SCHOOL",
  schoolId: "90000000-0000-4000-8000-000000000014",
  supplierId: null,
};
const officer: AuthPrincipal = {
  ...supplierAdmin,
  id: "90000000-0000-4000-8000-000000000015",
  role: "COMMUNE_FOOD_SAFETY_OFFICER",
  orgType: "AUTHORITY",
  supplierId: null,
  communeFoodSafetyUnitId: "90000000-0000-4000-8000-000000000016",
};
const systemAdmin: AuthPrincipal = {
  ...supplierAdmin,
  id: "90000000-0000-4000-8000-000000000017",
  role: "SYSTEM_ADMIN",
  orgType: "SYSTEM",
  supplierId: null,
};

const status = (code: number) => (error: unknown) =>
  error instanceof HttpError && error.statusCode === code;

void test("E23 catalog: view_own exists and is granted only to supplier admin and staff", () => {
  assert(INITIAL_PERMISSIONS.some((item) => item.code === VIEW_OWN));
  assert.deepEqual(
    INITIAL_ROLE_PERMISSIONS.filter(([, code]) => code === VIEW_OWN)
      .map(([role]) => role)
      .sort(),
    ["INGREDIENT_SUPPLIER_ADMIN", "INGREDIENT_SUPPLIER_STAFF"],
  );
});

void test("E21 email content for PAUSE_INTAKE, LOCK_ACCOUNT, RESTORE has decision, time, reason and no incident data", () => {
  const input = {
    recipientName: "Quản trị NCC",
    supplierName: "Công ty Thực phẩm An Khang",
    reason: "Kết quả kiểm tra phát hiện nguyên liệu không đạt chuẩn",
    effectiveAt: NOW,
  };
  const expected = {
    PAUSE_INTAKE: [/tạm dừng tiếp nhận đơn hàng/i, /lập và nhận đơn hàng mới/],
    LOCK_ACCOUNT: [/khóa tài khoản/i, /khóa và đăng xuất/],
    RESTORE: [/gỡ hạn chế/i, /hoạt động trở lại/],
  } as const;
  for (const actionType of [
    "PAUSE_INTAKE",
    "LOCK_ACCOUNT",
    "RESTORE",
  ] as const) {
    const mail = renderSupplierEnforcementEmail({ ...input, actionType });
    const [subject, body] = expected[actionType];
    assert.match(mail.subject, subject, actionType);
    assert.match(mail.text, body, actionType);
    assert.match(mail.text, /Kính gửi Quản trị NCC/);
    assert.match(mail.text, /Công ty Thực phẩm An Khang/);
    assert.match(mail.text, /nguyên liệu không đạt chuẩn/);
    // 02:30Z = 09:30 giờ Việt Nam.
    assert.match(mail.text, /09:30/);
    for (const content of [mail.subject, mail.text, mail.html]) {
      assert.doesNotMatch(content, /FP-IC/, actionType);
      assert.doesNotMatch(content, /sự cố|phiếu|trường học/i, actionType);
    }
  }
  const partial = renderSupplierEnforcementEmail({
    ...input,
    actionType: "RESTORE",
    stillRestricted: true,
  });
  assert.match(partial.text, /vẫn còn hạn chế khác/);
  assert.doesNotMatch(partial.text, /hoạt động trở lại/);
});

void test("E23 scope: supplier org only, supplierId from the principal, permission required", () => {
  const scope = listScopes["supplier-enforcement-own"];
  assert.deepEqual(scope(supplierAdmin), { supplierId });
  assert.deepEqual(scope(supplierStaff), { supplierId });
  for (const principal of [schoolBoard, officer, systemAdmin])
    assert.throws(() => scope(principal), status(403), principal.role);
  assert.throws(
    () => scope({ ...supplierAdmin, permissions: [] }),
    status(403),
  );
});

void test("E23 validation: page/limit defaults, ACTIVE|LIFTED filter, no supplierId", () => {
  assert.deepEqual(validateOwnEnforcementListQuery(undefined), {
    page: 1,
    limit: 20,
  });
  assert.deepEqual(
    validateOwnEnforcementListQuery({
      status: "LIFTED",
      page: "2",
      limit: "5",
    }),
    { status: "LIFTED", page: 2, limit: 5 },
  );
  for (const query of [
    { status: "PENDING" },
    { supplierId: otherSupplierId },
    { limit: "101" },
  ])
    assert.throws(
      () => validateOwnEnforcementListQuery(query),
      RequestValidationError,
    );
});

function restrictionRow(
  overrides: Partial<OwnRestrictionRow> = {},
): OwnRestrictionRow {
  return {
    id: "90000000-0000-4000-8000-000000000101",
    restrictionType: "PAUSE_INTAKE",
    isActive: true,
    activatedAt: NOW,
    liftedAt: null,
    Supplier: { id: supplierId, name: "NCC An Khang" },
    SourceFacility: null,
    SourceAction: {
      id: "90000000-0000-4000-8000-000000000201",
      requestReason: "Nguyên liệu không đạt chuẩn",
    },
    ...overrides,
  };
}

function harness(rows: OwnRestrictionRow[]) {
  const calls: {
    scope: unknown;
    status: string | undefined;
    page: { skip: number; take: number };
  }[] = [];
  const repository = {
    listOwnRestrictions: (
      _db: unknown,
      scope: unknown,
      filter: string | undefined,
      page: { skip: number; take: number },
    ) => {
      calls.push({ scope, status: filter, page });
      return Promise.resolve(rows.slice(0, page.take));
    },
  } as unknown as SupplierEnforcementRepository;
  const service = createSupplierEnforcementService(
    repository,
    () => Promise.resolve({} as PrismaClient),
    () => NOW,
    () => Promise.resolve(),
  );
  return { service, calls };
}

void test("E23 listMine: scope from principal, one item per applied decision, allowlisted fields only", async () => {
  const lifted = new Date("2026-12-20T03:00:00.000Z");
  const rows = [
    restrictionRow({
      restrictionType: "SOURCE_SUSPENDED",
      SourceFacility: {
        id: sourceId,
        name: "Trang trại Minh Tâm",
        facilityCode: "SF-001",
      },
      SourceAction: {
        id: "90000000-0000-4000-8000-000000000202",
        requestReason: "Mẫu rau vượt ngưỡng",
      },
    }),
    restrictionRow({
      restrictionType: "ACCOUNT_LOCKED",
      isActive: false,
      liftedAt: lifted,
      SourceAction: {
        id: "90000000-0000-4000-8000-000000000203",
        requestReason: "Tái phạm",
      },
    }),
    restrictionRow(),
  ];
  const h = harness(rows);
  const page = await h.service.listMine(
    validateOwnEnforcementListQuery({ limit: "2" }),
    supplierAdmin,
  );
  assert.deepEqual(h.calls, [
    {
      scope: { supplierId },
      status: undefined,
      page: { skip: 0, take: 3 },
    },
  ]);
  assert.deepEqual(page.pagination, { page: 1, limit: 2, hasNext: true });
  assert.deepEqual(page.items, [
    {
      id: "90000000-0000-4000-8000-000000000202",
      actionType: "SUSPEND_SOURCE",
      target: {
        type: "SOURCE_FACILITY",
        id: sourceId,
        name: "Trang trại Minh Tâm",
        facilityCode: "SF-001",
      },
      reason: "Mẫu rau vượt ngưỡng",
      effectiveAt: NOW.toISOString(),
      liftedAt: null,
      status: "ACTIVE",
    },
    {
      id: "90000000-0000-4000-8000-000000000203",
      actionType: "LOCK_ACCOUNT",
      target: {
        type: "SUPPLIER",
        id: supplierId,
        name: "NCC An Khang",
        facilityCode: null,
      },
      reason: "Tái phạm",
      effectiveAt: NOW.toISOString(),
      liftedAt: lifted.toISOString(),
      status: "LIFTED",
    },
  ]);
  const forbidden =
    /incident|code|evidence|inspection|requested|decided|approver|requester|executionNote|decisionNote/i;
  for (const item of page.items) {
    assert.deepEqual(Object.keys(item).sort(), [
      "actionType",
      "effectiveAt",
      "id",
      "liftedAt",
      "reason",
      "status",
      "target",
    ]);
    assert.deepEqual(Object.keys(item.target).sort(), [
      "facilityCode",
      "id",
      "name",
      "type",
    ]);
    for (const key of Object.keys(item)) assert.doesNotMatch(key, forbidden);
  }

  // Lọc trạng thái được chuyển xuống repository; phạm vi không đổi theo query.
  const filtered = harness([restrictionRow()]);
  const active = await filtered.service.listMine(
    validateOwnEnforcementListQuery({ status: "ACTIVE", page: "3" }),
    supplierStaff,
  );
  assert.deepEqual(filtered.calls[0], {
    scope: { supplierId },
    status: "ACTIVE",
    page: { skip: 40, take: 21 },
  });
  assert.equal(active.pagination.hasNext, false);

  for (const principal of [schoolBoard, officer, systemAdmin])
    await assert.rejects(
      harness([]).service.listMine(
        validateOwnEnforcementListQuery({}),
        principal,
      ),
      status(403),
    );
});

void test("E23 HTTP: GET /mine is routed before /:actionId and blocks non-supplier before the service", async (context) => {
  let actor: AuthPrincipal = supplierAdmin;
  const seen: { query: unknown; principal: AuthPrincipal }[] = [];
  const service = {
    listMine: (query: unknown, principal: AuthPrincipal) => {
      seen.push({ query, principal });
      return Promise.resolve({
        items: [],
        pagination: { page: 1, limit: 20, hasNext: false },
      });
    },
  } as unknown as SupplierEnforcementService;
  const app = express();
  app.use(
    "/api/supplier-enforcement-actions",
    createSupplierEnforcementRouter(service, (req, _res, next) => {
      req.auth = actor;
      next();
    }),
  );
  app.use(globalErrorHandler);
  const http = await startHttp(app);
  context.after(() => http.close());

  const ok = await http.request(
    "/api/supplier-enforcement-actions/mine?status=ACTIVE",
  );
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(ok.body, {
    success: true,
    statusCode: 200,
    message: "Lấy danh sách quyết định chế tài thành công",
    data: { items: [], pagination: { page: 1, limit: 20, hasNext: false } },
  });
  assert.deepEqual(seen, [
    {
      query: { page: 1, limit: 20, status: "ACTIVE" },
      principal: supplierAdmin,
    },
  ]);

  const invalid = await http.request(
    `/api/supplier-enforcement-actions/mine?supplierId=${otherSupplierId}`,
  );
  assert.equal(invalid.status, 400);

  for (const principal of [schoolBoard, officer, systemAdmin]) {
    actor = principal;
    const denied = await http.request("/api/supplier-enforcement-actions/mine");
    assert.equal(denied.status, 403, principal.role);
  }
  assert.equal(seen.length, 1);
});
