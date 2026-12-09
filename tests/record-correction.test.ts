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
const deliveryId = "00000000-0000-4000-8000-0000000000d1";
const batchId = "00000000-0000-4000-8000-0000000000c1";
const lotId = "00000000-0000-4000-8000-0000000000e1";
const dishId = "00000000-0000-4000-8000-0000000000f1";
const proofId = "00000000-0000-4000-8000-0000000000a9";
const sealedAt = new Date("2026-12-01T03:00:00.000Z");
const D = (value: string | number) => new Prisma.Decimal(value);

function principal(
  id: string,
  role: string,
  permissions: string[],
): AuthPrincipal {
  return {
    id,
    username: id,
    fullName: `User ${id.slice(-2)}`,
    roleId: "00000000-0000-4000-8000-0000000000b9",
    role: role,
    orgType: "SCHOOL",
    schoolId,
    supplierId: null,
    communeFoodSafetyUnitId: null,
    permissions,
  };
}
const kitchen = principal(
  "00000000-0000-4000-8000-000000000011",
  ROLES.SCHOOL_KITCHEN_STAFF,
  ["delivery.inspect", "cooking_batch.complete"],
);
const board = principal(
  "00000000-0000-4000-8000-000000000022",
  ROLES.SCHOOL_MANAGEMENT_BOARD,
  ["record_correction.approve", "delivery.inspect"],
);

