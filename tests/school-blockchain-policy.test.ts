import assert from "node:assert/strict";
import test from "node:test";
import type { PrismaClient } from "../src/generated/prisma/client";
import type { AuditEntry } from "../src/modules/audit-log/audit-log.service";
import type {
  PolicyRow,
  SchoolBlockchainPolicyRepository,
} from "../src/modules/school-blockchain-policy/school-blockchain-policy.repository";
import {
  createSchoolBlockchainPolicyService,
  nextMonday,
} from "../src/modules/school-blockchain-policy/school-blockchain-policy.service";
import { validatePolicyChange } from "../src/modules/school-blockchain-policy/school-blockchain-policy.validation";
import type { AuthPrincipal } from "../src/types/auth";
import { HttpError } from "../src/utils/http-error";

const schoolId = "00000000-0000-4000-8000-0000000000a1";
const deliveryId = "00000000-0000-4000-8000-0000000000d1";
const batchId = "00000000-0000-4000-8000-0000000000c1";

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
    role,
    orgType: "SCHOOL",
    schoolId,
    supplierId: null,
    communeFoodSafetyUnitId: null,
    permissions,
  };
}
const admin = principal(
  "00000000-0000-4000-8000-000000000011",
  "SCHOOL_ADMINISTRATION",
  ["school_blockchain_policy.manage", "school_blockchain_policy.view"],
);
const board = principal(
  "00000000-0000-4000-8000-000000000022",
  "SCHOOL_MANAGEMENT_BOARD",
  ["school_blockchain_policy.view"],
);

/** DB giả cho withSchoolTransaction: đọc lại đúng người đang thao tác. */
function fakeDb(actors: AuthPrincipal[]) {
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
      findUnique: (args: { where: { id: string } }) =>
        Promise.resolve(identity(actors.find((a) => a.id === args.where.id)!)),
    },
    school: { findUnique: () => Promise.resolve({ status: "ACTIVE" }) },
  };
  return {
    $transaction: (operation: (client: typeof tx) => Promise<unknown>) =>
      operation(tx),
  } as unknown as PrismaClient;
}

const day = (value: string) => new Date(`${value}T00:00:00.000Z`);

/** Kho giả giữ các lần đổi trong bộ nhớ, đúng các quy tắc của bảng thật. */
function world(at: string, openIncidents = 0) {
  const rows: PolicyRow[] = [];
  const audit: AuditEntry[] = [];
  let seq = 0;
  const live = () => rows.filter((row) => !row.cancelledAt);
  const repository = {
    connect: () => Promise.resolve(fakeDb([admin, board])),
    list: () =>
      Promise.resolve(
        [...rows].sort(
          (a, b) => b.effectiveFrom.getTime() - a.effectiveFrom.getTime(),
        ),
      ),
    at: (_db: unknown, school: string, on: Date) =>
      Promise.resolve(
        live()
          .filter((row) => row.schoolId === school && row.effectiveFrom <= on)
          .sort(
            (a, b) => b.effectiveFrom.getTime() - a.effectiveFrom.getTime(),
          )[0] ?? null,
      ),
    findScheduled: (_db: unknown, school: string, after: Date) =>
      Promise.resolve(
        live().find(
          (row) => row.schoolId === school && row.effectiveFrom > after,
        ) ?? null,
      ),
    create: (
      _db: unknown,
      data: {
        schoolId: string;
        blockchainEnabled: boolean;
        effectiveFrom: Date;
        reason: string;
        requestedByUserId: string;
      },
    ) => {
      // Như unique (school_id, effective_from) WHERE cancelled_at IS NULL.
      assert.ok(
        !live().some(
          (row) => row.effectiveFrom.getTime() === data.effectiveFrom.getTime(),
        ),
        "hai lần đổi cùng tuần",
      );
      const row: PolicyRow = {
        id: `00000000-0000-4000-8000-0000000001${String(++seq).padStart(2, "0")}`,
        schoolId: data.schoolId,
        blockchainEnabled: data.blockchainEnabled,
        effectiveFrom: data.effectiveFrom,
        reason: data.reason,
        requestedAt: new Date(at),
        cancelledAt: null,
        requestedBy: { id: data.requestedByUserId, fullName: "Quản trị" },
        cancelledBy: null,
      };
      rows.push(row);
      return Promise.resolve(row);
    },
    cancel: (
      _db: unknown,
      input: { id: string; after: Date; userId: string },
    ) => {
      const row = live().find(
        (r) => r.id === input.id && r.effectiveFrom > input.after,
      );
      if (!row) return Promise.resolve(0);
      row.cancelledAt = new Date(at);
      row.cancelledBy = { id: input.userId, fullName: "Quản trị" };
      return Promise.resolve(1);
    },
    countOpenIncidents: () => Promise.resolve(openIncidents),
    delivery: () =>
      Promise.resolve({
        schoolId,
        // 23:30 ngày 14/12 giờ UTC là sáng 15/12 giờ Việt Nam.
        expectedArrivalAt: new Date("2026-12-14T23:30:00.000Z"),
        receivedAt: null,
        createdAt: new Date("2026-12-01T00:00:00.000Z"),
      }),
    cookingBatch: () =>
      Promise.resolve({ schoolId, serviceDate: day("2026-12-11") }),
    sample: () =>
      Promise.resolve({
        CookingBatch: { schoolId, serviceDate: day("2026-12-15") },
      }),
  } as unknown as SchoolBlockchainPolicyRepository;
  const service = createSchoolBlockchainPolicyService({
    repository,
    now: () => new Date(at),
    systemEnabled: () => true,
    audit: {
      record: (_tx, actor, school, entry) => {
        assert.equal(actor?.id, admin.id);
        assert.equal(school, schoolId);
        audit.push(entry);
        return Promise.resolve();
      },
    },
  });
  return { service, rows, audit };
}

