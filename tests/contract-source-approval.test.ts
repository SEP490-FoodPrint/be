import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";
import type { Prisma, PrismaClient } from "../src/generated/prisma/client";
import { ORG_TYPES, ROLES } from "../src/constants/roles";
import type { AuthPrincipal } from "../src/types/auth";
import { globalErrorHandler } from "../src/middlewares/error.middleware";
import { HttpError } from "../src/utils/http-error";
import { RequestValidationError } from "../src/utils/request-validation";
import { contractPayload } from "../src/modules/supplier-onboarding/supplier-onboarding.validation";
import {
  assertContractSourceManager,
  contractDto,
  createContractSourceService,
} from "../src/modules/supplier-onboarding/supplier-onboarding.service";
import type { ContractSourceRepository } from "../src/modules/supplier-onboarding/supplier-onboarding.repository";
import { createContractSourceRequestRouter } from "../src/modules/contract-source-request/contract-source-request.routes";
import { createContractSourceRequestService } from "../src/modules/contract-source-request/contract-source-request.service";
import type {
  ContractSourceRequestRepository,
  ContractSourceRequestRow,
} from "../src/modules/contract-source-request/contract-source-request.repository";
import { startHttp } from "./helpers/http";

const uid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const SCHOOL_A = uid(10);
const SCHOOL_B = uid(11);
const SUPPLIER_A = uid(20);
const SUPPLIER_B = uid(21);
const CONTRACT_ID = uid(30);
const INGREDIENT_ID = uid(40);
const FACILITY_1 = uid(50);
const FACILITY_2 = uid(51);
const REQUEST_ID = uid(60);

const boardA: AuthPrincipal = {
  id: uid(100),
  username: "bgh-a",
  fullName: "Hiệu trưởng A",
  roleId: uid(200),
  role: ROLES.SCHOOL_MANAGEMENT_BOARD,
  orgType: ORG_TYPES.SCHOOL,
  schoolId: SCHOOL_A,
  supplierId: null,
  communeFoodSafetyUnitId: null,
  permissions: ["contract_source.approve", "supplier_relationship.manage"],
};

const boardB: AuthPrincipal = {
  ...boardA,
  id: uid(101),
  username: "bgh-b",
  fullName: "Hiệu trưởng B",
  schoolId: SCHOOL_B,
};

const schoolStaffA: AuthPrincipal = {
  ...boardA,
  id: uid(102),
  username: "nv-a",
  fullName: "Hành chính A",
  role: ROLES.SCHOOL_ADMINISTRATION,
  permissions: ["supplier_relationship.manage"],
};

const supplierAdminA: AuthPrincipal = {
  id: uid(103),
  username: "ncc-a",
  fullName: "Quản trị NCC A",
  roleId: uid(203),
  role: ROLES.INGREDIENT_SUPPLIER_ADMIN,
  orgType: ORG_TYPES.SUPPLIER,
  schoolId: null,
  supplierId: SUPPLIER_A,
  communeFoodSafetyUnitId: null,
  permissions: ["contract_source.request", "supplier_relationship.view"],
};

const supplierAdminB: AuthPrincipal = {
  ...supplierAdminA,
  id: uid(104),
  username: "ncc-b",
  fullName: "Quản trị NCC B",
  supplierId: SUPPLIER_B,
};

const supplierStaffA: AuthPrincipal = {
  ...supplierAdminA,
  id: uid(105),
  username: "ncc-staff-a",
  fullName: "Nhân viên NCC A",
  role: ROLES.INGREDIENT_SUPPLIER_STAFF,
  permissions: ["contract_source.request", "supplier_relationship.view"],
};

