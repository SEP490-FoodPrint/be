import { measurementUnitMock } from "./helpers/measurement-unit-mock";
import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { Prisma, type PrismaClient } from "../src/generated/prisma/client";
import { globalErrorHandler } from "../src/middlewares/error.middleware";
import {
  CONCURRENT_DISH_VERSION,
  DUPLICATE_DISH_NAME,
  decideDishEditMode,
  dishRecipeRepository,
  dishWriteError,
} from "../src/modules/dish/dish.repository";
import { createDishRouter } from "../src/modules/dish/dish.routes";
import {
  assertDishNameFree,
  createDishRecipeService,
  dishRecipeService,
} from "../src/modules/dish/dish.service";
import { validateDishRecipe } from "../src/modules/dish/dish.validation";
import { replaceDishInEditableMenus } from "../src/modules/menu/menu-dish-replacement";
import {
  menuRepository,
  type MenuDetailRow,
} from "../src/modules/menu/menu.repository";
import { createMenuService } from "../src/modules/menu/menu.service";
import { validateMenuWrite } from "../src/modules/menu/menu.validation";
import { principalFromIdentity } from "../src/utils/authorization";
import { HttpError } from "../src/utils/http-error";
import { startHttp } from "./helpers/http";
import { testStaff } from "./helpers/authorization";

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const schoolId = id(3);

function makePrincipal(
  permissions = [
    "menu.view",
    "menu.create",
    "menu.update",
    "class_allergy.view",
  ],
) {
  return principalFromIdentity({
    id: id(1),
    username: "nutrition",
    fullName: "Nutrition",
    status: "ACTIVE",
    roleId: id(2),
    schoolId,
    supplierId: null,
    communeFoodSafetyUnitId: null,
    permissionDenials: [],
    Role: {
      code: "SCHOOL_NUTRITION_OFFICER",
      type: "SCHOOL",
      rolePermissions: permissions.map((code) => ({
        permission: { code, isActive: true },
      })),
    },
  });
}

function makeDishInput(name = "Canh chua cá") {
  return validateDishRecipe({
    name,
    standardQuantity: "100",
    standardUnit: "g",
    lines: [
      {
        ingredientEntryId: id(8),
        ingredientRole: "MAIN",
        requiredQuantity: "80",
        unit: "g",
      },
    ],
  });
}

function makeIngredientEntry() {
  return {
    id: id(8),
    schoolId,
    status: "ACTIVE",
    handlingType: "DRY_STOCK",
    dryStockKind: "DRY_GOODS",
    ingredientId: id(7),
    Ingredient: {
      id: id(7),
      name: "Cá",
      status: "ACTIVE",
      defaultUnit: "g",
      supplierId: id(30),
      ingredientCategory: null,
      Supplier: {
        name: "NCC A",
        status: "ACTIVE",
        schoolSupplierRelationships: [{ schoolId }],
      },
    },
  };
}

function makeDishRow(
  dishId: string,
  name: string,
  overrides: Partial<{
    status: "ACTIVE" | "INACTIVE";
    previousDishId: string | null;
    categoryId: string | null;
  }> = {},
) {
  const entry = makeIngredientEntry();
  return {
    id: dishId,
    schoolId,
    name,
    status: overrides.status ?? "ACTIVE",
    previousDishId: overrides.previousDishId ?? null,
    categoryId: overrides.categoryId ?? null,
    schoolCategory: null,
    description: null,
    standardQuantity: new Prisma.Decimal("100"),
    standardUnit: "g",
    schoolMeals: [],
    gradeRecipes: [],
    dishIngredientEntries: [
      {
        ingredientEntryId: id(8),
        ingredientRole: "MAIN",
        requiredQuantity: new Prisma.Decimal("80"),
        unit: "g",
        IngredientEntry: entry,
      },
    ],
  };
}

void test("1. decideDishEditMode covers 0/1/2 menus, editable vs approved past/future, and external usage", () => {
  const futureDate = new Date("2026-12-15T00:00:00Z");

  // 0 thực đơn -> IN_PLACE
  assert.deepEqual(
    decideDishEditMode({
      lockedUntil: null,
      usedOutsideMenu: false,
      weeklyMenuCount: 0,
      allMenuDaysEditable: true,
    }),
    { mode: "IN_PLACE", lockedUntil: null },
  );

  // 1 thực đơn DRAFT / REVISION_REQUIRED -> IN_PLACE
  assert.deepEqual(
    decideDishEditMode({
      lockedUntil: null,
      usedOutsideMenu: false,
      weeklyMenuCount: 1,
      allMenuDaysEditable: true,
    }),
    { mode: "IN_PLACE", lockedUntil: null },
  );

  // 2 thực đơn DRAFT -> NEW_VERSION
  assert.deepEqual(
    decideDishEditMode({
      lockedUntil: null,
      usedOutsideMenu: false,
      weeklyMenuCount: 2,
      allMenuDaysEditable: true,
    }),
    { mode: "NEW_VERSION", lockedUntil: null },
  );

  // 1 thực đơn APPROVED đã qua -> NEW_VERSION
  assert.deepEqual(
    decideDishEditMode({
      lockedUntil: null,
      usedOutsideMenu: false,
      weeklyMenuCount: 1,
      allMenuDaysEditable: false,
    }),
    { mode: "NEW_VERSION", lockedUntil: null },
  );

  // APPROVED/PENDING ngày >= hôm nay -> LOCKED
  assert.deepEqual(
    decideDishEditMode({
      lockedUntil: futureDate,
      usedOutsideMenu: true,
      weeklyMenuCount: 3,
      allMenuDaysEditable: false,
    }),
    { mode: "LOCKED", lockedUntil: futureDate },
  );

  // Có mẻ nấu / kế hoạch đợt -> NEW_VERSION
  assert.deepEqual(
    decideDishEditMode({
      lockedUntil: null,
      usedOutsideMenu: true,
      weeklyMenuCount: 1,
      allMenuDaysEditable: true,
    }),
    { mode: "NEW_VERSION", lockedUntil: null },
  );
});