function database(actors: AuthPrincipal[]): PrismaClient {
  let current: AuthPrincipal = actors[0];
  const identity = (actor: AuthPrincipal) => ({
    id: actor.id,
    username: actor.username,
    fullName: actor.fullName,
    roleId: actor.roleId,
    schoolId: actor.schoolId,
    supplierId: null,
    communeFoodSafetyUnitId: null,
    status: "ACTIVE",
    Role: {
      code: actor.role,
      type: "SCHOOL",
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
  };
  return {
    $transaction: (operation: (client: typeof tx) => Promise<unknown>) =>
      operation(tx),
  } as unknown as PrismaClient;
}

/** In-memory record state the fake repository reads and writes. */
function world(at = "2026-12-05T00:00:00.000Z") {
  const lot = {
    id: lotId,
    lotCode: "LOT-1",
    receivedQuantity: D(10),
    availableQuantity: D(6),
    unit: "kg",
    status: "AVAILABLE",
    manufactureDate: new Date("2026-11-28T00:00:00.000Z"),
    expiryDate: new Date("2026-12-20T00:00:00.000Z"),
  };
  const item = { id: "item-1", actualQuantity: D(10) };
  const batchLot = { quantityUsed: D(4), unit: "kg" };
  const state = {
    deliveryStatus: "RECEIVED",
    batchStatus: "COMPLETED",
    proofStatus: "CONFIRMED" as string | null,
    proofVersion: 1,
    lot,
    item,
    batchLot,
    rows: new Map<string, Record<string, unknown>>(),
    movements: [] as { quantity: string; lotId: string }[],
    prepared: [] as string[],
    audit: [] as AuditEntry[],
    listCalls: [] as {
      where: unknown;
      window: { skip: number; take: number };
    }[],
  };
  const row = (id: string) => {
    const r = state.rows.get(id)!;
    return {
      ...r,
      requestedBy: { id: r.requestedByUserId, fullName: "Người gửi" },
      decidedBy: r.decidedByUserId
        ? { id: r.decidedByUserId, fullName: "BGH" }
        : null,
      baseProof: r.baseProofId ? { id: r.baseProofId, version: 1 } : null,
      newProof: r.newProofId
        ? {
            id: r.newProofId,
            version: 2,
            transactionStatus: "PREPARED",
            transactionHash: null,
          }
        : null,
      delivery: r.deliveryId
        ? {
            deliveryNo: "PG-1",
            receivedAt: sealedAt,
            Supplier: { name: "NCC A" },
          }
        : null,
      cookingBatch: r.cookingBatchId
        ? { batchCode: "MB-1", completedAt: sealedAt, dishes: [] }
        : null,
    };
  };
  const repository = {
    connect: () => Promise.resolve(database([kitchen, board])),
    listWhere: createRecordCorrectionRepository().listWhere,
    list: (
      _db: unknown,
      where: unknown,
      window: { skip: number; take: number },
    ) => {
      state.listCalls.push({ where, window });
      return Promise.resolve(
        [...state.rows.keys()]
          .slice(window.skip, window.skip + window.take)
          .map(row),
      );
    },
    count: () => Promise.resolve(state.rows.size),
    summarize: () =>
      Promise.resolve([
        {
          kind: "DELIVERY_INSPECTION",
          status: "PENDING",
          _count: { _all: state.rows.size },
          _min: { requestedAt: sealedAt },
        },
      ]),
    lockDelivery: () => Promise.resolve(),
    lockCookingBatch: () => Promise.resolve(),
    readDelivery: () =>
      Promise.resolve({
        id: deliveryId,
        deliveryNo: "PG-1",
        status: state.deliveryStatus,
        receivedAt: sealedAt,
        Supplier: { name: "NCC A" },
        deliveryItems: [
          {
            id: item.id,
            actualQuantity: item.actualQuantity,
            Ingredient: { name: "Thịt heo" },
            ingredientLots: [{ ...lot }],
          },
        ],
      }),
    readCookingBatch: () =>
      Promise.resolve({
        id: batchId,
        batchCode: "MB-1",
        status: state.batchStatus,
        completedAt: sealedAt,
        dishes: [{ Dish: { name: "Thịt kho" } }],
        cookingBatchLots: [
          {
            ingredientLotId: lotId,
            dishId,
            quantityUsed: batchLot.quantityUsed,
            sampleQuantity: D(0),
            unit: batchLot.unit,
            CookingBatchDish: { Dish: { name: "Thịt kho" } },
            IngredientLot: {
              id: lotId,
              lotCode: lot.lotCode,
              availableQuantity: lot.availableQuantity,
              unit: lot.unit,
              status: lot.status,
              DeliveryItem: { Ingredient: { name: "Thịt heo" } },
            },
          },
        ],
      }),
    latestProof: () =>
      Promise.resolve(
        state.proofStatus
          ? {
              id: proofId,
              version: state.proofVersion,
              transactionStatus: state.proofStatus,
            }
          : null,
      ),
    findPending: () =>
      Promise.resolve(
        [...state.rows.values()].find((r) => r.status === "PENDING") ?? null,
      ),
    create: (_tx: unknown, data: Record<string, unknown>) => {
      const id = `00000000-0000-4000-8000-00000000010${state.rows.size}`;
      state.rows.set(id, {
        id,
        schoolId,
        kind: data.kind,
        deliveryId: data.kind === "DELIVERY_INSPECTION" ? data.recordId : null,
        cookingBatchId: data.kind === "COOKING_BATCH" ? data.recordId : null,
        changes: data.changes,
        reason: data.reason,
        status: "PENDING",
        requestedByUserId: data.requestedByUserId,
        requestedAt: new Date("2026-12-05T00:00:00.000Z"),
        decidedByUserId: null,
        decidedAt: null,
        decisionNote: null,
        baseProofId: data.baseProofId,
        newProofId: null,
      });
      return Promise.resolve(row(id));
    },
    find: (_db: unknown, id: string) =>
      Promise.resolve(state.rows.has(id) ? row(id) : null),
    decide: (_tx: unknown, id: string, data: Record<string, unknown>) => {
      const r = state.rows.get(id);
      if (!r || r.status !== "PENDING") return Promise.resolve(0);
      Object.assign(r, data);
      return Promise.resolve(1);
    },
    setNewProof: (_tx: unknown, id: string, proof: string) => {
      state.rows.get(id)!.newProofId = proof;
      return Promise.resolve({ id });
    },
    correctLotReceipt: (
      _tx: unknown,
      input: {
        delta: Prisma.Decimal;
        receivedQuantity: Prisma.Decimal | null;
        expiryDate: Date | null | undefined;
      },
    ) => {
      if (
        input.delta.isNegative() &&
        lot.availableQuantity.lt(input.delta.neg())
      )
        return Promise.resolve(false);
      if (input.receivedQuantity) {
        lot.receivedQuantity = input.receivedQuantity;
        lot.availableQuantity = lot.availableQuantity.add(input.delta);
        item.actualQuantity = item.actualQuantity.add(input.delta);
      }
      if (input.expiryDate) lot.expiryDate = input.expiryDate;
      return Promise.resolve(true);
    },
    correctBatchLotUsage: (
      _tx: unknown,
      input: { quantityUsed: Prisma.Decimal; stockDelta: Prisma.Decimal },
    ) => {
      if (lot.availableQuantity.lt(input.stockDelta))
        return Promise.resolve(false);
      lot.availableQuantity = lot.availableQuantity.sub(input.stockDelta);
      batchLot.quantityUsed = input.quantityUsed;
      return Promise.resolve(true);
    },
    stockMovement: (
      _tx: unknown,
      input: { quantity: Prisma.Decimal; lotId: string },
    ) => {
      if (!input.quantity.isZero())
        state.movements.push({
          quantity: input.quantity.toString(),
          lotId: input.lotId,
        });
      return Promise.resolve(null);
    },
  };
  const service = createRecordCorrectionService({
    repository: repository as unknown as RecordCorrectionRepository,
    proofs: {
      prepareCorrection: (_tx, kind, recordId) => {
        state.prepared.push(`${kind}:${recordId}`);
        return Promise.resolve({
          kind,
          id: "00000000-0000-4000-8000-0000000000aa",
        });
      },
      scheduleAnchor: () => undefined,
    },
    now: () => new Date(at),
    audit: {
      record: (_tx, actor, schoolId, entry) => {
        assert.ok(actor, "nhật ký phải có người thao tác");
        assert.equal(schoolId, actor.schoolId);
        state.audit.push(entry);
        return Promise.resolve();
      },
    },
  });
  return { state, service };
}

const inspection = (changes: Record<string, unknown>[]) =>
  validateCorrectionCreate({
    kind: "DELIVERY_INSPECTION",
    recordId: deliveryId,
    reason: "Cân lại thiếu 2 kg",
    changes,
  });

async function rejects(promise: Promise<unknown>, status: number) {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof HttpError, String(error));
    assert.equal(error.statusCode, status);
    return true;
  });
}