function makeTxDb(suspendedIds: Set<string> = new Set()) {
  const tx = {
    supplierRestriction: {
      findMany: (args: { where: { sourceFacilityId?: { in?: string[] } } }) => {
        const ids = args.where.sourceFacilityId?.in ?? [];
        return Promise.resolve(
          ids
            .filter((id) => suspendedIds.has(id))
            .map((sourceFacilityId) => ({
              sourceFacilityId,
              SourceFacility: {
                name: "Trang trại bị đình chỉ",
                facilityCode: "FP-SF-00099",
              },
            })),
        );
      },
    },
  } as unknown as Prisma.TransactionClient;

  const db = {
    ...tx,
    $transaction: async <T>(
      fn: (client: Prisma.TransactionClient) => Promise<T>,
    ) => fn(tx),
  } as unknown as PrismaClient;

  return { db, tx };
}

void test("contractPayload accepts deduplicated sourceFacilityIds and preserves undefined when omitted", () => {
  const created = contractPayload(
    {
      supplierId: SUPPLIER_A,
      number: "HD-2026-01",
      items: [
        {
          ingredientId: INGREDIENT_ID,
          handlingType: "DIRECT_USE",
          sourceFacilityIds: [FACILITY_1, FACILITY_1, FACILITY_2],
        },
      ],
    },
    true,
  );
  assert.deepEqual(created.items[0].sourceFacilityIds, [
    FACILITY_1,
    FACILITY_2,
  ]);

  const updatedWithoutSources = contractPayload(
    {
      revision: 1,
      number: "HD-2026-01",
      items: [
        {
          ingredientId: INGREDIENT_ID,
          handlingType: "DIRECT_USE",
        },
      ],
    },
    false,
  );
  assert.equal(updatedWithoutSources.items[0].sourceFacilityIds, undefined);

  assert.throws(
    () =>
      contractPayload(
        {
          supplierId: SUPPLIER_A,
          items: [
            {
              ingredientId: INGREDIENT_ID,
              handlingType: "DIRECT_USE",
              sourceFacilityIds: ["not-a-uuid"],
            },
          ],
        },
        true,
      ),
    RequestValidationError,
  );
});

void test("contractDto projects approvedSources, suspended flag, and missingApprovedSources", () => {
  const now = new Date("2026-12-13T03:00:00.000Z");
  const baseContract = {
    id: CONTRACT_ID,
    schoolId: SCHOOL_A,
    supplierId: SUPPLIER_A,
    relationshipId: null,
    number: "HD-01",
    signedOn: now,
    startsOn: now,
    endsOn: new Date("2027-12-13T00:00:00.000Z"),
    scopeNote: "Cung cấp rau củ",
    certificationId: null,
    exemptionNote: "Đủ hồ sơ",
    status: "ACTIVE",
    revision: 1,
    snapshot: null,
    createdByUserId: boardA.id,
    activatedByUserId: boardA.id,
    activatedAt: now,
    closedAt: null,
    closeReason: null,
    createdAt: now,
    updatedAt: now,
    documents: [],
    certification: null,
    createdBy: { fullName: "Hiệu trưởng A" },
    activatedBy: { fullName: "Hiệu trưởng A" },
    items: [
      {
        contractId: CONTRACT_ID,
        ingredientId: INGREDIENT_ID,
        handlingType: "DIRECT_USE" as const,
        dryStockKind: null,
        ingredient: {
          id: INGREDIENT_ID,
          name: "Rau cải",
          ingredientCategory: { categoryName: "Rau củ" },
          defaultUnit: "kg",
          status: "ACTIVE" as const,
        },
        approvedSources: [
          {
            id: uid(70),
            sourceFacilityId: FACILITY_1,
            origin: "CONTRACT_CREATION" as const,
            approvedAt: now,
            sourceFacility: {
              name: "Nông trại Xanh",
              facilityCode: "FP-SF-00001",
              address: "Đông Anh, Hà Nội",
            },
          },
        ],
      },
      {
        contractId: CONTRACT_ID,
        ingredientId: uid(41),
        handlingType: "DIRECT_USE" as const,
        dryStockKind: null,
        ingredient: {
          id: uid(41),
          name: "Thịt lợn",
          ingredientCategory: { categoryName: "Thịt" },
          defaultUnit: "kg",
          status: "ACTIVE" as const,
        },
        approvedSources: [],
      },
    ],
  };

  const dto = contractDto(baseContract, new Set([FACILITY_1]));
  assert.equal(dto.missingApprovedSources, true);
  assert.equal(dto.items[0].missingApprovedSources, false);
  assert.equal(dto.items[0].approvedSources.length, 1);
  assert.deepEqual(dto.items[0].approvedSources[0], {
    id: uid(70),
    sourceFacilityId: FACILITY_1,
    name: "Nông trại Xanh",
    facilityCode: "FP-SF-00001",
    address: "Đông Anh, Hà Nội",
    suspended: true,
    origin: "CONTRACT_CREATION",
    approvedAt: now.toISOString(),
  });
  assert.equal(dto.items[1].missingApprovedSources, true);
  assert.deepEqual(dto.items[1].approvedSources, []);
});