void test("1b. dishRecipeRepository.editModes classifies dishes in batch across menu states and external references", async () => {
  const today = new Date("2026-12-08T00:00:00Z");
  const dZero = id(10);
  const dOneDraft = id(11);
  const dOneRevision = id(12);
  const dTwoDrafts = id(13);
  const dPastApproved = id(14);
  const dFuturePending = id(15);
  const dBatch = id(16);
  const dPlan = id(17);

  const tx = {
    menuDayDish: {
      findMany: () =>
        Promise.resolve([
          {
            dishId: dOneDraft,
            MenuDay: {
              menuDate: new Date("2026-12-09T00:00:00Z"),
              approvalStatus: "DRAFT",
              weeklyMenuId: id(101),
              WeeklyMenu: { status: "DRAFT" },
            },
          },
          {
            dishId: dOneRevision,
            MenuDay: {
              menuDate: new Date("2026-12-09T00:00:00Z"),
              approvalStatus: "REVISION_REQUIRED",
              weeklyMenuId: id(102),
              WeeklyMenu: { status: "REVISION_REQUIRED" },
            },
          },
          {
            dishId: dTwoDrafts,
            MenuDay: {
              menuDate: new Date("2026-12-09T00:00:00Z"),
              approvalStatus: "DRAFT",
              weeklyMenuId: id(101),
              WeeklyMenu: { status: "DRAFT" },
            },
          },
          {
            dishId: dTwoDrafts,
            MenuDay: {
              menuDate: new Date("2026-12-16T00:00:00Z"),
              approvalStatus: "DRAFT",
              weeklyMenuId: id(103),
              WeeklyMenu: { status: "DRAFT" },
            },
          },
          {
            dishId: dPastApproved,
            MenuDay: {
              menuDate: new Date("2026-12-01T00:00:00Z"),
              approvalStatus: "APPROVED",
              weeklyMenuId: id(104),
              WeeklyMenu: { status: "APPROVED" },
            },
          },
          {
            dishId: dFuturePending,
            MenuDay: {
              menuDate: new Date("2026-12-10T00:00:00Z"),
              approvalStatus: "PENDING_APPROVAL",
              weeklyMenuId: id(105),
              WeeklyMenu: { status: "PENDING_APPROVAL" },
            },
          },
        ]),
    },
    cookingBatch: { findMany: () => Promise.resolve([]) },
    cookingBatchDish: { findMany: () => Promise.resolve([{ dishId: dBatch }]) },
    supplyRoundDishPlan: {
      findMany: () => Promise.resolve([{ dishId: dPlan }]),
    },
    supplyRoundLeftover: { findMany: () => Promise.resolve([]) },
  };

  const modes = await dishRecipeRepository.editModes(
    tx as never,
    schoolId,
    [
      dZero,
      dOneDraft,
      dOneRevision,
      dTwoDrafts,
      dPastApproved,
      dFuturePending,
      dBatch,
      dPlan,
    ],
    today,
  );
  assert.equal(modes.get(dZero)?.mode, "IN_PLACE");
  assert.equal(modes.get(dOneDraft)?.mode, "IN_PLACE");
  assert.equal(modes.get(dOneRevision)?.mode, "IN_PLACE");
  assert.equal(modes.get(dTwoDrafts)?.mode, "NEW_VERSION");
  assert.equal(modes.get(dPastApproved)?.mode, "NEW_VERSION");
  assert.equal(modes.get(dFuturePending)?.mode, "LOCKED");
  assert.equal(
    modes.get(dFuturePending)?.lockedUntil?.toISOString().slice(0, 10),
    "2026-12-10",
  );
  assert.equal(modes.get(dBatch)?.mode, "NEW_VERSION");
  assert.equal(modes.get(dPlan)?.mode, "NEW_VERSION");
});

