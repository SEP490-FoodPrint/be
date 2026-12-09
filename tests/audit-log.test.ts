import assert from "node:assert/strict";
import test from "node:test";
import {
  diffFields,
  readChanges,
} from "../src/modules/audit-log/audit-log.catalog";
import type {
  AuditLogFilter,
  AuditLogRepository,
  AuditLogRow,
} from "../src/modules/audit-log/audit-log.repository";
import { createAuditLogService } from "../src/modules/audit-log/audit-log.service";
import { validateAuditLogListQuery } from "../src/modules/audit-log/audit-log.validation";
import type { AuthPrincipal } from "../src/types/auth";
import { HttpError } from "../src/utils/http-error";

const schoolId = "00000000-0000-4000-8000-000000000001";
const otherSchool = "00000000-0000-4000-8000-000000000002";

function principal(
  role: string,
  permissions: string[],
  school: string | null = schoolId,
): AuthPrincipal {
  return {
    id: `00000000-0000-4000-8000-0000000001${role.length.toString().padStart(2, "0")}`,
    username: role.toLowerCase(),
    fullName: role,
    roleId: "role",
    role,
    orgType: school ? "SCHOOL" : "SYSTEM",
    schoolId: school,
    supplierId: null,
    communeFoodSafetyUnitId: null,
    permissions,
  };
}

const admin = principal("SCHOOL_ADMINISTRATION", ["audit_log.view"]);
const board = principal("SCHOOL_MANAGEMENT_BOARD", [
  "record_correction.approve",
]);

function row(overrides: Partial<AuditLogRow> = {}): AuditLogRow {
  return {
    id: "00000000-0000-4000-8000-00000000a001",
    schoolId,
    actorUserId: board.id,
    actorRole: "SCHOOL_MANAGEMENT_BOARD",
    action: "APPROVE",
    entityType: "RECORD_CORRECTION",
    entityId: "00000000-0000-4000-8000-00000000c001",
    entityCode: "PG-001",
    summary: "Duyệt điều chỉnh kiểm nhận PG-001",
    changes: [
      {
        field: "q",
        label: "Gạo tẻ · Số lượng nhận",
        before: "10 kg",
        after: "8 kg",
      },
    ],
    reason: "Cân lại",
    correlationId: "00000000-0000-4000-8000-00000000c001",
    occurredAt: new Date("2026-12-05T02:00:00.000Z"),
    actor: { id: board.id, fullName: "Lê Minh Quang" },
    ...overrides,
  };
}

/** Kho giả nhớ phạm vi và bộ lọc mà service truyền xuống. */
function fakeRepository(rows: AuditLogRow[]) {
  const seen: { schoolId: string; filter?: AuditLogFilter }[] = [];
  const repository = {
    connect: () => Promise.resolve({}),
    insert: () => Promise.resolve(),
    list: (_db: unknown, school: string, filter: AuditLogFilter) => {
      seen.push({ schoolId: school, filter });
      return Promise.resolve(rows.filter((r) => r.schoolId === school));
    },
    count: (_db: unknown, school: string) =>
      Promise.resolve(rows.filter((r) => r.schoolId === school).length),
    find: (_db: unknown, school: string, id: string) =>
      Promise.resolve(
        rows.find((r) => r.schoolId === school && r.id === id) ?? null,
      ),
    related: (
      _db: unknown,
      school: string,
      correlationId: string,
      except: string,
    ) =>
      Promise.resolve(
        rows.filter(
          (r) =>
            r.schoolId === school &&
            r.correlationId === correlationId &&
            r.id !== except,
        ),
      ),
    actors: () =>
      Promise.resolve([{ id: board.id, fullName: "Lê Minh Quang" }]),
  } as unknown as AuditLogRepository;
  return { repository, seen };
}

async function rejects(promise: Promise<unknown>, status: number) {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof HttpError, String(error));
    assert.equal(error.statusCode, status);
    return true;
  });
}

void test("chỉ ghi trường đã đổi, theo danh sách khai báo", () => {
  const changes = diffFields(
    { fullName: "An", phone: "090", status: "ACTIVE", note: "x" },
    { fullName: "An", phone: "091", status: "INACTIVE", note: "y" },
    [
      { key: "fullName", label: "Họ tên" },
      { key: "phone", label: "Số điện thoại" },
      { key: "status", label: "Trạng thái" },
    ],
  );
  assert.deepEqual(changes, [
    { field: "phone", label: "Số điện thoại", before: "090", after: "091" },
    {
      field: "status",
      label: "Trạng thái",
      before: "ACTIVE",
      after: "INACTIVE",
    },
  ]);
});

