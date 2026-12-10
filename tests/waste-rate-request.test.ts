import assert from "node:assert/strict";
import test from "node:test";
import { Prisma, type PrismaClient } from "../src/generated/prisma/client";
import type { AuthPrincipal } from "../src/types/auth";
import { HttpError } from "../src/utils/http-error";
import { applyWaitingWasteRates } from "../src/modules/waste-rate-request/waste-rate-apply";
import type { WasteRateRequestRepository } from "../src/modules/waste-rate-request/waste-rate-request.repository";
import { createWasteRateRequestService } from "../src/modules/waste-rate-request/waste-rate-request.service";
import { wasteRateRequestCreateSchema } from "../src/modules/waste-rate-request/waste-rate-request.validation";

const tx = {} as Prisma.TransactionClient;
const uuid = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;

const waitingItem = (id: string, status = "ACTIVE") => ({
  id: `item-${id}`,
  requestId: "request",
  ingredientEntryId: id,
  oldRate: new Prisma.Decimal("0.1"),
  newRate: new Prisma.Decimal("0.25"),
  IngredientEntry: {
    id,
    status,
    wasteRate: new Prisma.Decimal("0.1"),
    Ingredient: { name: `NL ${id}` },
  },
});

function fakeRepository(items: ReturnType<typeof waitingItem>[]) {
  const calls: string[] = [];
  const repository = {
    waitingItems: () => Promise.resolve(items),
    setWasteRate: (_db: unknown, id: string, rate: Prisma.Decimal) => {
      calls.push(`set:${id}:${rate.toString()}`);
      return Promise.resolve({ id });
    },
    markApplied: (_db: unknown, id: string) => {
      calls.push(`applied:${id}`);
      return Promise.resolve();
    },
    markSuperseded: (_db: unknown, id: string) => {
      calls.push(`superseded:${id}`);
      return Promise.resolve();
    },
  } as unknown as WasteRateRequestRepository;
  return { repository, calls };
}

void test("TASK-30 Q2: áp dụng nguyên liệu mở khoá, giữ chờ nguyên liệu khoá, bỏ nguyên liệu ngừng dùng", async () => {
  const { repository, calls } = fakeRepository([
    waitingItem("a"),
    waitingItem("b"),
    waitingItem("c", "INACTIVE"),
  ]);
  const audits: string[] = [];
  const result = await applyWaitingWasteRates(tx, "school", null, {
    repository,
    audit: {
      record: (
        _tx: unknown,
        _actor: unknown,
        _school: string,
        entry: { summary: string },
      ) => {
        audits.push(entry.summary);
        return Promise.resolve();
      },
    },
    lockedDay: (_tx, _school, id) =>
      Promise.resolve(id === "b" ? new Date("2026-12-12T00:00:00Z") : null),
  });
  assert.equal(result.applied, 1);
  assert.deepEqual(result.waiting, [
    { ingredientEntryId: "b", lockedDay: "12/12/2026" },
  ]);
  assert.deepEqual(calls, [
    "set:a:0.25",
    "applied:item-a",
    "superseded:item-c",
  ]);
  assert.equal(audits.length, 1);
});

void test("Bếp tự quản lý: validate thay đổi (lý do không bắt buộc, không trùng nguyên liệu)", () => {
  assert.equal(
    wasteRateRequestCreateSchema.parse({
      reason: "Rau mùa mưa hao nhiều",
      items: [{ ingredientEntryId: uuid(1), wasteRate: 0.25 }],
    }).items[0].wasteRate,
    "0.2500",
  );
  // Lý do để trống vẫn hợp lệ (service dùng lý do mặc định)
  assert.equal(
    wasteRateRequestCreateSchema.safeParse({
      items: [{ ingredientEntryId: uuid(1), wasteRate: 0.2 }],
    }).success,
    true,
  );
  for (const body of [
    { reason: "x", items: [] },
    {
      reason: "x",
      items: [
        { ingredientEntryId: uuid(1), wasteRate: 0.2 },
        { ingredientEntryId: uuid(1), wasteRate: 0.3 },
      ],
    },
    { reason: "x", items: [{ ingredientEntryId: uuid(1), wasteRate: 1 }] },
  ])
    assert.equal(wasteRateRequestCreateSchema.safeParse(body).success, false);
});