void test("2. save NEW_VERSION deactivates old dish, links previousDishId, updates editable menus and returns metadata", async (t) => {
  const oldId = id(20);
  const newId = id(21);
  const draftMenuId = id(301);
  const revisionMenuId = id(302);
  const draftDayId = id(401);
  const revisionDayId = id(402);
  const lunchMealId = id(501);
  const principal = makePrincipal();

  const oldRow = makeDishRow(oldId, "Canh chua cá");
  const newRow = makeDishRow(newId, "Canh chua cá", { previousDishId: oldId });
  const dishStatuses = new Map<string, string>([[oldId, "ACTIVE"]]);
  const createdDayDishes: {
    menuDayId: string;
    dishId: string;
    displayOrder: number | null;
  }[] = [];
  const deletedDayDishes: { menuDayId: string; dishId: string }[] = [];

  const tx = {
    $queryRaw: (strings: TemplateStringsArray) => {
      const sql = strings.join("?");
      if (sql.includes("foodprint.schools"))
        return Promise.resolve([{ id: schoolId }]);
      if (sql.includes("foodprint.dishes") && sql.includes("FOR UPDATE")) {
        return Promise.resolve([
          { id: oldId, status: dishStatuses.get(oldId) },
        ]);
      }
      return Promise.resolve([]);
    },
    user: {
      findUnique: () =>
        Promise.resolve({
          ...principal,
          status: "ACTIVE",
          permissionDenials: [],
          Role: {
            code: principal.role,
            type: "SCHOOL",
            rolePermissions: principal.permissions.map((code) => ({
              permission: { code, isActive: true },
            })),
          },
        }),
    },
    school: { findUnique: () => Promise.resolve({ status: "ACTIVE" }) },
    measurementUnitAlias: measurementUnitMock,
    ingredientEntry: {
      findMany: () => Promise.resolve([makeIngredientEntry()]),
    },
    cookingBatch: { findMany: () => Promise.resolve([]) },
    cookingBatchDish: { findMany: () => Promise.resolve([]) },
    supplyRoundDishPlan: { findMany: () => Promise.resolve([]) },
    supplyRoundLeftover: { findMany: () => Promise.resolve([]) },
    menuDay: {
      findMany: () =>
        Promise.resolve([
          {
            id: draftDayId,
            weeklyMenuId: draftMenuId,
            approvalStatus: "DRAFT",
            WeeklyMenu: { status: "DRAFT", grades: [] },
            menuDayDishes: [
              {
                dishId: oldId,
                schoolMealId: lunchMealId,
                displayOrder: 2,
                portionSize: null,
                portionUnit: null,
              },
            ],
          },
          {
            id: revisionDayId,
            weeklyMenuId: revisionMenuId,
            approvalStatus: "REVISION_REQUIRED",
            WeeklyMenu: { status: "REVISION_REQUIRED", grades: [] },
            menuDayDishes: [
              {
                dishId: oldId,
                schoolMealId: lunchMealId,
                displayOrder: 1,
                portionSize: null,
                portionUnit: null,
              },
            ],
          },
        ]),
    },
    menuMealPortionGroupDish: {
      findMany: () => Promise.resolve([]),
      deleteMany: () => Promise.resolve({ count: 0 }),
      createMany: () => Promise.resolve({ count: 0 }),
    },
    menuDayDish: {
      // Trước khi lưu, 2 thực đơn chứa món cũ; sau khi đổi món, chính 2 thực đơn đó chứa món mới.
      findMany: ({ where }: { where: { dishId: { in: string[] } } }) => {
        const dishId = where.dishId.in[0];
        return Promise.resolve([
          {
            dishId,
            MenuDay: {
              menuDate: new Date("2026-12-09T00:00:00Z"),
              approvalStatus: "DRAFT",
              weeklyMenuId: draftMenuId,
              WeeklyMenu: { status: "DRAFT" },
            },
          },
          {
            dishId,
            MenuDay: {
              menuDate: new Date("2026-12-16T00:00:00Z"),
              approvalStatus: "REVISION_REQUIRED",
              weeklyMenuId: revisionMenuId,
              WeeklyMenu: { status: "REVISION_REQUIRED" },
            },
          },
        ]);
      },
      deleteMany: ({
        where,
      }: {
        where: { menuDayId: string; dishId: string };
      }) => {
        deletedDayDishes.push({
          menuDayId: where.menuDayId,
          dishId: where.dishId,
        });
        return Promise.resolve({ count: 1 });
      },
      create: ({
        data,
      }: {
        data: {
          menuDayId: string;
          dishId: string;
          displayOrder: number | null;
        };
      }) => {
        createdDayDishes.push({
          menuDayId: data.menuDayId,
          dishId: data.dishId,
          displayOrder: data.displayOrder,
        });
        return Promise.resolve(data);
      },
    },
    menuDayDishIngredient: {
      deleteMany: () => Promise.resolve({ count: 1 }),
      createMany: () => Promise.resolve({ count: 1 }),
    },
    menuMealSeasoning: {
      deleteMany: () => Promise.resolve({ count: 0 }),
      createMany: () => Promise.resolve({ count: 0 }),
    },
    dish: {
      findMany: ({ where }: { where: { id: { in: string[] } } }) => {
        if (where.id.in.includes(newId)) return Promise.resolve([newRow]);
        return Promise.resolve(
          dishStatuses.get(oldId) === "ACTIVE" ? [oldRow] : [],
        );
      },
      findFirst: () =>
        Promise.resolve({ id: oldId, status: dishStatuses.get(oldId) }),
      update: ({
        where,
        data,
      }: {
        where: { id: string };
        data: { status: string };
      }) => {
        dishStatuses.set(where.id, data.status);
        return Promise.resolve({ ...oldRow, status: data.status });
      },
      create: ({
        data,
      }: {
        data: { previousDishId: string; name: string };
      }) => {
        assert.equal(dishStatuses.get(oldId), "INACTIVE");
        assert.equal(data.previousDishId, oldId);
        dishStatuses.set(newId, "ACTIVE");
        return Promise.resolve(newRow);
      },
    },
  };

  const db = {
    $transaction: (op: (client: typeof tx) => Promise<unknown>) => op(tx),
  } as unknown as PrismaClient;

  const service = createDishRecipeService(() => Promise.resolve(db));
  const saved = await service.save(
    oldId,
    makeDishInput("Canh chua cá"),
    principal,
  );

  assert.equal(dishStatuses.get(oldId), "INACTIVE");
  assert.equal(saved.id, newId);
  assert.equal(saved.previousDishId, oldId);
  assert.equal(saved.hasVersions, true);
  assert.equal(saved.replacedDishId, oldId);
  assert.deepEqual(saved.updatedMenuIds, [draftMenuId, revisionMenuId]);
  assert.equal(saved.editMode, "NEW_VERSION");
  assert.deepEqual(deletedDayDishes, [
    { menuDayId: draftDayId, dishId: oldId },
    { menuDayId: revisionDayId, dishId: oldId },
  ]);
  assert.deepEqual(createdDayDishes, [
    { menuDayId: draftDayId, dishId: newId, displayOrder: 2 },
    { menuDayId: revisionDayId, dishId: newId, displayOrder: 1 },
  ]);
  void t;
});

