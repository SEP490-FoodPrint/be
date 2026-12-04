import assert from "node:assert/strict";
import { test } from "node:test";
import type { Prisma } from "../src/generated/prisma/client";
import { isDryDelivery } from "../src/modules/delivery/delivery.service";
import type { ingredientHandlingRepository } from "../src/modules/supplier-onboarding/supplier-onboarding.repository";
import {
  contractHandlingItems,
  createIngredientHandlingService,
  syncIngredientEntries,
} from "../src/modules/supplier-onboarding/supplier-onboarding.service";
import {
  contractPayload,
  validateIngredientHandlingBody,
} from "../src/modules/supplier-onboarding/supplier-onboarding.validation";
import type { AuthPrincipal } from "../src/types/auth";
import { HttpError } from "../src/utils/http-error";
import { formatDateDMY, vietnamToday } from "../src/utils/date-time";
import { RequestValidationError } from "../src/utils/request-validation";
import { testStaff } from "./helpers/authorization";

type HandlingType = "DRY_STOCK" | "DIRECT_USE";
type DryStockKind = "SEASONING" | "DRY_GOODS";
type Entry = {
  id: string;
  ingredientId: string;
  handlingType: HandlingType;
  dryStockKind: DryStockKind | null;
  status: "ACTIVE" | "INACTIVE";
};
const DRY = { handlingType: "DRY_STOCK", dryStockKind: "DRY_GOODS" } as const;
const SEASONING = {
  handlingType: "DRY_STOCK",
  dryStockKind: "SEASONING",
} as const;
const DIRECT = { handlingType: "DIRECT_USE", dryStockKind: null } as const;

const uuid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const supplierId = uuid(100);
const rice = uuid(201);
const salt = uuid(202);
const fish = uuid(203);
const manager: AuthPrincipal = {
  ...testStaff,
  role: "SCHOOL_MANAGEMENT_BOARD",
  permissions: ["supplier_relationship.manage"],
};
const schoolId = manager.schoolId!;

function fakeRepository(options: {
  entries?: Entry[];
  scope?: { ingredientId: string; name: string }[];
  pending?: string[];
  orderDay?: Date;
  served?: boolean;
}) {
  const entries = [...(options.entries ?? [])];
  const events: { action: string; reason: string }[] = [];
  const created: string[] = [];
  const pendingQueries: string[][] = [];
  const repository = {
    findEntries: (_tx: unknown, school: string, ids: string[]) => {
      assert.equal(school, schoolId);
      return Promise.resolve(
        entries.filter((entry) => ids.includes(entry.ingredientId)),
      );
    },
    createEntries: (
      _tx: unknown,
      school: string,
      actorId: string,
      items: {
        ingredientId: string;
        handlingType: HandlingType;
        dryStockKind?: DryStockKind | null;
      }[],
    ) => {
      assert.equal(school, schoolId);
      assert.equal(actorId, manager.id);
      for (const item of items) {
        created.push(item.ingredientId);
        entries.push({
          id: `entry-${item.ingredientId}`,
          ingredientId: item.ingredientId,
          handlingType: item.handlingType,
          dryStockKind: item.dryStockKind ?? null,
          status: "ACTIVE",
        });
      }
      return Promise.resolve({ count: items.length });
    },
    updateEntry: (
      _tx: unknown,
      id: string,
      handlingType: HandlingType,
      dryStockKind: DryStockKind | null,
    ) => {
      const entry = entries.find((row) => row.id === id)!;
      entry.handlingType = handlingType;
      entry.dryStockKind = dryStockKind;
      entry.status = "ACTIVE";
      return Promise.resolve({ id });
    },
    activeContractItems: () =>
      Promise.resolve(
        (options.scope ?? []).map((row) => ({
          ingredientId: row.ingredientId,
          ingredient: {
            name: row.name,
            defaultUnit: "kg",
            ingredientCategory: null,
          },
          contract: {
            id: uuid(300),
            number: "HD-01",
            startsOn: new Date("2026-01-01"),
            endsOn: new Date("2026-12-31"),
            relationshipId: uuid(400),
          },
        })),
      ),
    createEvent: (
      _tx: unknown,
      data: { action: string; reason: string; relationshipId: string },
    ) => {
      assert.equal(data.relationshipId, uuid(400));
      events.push({ action: data.action, reason: data.reason });
      return Promise.resolve({ id: "event" });
    },
  } as unknown as typeof ingredientHandlingRepository;
  const tx = {
    supplyRequest: {
      findMany: (args: Prisma.SupplyRequestFindManyArgs) => {
        assert.deepEqual(args.where?.status, { notIn: ["DRAFT", "CANCELLED"] });
        assert.equal(args.where?.schoolId, schoolId);
        if (options.orderDay)
          assert.deepEqual(
            args.where?.supplyRequestItems?.some?.IngredientEntry,
            {
              ingredientId: { in: [rice] },
            },
          );
        return Promise.resolve(
          options.orderDay
            ? [{ schoolId, requestedDeliveryDate: options.orderDay }]
            : [],
        );
      },
    },
    menuDay: {
      findMany: () =>
        Promise.resolve([
          {
            WeeklyMenu: { isSchoolWide: true, grades: [] },
            menuDayDishes: [
              { mealType: "LUNCH", schoolMeal: { code: "LUNCH" } },
            ],
          },
        ]),
    },
    class: {
      findMany: () =>
        Promise.resolve([
          {
            gradeId: null,
            dailyMealPortions: [
              {
                mealType: "LUNCH",
                schoolMeal: { code: "LUNCH" },
                status: "FINALIZED",
                totalPortions: 30,
                MealAllocation: {
                  status: options.served ? "FINALIZED" : "PLANNED",
                },
              },
            ],
          },
        ]),
    },
    delivery: {
      findMany: (args: Prisma.DeliveryFindManyArgs) => {
        assert.equal(args.where?.schoolId, schoolId);
        const filter = args.where?.deliveryItems?.some?.ingredientId;
        assert(typeof filter === "object" && Array.isArray(filter.in));
        pendingQueries.push(filter.in);
        return Promise.resolve(
          (options.pending ?? []).map((deliveryNo) => ({
            deliveryNo,
            createdAt: new Date("2026-11-29T01:00:00Z"),
          })),
        );
      },
    },
  } as unknown as Prisma.TransactionClient;
  return { repository, tx, entries, events, created, pendingQueries };
}