void test("kiểm nhận: gửi yêu cầu lưu giá trị cũ và mới, chưa đổi dữ liệu", async () => {
  const { state, service } = world();
  const created = await service.create(
    inspection([{ lotId, receivedQuantity: "8", expiryDate: "2026-12-18" }]),
    kitchen,
  );
  assert.equal(created.status, "PENDING");
  assert.deepEqual(
    created.changes.map((c) => [c.field, c.from, c.to]),
    [
      ["receivedQuantity", "10", "8"],
      ["expiryDate", "2026-12-20", "2026-12-18"],
    ],
  );
  assert.equal(created.baseProof?.id, proofId);
  assert.deepEqual(created.allowedActions, ["WITHDRAW"]);
  assert.equal(state.lot.receivedQuantity.toString(), "10");
});

void test("kiểm nhận: duyệt ghi giá trị mới, điều chỉnh tồn kho và tạo bằng chứng phiên bản mới", async () => {
  const { state, service } = world();
  const created = await service.create(
    inspection([{ lotId, receivedQuantity: "8" }]),
    kitchen,
  );
  const approved = await service.approve(created.id, board);
  assert.equal(approved.status, "APPROVED");
  assert.equal(state.lot.receivedQuantity.toString(), "8");
  assert.equal(state.lot.availableQuantity.toString(), "4");
  assert.equal(state.item.actualQuantity.toString(), "8");
  assert.deepEqual(state.movements, [{ quantity: "-2", lotId }]);
  assert.deepEqual(state.prepared, [`deliveries:${deliveryId}`]);
  assert.equal(approved.newProof?.id, "00000000-0000-4000-8000-0000000000aa");
  // BC-07: gửi và duyệt mỗi bước một dòng nhật ký, gom theo mã yêu cầu, có giá trị trước/sau.
  assert.deepEqual(
    state.audit.map((entry) => [entry.action, entry.correlationId]),
    [
      ["SUBMIT", created.id],
      ["APPROVE", created.id],
    ],
  );
  assert.equal(state.audit[1].entityType, "RECORD_CORRECTION");
  assert.deepEqual(
    state.audit[1].changes?.map((change) => [change.before, change.after]),
    [["10 kg", "8 kg"]],
  );
});

void test("không ai tự duyệt yêu cầu của chính mình", async () => {
  const { service } = world();
  const created = await service.create(
    inspection([{ lotId, receivedQuantity: "9" }]),
    board,
  );
  await rejects(service.approve(created.id, board), 403);
  await rejects(service.reject(created.id, "Không", board), 403);
});

void test("người gửi không có quyền duyệt", async () => {
  const { service } = world();
  const created = await service.create(
    inspection([{ lotId, receivedQuantity: "9" }]),
    kitchen,
  );
  await rejects(service.approve(created.id, kitchen), 403);
});

void test("chặn yêu cầu khi chưa niêm phong hoặc bằng chứng chưa ghi xong", async () => {
  const { state, service } = world();
  state.deliveryStatus = "INSPECTING";
  await rejects(
    service.create(inspection([{ lotId, receivedQuantity: "9" }]), kitchen),
    409,
  );
  state.deliveryStatus = "RECEIVED";
  state.proofStatus = "SUBMITTED";
  await rejects(
    service.create(inspection([{ lotId, receivedQuantity: "9" }]), kitchen),
    409,
  );
});