void test("3. save IN_PLACE keeps existing dish id, and LOCKED dish returns 409", async () => {
  const dishId = id(25);
  const principal = makePrincipal();
  let mode: "IN_PLACE" | "LOCKED" = "IN_PLACE";
  let updatedId: string | undefined;

  const row = makeDishRow(dishId, "Cơm trắng");
  const tx = {
    $queryRaw: () => Promise.resolve([{ id: schoolId }]),
    user: {
      findUnique: () =>
        Promise.resolve({
          ...principal,
          status: "ACTIVE",
          permissionDenials: [],
          Role: {
            code: principal.role,
            type: "SCHOOL",
            rolePermissions: principal.permissions.map((code) => ({
              permission: { code, isActive: true },
            })),
          },
        }),
    },
    school: { findUnique: () => Promise.resolve({ status: "ACTIVE" }) },
    measurementUnitAlias: measurementUnitMock,
    ingredientEntry: {
      findMany: () => Promise.resolve([makeIngredientEntry()]),
    },
    cookingBatch: { findMany: () => Promise.resolve([]) },
    cookingBatchDish: { findMany: () => Promise.resolve([]) },
    supplyRoundDishPlan: { findMany: () => Promise.resolve([]) },
    supplyRoundLeftover: { findMany: () => Promise.resolve([]) },
    menuDayDish: {
      findMany: () =>
        Promise.resolve(
          mode === "LOCKED"
            ? [
                {
                  dishId,
                  MenuDay: {
                    menuDate: new Date("2099-01-10T00:00:00Z"),
                    approvalStatus: "APPROVED",
                    weeklyMenuId: id(100),
                    WeeklyMenu: { status: "APPROVED" },
                  },
                },
              ]
            : [],
        ),
    },
    dishIngredientEntry: { deleteMany: () => Promise.resolve({ count: 1 }) },
    dish: {
      findMany: () => Promise.resolve([row]),
      findFirst: () => Promise.resolve({ id: dishId, status: "ACTIVE" }),
      update: ({ where }: { where: { id: string } }) => {
        updatedId = where.id;
        return Promise.resolve(row);
      },
    },
  };

  const db = {
    $transaction: (op: (client: typeof tx) => Promise<unknown>) => op(tx),
  } as unknown as PrismaClient;

  const service = createDishRecipeService(() => Promise.resolve(db));
  const result = await service.save(
    dishId,
    makeDishInput("Cơm trắng"),
    principal,
  );
  assert.equal(updatedId, dishId);
  assert.equal(result.id, dishId);
  assert.equal(result.replacedDishId, null);
  assert.deepEqual(result.updatedMenuIds, []);
  assert.equal(result.editMode, "IN_PLACE");

  mode = "LOCKED";
  await assert.rejects(
    service.save(dishId, makeDishInput("Cơm trắng"), principal),
    (error: unknown) =>
      error instanceof HttpError &&
      error.statusCode === 409 &&
      error.message.includes("11/01/2099"),
  );
});