void test("dữ liệu nhạy cảm và bí mật chỉ ghi là đã đổi, không ghi giá trị", () => {
  const changes = diffFields(
    { allergy: "Đậu phộng", passwordHash: "abc" },
    { allergy: "Hải sản", passwordHash: "def" },
    [
      { key: "allergy", label: "Dị ứng", sensitive: true },
      { key: "passwordHash", label: "Mật khẩu" },
    ],
  );
  assert.deepEqual(changes, [
    {
      field: "allergy",
      label: "Dị ứng",
      before: null,
      after: null,
      masked: true,
    },
    {
      field: "passwordHash",
      label: "Mật khẩu",
      before: null,
      after: null,
      masked: true,
    },
  ]);
});

void test("tạo mới thì giá trị trước rỗng; giá trị dài bị cắt", () => {
  const long = "a".repeat(500);
  const [change] = diffFields(null, { note: long }, [
    { key: "note", label: "Ghi chú" },
  ]);
  assert.equal(change.before, null);
  assert.equal(change.after?.length, 200);
  assert.ok(change.after?.endsWith("…"));
});

void test("đọc lại danh sách thay đổi bỏ dòng hỏng, giữ dấu che", () => {
  assert.deepEqual(
    readChanges([
      { field: "a", label: "A", before: "1", after: "2" },
      { field: "b", label: "B", masked: true, before: "lộ", after: "lộ" },
      { label: "thiếu field" },
      "rác",
    ]),
    [
      { field: "a", label: "A", before: "1", after: "2" },
      { field: "b", label: "B", before: null, after: null, masked: true },
    ],
  );
  assert.deepEqual(readChanges(null), []);
});

void test("danh sách: chỉ người có audit_log.view, luôn lọc theo trường của phiên", async () => {
  const { repository, seen } = fakeRepository([
    row(),
    row({ id: "00000000-0000-4000-8000-00000000a002", schoolId: otherSchool }),
  ]);
  const service = createAuditLogService(repository);
  const result = await service.list(
    validateAuditLogListQuery({ from: "2026-12-05", to: "2026-12-05" }),
    admin,
  );
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].actionLabel, "Duyệt");
  assert.equal(result.items[0].actorRoleLabel, "Ban Giám hiệu");
  assert.equal(result.items[0].changeCount, 1);
  assert.equal(seen[0].schoolId, schoolId);
  // Ngày theo giờ Việt Nam: 05/12 là từ 17:00 UTC ngày 04 đến 17:00 UTC ngày 05.
  assert.equal(seen[0].filter?.from?.toISOString(), "2026-12-04T17:00:00.000Z");
  assert.equal(seen[0].filter?.to?.toISOString(), "2026-12-05T17:00:00.000Z");
  await rejects(service.list(validateAuditLogListQuery({}), board), 403);
  await rejects(
    service.list(
      validateAuditLogListQuery({}),
      principal("SYSTEM_ADMIN", ["audit_log.view"], null),
    ),
    403,
  );
});

void test("chi tiết: dòng của trường khác là 404, có các dòng cùng thao tác", async () => {
  const submit = row({
    id: "00000000-0000-4000-8000-00000000a003",
    action: "SUBMIT",
  });
  const foreign = row({
    id: "00000000-0000-4000-8000-00000000a004",
    schoolId: otherSchool,
  });
  const service = createAuditLogService(
    fakeRepository([row(), submit, foreign]).repository,
  );
  const detail = await service.get(row().id, admin);
  assert.deepEqual(detail.changes, [
    {
      field: "q",
      label: "Gạo tẻ · Số lượng nhận",
      before: "10 kg",
      after: "8 kg",
      masked: false,
    },
  ]);
  assert.deepEqual(
    detail.related.map((item) => item.action),
    ["SUBMIT"],
  );
  await rejects(service.get(foreign.id, admin), 404);
});

void test("kiểm tra truy vấn: ngày hợp lệ, khoảng ngày đúng chiều, mã hành động trong danh mục", () => {
  assert.throws(() => validateAuditLogListQuery({ from: "2026-02-30" }));
  assert.throws(() =>
    validateAuditLogListQuery({ from: "2026-12-06", to: "2026-12-05" }),
  );
  assert.throws(() => validateAuditLogListQuery({ action: "HACK" }));
  assert.throws(() => validateAuditLogListQuery({ limit: "500" }));
  assert.throws(() => validateAuditLogListQuery({ schoolId }));
  assert.deepEqual(
    validateAuditLogListQuery({ action: "APPROVE", page: "2", limit: "50" }),
    { action: "APPROVE", page: 2, limit: 50 },
  );
});