void test("chặn yêu cầu quá 7 ngày kể từ lúc niêm phong", async () => {
  // Niêm phong 01/12 lúc 03:00 UTC: 08/12 lúc 03:00 vẫn được, sau đó thì không.
  await world("2026-12-08T03:00:00.000Z").service.create(
    inspection([{ lotId, receivedQuantity: "9" }]),
    kitchen,
  );
  await rejects(
    world("2026-12-08T03:00:01.000Z").service.create(
      inspection([{ lotId, receivedQuantity: "9" }]),
      kitchen,
    ),
    409,
  );
});

void test("không giảm số lượng nhận xuống dưới lượng đã dùng", async () => {
  const { service } = world();
  // Đã dùng 10 - 6 = 4 kg.
  await rejects(
    service.create(inspection([{ lotId, receivedQuantity: "3" }]), kitchen),
    409,
  );
});

void test("giá trị mới trùng giá trị cũ thì không tạo yêu cầu", async () => {
  const { service } = world();
  await rejects(
    service.create(inspection([{ lotId, receivedQuantity: "10" }]), kitchen),
    400,
  );
});

void test("chỉ một yêu cầu chờ duyệt cho mỗi bản ghi; rút yêu cầu thì gửi lại được", async () => {
  const { service } = world();
  const first = await service.create(
    inspection([{ lotId, receivedQuantity: "9" }]),
    kitchen,
  );
  await rejects(
    service.create(inspection([{ lotId, receivedQuantity: "8" }]), kitchen),
    409,
  );
  const withdrawn = await service.withdraw(first.id, kitchen);
  assert.equal(withdrawn.status, "WITHDRAWN");
  await service.create(inspection([{ lotId, receivedQuantity: "8" }]), kitchen);
});

void test("dữ liệu đổi sau khi gửi thì duyệt bị chặn", async () => {
  const { state, service } = world();
  const created = await service.create(
    inspection([{ lotId, receivedQuantity: "9" }]),
    kitchen,
  );
  state.lot.receivedQuantity = D("9.5");
  await rejects(service.approve(created.id, board), 409);
  assert.equal(state.rows.get(created.id)!.status, "PENDING");
});

void test("từ chối cần ghi chú và không đổi dữ liệu", async () => {
  const { state, service } = world();
  const created = await service.create(
    inspection([{ lotId, receivedQuantity: "9" }]),
    kitchen,
  );
  const rejected = await service.reject(
    created.id,
    "Thiếu biên bản cân",
    board,
  );
  assert.equal(rejected.status, "REJECTED");
  assert.equal(rejected.decisionNote, "Thiếu biên bản cân");
  assert.equal(state.lot.receivedQuantity.toString(), "10");
  assert.equal(state.prepared.length, 0);
  await rejects(service.approve(created.id, board), 409);
});

void test("mẻ nấu: tăng lượng dùng trừ thêm tồn kho, vượt tồn kho thì chặn", async () => {
  const { state, service } = world();
  const cooking = (quantityUsed: string) =>
    validateCorrectionCreate({
      kind: "COOKING_BATCH",
      recordId: batchId,
      reason: "Ghi nhầm lượng dùng",
      changes: [{ ingredientLotId: lotId, dishId, quantityUsed }],
    });
  // Còn 6 kg: tăng từ 4 lên 11 cần thêm 7 kg.
  await rejects(service.create(cooking("11"), kitchen), 409);
  const created = await service.create(cooking("5"), kitchen);
  await service.approve(created.id, board);
  assert.equal(state.batchLot.quantityUsed.toString(), "5");
  assert.equal(state.lot.availableQuantity.toString(), "5");
  assert.deepEqual(state.movements, [{ quantity: "-1", lotId }]);
  assert.deepEqual(state.prepared, [`cooking-batches:${batchId}`]);
});

void test("kiểm tra đầu vào: lý do bắt buộc, ngày và số lượng hợp lệ", () => {
  assert.throws(
    () =>
      validateCorrectionCreate({
        kind: "DELIVERY_INSPECTION",
        recordId: deliveryId,
        reason: "  ",
        changes: [{ lotId, receivedQuantity: "1" }],
      }),
    RequestValidationError,
  );
  assert.throws(() => inspection([{ lotId }]), RequestValidationError);
  assert.throws(
    () => inspection([{ lotId, expiryDate: "2026-02-30" }]),
    RequestValidationError,
  );
  assert.throws(
    () => inspection([{ lotId, receivedQuantity: "0" }]),
    RequestValidationError,
  );
});