void test("4. assertDishNameFree allows inactive version names and rejects another active dish", () => {
  const oldId = id(30);
  const otherActiveId = id(31);
  assert.doesNotThrow(() =>
    assertDishNameFree({ id: oldId, status: "INACTIVE" }, oldId),
  );
  assert.doesNotThrow(() =>
    assertDishNameFree({ id: oldId, status: "INACTIVE" }, id(32)),
  );
  assert.doesNotThrow(() =>
    assertDishNameFree({ id: oldId, status: "ACTIVE" }, oldId),
  );
  assert.throws(
    () => assertDishNameFree({ id: otherActiveId, status: "ACTIVE" }, oldId),
    (error: unknown) =>
      error instanceof HttpError &&
      error.statusCode === 409 &&
      error.message === DUPLICATE_DISH_NAME,
  );
});

void test("5. dishWriteError maps uq_dishes_previous_dish_id P2002 to 409 concurrent version message", () => {
  assert.throws(
    () =>
      dishWriteError({
        code: "P2002",
        meta: {
          driverAdapterError: {
            cause: { constraint: { index: "uq_dishes_previous_dish_id" } },
          },
        },
      }),
    (error: unknown) =>
      error instanceof HttpError &&
      error.statusCode === 409 &&
      error.message === CONCURRENT_DISH_VERSION,
  );
  assert.throws(
    () =>
      dishWriteError({
        code: "P2002",
        meta: { target: ["previous_dish_id"] },
      }),
    (error: unknown) =>
      error instanceof HttpError &&
      error.statusCode === 409 &&
      error.message === CONCURRENT_DISH_VERSION,
  );
  assert.throws(
    () =>
      dishWriteError({
        code: "P2002",
        meta: { target: ["school_id", "name"] },
      }),
    (error: unknown) =>
      error instanceof HttpError &&
      error.statusCode === 409 &&
      error.message === DUPLICATE_DISH_NAME,
  );
});

void test("5b. forkDish returns 409 concurrent version when the locked dish was already replaced, null when missing", async () => {
  const writes: string[] = [];
  const txFor = (rows: { id: string; status: string }[]) =>
    ({
      $queryRaw: () => Promise.resolve(rows),
      dish: {
        update: () => {
          writes.push("update");
          return Promise.resolve({});
        },
        create: () => {
          writes.push("create");
          return Promise.resolve({});
        },
      },
    }) as never;
  const args: [string, null, { quantity: string; unit: string }, null, []] = [
    "Canh chua cá",
    null,
    { quantity: "100", unit: "g" },
    null,
    [],
  ];

  await assert.rejects(
    dishRecipeRepository.forkDish(
      txFor([{ id: id(26), status: "INACTIVE" }]),
      schoolId,
      id(26),
      ...args,
    ),
    (error: unknown) =>
      error instanceof HttpError &&
      error.statusCode === 409 &&
      error.message === CONCURRENT_DISH_VERSION,
  );
  assert.equal(
    await dishRecipeRepository.forkDish(txFor([]), schoolId, id(27), ...args),
    null,
  );
  assert.deepEqual(writes, []);
});