function service({ repository, tx }: ReturnType<typeof fakeRepository>) {
  let writes = 0;
  const handling = createIngredientHandlingService({
    repository,
    write: (_principal, actualSupplier, operation) => {
      writes += 1;
      assert.equal(actualSupplier, supplierId);
      return operation(tx, manager, schoolId);
    },
  });
  return { ...handling, writes: () => writes };
}

void test("contract draft payload requires a handling type for every ingredient", () => {
  const ok = contractPayload(
    {
      supplierId,
      items: [
        { ingredientId: rice, ...DRY },
        { ingredientId: fish, handlingType: "DIRECT_USE" },
        { ingredientId: salt, ...SEASONING },
      ],
    },
    true,
  );
  assert.deepEqual(ok.ingredientIds, [rice, fish, salt]);
  assert.deepEqual(ok.items, [
    { ingredientId: rice, ...DRY },
    { ingredientId: fish, ...DIRECT },
    { ingredientId: salt, ...SEASONING },
  ]);

  for (const items of [
    [{ ingredientId: rice }],
    [{ ingredientId: rice, handlingType: "FRESH" }],
    [
      { ingredientId: rice, ...DRY },
      { ingredientId: rice, ...DIRECT },
    ],
    // TC1 (TASK-13): đồ lưu kho phải chọn Gia vị / Đồ khô.
    [{ ingredientId: rice, handlingType: "DRY_STOCK" }],
    [{ ingredientId: rice, handlingType: "DRY_STOCK", dryStockKind: null }],
    [{ ingredientId: rice, handlingType: "DRY_STOCK", dryStockKind: "SPICE" }],
    // TC2: đồ dùng ngay không mang loại con.
    [
      {
        ingredientId: fish,
        handlingType: "DIRECT_USE",
        dryStockKind: "DRY_GOODS",
      },
    ],
    undefined,
  ])
    assert.throws(
      () => contractPayload({ supplierId, items }, true),
      RequestValidationError,
    );
  assert.throws(
    () => contractPayload({ supplierId, ingredientIds: [rice] }, true),
    (error: unknown) => error instanceof HttpError && error.statusCode === 400,
  );
  assert.throws(
    () => validateIngredientHandlingBody({ items: [] }),
    RequestValidationError,
  );
});

void test("activation rejects contract lines without a handling type", () => {
  assert.throws(
    () =>
      contractHandlingItems([
        { ingredientId: rice, ...DRY },
        { ingredientId: salt, handlingType: null },
      ]),
    (error: unknown) => error instanceof HttpError && error.statusCode === 409,
  );
  // Hồ sơ cũ đã chọn Lưu kho nhưng chưa chọn Gia vị / Đồ khô cũng không kích hoạt được.
  assert.throws(
    () =>
      contractHandlingItems([
        { ingredientId: rice, handlingType: "DRY_STOCK", dryStockKind: null },
      ]),
    (error: unknown) =>
      error instanceof HttpError &&
      error.statusCode === 409 &&
      error.message.includes("Gia vị/Đồ khô"),
  );
  assert.deepEqual(
    contractHandlingItems([
      { ingredientId: rice, ...DRY },
      { ingredientId: fish, handlingType: "DIRECT_USE", dryStockKind: null },
    ]),
    [
      { ingredientId: rice, ...DRY },
      { ingredientId: fish, ...DIRECT },
    ],
  );
});