const kitchen: AuthPrincipal = {
  id: uuid(9),
  role: "SCHOOL_KITCHEN_STAFF",
  orgType: "SCHOOL",
  schoolId: uuid(8),
  permissions: ["ingredient_waste_rate.manage"],
} as unknown as AuthPrincipal;

function connectAs(actor: AuthPrincipal) {
  return () =>
    Promise.resolve({
      $transaction: (run: (tx: Prisma.TransactionClient) => Promise<unknown>) =>
        run({
          $queryRaw: () => Promise.resolve([{ id: actor.schoolId }]),
          $executeRaw: () => Promise.resolve(1),
          school: {
            findUnique: () =>
              Promise.resolve({ id: actor.schoolId, status: "ACTIVE" }),
          },
          user: {
            findUnique: () =>
              Promise.resolve({
                ...actor,
                status: "ACTIVE",
                Role: {
                  code: actor.role,
                  type: actor.orgType,
                  rolePermissions: actor.permissions.map((code) => ({
                    permission: { code, isActive: true },
                  })),
                },
                permissionDenials: [],
              }),
          },
        } as unknown as Prisma.TransactionClient),
    } as unknown as PrismaClient);
}

const currentEntries = () =>
  Promise.resolve([{ id: uuid(1), wasteRate: new Prisma.Decimal("0.1") }]);

void test("Bếp lưu tỷ lệ phải khác số đang dùng", async () => {
  const same = createWasteRateRequestService(
    {
      findActiveEntries: currentEntries,
    } as unknown as WasteRateRequestRepository,
    connectAs(kitchen),
  );
  await assert.rejects(
    same.create(
      {
        reason: "Đổi mùa",
        items: [{ ingredientEntryId: uuid(1), wasteRate: "0.1000" }],
      },
      kitchen,
    ),
    (error: unknown) => error instanceof HttpError && error.statusCode === 400,
  );
});

void test("Bếp lưu tỷ lệ: ghi nhận Bếp quyết định và áp dụng ngay, không cần BGH duyệt", async () => {
  const calls: string[] = [];
  const row = {
    id: "r1",
    status: "APPROVED",
    reason: "Bếp cập nhật tỷ lệ hao hụt",
    requestedAt: new Date("2026-12-10T00:00:00Z"),
    reviewedAt: new Date("2026-12-10T00:00:00Z"),
    reviewNote: null,
    requestedBy: { id: kitchen.id, fullName: "Bếp" },
    reviewedBy: { id: kitchen.id, fullName: "Bếp" },
    items: [],
  };
  const repository = {
    findActiveEntries: currentEntries,
    create: (_tx: unknown, input: { reason: string }) => {
      calls.push(`create:${input.reason}`);
      return Promise.resolve(row);
    },
    closePending: (
      _tx: unknown,
      _school: string,
      _id: string,
      data: { status: string; reviewedByUserId?: string },
    ) => {
      calls.push(`close:${data.status}:${data.reviewedByUserId}`);
      return Promise.resolve(1);
    },
    supersedeOlderWaiting: () => {
      calls.push("supersede");
      return Promise.resolve({ count: 0 });
    },
    findById: () => Promise.resolve(row),
  } as unknown as WasteRateRequestRepository;
  const service = createWasteRateRequestService(
    repository,
    connectAs(kitchen),
    () => {
      calls.push("apply");
      return Promise.resolve({ applied: 1, waiting: [] });
    },
  );
  const result = await service.create(
    { items: [{ ingredientEntryId: uuid(1), wasteRate: "0.2000" }] },
    kitchen,
  );
  assert.equal(result.status, "APPROVED");
  assert.deepEqual(calls, [
    "create:Bếp cập nhật tỷ lệ hao hụt",
    `close:APPROVED:${kitchen.id}`,
    "supersede",
    "apply",
  ]);
});

void test("Chỉ Bếp (quyền manage) được lưu; BGH không còn thao tác duyệt", async () => {
  const board = {
    ...kitchen,
    role: "SCHOOL_MANAGEMENT_BOARD",
    permissions: [],
  } as unknown as AuthPrincipal;
  const service = createWasteRateRequestService(
    {} as unknown as WasteRateRequestRepository,
    connectAs(board),
  );
  await assert.rejects(
    service.create(
      { items: [{ ingredientEntryId: uuid(1), wasteRate: "0.2000" }] },
      board,
    ),
    (error: unknown) => error instanceof HttpError && error.statusCode === 403,
  );
  assert.equal("approve" in service, false);
  assert.equal("reject" in service, false);
});