void test("6. replaceDishInEditableMenus updates only editable days, keeps approved/pending intact, and deduplicates existing newId", async () => {
  const oldId = id(40);
  const newId = id(41);
  const otherDishId = id(42);
  const draftMenuId = id(400);
  const approvedMenuId = id(401);
  const draftDayId = id(410);
  const dupDayId = id(411);
  const approvedDayId = id(412);
  const lunchId = id(420);
  const groupNormalId = id(430);
  const groupSpecialId = id(431);

  const dayDishes = [
    {
      menuDayId: draftDayId,
      schoolMealId: lunchId,
      dishId: oldId,
      displayOrder: 1,
      portionSize: new Prisma.Decimal("100"),
      portionUnit: "g",
    },
    {
      menuDayId: dupDayId,
      schoolMealId: lunchId,
      dishId: oldId,
      displayOrder: 1,
      portionSize: null,
      portionUnit: null,
    },
    {
      menuDayId: dupDayId,
      schoolMealId: lunchId,
      dishId: newId,
      displayOrder: 2,
      portionSize: null,
      portionUnit: null,
    },
    {
      menuDayId: approvedDayId,
      schoolMealId: lunchId,
      dishId: oldId,
      displayOrder: 1,
      portionSize: null,
      portionUnit: null,
    },
  ];
  let groupDishes = [
    {
      portionGroupId: groupNormalId,
      menuDayId: draftDayId,
      schoolMealId: lunchId,
      dishId: oldId,
    },
    {
      portionGroupId: groupSpecialId,
      menuDayId: dupDayId,
      schoolMealId: lunchId,
      dishId: oldId,
    },
    {
      portionGroupId: groupSpecialId,
      menuDayId: dupDayId,
      schoolMealId: lunchId,
      dishId: newId,
    },
  ];
  const recipeCalls: { dishIds: string[]; gradeIds: readonly string[] }[] = [];
  const writtenIngredients: { menuDayId: string; dishId: string }[] = [];
  const writtenSeasonings: Record<string, unknown>[] = [];

  const tx = {
    menuDay: {
      findMany: () =>
        Promise.resolve([
          {
            id: draftDayId,
            weeklyMenuId: draftMenuId,
            approvalStatus: "DRAFT",
            WeeklyMenu: { status: "DRAFT", grades: [{ gradeId: id(90) }] },
            menuDayDishes: dayDishes.filter((d) => d.menuDayId === draftDayId),
          },
          {
            id: dupDayId,
            weeklyMenuId: draftMenuId,
            approvalStatus: "REVISION_REQUIRED",
            WeeklyMenu: { status: "REVISION_REQUIRED", grades: [] },
            menuDayDishes: dayDishes.filter((d) => d.menuDayId === dupDayId),
          },
          {
            id: approvedDayId,
            weeklyMenuId: approvedMenuId,
            approvalStatus: "APPROVED",
            WeeklyMenu: { status: "APPROVED", grades: [] },
            menuDayDishes: dayDishes.filter(
              (d) => d.menuDayId === approvedDayId,
            ),
          },
        ]),
    },
    menuMealPortionGroupDish: {
      findMany: ({
        where,
      }: {
        where: { menuDayId: string; schoolMealId: string; dishId: string };
      }) =>
        Promise.resolve(
          groupDishes.filter(
            (g) =>
              g.menuDayId === where.menuDayId &&
              g.schoolMealId === where.schoolMealId &&
              g.dishId === where.dishId,
          ),
        ),
      deleteMany: ({
        where,
      }: {
        where: { menuDayId: string; schoolMealId: string; dishId: string };
      }) => {
        groupDishes = groupDishes.filter(
          (g) =>
            !(
              g.menuDayId === where.menuDayId &&
              g.schoolMealId === where.schoolMealId &&
              g.dishId === where.dishId
            ),
        );
        return Promise.resolve({ count: 1 });
      },
      createMany: ({
        data,
      }: {
        data: {
          portionGroupId: string;
          menuDayId: string;
          schoolMealId: string;
          dishId: string;
        }[];
      }) => {
        groupDishes.push(...data);
        return Promise.resolve({ count: data.length });
      },
    },
    menuDayDish: {
      deleteMany: ({
        where,
      }: {
        where: { menuDayId: string; schoolMealId: string; dishId: string };
      }) => {
        const idx = dayDishes.findIndex(
          (d) =>
            d.menuDayId === where.menuDayId &&
            d.schoolMealId === where.schoolMealId &&
            d.dishId === where.dishId,
        );
        if (idx >= 0) dayDishes.splice(idx, 1);
        return Promise.resolve({ count: idx >= 0 ? 1 : 0 });
      },
      create: ({ data }: { data: (typeof dayDishes)[number] }) => {
        dayDishes.push(data);
        return Promise.resolve(data);
      },
    },
    menuDayDishIngredient: {
      deleteMany: () => Promise.resolve({ count: 1 }),
      createMany: ({
        data,
      }: {
        data: { menuDayId: string; dishId: string }[];
      }) => {
        writtenIngredients.push(
          ...data.map((r) => ({ menuDayId: r.menuDayId, dishId: r.dishId })),
        );
        return Promise.resolve({ count: data.length });
      },
    },
    menuMealSeasoning: {
      deleteMany: () => Promise.resolve({ count: 1 }),
      createMany: ({ data }: { data: Record<string, unknown>[] }) => {
        // Ghi lại nguyên dòng để bắt field không thuộc bảng (BUG-7: `name`).
        writtenSeasonings.push(...data);
        return Promise.resolve({ count: data.length });
      },
    },
  };

  const readRecipe = (
    _tx: unknown,
    _schoolId: string,
    dishIds: string[],
    gradeIds: readonly string[] = [],
  ) => {
    recipeCalls.push({ dishIds, gradeIds });
    return Promise.resolve({
      dishes: dishIds.map((dishId) => ({
        dishId,
        ingredients: [
          { ingredientId: id(7), quantityPerPortion: "90", unit: "g" },
        ],
      })),
      seasonings: [
        {
          ingredientEntryId: id(9),
          name: "Muối",
          quantityPerPortion: "2",
          unit: "g",
        },
      ],
      ingredientIds: [id(7)],
    });
  };

  const updatedMenus = await replaceDishInEditableMenus(
    tx as never,
    schoolId,
    oldId,
    newId,
    readRecipe,
  );

  // Chỉ đổi draftMenuId (không trùng dù 2 ngày cùng tuần); approvedMenuId giữ nguyên.
  assert.deepEqual(updatedMenus, [draftMenuId]);
  assert.deepEqual(recipeCalls, [
    { dishIds: [newId], gradeIds: [id(90)] },
    { dishIds: [newId], gradeIds: [] },
  ]);
  assert.deepEqual(
    dayDishes.filter((d) => d.menuDayId === draftDayId),
    [
      {
        menuDayId: draftDayId,
        schoolMealId: lunchId,
        dishId: newId,
        displayOrder: 1,
        portionSize: new Prisma.Decimal("100"),
        portionUnit: "g",
      },
    ],
  );
  // Ngày dupDayId có sẵn newId -> giữ đúng 1 dòng newId, bỏ oldId.
  assert.deepEqual(
    dayDishes.filter((d) => d.menuDayId === dupDayId).map((d) => d.dishId),
    [newId],
  );
  // Ngày approvedDayId giữ nguyên oldId.
  assert.deepEqual(
    dayDishes.filter((d) => d.menuDayId === approvedDayId).map((d) => d.dishId),
    [oldId],
  );
  // Nhóm suất trên draftDayId trỏ sang newId, trên dupDayId không bị chèn trùng.
  assert.deepEqual(groupDishes, [
    {
      portionGroupId: groupSpecialId,
      menuDayId: dupDayId,
      schoolMealId: lunchId,
      dishId: newId,
    },
    {
      portionGroupId: groupNormalId,
      menuDayId: draftDayId,
      schoolMealId: lunchId,
      dishId: newId,
    },
  ]);
  assert.equal(writtenIngredients.length, 2);
  assert.equal(writtenSeasonings.length, 2);
  // Chỉ đúng cột của menu_meal_seasonings; `name` từ công thức không được ghi.
  for (const row of writtenSeasonings)
    assert.deepEqual(row, {
      menuDayId: row.menuDayId,
      schoolMealId: lunchId,
      ingredientEntryId: id(9),
      quantityPerPortion: "2",
      unit: "g",
    });
  void otherDishId;
});