void test("activation creates missing entries and updates existing ones without duplicates", async () => {
  const fake = fakeRepository({
    entries: [
      {
        id: "entry-salt",
        ingredientId: salt,
        ...DIRECT,
        status: "INACTIVE",
      },
    ],
  });
  // TC3 (TASK-13): kích hoạt ghi loại Gia vị / Đồ khô sang IngredientEntry.
  const changes = await syncIngredientEntries(
    fake.tx,
    schoolId,
    manager.id,
    [
      { ingredientId: rice, ...DRY },
      { ingredientId: salt, ...SEASONING },
    ],
    fake.repository,
  );
  assert.deepEqual(fake.created, [rice]);
  assert.equal(fake.entries.length, 2);
  assert.deepEqual(
    fake.entries.map((entry) => [
      entry.ingredientId,
      entry.handlingType,
      entry.dryStockKind,
      entry.status,
    ]),
    [
      [salt, "DRY_STOCK", "SEASONING", "ACTIVE"],
      [rice, "DRY_STOCK", "DRY_GOODS", "ACTIVE"],
    ],
  );
  assert.deepEqual(changes, [
    { ingredientId: rice, from: null, to: DRY },
    { ingredientId: salt, from: DIRECT, to: SEASONING },
  ]);

  const again = await syncIngredientEntries(
    fake.tx,
    schoolId,
    manager.id,
    [{ ingredientId: rice, ...DRY }],
    fake.repository,
  );
  assert.deepEqual(again, []);
  assert.deepEqual(fake.created, [rice]);
});

void test("handling update is limited to contract managers", async () => {
  const fake = fakeRepository({ scope: [{ ingredientId: rice, name: "Gạo" }] });
  const handling = service(fake);
  for (const actor of [
    { ...manager, permissions: [] },
    { ...manager, role: "SCHOOL_KITCHEN_STAFF" },
  ])
    await assert.rejects(
      handling.updateIngredientHandling(
        actor,
        { supplierId },
        { items: [{ ingredientId: rice, ...DIRECT }] },
      ),
      (error: unknown) =>
        error instanceof HttpError && error.statusCode === 403,
    );
  assert.equal(handling.writes(), 0);
});

void test("handling update rejects ingredients outside the active contract", async () => {
  const fake = fakeRepository({
    scope: [{ ingredientId: rice, name: "Gạo" }],
    entries: [
      {
        id: "entry-rice",
        ingredientId: rice,
        ...DRY,
        status: "ACTIVE",
      },
    ],
  });
  await assert.rejects(
    service(fake).updateIngredientHandling(
      manager,
      { supplierId },
      {
        items: [
          { ingredientId: rice, ...DIRECT },
          { ingredientId: fish, ...DIRECT },
        ],
      },
    ),
    (error: unknown) => error instanceof HttpError && error.statusCode === 409,
  );
  assert.equal(fake.entries[0].handlingType, "DRY_STOCK");
  assert.equal(fake.events.length, 0);
});

void test("handling update is blocked while an arrived or pending delivery carries the ingredient", async () => {
  const fake = fakeRepository({
    scope: [{ ingredientId: rice, name: "Gạo" }],
    entries: [
      {
        id: "entry-rice",
        ingredientId: rice,
        ...DRY,
        status: "ACTIVE",
      },
    ],
    pending: ["DLV-001"],
  });
  await assert.rejects(
    service(fake).updateIngredientHandling(
      manager,
      { supplierId },
      { items: [{ ingredientId: rice, ...DIRECT }] },
    ),
    (error: unknown) =>
      error instanceof HttpError &&
      error.statusCode === 409 &&
      error.message.includes("DLV-001"),
  );
  assert.deepEqual(fake.pendingQueries, [[rice]]);
  assert.equal(fake.entries[0].handlingType, "DRY_STOCK");
  assert.equal(fake.events.length, 0);
});