void test("BGH direct add and remove contract item sources enforce role, status, suspension, duplicate and removal", async () => {
  assert.throws(
    () => assertContractSourceManager(schoolStaffA),
    (err: unknown) => {
      assert(err instanceof HttpError);
      assert.equal(err.statusCode, 403);
      return true;
    },
  );
  assert.throws(
    () => assertContractSourceManager(supplierAdminA),
    (err: unknown) => {
      assert(err instanceof HttpError);
      assert.equal(err.statusCode, 403);
      return true;
    },
  );
  assert.equal(assertContractSourceManager(boardA), SCHOOL_A);

  const approvedSet = new Set<string>();
  const suspendedIds = new Set<string>([FACILITY_2]);
  const { db } = makeTxDb(suspendedIds);
  let contractStatus = "ACTIVE";

  const mockRepo: ContractSourceRepository = {
    findActiveVisibleSourceFacilities: () => Promise.resolve([]),
    findSourceFacilityById: (_tx, id) => {
      if (id === FACILITY_1) {
        return Promise.resolve({
          id: FACILITY_1,
          supplierId: SUPPLIER_A,
          name: "Trang trại 1",
          facilityCode: "FP-SF-00001",
          address: "Hà Nội",
          status: "ACTIVE" as const,
          isVisible: true,
        });
      }
      if (id === FACILITY_2) {
        return Promise.resolve({
          id: FACILITY_2,
          supplierId: SUPPLIER_A,
          name: "Trang trại 2",
          facilityCode: "FP-SF-00002",
          address: "Hà Nội",
          status: "ACTIVE" as const,
          isVisible: true,
        });
      }
      return Promise.resolve(null);
    },
    findContractForSourceMutation: (_tx, id, schoolId) => {
      if (id !== CONTRACT_ID || schoolId !== SCHOOL_A)
        return Promise.resolve(null);
      return Promise.resolve({
        id: CONTRACT_ID,
        schoolId: SCHOOL_A,
        supplierId: SUPPLIER_A,
        status: contractStatus,
      });
    },
    findContractItem: (_tx, cId, ingId) =>
      cId === CONTRACT_ID && ingId === INGREDIENT_ID
        ? Promise.resolve({ contractId: cId, ingredientId: ingId })
        : Promise.resolve(null),
    findItemSource: (_tx, cId, ingId, sfId) =>
      approvedSet.has(`${cId}:${ingId}:${sfId}`)
        ? Promise.resolve({ id: uid(71) })
        : Promise.resolve(null),
    createItemSource: (_tx, data) => {
      approvedSet.add(
        `${data.contractId}:${data.ingredientId}:${data.sourceFacilityId}`,
      );
      return Promise.resolve({
        id: uid(71),
        sourceFacilityId: data.sourceFacilityId,
        origin: data.origin,
        approvedAt: data.approvedAt,
        sourceFacility: {
          name: "Trang trại 1",
          facilityCode: "FP-SF-00001",
          address: "Hà Nội",
        },
      });
    },
    deleteItemSource: (_tx, cId, ingId, sfId) => {
      const key = `${cId}:${ingId}:${sfId}`;
      const existed = approvedSet.delete(key);
      return Promise.resolve(existed ? 1 : 0);
    },
    syncDraftItemsAndSources: () => Promise.resolve(),
  };

  const service = createContractSourceService({
    repository: mockRepo,
    connect: () => Promise.resolve(db),
    loadActor: (userId) =>
      Promise.resolve(userId === boardA.id ? boardA : boardB),
    lockParents: () => Promise.resolve(),
    lockPair: () => Promise.resolve(),
    now: () => new Date("2026-12-13T04:00:00.000Z"),
  });

  // Suspended facility -> 409
  await assert.rejects(
    () =>
      service.addContractItemSource(
        boardA,
        { id: CONTRACT_ID, ingredientId: INGREDIENT_ID },
        { sourceFacilityId: FACILITY_2 },
      ),
    (err: unknown) => {
      assert(err instanceof HttpError);
      assert.equal(err.statusCode, 409);
      assert.match(err.message, /đình chỉ/);
      return true;
    },
  );

  // Valid add -> SCHOOL_ADDED
  const added = await service.addContractItemSource(
    boardA,
    { id: CONTRACT_ID, ingredientId: INGREDIENT_ID },
    { sourceFacilityId: FACILITY_1 },
  );
  assert.equal(added.origin, "SCHOOL_ADDED");
  assert.equal(added.sourceFacilityId, FACILITY_1);
  assert.equal(added.suspended, false);

  // Duplicate add -> 409
  await assert.rejects(
    () =>
      service.addContractItemSource(
        boardA,
        { id: CONTRACT_ID, ingredientId: INGREDIENT_ID },
        { sourceFacilityId: FACILITY_1 },
      ),
    (err: unknown) => {
      assert(err instanceof HttpError);
      assert.equal(err.statusCode, 409);
      return true;
    },
  );

  // Cross-school attempt -> 404
  await assert.rejects(
    () =>
      service.removeContractItemSource(boardB, {
        id: CONTRACT_ID,
        ingredientId: INGREDIENT_ID,
        sourceFacilityId: FACILITY_1,
      }),
    (err: unknown) => {
      assert(err instanceof HttpError);
      assert.equal(err.statusCode, 404);
      return true;
    },
  );

  // Remove existing -> success
  const removed = await service.removeContractItemSource(boardA, {
    id: CONTRACT_ID,
    ingredientId: INGREDIENT_ID,
    sourceFacilityId: FACILITY_1,
  });
  assert.deepEqual(removed, {
    removed: true,
    contractId: CONTRACT_ID,
    ingredientId: INGREDIENT_ID,
    sourceFacilityId: FACILITY_1,
  });

  // Remove again -> 404
  await assert.rejects(
    () =>
      service.removeContractItemSource(boardA, {
        id: CONTRACT_ID,
        ingredientId: INGREDIENT_ID,
        sourceFacilityId: FACILITY_1,
      }),
    (err: unknown) => {
      assert(err instanceof HttpError);
      assert.equal(err.statusCode, 404);
      return true;
    },
  );

  // Closed contract -> 409
  contractStatus = "CLOSED";
  await assert.rejects(
    () =>
      service.addContractItemSource(
        boardA,
        { id: CONTRACT_ID, ingredientId: INGREDIENT_ID },
        { sourceFacilityId: FACILITY_1 },
      ),
    (err: unknown) => {
      assert(err instanceof HttpError);
      assert.equal(err.statusCode, 409);
      return true;
    },
  );
});