void test("7. saving an editable menu maps replaced dishId via latestActive and rejects orphan INACTIVE dish with 422", async (t) => {
  const oldId = id(60);
  const latestId = id(61);
  const orphanInactiveId = id(62);
  const principal = makePrincipal();

  const lunchMeal = {
    id: id(201),
    code: "LUNCH",
    name: "Bữa trưa",
    sortOrder: 1,
    isActive: true,
    deletedAt: null as Date | null,
  };
  const menu = {
    id: id(700),
    schoolId,
    status: "DRAFT",
    weekStartDate: new Date("2026-11-09"),
    title: "Tuần 1",
    submittedAt: null,
    isSchoolWide: true,
    grades: [],
    optionalMeals: [{ schoolMealId: lunchMeal.id }],
    menuDays: [],
  } as unknown as MenuDetailRow;

  const savedDishIds: string[] = [];
  const tx = {
    measurementUnitAlias: measurementUnitMock,
    menuDayDishIngredient: { findMany: () => Promise.resolve([]) },
    menuMealSeasoning: { findMany: () => Promise.resolve([]) },
    user: {
      findUnique: () =>
        Promise.resolve({
          ...principal,
          status: "ACTIVE",
          permissionDenials: [],
          Role: {
            code: principal.role,
            type: "SCHOOL",
            rolePermissions: principal.permissions.map((code) => ({
              permission: { code, isActive: true },
            })),
          },
        }),
    },
    school: { findUnique: () => Promise.resolve({ status: "ACTIVE" }) },
    schoolMeal: { findMany: () => Promise.resolve([lunchMeal]) },
    weeklyMenuOptionalMeal: {
      createMany: () => Promise.resolve({ count: 1 }),
      deleteMany: () => Promise.resolve({ count: 0 }),
    },
    menuMealPortionGroup: { findMany: () => Promise.resolve([]) },
    classAllergy: { findMany: () => Promise.resolve([]) },
    $executeRaw: () => Promise.resolve(1),
    $queryRaw: (strings: TemplateStringsArray) => {
      const sql = strings.join("?");
      if (sql.includes("WITH RECURSIVE walk")) {
        return Promise.resolve([{ oldId, latestId }]);
      }
      return Promise.resolve([]);
    },
  };
  const db = {
    schoolMeal: tx.schoolMeal,
    $transaction: (op: (client: typeof tx) => Promise<unknown>) => op(tx),
  } as unknown as PrismaClient;

  t.mock.method(menuRepository, "revisionRequestCount", () =>
    Promise.resolve(0),
  );
  t.mock.method(menuRepository, "academicYears", () =>
    Promise.resolve([
      {
        id: id(800),
        academicYear: "2026-2027",
        startDate: new Date("2026-09-07"),
        endDate: new Date("2027-06-01"),
        holidays: [],
      },
    ]),
  );
  t.mock.method(menuRepository, "menuForWeek", () => Promise.resolve(null));
  t.mock.method(menuRepository, "gradesWithMenusForWeek", () =>
    Promise.resolve([]),
  );
  t.mock.method(menuRepository, "createWeeklyMenu", () =>
    Promise.resolve(menu),
  );
  t.mock.method(menuRepository, "ownedMenu", () => Promise.resolve(menu));
  t.mock.method(menuRepository, "menuEditHeader", () =>
    Promise.resolve({
      status: "DRAFT",
      submittedAt: null,
      grades: [],
    } as never),
  );
  t.mock.method(menuRepository, "menuDayHeaders", () => Promise.resolve([]));
  t.mock.method(menuRepository, "createDay", () =>
    Promise.resolve({ id: id(710) } as never),
  );
  t.mock.method(
    menuRepository,
    "activeSchoolDish",
    (_tx: unknown, _s: string, dId: string) =>
      Promise.resolve(
        dId === latestId ? ({ id: latestId, status: "ACTIVE" } as never) : null,
      ),
  );
  t.mock.method(
    menuRepository,
    "createMealDishes",
    (_tx: unknown, _m: unknown, ids: string[]) => {
      savedDishIds.push(...ids);
      return Promise.resolve({ count: ids.length });
    },
  );
  t.mock.method(menuRepository, "linkedIngredients", () =>
    Promise.resolve([{ id: id(7), defaultUnit: "g" }]),
  );
  t.mock.method(menuRepository, "activeSeasoningEntries", () =>
    Promise.resolve([]),
  );
  t.mock.method(menuRepository, "insertDayIngredients", () =>
    Promise.resolve({ count: 1 }),
  );
  t.mock.method(menuRepository, "insertDaySeasonings", () =>
    Promise.resolve({ count: 0 }),
  );

  const menuService = createMenuService(
    undefined,
    () => Promise.resolve(db),
    () => "2026-11-02",
  );

  const buildInput = (dishId: string) =>
    validateMenuWrite({
      weekStartDate: "2026-11-09",
      days: [
        {
          menuDate: "2026-11-09",
          meals: [
            {
              mealType: "LUNCH",
              dishes: [
                {
                  dishId,
                  ingredients: [
                    {
                      ingredientId: id(7),
                      quantityPerPortion: "80",
                      unit: "g",
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    });

  await menuService.create(buildInput(oldId), principal);
  assert.deepEqual(savedDishIds, [latestId]);

  await assert.rejects(
    menuService.create(buildInput(orphanInactiveId), principal),
    {
      statusCode: 422,
      message: "Món ăn phải đang hoạt động và thuộc trường",
    },
  );
});

void test("8. GET /dishes/:id/versions returns full version chain newest-to-oldest from middle id and 404 when missing", async (t) => {
  const v1 = id(81);
  const v2 = id(82);
  const v3 = id(83);
  const principal = makePrincipal();

  const chainRows = [
    {
      id: v3,
      name: "Canh chua v3",
      status: "ACTIVE" as const,
      createdAt: new Date("2026-12-03T00:00:00Z"),
    },
    {
      id: v2,
      name: "Canh chua v2",
      status: "INACTIVE" as const,
      createdAt: new Date("2026-12-02T00:00:00Z"),
    },
    {
      id: v1,
      name: "Canh chua v1",
      status: "INACTIVE" as const,
      createdAt: new Date("2026-12-01T00:00:00Z"),
    },
  ];

  let requestedId: string | undefined;
  const tx = {
    $queryRaw: () => Promise.resolve([{ id: schoolId }]),
    user: {
      findUnique: () =>
        Promise.resolve({
          ...principal,
          status: "ACTIVE",
          permissionDenials: [],
          Role: {
            code: principal.role,
            type: "SCHOOL",
            rolePermissions: principal.permissions.map((code) => ({
              permission: { code, isActive: true },
            })),
          },
        }),
    },
    school: { findUnique: () => Promise.resolve({ status: "ACTIVE" }) },
  };
  const db = {
    $transaction: (op: (client: typeof tx) => Promise<unknown>) => op(tx),
  } as unknown as PrismaClient;

  t.mock.method(
    dishRecipeRepository,
    "versionChain",
    (_tx: unknown, sId: string, dishId: string) => {
      assert.equal(sId, schoolId);
      requestedId = dishId;
      return Promise.resolve(dishId === v2 ? chainRows : []);
    },
  );

  const service = createDishRecipeService(() => Promise.resolve(db));
  t.mock.method(dishRecipeService, "versions", service.versions.bind(service));

  const app = express();
  app.use(express.json());
  app.use(
    "/api/dishes",
    createDishRouter(undefined, (req, _res, next) => {
      req.auth = principal;
      next();
    }),
  );
  app.use(globalErrorHandler);
  const http = await startHttp(app);
  t.after(() => http.close());

  const res = await http.request(`/api/dishes/${v2}/versions`);
  assert.equal(res.status, 200);
  assert.equal(requestedId, v2);
  assert.deepEqual((res.body as { data: unknown }).data, {
    items: [
      {
        id: v3,
        name: "Canh chua v3",
        status: "ACTIVE",
        createdAt: "2026-12-03T00:00:00.000Z",
        isCurrent: true,
      },
      {
        id: v2,
        name: "Canh chua v2",
        status: "INACTIVE",
        createdAt: "2026-12-02T00:00:00.000Z",
        isCurrent: false,
      },
      {
        id: v1,
        name: "Canh chua v1",
        status: "INACTIVE",
        createdAt: "2026-12-01T00:00:00.000Z",
        isCurrent: false,
      },
    ],
  });

  const missing = await http.request(`/api/dishes/${id(999)}/versions`);
  assert.equal(missing.status, 404);

  const invalid = await http.request("/api/dishes/not-a-uuid/versions");
  assert.equal(invalid.status, 400);
  void testStaff;
});