async function rejects(promise: Promise<unknown>, status: number) {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof HttpError, String(error));
    assert.equal(error.statusCode, status);
    return true;
  });
}

const off = validatePolicyChange({
  enabled: false,
  reason: "Tạm dừng để bảo trì ví ký",
});
const on = validatePolicyChange({
  enabled: true,
  reason: "Bảo trì xong, ghi lại bằng chứng",
});

void test("thứ Hai kế tiếp tính theo giờ Việt Nam, kể cả khi hôm nay là Chủ nhật", () => {
  assert.equal(
    nextMonday(day("2026-12-10")).toISOString().slice(0, 10),
    "2026-12-14",
  );
  assert.equal(
    nextMonday(day("2026-12-13")).toISOString().slice(0, 10),
    "2026-12-14",
  );
  assert.equal(
    nextMonday(day("2026-12-14")).toISOString().slice(0, 10),
    "2026-12-21",
  );
});

void test("chưa đổi lần nào thì mặc định bật; tắt có hiệu lực từ thứ Hai tuần sau và ghi nhật ký", async () => {
  // 17:30 UTC thứ Năm 10/12 đã là 00:30 thứ Sáu 11/12 giờ Việt Nam.
  const { service, audit } = world("2026-12-10T17:30:00.000Z");
  const before = await service.getMine(board);
  assert.deepEqual(before.current, {
    enabled: true,
    since: null,
    isDefault: true,
  });
  assert.equal(before.today, "2026-12-11");
  assert.equal(before.canManage, false);

  const after = await service.requestChange(off, admin);
  assert.equal(after.current.enabled, true, "tuần này vẫn bật");
  assert.equal(after.scheduled?.enabled, false);
  assert.equal(after.scheduled?.effectiveFrom, "2026-12-14");
  assert.equal(after.scheduled?.status, "SCHEDULED");
  assert.deepEqual(
    audit.map((entry) => [
      entry.action,
      entry.entityType,
      entry.changes?.[0]?.after,
    ]),
    [["CONFIGURATION_CHANGE", "BLOCKCHAIN_POLICY", "Tắt"]],
  );
  assert.equal(audit[0].reason, "Tạm dừng để bảo trì ví ký");
});

void test("đang có lịch chờ thì không đặt thêm lịch nào; muốn đổi ý thì huỷ lịch", async () => {
  const { service, rows, audit } = world("2026-12-10T03:00:00.000Z");
  await rejects(service.requestChange(on, admin), 400); // đang bật sẵn
  await service.requestChange(off, admin);
  await rejects(service.requestChange(off, admin), 409); // đã có lịch tắt
  await rejects(service.requestChange(on, admin), 400); // muốn giữ bật thì huỷ lịch
  // Lịch chờ còn nguyên, không bị huỷ ngầm và không có dòng nhật ký nào thêm.
  assert.equal(rows.filter((row) => !row.cancelledAt).length, 1);
  assert.deepEqual(
    audit.map((entry) => entry.action),
    ["CONFIGURATION_CHANGE"],
  );
});