void test("contract-source-request full lifecycle over HTTP: create FP-CS-NNNNN, list, approve, reject, cancel and tenant isolation", async (t) => {
  const suspendedIds = new Set<string>();
  const { db } = makeTxDb(suspendedIds);
  const approvedSources = new Set<string>();
  const store = new Map<string, ContractSourceRequestRow>();
  let seq = 0;

  function makeRow(
    overrides: Partial<ContractSourceRequestRow> & {
      id: string;
      code: string;
      sourceFacilityId: string;
    },
  ): ContractSourceRequestRow {
    const now = new Date("2026-12-13T05:00:00.000Z");
    return {
      contractId: CONTRACT_ID,
      ingredientId: INGREDIENT_ID,
      status: "PENDING",
      note: "Bổ sung trang trại mới",
      requestedAt: now,
      decidedAt: null,
      decisionNote: null,
      requestedBy: { fullName: supplierAdminA.fullName },
      decidedBy: null,
      sourceFacility: {
        name:
          overrides.sourceFacilityId === FACILITY_1
            ? "Trang trại 1"
            : "Trang trại 2",
        facilityCode:
          overrides.sourceFacilityId === FACILITY_1
            ? "FP-SF-00001"
            : "FP-SF-00002",
        status: "ACTIVE",
        isVisible: true,
      },
      contractItem: {
        ingredient: { name: "Rau cải ngọt" },
        contract: {
          number: "HD-2026-01",
          status: "ACTIVE",
          schoolId: SCHOOL_A,
          supplierId: SUPPLIER_A,
          school: { name: "Trường Tiểu học A" },
          supplier: { name: "NCC An Phát" },
        },
      },
      ...overrides,
    };
  }

  let lastListCommand: unknown = null;
  const mockRepo: ContractSourceRequestRepository = {
    connect: () => Promise.resolve(db),
    list: (_db, command) => {
      lastListCommand = command;
      const items = [...store.values()].filter((row) => {
        if (command.status && row.status !== command.status) return false;
        if (command.contractId && row.contractId !== command.contractId)
          return false;
        return true;
      });
      return Promise.resolve(
        items.slice(command.skip, command.skip + command.take),
      );
    },
    findContractItemForRequest: (_tx, cId, ingId) =>
      cId === CONTRACT_ID && ingId === INGREDIENT_ID
        ? Promise.resolve({
            contractId: cId,
            ingredientId: ingId,
            contract: {
              id: cId,
              schoolId: SCHOOL_A,
              supplierId: SUPPLIER_A,
              status: "ACTIVE",
            },
          })
        : Promise.resolve(null),
    findSourceFacility: (_tx, sfId) =>
      sfId === FACILITY_1 || sfId === FACILITY_2
        ? Promise.resolve({
            id: sfId,
            supplierId: SUPPLIER_A,
            status: "ACTIVE" as const,
            isVisible: true,
          })
        : Promise.resolve(null),
    hasApprovedSource: (_tx, cId, ingId, sfId) =>
      Promise.resolve(approvedSources.has(`${cId}:${ingId}:${sfId}`)),
    hasPendingRequest: (_tx, cId, ingId, sfId) =>
      Promise.resolve(
        [...store.values()].some(
          (r) =>
            r.contractId === cId &&
            r.ingredientId === ingId &&
            r.sourceFacilityId === sfId &&
            r.status === "PENDING",
        ),
      ),
    allocateCode: () => {
      seq += 1;
      return Promise.resolve(`FP-CS-${String(10000 + seq).padStart(5, "0")}`);
    },
    create: (_tx, data) => {
      const id = seq === 1 ? REQUEST_ID : uid(60 + seq);
      const row = makeRow({
        id,
        code: data.code,
        sourceFacilityId: data.sourceFacilityId,
        note: data.note,
        requestedAt: data.requestedAt,
      });
      store.set(id, row);
      return Promise.resolve(row);
    },
    lockRequest: () => Promise.resolve(),
    findById: (_tx, id) => Promise.resolve(store.get(id) ?? null),
    updateStatus: (_tx, id, data) => {
      const current = store.get(id)!;
      const next: ContractSourceRequestRow = {
        ...current,
        status: data.status,
        decidedAt: data.decidedAt ?? null,
        decisionNote: data.decisionNote ?? current.decisionNote,
        decidedBy: data.decidedByUserId ? { fullName: boardA.fullName } : null,
      };
      store.set(id, next);
      return Promise.resolve(next);
    },
    upsertApprovedSource: (_tx, data) => {
      approvedSources.add(
        `${data.contractId}:${data.ingredientId}:${data.sourceFacilityId}`,
      );
      return Promise.resolve({ id: uid(900) });
    },
  };

  let currentActor: AuthPrincipal = supplierAdminA;
  const service = createContractSourceRequestService({
    repository: mockRepo,
    loadActor: () => Promise.resolve(currentActor),
    now: () => new Date("2026-12-13T05:00:00.000Z"),
  });

  const app = express();
  app.use(express.json());
  app.use(
    "/api/contract-source-requests",
    createContractSourceRequestRouter(service, (req, _res, next) => {
      req.auth = currentActor;
      next();
    }),
  );
  app.use(globalErrorHandler);
  const http = await startHttp(app);
  t.after(() => http.close());

  const postJson = (path: string, body?: unknown) =>
    http.request(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });

  // 1. Strict validation rejects unknown fields
  const badCreate = await postJson("/api/contract-source-requests", {
    contractId: CONTRACT_ID,
    ingredientId: INGREDIENT_ID,
    sourceFacilityId: FACILITY_1,
    extraField: "hack",
  });
  assert.equal(badCreate.status, 400);

  // 2. Supplier creates request -> 201 with FP-CS-NNNNN
  const createdRes = await postJson("/api/contract-source-requests", {
    contractId: CONTRACT_ID,
    ingredientId: INGREDIENT_ID,
    sourceFacilityId: FACILITY_1,
    note: "Cần thêm nguồn dự phòng",
  });
  assert.equal(createdRes.status, 201);
  const createdData = (createdRes.body as { data: Record<string, unknown> })
    .data;
  assert.match(String(createdData.code), /^FP-CS-\d{5}$/);
  assert.equal(createdData.status, "PENDING");
  assert.equal(createdData.sourceFacilityId, FACILITY_1);
  assert.equal(createdData.sourceSuspended, false);

  // 3. Duplicate pending request -> 409
  const dupRes = await postJson("/api/contract-source-requests", {
    contractId: CONTRACT_ID,
    ingredientId: INGREDIENT_ID,
    sourceFacilityId: FACILITY_1,
  });
  assert.equal(dupRes.status, 409);

  // 4. Suspended source blocked at creation -> 409
  suspendedIds.add(FACILITY_2);
  const suspendedCreateRes = await postJson("/api/contract-source-requests", {
    contractId: CONTRACT_ID,
    ingredientId: INGREDIENT_ID,
    sourceFacilityId: FACILITY_2,
  });
  assert.equal(suspendedCreateRes.status, 409);
  suspendedIds.delete(FACILITY_2);

  // 5. Foreign school cannot approve -> 404
  currentActor = boardB;
  const foreignApprove = await postJson(
    `/api/contract-source-requests/${REQUEST_ID}/approve`,
    {},
  );
  assert.equal(foreignApprove.status, 404);

  // 6. Non-BGH cannot approve -> 403
  currentActor = schoolStaffA;
  const staffApprove = await postJson(
    `/api/contract-source-requests/${REQUEST_ID}/approve`,
    {},
  );
  assert.equal(staffApprove.status, 403);

  // 7. BGH A approves -> 200 APPROVED + creates SupplierContractItemSource
  currentActor = boardA;
  const approveRes = await postJson(
    `/api/contract-source-requests/${REQUEST_ID}/approve`,
    { decisionNote: "Đã kiểm tra hồ sơ ATTP nguồn cung" },
  );
  assert.equal(approveRes.status, 200);
  const approvedData = (approveRes.body as { data: Record<string, unknown> })
    .data;
  assert.equal(approvedData.status, "APPROVED");
  assert.equal(approvedData.decidedByName, boardA.fullName);
  assert.equal(
    approvedSources.has(`${CONTRACT_ID}:${INGREDIENT_ID}:${FACILITY_1}`),
    true,
  );

  // 8. Supplier creates second request for FACILITY_2, BGH rejects (requires decisionNote)
  currentActor = supplierAdminA;
  const secondRes = await postJson("/api/contract-source-requests", {
    contractId: CONTRACT_ID,
    ingredientId: INGREDIENT_ID,
    sourceFacilityId: FACILITY_2,
  });
  assert.equal(secondRes.status, 201);
  const secondId = String((secondRes.body as { data: { id: string } }).data.id);

  currentActor = boardA;
  const emptyReject = await postJson(
    `/api/contract-source-requests/${secondId}/reject`,
    { decisionNote: "   " },
  );
  assert.equal(emptyReject.status, 400);

  const rejectRes = await postJson(
    `/api/contract-source-requests/${secondId}/reject`,
    { decisionNote: "Chưa đủ giấy tờ nguồn gốc" },
  );
  assert.equal(rejectRes.status, 200);
  assert.equal(
    (rejectRes.body as { data: { status: string } }).data.status,
    "REJECTED",
  );
  assert.equal(
    approvedSources.has(`${CONTRACT_ID}:${INGREDIENT_ID}:${FACILITY_2}`),
    false,
  );

  // 9. Supplier creates third request for FACILITY_2 (allowed after rejection), then cancels
  currentActor = supplierAdminA;
  const thirdRes = await postJson("/api/contract-source-requests", {
    contractId: CONTRACT_ID,
    ingredientId: INGREDIENT_ID,
    sourceFacilityId: FACILITY_2,
  });
  assert.equal(thirdRes.status, 201);
  const thirdId = String((thirdRes.body as { data: { id: string } }).data.id);

  // Foreign supplier cannot cancel -> 404
  currentActor = supplierAdminB;
  const foreignCancel = await postJson(
    `/api/contract-source-requests/${thirdId}/cancel`,
  );
  assert.equal(foreignCancel.status, 404);

  // Owner supplier cancels -> 200 CANCELLED with decidedAt = null
  currentActor = supplierAdminA;
  const cancelRes = await postJson(
    `/api/contract-source-requests/${thirdId}/cancel`,
  );
  assert.equal(cancelRes.status, 200);
  const cancelData = (cancelRes.body as { data: Record<string, unknown> }).data;
  assert.equal(cancelData.status, "CANCELLED");
  assert.equal(cancelData.decidedAt, null);
  assert.equal(cancelData.decidedByName, null);

  // 10b. Supplier Staff (NCC1S) is blocked 403 across list, create, and cancel even if granted permissions
  currentActor = supplierStaffA;
  assert.equal(
    (await http.request("/api/contract-source-requests")).status,
    403,
  );
  assert.equal(
    (
      await postJson("/api/contract-source-requests", {
        contractId: CONTRACT_ID,
        ingredientId: INGREDIENT_ID,
        sourceFacilityId: FACILITY_1,
      })
    ).status,
    403,
  );
  assert.equal(
    (await postJson("/api/contract-source-requests", {})).status,
    403,
  );
  assert.equal(
    (await postJson(`/api/contract-source-requests/${REQUEST_ID}/cancel`))
      .status,
    403,
  );

  // 10. List endpoint scopes by organization and passes search / filters
  currentActor = boardA;
  const listRes = await http.request(
    `/api/contract-source-requests?status=APPROVED&search=${encodeURIComponent(String(createdData.code))}`,
  );
  assert.equal(listRes.status, 200);
  const listData = (
    listRes.body as {
      data: { items: Array<Record<string, unknown>>; pagination: unknown };
    }
  ).data;
  assert.equal(listData.items.length, 1);
  assert.equal(listData.items[0].code, createdData.code);
  assert.deepEqual((lastListCommand as { scope: unknown }).scope, {
    contractItem: { contract: { schoolId: SCHOOL_A } },
  });
});