void test("phiên bản điều chỉnh không có hồ sơ duyệt là bằng chứng không hợp lệ", () => {
  const result = classifyData({
    storedHash: "0xaa",
    recomputedHash: "0xaa",
    onChainHash: "0xaa",
    basis: "LIVE_DATA",
    unapprovedCorrection: true,
  });
  assert.equal(result.dataResult, "INVALID_PROOF");
});

void test("danh sách: trả tổng số và số trang, người gửi chỉ thấy yêu cầu của mình", async () => {
  const { service, state } = world();
  await service.create(inspection([{ lotId, receivedQuantity: "9" }]), board);
  const page = await service.list(
    validateCorrectionListQuery({ limit: "1" }),
    board,
  );
  assert.equal(page.pagination.total, 1);
  assert.equal(page.pagination.totalPages, 1);
  assert.equal(page.pagination.hasNext, false);
  assert.equal(page.items.length, 1);
  const own = await service.list(validateCorrectionListQuery({}), kitchen);
  assert.equal(own.items.length, 1);
  const where = state.listCalls.at(-1)!.where as Record<string, unknown>;
  assert.equal(where.requestedByUserId, kitchen.id);
});

void test("bộ lọc danh sách: loại, trạng thái và từ khóa tìm theo số phiếu, mã mẻ, NCC, người gửi, lý do", () => {
  const listWhere = createRecordCorrectionRepository().listWhere;
  const plain = listWhere({}, schoolId, null);
  assert.deepEqual(plain, { schoolId });
  const filtered = listWhere(
    { status: "PENDING", kind: "COOKING_BATCH", q: "gạo" },
    schoolId,
    "u1",
  ) as {
    OR: unknown[];
    kind: string;
    status: string;
    requestedByUserId: string;
  };
  assert.equal(filtered.kind, "COOKING_BATCH");
  assert.equal(filtered.status, "PENDING");
  assert.equal(filtered.requestedByUserId, "u1");
  assert.equal(filtered.OR.length, 6);
});

void test("kiểm tra truy vấn danh sách: loại, từ khóa và trang hợp lệ", () => {
  assert.deepEqual(
    validateCorrectionListQuery({
      kind: "COOKING_BATCH",
      q: "  PG-01 ",
      page: "2",
    }),
    {
      kind: "COOKING_BATCH",
      q: "PG-01",
      page: 2,
    },
  );
  assert.throws(
    () => validateCorrectionListQuery({ kind: "DISTRIBUTION" }),
    RequestValidationError,
  );
  assert.throws(
    () => validateCorrectionListQuery({ q: "   " }),
    RequestValidationError,
  );
  assert.throws(
    () => validateCorrectionListQuery({ q: "x".repeat(101) }),
    RequestValidationError,
  );
  assert.throws(
    () => validateCorrectionListQuery({ other: "1" }),
    RequestValidationError,
  );
});

void test("tổng hợp: đếm theo trạng thái, theo loại và thời điểm chờ duyệt cũ nhất", async () => {
  const early = new Date("2026-12-02T01:00:00.000Z");
  const late = new Date("2026-12-04T01:00:00.000Z");
  const summary = summaryOf([
    {
      kind: "DELIVERY_INSPECTION",
      status: "PENDING",
      _count: { _all: 2 },
      _min: { requestedAt: late },
    },
    {
      kind: "COOKING_BATCH",
      status: "PENDING",
      _count: { _all: 3 },
      _min: { requestedAt: early },
    },
    {
      kind: "COOKING_BATCH",
      status: "APPROVED",
      _count: { _all: 4 },
      _min: { requestedAt: new Date("2026-11-01T00:00:00.000Z") },
    },
    {
      kind: "COOKING_BATCH",
      status: "REJECTED",
      _count: { _all: 1 },
      _min: { requestedAt: late },
    },
  ]);
  assert.deepEqual(summary.byStatus, {
    PENDING: 5,
    APPROVED: 4,
    REJECTED: 1,
    WITHDRAWN: 0,
  });
  assert.deepEqual(summary.pendingByKind, {
    DELIVERY_INSPECTION: 2,
    COOKING_BATCH: 3,
  });
  assert.equal(summary.oldestPendingAt, early.toISOString());
  assert.equal(summaryOf([]).oldestPendingAt, null);
  const { service } = world();
  await service.create(inspection([{ lotId, receivedQuantity: "9" }]), board);
  assert.equal(
    (await service.summary(board)).pendingByKind.DELIVERY_INSPECTION,
    1,
  );
});