void test("huỷ lịch chưa có hiệu lực; lịch đã có hiệu lực thì không huỷ được", async () => {
  const thursday = world("2026-12-10T03:00:00.000Z");
  const state = await thursday.service.requestChange(off, admin);
  const cancelled = await thursday.service.cancelChange(
    state.scheduled!.id,
    admin,
  );
  assert.equal(cancelled.scheduled, null);
  assert.equal(cancelled.history[0].status, "CANCELLED");
  assert.deepEqual(
    thursday.audit.map((entry) => entry.action),
    ["CONFIGURATION_CHANGE", "WITHDRAW"],
  );
  await rejects(thursday.service.cancelChange(state.scheduled!.id, admin), 404);
});

void test("đang có sự cố ATTP chưa đóng thì không được tắt, vẫn được bật", async () => {
  const { service } = world("2026-12-10T03:00:00.000Z", 1);
  const state = await service.getMine(admin);
  assert.match(state.offBlockedReason ?? "", /sự cố an toàn thực phẩm/);
  await rejects(service.requestChange(off, admin), 409);
});

void test("BGH chỉ xem, không đặt hay huỷ lịch", async () => {
  const { service } = world("2026-12-10T03:00:00.000Z");
  await rejects(service.requestChange(off, board), 403);
});

void test("cổng blockchain tra theo trường và ngày nghiệp vụ của từng bản ghi", async () => {
  const { service } = world("2026-12-10T03:00:00.000Z");
  const tx = {} as never;
  // Chưa đổi lần nào: ghi, không gắn chính sách.
  assert.deepEqual(await service.decide(tx, { kind: "delivery", deliveryId }), {
    record: true,
    policyId: null,
  });
  const { scheduled } = await service.requestChange(off, admin);
  // Phiếu giao ngày 15/12 (giờ Việt Nam) thuộc tuần tắt, dù được khai báo từ hôm nay.
  assert.deepEqual(await service.decide(tx, { kind: "delivery", deliveryId }), {
    record: false,
    policyId: scheduled!.id,
  });
  // Mẻ nấu ngày 11/12 vẫn thuộc tuần bật.
  assert.deepEqual(
    await service.decide(tx, {
      kind: "cooking-batch",
      cookingBatchId: batchId,
    }),
    {
      record: true,
      policyId: null,
    },
  );
  // Mẫu lưu theo ngày của mẻ nấu (15/12).
  assert.equal(
    (await service.decide(tx, { kind: "sample", sampleId: batchId })).record,
    false,
  );
  assert.equal(
    (
      await service.decide(tx, {
        kind: "school-day",
        schoolId,
        date: "2026-12-21",
      })
    ).record,
    false,
  );
});

void test("kiểm tra đầu vào: bắt buộc chọn bật/tắt và lý do đủ dài", () => {
  assert.throws(() => validatePolicyChange({ enabled: false, reason: "ngắn" }));
  assert.throws(() =>
    validatePolicyChange({ reason: "Thiếu lựa chọn bật tắt" }),
  );
  assert.throws(() =>
    validatePolicyChange({
      enabled: "false",
      reason: "Sai kiểu dữ liệu bật tắt",
    }),
  );
  assert.throws(() =>
    validatePolicyChange({
      enabled: true,
      reason: "Có trường lạ",
      effectiveFrom: "2026-12-01",
    }),
  );
});

void test("trạng thái của một ngày: trước 14/12/2026 chưa xác định, từ đó mặc định bật, sau đó theo lần đổi", async () => {
  const { service } = world("2026-12-10T03:00:00.000Z");
  const tx = {} as never;
  // Trước khi hệ thống theo dõi chính sách: không đoán.
  assert.equal(
    await service.stateAt(tx, schoolId, day("2026-12-11")),
    "UNKNOWN",
  );
  // Từ thứ Hai 14/12, trường chưa đổi lần nào là đang bật.
  assert.equal(await service.stateAt(tx, schoolId, day("2026-12-14")), "ON");
  assert.equal(await service.stateAt(tx, schoolId, day("2026-12-15")), "ON");
  await service.requestChange(off, admin);
  assert.equal(
    await service.stateAt(tx, schoolId, day("2026-12-11")),
    "UNKNOWN",
  );
  assert.equal(await service.stateAt(tx, schoolId, day("2026-12-15")), "OFF");
});
