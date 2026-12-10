import assert from "node:assert/strict";
import test from "node:test";
import { Prisma, type PrismaClient } from "../src/generated/prisma/client";
import type { AuthPrincipal } from "../src/types/auth";
import { HttpError } from "../src/utils/http-error";
import { applyWaitingWasteRates } from "../src/modules/waste-rate-request/waste-rate-apply";
import type { WasteRateRequestRepository } from "../src/modules/waste-rate-request/waste-rate-request.repository";
import { createWasteRateRequestService } from "../src/modules/waste-rate-request/waste-rate-request.service";
import {
  wasteRateRequestCreateSchema,
  wasteRateRequestRejectSchema,
} from "../src/modules/waste-rate-request/waste-rate-request.validation";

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

void test("TASK-30: validate đề xuất (lý do bắt buộc, không trùng nguyên liệu) và từ chối cần lý do", () => {
  assert.equal(
    wasteRateRequestCreateSchema.parse({
      reason: "Rau mùa mưa hao nhiều",
      items: [{ ingredientEntryId: uuid(1), wasteRate: 0.25 }],
    }).items[0].wasteRate,
    "0.2500",
  );
  for (const body of [
    { reason: " ", items: [{ ingredientEntryId: uuid(1), wasteRate: 0.2 }] },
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
  assert.equal(
    wasteRateRequestRejectSchema.safeParse({ note: "" }).success,
    false,
  );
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

void test("TASK-30: mỗi trường một đề xuất chờ; đề xuất phải có tỷ lệ khác số đang dùng", async () => {
  const input = {
    reason: "Đổi mùa",
    items: [{ ingredientEntryId: uuid(1), wasteRate: "0.1000" }],
  };
  const pending = createWasteRateRequestService(
    {
      findPendingId: () => Promise.resolve({ id: "p" }),
    } as unknown as WasteRateRequestRepository,
    connectAs(kitchen),
  );
  await assert.rejects(
    pending.create(input, kitchen),
    (error: unknown) => error instanceof HttpError && error.statusCode === 409,
  );
  const same = createWasteRateRequestService(
    {
      findPendingId: () => Promise.resolve(null),
      findActiveEntries: () =>
        Promise.resolve([
          { id: uuid(1), wasteRate: new Prisma.Decimal("0.1") },
        ]),
    } as unknown as WasteRateRequestRepository,
    connectAs(kitchen),
  );
  await assert.rejects(
    same.create(input, kitchen),
    (error: unknown) => error instanceof HttpError && error.statusCode === 400,
  );
});