void test("handling update saves once, writes one event and reclassifies upcoming deliveries", async () => {
  const fake = fakeRepository({
    scope: [
      { ingredientId: rice, name: "Gạo" },
      { ingredientId: salt, name: "Muối" },
    ],
    entries: [
      {
        id: "entry-rice",
        ingredientId: rice,
        ...DRY,
        status: "ACTIVE",
      },
      {
        id: "entry-salt",
        ingredientId: salt,
        ...DRY,
        status: "ACTIVE",
      },
    ],
  });
  const [riceEntry, saltEntry] = fake.entries;
  const upcoming = {
    deliveryItems: [
      { IngredientEntry: riceEntry, SupplyRequestItem: null },
      { IngredientEntry: saltEntry, SupplyRequestItem: null },
    ],
  };
  assert.equal(isDryDelivery(upcoming), true);

  const handling = service(fake);
  const result = await handling.updateIngredientHandling(
    manager,
    { supplierId },
    {
      items: [
        { ingredientId: rice, ...DIRECT },
        { ingredientId: salt, ...DRY },
      ],
    },
  );
  assert.equal(handling.writes(), 1);
  assert.deepEqual(result.changes, [
    { ingredientId: rice, from: DRY, to: DIRECT, name: "Gạo" },
  ]);
  assert.deepEqual(fake.pendingQueries, [[rice]]);
  assert.deepEqual(fake.events, [
    {
      action: "INGREDIENT_HANDLING_CHANGED",
      reason: "Gạo: Lưu kho – Đồ khô → Dùng ngay",
    },
  ]);
  assert.equal(isDryDelivery(upcoming), false);

  const unchanged = await handling.updateIngredientHandling(
    manager,
    { supplierId },
    { items: [{ ingredientId: rice, ...DIRECT }] },
  );
  assert.deepEqual(unchanged.changes, []);
  assert.equal(fake.events.length, 1);
});

for (const served of [false, true]) {
  void test(`T01 A4: đơn đã đặt, bàn giao xong = ${served}`, async () => {
    const orderDay = vietnamToday();
    const fake = fakeRepository({
      orderDay,
      served,
      scope: [{ ingredientId: rice, name: "Gạo" }],
      entries: [
        {
          id: "entry-rice",
          ingredientId: rice,
          ...DRY,
          status: "ACTIVE",
        },
      ],
    });
    const update = () =>
      service(fake).updateIngredientHandling(
        manager,
        { supplierId },
        {
          items: [{ ingredientId: rice, ...DIRECT }],
        },
      );
    if (served) {
      assert.deepEqual((await update()).changes[0].to, DIRECT);
      assert.equal(fake.events.length, 1);
    } else {
      const locked = (error: unknown) =>
        error instanceof HttpError &&
        error.statusCode === 409 &&
        error.message.includes(formatDateDMY(orderDay));
      await assert.rejects(update, locked);
      // activateContract calls the same synchronization inside its write transaction.
      await assert.rejects(
        syncIngredientEntries(
          fake.tx,
          schoolId,
          manager.id,
          [{ ingredientId: rice, ...DIRECT }],
          fake.repository,
        ),
        locked,
      );
      assert.equal(fake.entries[0].handlingType, "DRY_STOCK");
      assert.deepEqual(fake.events, []);
    }
  });
}

void test("TASK-13 TC4: đổi Gia vị ↔ Đồ khô không bị khóa theo chuyến, đổi sang Dùng ngay thì xóa loại con", async () => {
  const fake = fakeRepository({
    scope: [{ ingredientId: salt, name: "Muối" }],
    entries: [
      {
        id: "entry-salt",
        ingredientId: salt,
        ...DRY,
        status: "ACTIVE",
      },
    ],
    // Có chuyến đang chờ: chỉ chặn khi đổi Lưu kho ↔ Dùng ngay.
    pending: ["DLV-009"],
  });
  const handling = service(fake);
  const kindOnly = await handling.updateIngredientHandling(
    manager,
    { supplierId },
    { items: [{ ingredientId: salt, ...SEASONING }] },
  );
  assert.deepEqual(kindOnly.changes, [
    { ingredientId: salt, from: DRY, to: SEASONING, name: "Muối" },
  ]);
  assert.deepEqual(fake.pendingQueries, []);
  assert.equal(fake.entries[0].dryStockKind, "SEASONING");
  assert.deepEqual(fake.events, [
    {
      action: "INGREDIENT_HANDLING_CHANGED",
      reason: "Muối: Lưu kho – Đồ khô → Lưu kho – Gia vị",
    },
  ]);

  const free = fakeRepository({
    scope: [{ ingredientId: salt, name: "Muối" }],
    entries: [
      {
        id: "entry-salt",
        ingredientId: salt,
        ...SEASONING,
        status: "ACTIVE",
      },
    ],
  });
  const toDirect = await service(free).updateIngredientHandling(
    manager,
    { supplierId },
    { items: [{ ingredientId: salt, ...DIRECT }] },
  );
  assert.deepEqual(toDirect.changes[0].to, DIRECT);
  assert.equal(free.entries[0].handlingType, "DIRECT_USE");
  assert.equal(free.entries[0].dryStockKind, null);
});
