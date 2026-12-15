import { mealPauseRepository } from "../src/modules/meal-pause/meal-pause.repository";
import { measurementUnitMock } from "./helpers/measurement-unit-mock";
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { Prisma, type PrismaClient } from "../src/generated/prisma/client";
import {
  canEditMenuDay,
  createMenuService,
} from "../src/modules/menu/menu.service";
import {
  assertDishNameFree,
  createDishRecipeService,
} from "../src/modules/dish/dish.service";
import {
  menuRepository as repository,
  type MenuDetailRow,
} from "../src/modules/menu/menu.repository";
import {
  validateMenuFilters,
  validateMenuMeal,
  validateMenuPortionGroups,
  validateMenuStandards,
  validateMenuWrite,
} from "../src/modules/menu/menu.validation";
import { validateDishRecipe } from "../src/modules/dish/dish.validation";
import { principalFromIdentity } from "../src/utils/authorization";
import { HttpError } from "../src/utils/http-error";
import {
  DUPLICATE_DISH_NAME,
  dishRecipeRepository,
  dishWriteError,
} from "../src/modules/dish/dish.repository";
import {
  validateMenuGradeBatch,
  validateMenuSubmitGroup,
} from "../src/modules/menu/menu.validation";

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const meal = (
  number: number,
  code: string,
  name: string,
  sortOrder: number,
) => ({
  id: id(number),
  code,
  name,
  sortOrder,
  isActive: true,
  deletedAt: null as Date | null,
});
const lunch = meal(201, "LUNCH", "Bữa trưa", 2);
const afternoonMeal = meal(202, "AFTERNOON", "Bữa xế", 3);
const extraMeal = meal(203, "MEAL_3", "Bữa sáng", 1);
const optionalMeal = extraMeal;
const defaultSchoolMeals = [lunch, afternoonMeal];
const createMealDishes = repository.createMealDishes.bind(repository);
const insertDayIngredients = repository.insertDayIngredients.bind(repository);
const insertDaySeasonings = repository.insertDaySeasonings.bind(repository);

void test("batch save-and-submit enqueues once inside the school transaction; draft does not", async (t) => {
  const f = gradeFixture(t);
  completeGradeWeek(t, f);
  const notices: string[][] = [];
  const service = createMenuService(
    undefined,
    () => Promise.resolve(f.db),
    () => "2026-11-02",
    (tx, input) => {
      assert.equal(tx, f.tx);
      notices.push(input.menuIds);
      return Promise.resolve(input.menuIds.length);
    },
  );
  await service.saveGradeBatch(f.batch, f.principal);
  assert.equal(notices.length, 0);
  await service.saveGradeBatch({ ...f.batch, submit: true }, f.principal);
  assert.deepEqual(notices, [[id(40), id(41)]]);
});

void test("single/group submits notify changed versions only and resubmit uses the same transaction", async (t) => {
  const f = pendingRevision(t);
  f.menu.grades = [];
  f.menu.menuDays[0].menuDayDishes.push({
    ...f.menu.menuDays[0].menuDayDishes[0],
    schoolMeal: { code: "AFTERNOON" },
  });
  for (let index = 1; index < 5; index++)
    f.menu.menuDays.push({
      ...structuredClone(f.menu.menuDays[0]),
      id: id(80 + index),
      menuDate: new Date(Date.UTC(2026, 10, 9 + index)),
    });
  f.input.days = f.menu.menuDays.map((day) => ({
    ...structuredClone(f.input.days[0]),
    menuDate: day.menuDate,
  }));
  const notices: { menuIds: string[]; resubmitted?: boolean }[] = [];
  const service = createMenuService(
    undefined,
    () => Promise.resolve(f.db),
    () => "2026-11-02",
    (tx, input) => {
      assert.equal(tx, f.tx);
      if (input.menuIds.length) notices.push(input);
      return Promise.resolve(input.menuIds.length);
    },
  );
  f.menu.status = "PENDING_APPROVAL";
  await service.submit(f.menu.id, f.principal);
  assert.equal(notices.length, 0);
  f.menu.status = "DRAFT";
  await service.submit(f.menu.id, f.principal);
  assert.deepEqual(notices, [{ menuIds: [f.menu.id] }]);
  await service.submitGroup({ menuIds: [f.menu.id] }, f.principal);
  assert.equal(notices.length, 1);
  f.menu.status = "REVISION_REQUIRED";
  await service.submitGroup({ menuIds: [f.menu.id] }, f.principal);
  assert.equal(notices.length, 2);
  f.menu.status = "REVISION_REQUIRED";
  f.menu.menuDays.forEach((day) => {
    day.approvalStatus = "REVISION_REQUIRED";
  });
  await service.reviseAndSubmit(f.menu.id, f.input, f.principal);
  assert.deepEqual(notices.at(-1), { menuIds: [f.menu.id], resubmitted: true });
});

void test("outbox persistence failure rolls back the menu instead of leaving an unnotified submitted version", async (t) => {
  const f = gradeFixture(t);
  completeGradeWeek(t, f);
  const service = createMenuService(
    undefined,
    () => Promise.resolve(f.db),
    () => "2026-11-02",
    () => Promise.reject(new Error("outbox unavailable")),
  );
  await assert.rejects(
    service.saveGradeBatch({ ...f.batch, submit: true }, f.principal),
    { statusCode: 503 },
  );
  assert.equal(f.counts().committedWrites, 0);
  assert.equal(f.menu.status, "DRAFT");
});

void test("category operations are school-scoped and refuse deleting a referenced group", async (t) => {
  const f = fixture(t);
  let removed = 0;
  Object.assign(f.tx, {
    schoolDishCategory: {
      findFirst: ({
        where,
      }: {
        where: { id?: string; schoolId: string; name?: { equals: string } };
      }) => {
        assert.equal(where.schoolId, id(3));
        if (where.id === id(90))
          return Promise.resolve({
            id: id(90),
            schoolId: id(3),
            name: "Nhóm",
            _count: { dishes: 1 },
          });
        return Promise.resolve(null);
      },
      delete: () => {
        removed++;
        return Promise.resolve({ id: id(90) });
      },
    },
  });
  const service = createDishRecipeService(() => Promise.resolve(f.db));
  await assert.rejects(
    service.removeCategory(id(90), f.principal),
    /Nhóm còn món/,
  );
  await assert.rejects(
    service.removeCategory(id(91), f.principal),
    /Không tìm thấy nhóm món/,
  );
  await assert.rejects(
    service.writeCategory(id(91), "Khác", f.principal),
    /Không tìm thấy nhóm món/,
  );
  assert.equal(removed, 0);
});

void test("category create and rename use the trusted school and reject duplicate names", async (t) => {
  const f = fixture(t);
  let name = "Nhóm cũ";
  Object.assign(f.tx, {
    schoolDishCategory: {
      findFirst: ({
        where,
      }: {
        where: { id?: string; schoolId: string; name?: { equals: string } };
      }) => {
        assert.equal(where.schoolId, id(3));
        if (where.id === id(90) || where.name?.equals === name)
          return Promise.resolve({ id: id(90), schoolId: id(3), name });
        return Promise.resolve(null);
      },
      create: ({ data }: { data: { schoolId: string; name: string } }) => {
        assert.equal(data.schoolId, id(3));
        return Promise.resolve({ id: id(91), ...data });
      },
      update: ({
        where,
        data,
      }: {
        where: { id: string };
        data: { name: string };
      }) => {
        assert.equal(where.id, id(90));
        name = data.name;
        return Promise.resolve({ id: id(90), schoolId: id(3), name });
      },
    },
  });
  const service = createDishRecipeService(() => Promise.resolve(f.db));
  assert.equal(
    (await service.writeCategory(undefined, "Nhóm mới", f.principal)).label,
    "Nhóm mới",
  );
  assert.equal(
    (await service.writeCategory(id(90), "Tên mới", f.principal)).label,
    "Tên mới",
  );
  await assert.rejects(
    service.writeCategory(undefined, "Tên mới", f.principal),
    /đã tồn tại/,
  );
});
function fixture(
  t: TestContext,
  existing = false,
  healthPermission = true,
  calendar = true,
  updatePermission = true,
) {
  const permissions = [
    "menu.create",
    ...(updatePermission ? ["menu.update"] : []),
    "menu.view",
    ...(healthPermission ? ["class_allergy.view"] : []),
  ];
  const identity = {
    id: id(1),
    username: "nutrition",
    fullName: "Nutrition",
    status: "ACTIVE",
    roleId: id(2),
    schoolId: id(3),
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
  } as Parameters<typeof principalFromIdentity>[0];
  const principal = principalFromIdentity(identity);
  const day = {
    id: id(5),
    menuDate: new Date("2026-11-09"),
    note: null,
    approvalStatus: "DRAFT",
    menuDayDishes: [
      {
        dishId: id(6),
        schoolMeal: { code: "LUNCH" },
        Dish: { id: id(6), status: "ACTIVE", name: "Regular" },
        ingredients: [
          {
            ingredientId: id(7),
            schoolMeal: { code: "LUNCH" },
            quantityPerPortion: "80",
            unit: "g",
            ingredient: {
              id: id(7),
              name: "Peanut",
              defaultUnit: "g",
              ingredientCategory: null,
            },
          },
        ],
      },
    ],
    mealSeasonings: [
      {
        schoolMeal: { code: "LUNCH" },
        ingredientEntryId: id(8),
        quantityPerPortion: "2",
        unit: "g",
        ingredientEntry: {
          ingredientId: id(9),
          Ingredient: { name: "Soy sauce", defaultUnit: "g" },
        },
      },
    ],
    portionGroups: [],
  };
  const menu = {
    id: id(4),
    schoolId: id(3),
    status: "DRAFT",
    weekStartDate: new Date("2026-11-09"),
    title: "Week",
    submittedAt: null,
    isSchoolWide: false,
    grades: [],
    optionalMeals: defaultSchoolMeals.map(({ id: schoolMealId }) => ({
      schoolMealId,
    })),
    menuDays: [day],
  } as unknown as MenuDetailRow;
  const allergyRows = [
    {
      ingredientEntryId: id(10),
      classId: id(11),
      affectedCount: 2,
      Class: { name: "1A" },
      IngredientEntry: { ingredientId: id(7), Ingredient: { name: "Peanut" } },
    },
    {
      ingredientEntryId: id(8),
      classId: id(11),
      affectedCount: 1,
      Class: { name: "1A" },
      IngredientEntry: {
        ingredientId: id(9),
        Ingredient: { name: "Soy sauce" },
      },
    },
    {
      ingredientEntryId: id(10),
      classId: id(12),
      affectedCount: 3,
      Class: { name: "2B" },
      IngredientEntry: { ingredientId: id(7), Ingredient: { name: "Peanut" } },
    },
  ];
  let committedWrites = 0,
    allergyReads = 0,
    failRead = false;
  const tx = {
    measurementUnitAlias: measurementUnitMock,
    menuDayDishIngredient: { findMany: () => Promise.resolve([]) },
    menuMealSeasoning: { findMany: () => Promise.resolve([]) },
    user: { findUnique: () => Promise.resolve(identity) },
    school: { findUnique: () => Promise.resolve({ status: "ACTIVE" }) },
    schoolMeal: { findMany: () => Promise.resolve(defaultSchoolMeals) },
    $queryRaw: () => Promise.resolve([]),
    $executeRaw: (
      _sql: TemplateStringsArray,
      _schoolId: string,
      _week: string,
    ) => Promise.resolve(1),
    weeklyMenuOptionalMeal: {
      createMany: ({
        data,
      }: {
        data: {
          weeklyMenuId: string;
          schoolId: string;
          weekStartDate: Date;
          schoolMealId: string;
        }[];
      }) => {
        for (const link of data) {
          assert.equal(link.weeklyMenuId, menu.id);
          assert.equal(link.schoolId, menu.schoolId);
          assert.deepEqual(link.weekStartDate, menu.weekStartDate);
        }
        const seen = new Set(
          menu.optionalMeals.map(({ schoolMealId }) => schoolMealId),
        );
        const added = data
          .filter(({ schoolMealId }) => {
            if (seen.has(schoolMealId)) return false;
            seen.add(schoolMealId);
            return true;
          })
          .map(({ schoolMealId }) => ({ schoolMealId }));
        menu.optionalMeals = [...menu.optionalMeals, ...added];
        return Promise.resolve({ count: added.length });
      },
      deleteMany: ({
        where,
      }: {
        where: {
          weeklyMenuId: string;
          schoolId: string;
          schoolMealId: { in: string[] };
        };
      }) => {
        assert.equal(where.weeklyMenuId, menu.id);
        assert.equal(where.schoolId, menu.schoolId);
        menu.optionalMeals = menu.optionalMeals.filter(
          (link) => !where.schoolMealId.in.includes(link.schoolMealId),
        );
        return Promise.resolve({ count: where.schoolMealId.in.length });
      },
    },
    menuMealPortionGroup: { findMany: () => Promise.resolve([]) },
    classAllergy: {
      findMany: (args: {
        where: {
          Class: { schoolId: string; status: string };
          IngredientEntry: { schoolId: string; Ingredient: unknown };
          affectedCount: { gt: number };
        };
      }) => {
        allergyReads++;
        assert.equal(args.where.Class.schoolId, id(3));
        assert.equal(args.where.Class.status, "ACTIVE");
        assert.equal(args.where.IngredientEntry.schoolId, id(3));
        assert.equal(args.where.affectedCount.gt, 0);
        // Dị ứng chỉ lấy từ nguyên liệu của NCC đang liên kết; so với thực đơn theo tên ở service.
        assert.deepEqual(args.where.IngredientEntry.Ingredient, {
          Supplier: {
            schoolSupplierRelationships: {
              some: { schoolId: id(3), status: "ACTIVE" },
            },
          },
        });
        return failRead
          ? Promise.reject(new Error("test read failure"))
          : Promise.resolve(allergyRows);
      },
    },
  };
  const db = {
    schoolMeal: tx.schoolMeal,
    $transaction: async <T>(operation: (client: typeof tx) => Promise<T>) => {
      const before = committedWrites;
      const beforeMenu = structuredClone(menu);
      try {
        return await operation(tx);
      } catch (error) {
        committedWrites = before;
        Object.assign(menu, beforeMenu);
        throw error;
      }
    },
  } as unknown as PrismaClient;
  const stub = (name: keyof typeof repository, value: unknown) =>
    t.mock.method(repository, name, () => Promise.resolve(value));
  // Hạn chót tuần: fixture chưa có biên bản BGH yêu cầu sửa.
  stub("revisionRequestCount", 0);
  t.mock.method(mealPauseRepository, "activeInRange", () =>
    Promise.resolve([]),
  );
  stub(
    "academicYears",
    calendar
      ? [
          {
            startDate: new Date("2026-09-07"),
            endDate: new Date("2027-06-01"),
            holidays: [],
          },
        ]
      : [],
  );
  stub("menuForWeek", existing ? menu : null);
  stub("gradesWithMenusForWeek", []);
  stub("countSchoolGrades", 3);
  const createWeeklyMenuStub = t.mock.method(
    repository,
    "createWeeklyMenu",
    () => {
      menu.optionalMeals = [];
      return Promise.resolve(menu);
    },
  );
  stub("ownedMenu", menu);
  stub("menuEditHeader", { status: "DRAFT", submittedAt: null });
  stub("dayBatchCount", 0);
  stub("daySeasoningLotCount", 0);
  stub("menuDayHeaders", []);
  stub("createDay", { id: id(5) });
  stub("deleteDayPortionGroups", { count: 0 });
  stub("deleteDayIngredients", {});
  stub("deleteDaySeasonings", {});
  stub("activeSchoolDish", { id: id(6), status: "ACTIVE" });
  stub("saveMealDish", {});
  stub("createMealDishes", {});
  stub("linkedIngredients", [{ id: id(7), defaultUnit: "g" }]);
  stub("activeSeasoningEntries", [
    { id: id(8), Ingredient: { defaultUnit: "g" } },
  ]);
  t.mock.method(repository, "insertDayIngredients", () => {
    committedWrites++;
    return Promise.resolve({ count: 1 });
  });
  stub("insertDaySeasonings", {});
  stub("removedMealDishes", []);
  stub("deleteRemovedMealDishes", {});
  stub("updateMenuTitle", {});
  stub("resetForEditing", {});
  const input = validateMenuWrite({
    weekStartDate: "2026-11-09",
    title: "Week",
    days: [
      {
        menuDate: "2026-11-09",
        meals: [
          {
            mealType: "LUNCH",
            dishes: [
              {
                dishId: id(6),
                ingredients: [
                  { ingredientId: id(7), quantityPerPortion: "80", unit: "g" },
                ],
              },
            ],
            seasonings: [
              { ingredientEntryId: id(8), quantityPerPortion: "2", unit: "g" },
            ],
          },
        ],
      },
    ],
  });
  return {
    db,
    tx,
    // Cố định "hôm nay" trước tuần 09/11/2026 của fixture để test không phụ thuộc ngày chạy.
    service: createMenuService(
      undefined,
      () => Promise.resolve(db),
      () => "2026-11-02",
    ),
    principal,
    createWeeklyMenuStub,
    input,
    menu,
    allergyRows,
    counts: () => ({ committedWrites, allergyReads }),
    fail: () => {
      failRead = true;
    },
  };
}

void test("new menu title comes from the school academic week, not the request", async (t) => {
  const f = fixture(t);
  await f.service.create(f.input, f.principal);
  assert.equal(
    f.createWeeklyMenuStub.mock.calls[0].arguments[4],
    "Thực đơn dinh dưỡng tuần 10",
  );
});

function editableMealFixture(t: TestContext) {
  const f = fixture(t);
  t.mock.method(f.tx.schoolMeal, "findMany", () =>
    Promise.resolve([...defaultSchoolMeals, extraMeal]),
  );
  const meal = validateMenuMeal(id(5), extraMeal.code);
  const [day] = f.menu.menuDays;
  t.mock.method(repository, "mealDay", () =>
    Promise.resolve({
      ...day,
      weeklyMenuId: f.menu.id,
      WeeklyMenu: { status: f.menu.status },
      menuDayDishes: [
        { dishId: id(6), Dish: { schoolId: id(3), status: "ACTIVE" } },
      ],
    }),
  );
  t.mock.method(repository, "mealBatchCount", () => Promise.resolve(0));
  t.mock.method(repository, "mealSeasoningLotCount", () => Promise.resolve(0));
  return {
    ...f,
    meal,
    writeKey: { menuDayId: day.id, schoolMealId: extraMeal.id },
  };
}

void test("saving portion groups sends only persistence fields to Prisma create and update", async (t) => {
  const f = editableMealFixture(t);
  const existingId = id(204);
  const newId = id(205);
  const create = t.mock.fn((_args: { data: unknown }) =>
    Promise.resolve({ id: newId }),
  );
  const update = t.mock.fn((_args: { where: unknown; data: unknown }) =>
    Promise.resolve({ id: existingId }),
  );
  const createGroupDishes = t.mock.fn((_args: { data: unknown[] }) =>
    Promise.resolve({ count: 1 }),
  );
  t.mock.method(repository, "portionGroupIds", () =>
    Promise.resolve([{ id: existingId }]),
  );
  Object.assign(f.tx.menuMealPortionGroup, {
    create,
    update,
    updateMany: () => Promise.resolve({ count: 1 }),
    deleteMany: () => Promise.resolve({ count: 0 }),
  });
  Object.assign(f.tx, {
    dailyMealPortionGroup: { count: () => Promise.resolve(0) },
    ingredientEntry: { count: () => Promise.resolve(1) },
    menuMealPortionGroupDish: {
      createMany: createGroupDishes,
      deleteMany: () => Promise.resolve({ count: 0 }),
    },
    menuMealPortionGroupAvoidance: {
      createMany: () => Promise.resolve({ count: 1 }),
      deleteMany: () => Promise.resolve({ count: 0 }),
    },
  });

  const result = await f.service.savePortionGroups(
    f.meal,
    validateMenuPortionGroups({
      groups: [
        {
          name: "Regular",
          isDefault: true,
          dishIds: [id(6)],
          avoidedIngredientEntryIds: [],
        },
        {
          id: existingId,
          name: "Separate",
          isDefault: false,
          dishIds: [id(6)],
          avoidedIngredientEntryIds: [id(10)],
        },
      ],
    }),
    f.principal,
  );

  assert.deepEqual(
    create.mock.calls.map(({ arguments: args }) => args[0]),
    [{ data: { ...f.writeKey, name: "Regular", isDefault: true } }],
  );
  assert.deepEqual(
    update.mock.calls.map(({ arguments: args }) => args[0]),
    [
      {
        where: { id: existingId },
        data: { ...f.writeKey, name: "Separate", isDefault: false },
      },
    ],
  );
  assert.deepEqual(
    createGroupDishes.mock.calls.map(({ arguments: [args] }) => args.data),
    [newId, existingId].map((portionGroupId) => [
      { ...f.writeKey, portionGroupId, dishId: id(6) },
    ]),
  );
  assert.equal(result.mealType, extraMeal.code);
});

void test("saving meal standards sends only persistence fields to Prisma createMany", async (t) => {
  const f = editableMealFixture(t);
  const ingredient = t.mock.fn((_args: { data: unknown[] }) =>
    Promise.resolve({ count: 1 }),
  );
  const seasoning = t.mock.fn((_args: { data: unknown[] }) =>
    Promise.resolve({ count: 1 }),
  );
  const deleteMany = () => Promise.resolve({ count: 0 });
  Object.assign(f.tx.menuDayDishIngredient, {
    createMany: ingredient,
    deleteMany,
  });
  Object.assign(f.tx.menuMealSeasoning, { createMany: seasoning, deleteMany });
  t.mock.method(repository, "touchMenuDay", () =>
    Promise.resolve({ updatedAt: new Date() }),
  );
  const { dishes, seasonings } = f.input.days[0].meals[0];
  const result = await f.service.saveIngredients(
    f.meal,
    validateMenuStandards({
      dishes: dishes.map(({ dishId, ingredients }) => ({
        dishId,
        ingredients,
      })),
      seasonings,
    }),
    f.principal,
  );

  assert.deepEqual(
    ingredient.mock.calls.map(({ arguments: [args] }) => args.data),
    [
      [
        {
          ...f.writeKey,
          dishId: id(6),
          ingredientId: id(7),
          quantityPerPortion: "80",
          unit: "g",
        },
      ],
    ],
  );
  assert.deepEqual(
    seasoning.mock.calls.map(({ arguments: [args] }) => args.data),
    [
      [
        {
          ...f.writeKey,
          ingredientEntryId: id(8),
          quantityPerPortion: "2",
          unit: "g",
        },
      ],
    ],
  );
  assert.equal(result.mealType, extraMeal.code);
});

void test("TC19-15 | lưu thực đơn ghi cùng schoolMealId trên món, định mức và nhóm suất", async (t) => {
  const f = fixture(t);
  const captured: { table: string; schoolMealId: string }[] = [];
  type MealWrite = { schoolMealId: string };
  const collect = (table: string, rows: MealWrite[]) => {
    captured.push(
      ...rows.map(({ schoolMealId }) => ({
        table,
        schoolMealId,
      })),
    );
    return Promise.resolve({ count: rows.length });
  };
  const table = (name: string) => ({
    createMany: ({ data }: { data: MealWrite[] }) => collect(name, data),
  });
  t.mock.method(repository, "createMealDishes", createMealDishes);
  t.mock.method(repository, "insertDayIngredients", insertDayIngredients);
  t.mock.method(repository, "insertDaySeasonings", insertDaySeasonings);
  Object.assign(f.tx.menuDayDishIngredient, table("ingredient"));
  Object.assign(f.tx.menuMealSeasoning, table("seasoning"));
  Object.assign(f.tx.menuMealPortionGroup, {
    count: () => Promise.resolve(0),
    updateMany: () => Promise.resolve({ count: 0 }),
    deleteMany: () => Promise.resolve({ count: 0 }),
    create: async ({ data }: { data: MealWrite }) => {
      await collect("group", [data]);
      return { id: id(204) };
    },
  });
  Object.assign(f.tx, {
    menuDayDish: table("dish"),
    dailyMealPortionGroup: { count: () => Promise.resolve(0) },
    ingredientEntry: { count: () => Promise.resolve(0) },
    menuMealPortionGroupDish: {
      ...table("group dish"),
      deleteMany: () => Promise.resolve({ count: 0 }),
    },
    menuMealPortionGroupAvoidance: {
      deleteMany: () => Promise.resolve({ count: 0 }),
    },
  });
  const lookup = t.mock.method(f.tx.schoolMeal, "findMany", () =>
    Promise.resolve(defaultSchoolMeals),
  );
  f.input.days[0].meals[0].portionGroups = [
    {
      id: undefined,
      name: "Nhóm thường",
      isDefault: true,
      dishIds: [id(6)],
      avoidedIngredientEntryIds: [],
    },
  ];
  await f.service.create(f.input, f.principal);
  assert.equal(lookup.mock.callCount(), 1);
  assert.deepEqual(
    captured,
    ["dish", "ingredient", "seasoning", "group", "group dish"].map((name) => ({
      table: name,
      schoolMealId: lunch.id,
    })),
  );
});

void test("TC19-39 | thực đơn ngày ghi MEAL_3 theo ID cấu hình", async (t) => {
  const f = fixture(t);
  t.mock.method(f.tx.schoolMeal, "findMany", () =>
    Promise.resolve([...defaultSchoolMeals, extraMeal]),
  );
  assert.equal(validateMenuMeal(id(5), "MEAL_3").mealType, "MEAL_3");
  assert.throws(() => validateMenuMeal(id(5), "meal_3"), { statusCode: 400 });
  const body = {
    weekStartDate: "2026-11-09",
    days: [
      {
        menuDate: "2026-11-09",
        meals: [{ mealType: "MEAL_3", dishes: [{ dishId: id(6) }] }],
      },
    ],
  };
  const parsed = validateMenuWrite(body);
  parsed.days[0].meals[0].dishes[0].ingredients =
    f.input.days[0].meals[0].dishes[0].ingredients;
  const writes: unknown[] = [];
  Object.assign(f.tx, {
    menuDayDish: {
      createMany: ({ data }: { data: unknown[] }) => {
        writes.push(...data);
        return Promise.resolve({ count: data.length });
      },
    },
  });
  t.mock.method(repository, "createMealDishes", createMealDishes);
  await f.service.create(parsed, f.principal);
  assert.deepEqual(writes, [
    {
      menuDayId: id(5),
      dishId: id(6),
      schoolMealId: extraMeal.id,
      displayOrder: 1,
    },
  ]);
  parsed.days[0].meals[0].mealType = "MEAL_4";
  await assert.rejects(f.service.create(parsed, f.principal), {
    statusCode: 409,
    message: "Không tìm thấy bữa ăn của trường.",
  });
  body.days[0].meals[0].mealType = "meal_3";
  assert.throws(() => validateMenuWrite(body), { statusCode: 400 });
  assert.equal(f.counts().committedWrites, 1);
});

void test("TC19-16 | chi tiết nhóm theo mã bữa liên kết và lấy tên cả bữa đã xóa mềm", async (t) => {
  const f = fixture(t);
  const day = f.menu.menuDays[0];
  const legacyDish = day.menuDayDishes[0];
  f.menu.School = { schoolMeals: [{ ...extraMeal, name: extraMeal.name }] };
  day.menuDayDishes.push({
    ...legacyDish,
    dishId: id(205),
    schoolMeal: { code: extraMeal.code },
    ingredients: legacyDish.ingredients.map((line) => ({
      ...line,
      schoolMeal: { code: extraMeal.code },
    })),
  });
  day.mealSeasonings[0].schoolMeal = { code: extraMeal.code };
  t.mock.method(repository, "scopedMenu", () => Promise.resolve(f.menu));
  const detail = await f.service.getOne(f.menu.id, f.principal);
  const meals = detail.menuDays[0].meals;
  assert.deepEqual(
    meals.map(({ mealType, mealName }) => ({ mealType, mealName })),
    [
      { mealType: "LUNCH", mealName: null },
      { mealType: "MEAL_3", mealName: extraMeal.name },
    ],
  );
  assert.deepEqual(
    meals.map((meal) => meal.dishes.map((dish) => dish.dishId)),
    [[id(6)], [id(205)]],
  );
  assert.equal(meals[1].dishes[0].ingredients[0].mealType, "MEAL_3");
  assert.equal(meals[0].seasonings.length, 0);
  assert.equal(meals[1].seasonings[0].mealType, "MEAL_3");
});

void test("TC19-40 | lịch tuần kiểm tra đủ món theo các bữa thực đơn đã chọn", async (t) => {
  const f = fixture(t);
  f.menu.grades = [];
  const day = f.menu.menuDays[0];
  day.menuDayDishes.push({
    ...day.menuDayDishes[0],
    schoolMeal: { code: "AFTERNOON" },
  });
  t.mock.method(repository, "weekScheduleMenu", () =>
    Promise.resolve([f.menu]),
  );
  let active = defaultSchoolMeals;
  const lookup = t.mock.method(f.tx.schoolMeal, "findMany", () =>
    Promise.resolve(active),
  );
  const schedule = () => f.service.getWeekSchedule("2026-11-09", f.principal);
  assert.equal((await schedule()).days[0].isComplete, true);
  active = [...defaultSchoolMeals, optionalMeal];
  assert.equal((await schedule()).days[0].isComplete, true);
  f.menu.optionalMeals = [
    ...defaultSchoolMeals.map(({ id: schoolMealId }) => ({ schoolMealId })),
    { schoolMealId: optionalMeal.id },
  ];
  const selected = await schedule();
  assert.equal(selected.days[0].isComplete, false);
  assert.deepEqual(selected.optionalMealIds, [
    lunch.id,
    afternoonMeal.id,
    optionalMeal.id,
  ]);
  assert.deepEqual(selected.availableMenus[0].optionalMealIds, [
    lunch.id,
    afternoonMeal.id,
    optionalMeal.id,
  ]);
  day.menuDayDishes.push({
    ...day.menuDayDishes[0],
    schoolMeal: { code: optionalMeal.code },
  });
  assert.equal((await schedule()).days[0].isComplete, true);
  f.menu.optionalMeals = [];
  assert.equal((await schedule()).days[0].isComplete, false);
  assert.deepEqual(lookup.mock.calls[0].arguments, [
    {
      where: { schoolId: id(3), isActive: true, deletedAt: null },
      orderBy: [{ sortOrder: "asc" }, { code: "asc" }],
      select: {
        id: true,
        code: true,
        name: true,
        sortOrder: true,
        isActive: true,
        deletedAt: true,
      },
    },
  ]);
});

void test("menu context exposes the meal ID with the configured times and without isRequired", async (t) => {
  const f = fixture(t);
  Object.assign(f.db, {
    school: {
      findFirst: ({ where }: { where: { id: string; status: string } }) => {
        assert.deepEqual(where, { id: f.menu.schoolId, status: "ACTIVE" });
        return Promise.resolve({
          id: f.menu.schoolId,
          name: "Trường A",
          cookingMode: "COMBINE_LOTS",
          grades: [],
          academicYears: [],
          schoolMeals: [
            {
              ...optionalMeal,
              servingStart: new Date("1970-01-01T07:15:00Z"),
              servingEnd: null,
            },
          ],
        });
      },
    },
  });
  const context = await f.service.getContext(f.principal);
  assert.deepEqual(context.meals, [
    {
      id: optionalMeal.id,
      code: optionalMeal.code,
      name: optionalMeal.name,
      sortOrder: optionalMeal.sortOrder,
      servingStart: "07:15",
      servingEnd: null,
    },
  ]);
});

// TASK-13: lọc gia vị chung của bữa chạy bằng điều kiện truy vấn thật của repository trên kho giả lập.
const realActiveSeasoningEntries =
  repository.activeSeasoningEntries.bind(repository);
const realSeasoningOptions = repository.seasoningOptions.bind(repository);
type EntryWhere = {
  id?: { in: string[] };
  schoolId: string;
  status?: string;
  handlingType?: string;
  dryStockKind?: string;
};
function withDryStockEntries(f: ReturnType<typeof fixture>) {
  const rows = [
    { id: id(8), name: "Nước mắm", dryStockKind: "SEASONING" },
    { id: id(20), name: "Gạo", dryStockKind: "DRY_GOODS" },
  ].map((row) => ({
    ...row,
    schoolId: id(3),
    status: "ACTIVE",
    handlingType: "DRY_STOCK",
  }));
  const filter = (where: EntryWhere) =>
    rows.filter(
      (row) =>
        row.schoolId === where.schoolId &&
        (!where.id || where.id.in.includes(row.id)) &&
        (!where.status || row.status === where.status) &&
        (!where.handlingType || row.handlingType === where.handlingType) &&
        (!where.dryStockKind || row.dryStockKind === where.dryStockKind),
    );
  Object.assign(f.tx, {
    ingredientEntry: {
      findMany: ({ where }: { where: EntryWhere }) =>
        Promise.resolve(
          filter(where).map((row) => ({
            id: row.id,
            ingredientId: id(21),
            handlingType: row.handlingType,
            dryStockKind: row.dryStockKind,
            Ingredient: {
              name: row.name,
              defaultUnit: "g",
              ingredientCategory: null,
            },
          })),
        ),
      count: ({ where }: { where: EntryWhere }) =>
        Promise.resolve(filter(where).length),
    },
  });
}

void test("TC9 | gia vị chung của bữa là Đồ khô bị từ chối; Gia vị thì lưu được", async (t) => {
  const f = fixture(t);
  withDryStockEntries(f);
  t.mock.method(
    repository,
    "activeSeasoningEntries",
    realActiveSeasoningEntries,
  );
  const insertSeasonings = t.mock.method(
    repository,
    "insertDaySeasonings",
    () => Promise.resolve({}),
  );
  const dryGoods = structuredClone(f.input);
  dryGoods.days[0].meals[0].seasonings[0].ingredientEntryId = id(20);
  await assert.rejects(f.service.create(dryGoods, f.principal), {
    statusCode: 422,
    message: "Gia vị không thuộc đồ lưu kho loại Gia vị: Gạo",
  });
  assert.equal(insertSeasonings.mock.callCount(), 0);
  await f.service.create(f.input, f.principal);
  assert.equal(insertSeasonings.mock.callCount(), 1);
});

void test("TC9 | danh sách chọn gia vị của bữa chỉ gồm đồ lưu kho loại Gia vị", async (t) => {
  const f = fixture(t);
  withDryStockEntries(f);
  t.mock.method(repository, "seasoningOptions", realSeasoningOptions);
  const result = await f.service.getIngredientOptions(
    "seasoning",
    { page: 1, limit: 20 },
    f.principal,
  );
  assert.deepEqual(
    result.items.map((item) => [item.id, item.name]),
    [[id(8), "Nước mắm"]],
  );
  assert.equal(result.pagination.totalItems, 1);
});

void test("creating outside a configured academic year does not write", async (t) => {
  const f = fixture(t, false, true, false);
  await assert.rejects(f.service.create(f.input, f.principal), {
    statusCode: 422,
  });
  assert.equal(f.createWeeklyMenuStub.mock.callCount(), 0);
});

void test("menu week must start on Monday", () => {
  const body = {
    weekStartDate: "2026-11-09",
    days: [
      {
        menuDate: "2026-11-10",
        meals: [
          {
            mealType: "LUNCH",
            dishes: [{ dishId: id(6), ingredients: [] }],
            seasonings: [],
          },
        ],
      },
    ],
  };
  assert.doesNotThrow(() => validateMenuWrite(body));
  assert.throws(() =>
    validateMenuWrite({ ...body, weekStartDate: "2026-11-10" }),
  );
});

void test("updating a menu cannot change its title", async (t) => {
  const f = fixture(t, true);
  await assert.rejects(
    f.service.update(f.menu.id, { ...f.input, title: "Changed" }, f.principal),
    { statusCode: 409 },
  );
  assert.equal(f.counts().committedWrites, 0);
});

void test("menu creation rejects grades outside the school and overlapping scope before writing", async (t) => {
  const f = fixture(t, true);
  const input = { ...f.input, gradeIds: [id(90)] };
  Object.assign(f.tx, { schoolGrade: { findMany: () => Promise.resolve([]) } });
  await assert.rejects(f.service.create(input, f.principal), {
    statusCode: 422,
  });
  Object.assign(f.tx, {
    schoolGrade: { findMany: () => Promise.resolve([{ id: id(90) }]) },
  });
  await assert.rejects(f.service.create(input, f.principal), {
    statusCode: 409,
  });
  assert.equal(f.counts().committedWrites, 0);
});

void test("saving an unchanged grade menu preserves its recipe snapshot without reading current catalogue profiles", async (t) => {
  const f = fixture(t, true);
  const day = f.menu.menuDays[0];
  t.mock.method(repository, "menuEditHeader", () =>
    Promise.resolve({
      status: "DRAFT",
      submittedAt: null,
      grades: [{ gradeId: id(90) }],
    } as never),
  );
  t.mock.method(repository, "menuDayHeaders", () =>
    Promise.resolve([
      { id: day.id, menuDate: day.menuDate, approvalStatus: "DRAFT" },
    ] as never),
  );
  t.mock.method(repository, "dayBatchCount", () => Promise.resolve(0));
  t.mock.method(repository, "daySeasoningLotCount", () => Promise.resolve(0));
  t.mock.method(repository, "updateDayNote", () =>
    Promise.resolve({ id: day.id } as never),
  );
  Object.assign(f.tx, {
    dish: {
      findMany: () =>
        assert.fail("unchanged snapshot must not read current dish profiles"),
    },
  });
  const saved = await f.service.update(f.menu.id, f.input, f.principal);
  assert.equal(
    saved.menuDays[0].menuDayDishes[0].ingredients[0].quantityPerPortion.toString(),
    "80",
  );
  assert.equal(f.counts().committedWrites, 1);
});

void test("dish category and meal classification persist through create/read/update without clearing omitted values", async (t) => {
  const f = fixture(t);
  let category: string | null = null;
  const thirdMeal = { ...extraMeal, code: "MEAL_1" };
  const availableMeals = [
    { ...lunch, schoolId: id(3), isActive: true, deletedAt: null },
    { ...thirdMeal, schoolId: id(3), isActive: true, deletedAt: null },
    { ...afternoonMeal, schoolId: id(3), isActive: false, deletedAt: null },
    {
      ...extraMeal,
      id: id(204),
      code: "MEAL_2",
      schoolId: id(4),
      isActive: true,
      deletedAt: null,
    },
  ];
  let schoolMealIds: string[] = [];
  let joinWrites = 0;
  const categories = [
    { id: id(90), name: "Cơm / Tinh bột" },
    { id: id(91), name: "Món canh" },
  ];
  const entry = {
    id: id(8),
    schoolId: id(3),
    status: "ACTIVE",
    handlingType: "DRY_STOCK",
    dryStockKind: "DRY_GOODS",
    ingredientId: id(7),
    Ingredient: {
      name: "Rice",
      status: "ACTIVE",
      defaultUnit: "g",
      supplierId: id(30),
      Supplier: {
        name: "Linked supplier",
        status: "ACTIVE",
        schoolSupplierRelationships: [{ schoolId: id(3) }],
      },
    },
  };
  const row = () => ({
    id: id(6),
    name: "Rice",
    standardQuantity: new Prisma.Decimal("100"),
    standardUnit: "g",
    description: null,
    categoryId: category,
    schoolMeals: availableMeals
      .filter((meal) => schoolMealIds.includes(meal.id))
      .map((schoolMeal) => ({ schoolMeal })),
    schoolCategory: categories.find((item) => item.id === category) ?? null,
    dishIngredientEntries: [
      {
        ingredientEntryId: id(8),
        ingredientRole: "MAIN",
        requiredQuantity: "80",
        unit: "g",
        IngredientEntry: entry,
      },
    ],
  });
  const save = ({ data }: { data: { categoryId?: string | null } }) => {
    if (data.categoryId !== undefined) category = data.categoryId;
    assert.equal("mealType" in data, false);
    return Promise.resolve(row());
  };
  Object.assign(f.tx, {
    schoolMeal: {
      findMany: ({
        where,
      }: {
        where: {
          schoolId: string;
          code: { in: string[] };
          isActive: boolean;
          deletedAt: Date | null;
        };
      }) => {
        assert.equal(where.schoolId, id(3));
        return Promise.resolve(
          availableMeals.filter(
            (meal) =>
              meal.schoolId === where.schoolId &&
              meal.isActive === where.isActive &&
              meal.deletedAt === where.deletedAt &&
              where.code.in.includes(meal.code),
          ),
        );
      },
    },
    dishSchoolMeal: {
      deleteMany: ({
        where,
      }: {
        where: { dishId: string; schoolId: string };
      }) => {
        assert.deepEqual(where, { dishId: id(6), schoolId: id(3) });
        joinWrites++;
        schoolMealIds = [];
        return Promise.resolve({ count: 1 });
      },
      createMany: ({
        data,
      }: {
        data: { dishId: string; schoolId: string; schoolMealId: string }[];
      }) => {
        joinWrites++;
        for (const link of data) {
          assert.equal(link.dishId, id(6));
          assert.equal(link.schoolId, id(3));
          schoolMealIds.push(link.schoolMealId);
        }
        return Promise.resolve({ count: data.length });
      },
    },
    schoolDishCategory: {
      findFirst: ({
        where,
      }: {
        where: { id?: string; name?: { equals: string } };
      }) =>
        Promise.resolve(
          categories.find(
            (item) => item.id === where.id || item.name === where.name?.equals,
          ),
        ),
      findMany: () => Promise.resolve(categories),
    },
    ingredientEntry: {
      findMany: ({ where }: { where: { schoolId: string } }) => {
        assert.equal(where.schoolId, id(3));
        return Promise.resolve([entry]);
      },
    },
    dishIngredientEntry: { deleteMany: () => Promise.resolve({ count: 1 }) },
    // Món chưa nằm trong thực đơn đã gửi duyệt/đã duyệt nên không bị khóa sửa (BUG-2 mục 1).
    menuDayDish: { findMany: () => Promise.resolve([]) },
    cookingBatch: { findMany: () => Promise.resolve([]) },
    cookingBatchDish: { findMany: () => Promise.resolve([]) },
    supplyRoundDishPlan: { findMany: () => Promise.resolve([]) },
    supplyRoundLeftover: { findMany: () => Promise.resolve([]) },
    dish: {
      create: save,
      update: save,
      findFirst: ({
        where,
      }: {
        where: { id?: string; schoolId: string; name?: unknown };
      }) => {
        assert.equal(where.schoolId, id(3));
        // Kiểm tra trùng tên món: trường chưa có món nào cùng tên.
        if (where.name) return Promise.resolve(null);
        assert.equal(where.id, id(6));
        return Promise.resolve({ id: id(6) });
      },
      findMany: ({ where }: { where: { schoolId: string } }) => {
        assert.equal(where.schoolId, id(3));
        return Promise.resolve([row()]);
      },
    },
  });
  const service = createDishRecipeService(() => Promise.resolve(f.db));
  const input = {
    name: "Rice",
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
  };
  const write = (body: Record<string, unknown>, dishId?: string) =>
    service.save(
      dishId,
      validateDishRecipe({ ...input, ...body }),
      f.principal,
    );
  const created = await write({
    category: "RICE_STARCH",
    mealCodes: ["MEAL_1"],
  });
  assert.equal(created.category, id(90));
  assert.equal(created.categoryLabel, "Cơm / Tinh bột");
  assert.equal("mealType" in created, false);
  assert.deepEqual(created.schoolMeals, [
    { code: thirdMeal.code, name: thirdMeal.name },
  ]);
  assert.deepEqual(schoolMealIds, [thirdMeal.id]);

  const initialJoinWrites = joinWrites;
  const omitted = await write({}, id(6));
  assert.equal(omitted.category, id(90));
  assert.deepEqual(omitted.schoolMeals, created.schoolMeals);
  assert.equal(joinWrites, initialJoinWrites);

  const changed = await write(
    { category: "SOUP", mealCodes: ["LUNCH", "MEAL_1"] },
    id(6),
  );
  assert.equal(changed.category, id(91));
  assert.deepEqual(changed.schoolMeals, [
    { code: lunch.code, name: lunch.name },
    { code: thirdMeal.code, name: thirdMeal.name },
  ]);
  const catalog = await service.catalog({ page: 1, limit: 10 }, f.principal);
  assert.equal(catalog.items[0].categoryLabel, "Món canh");
  assert.equal(catalog.categories.length, 2);
  assert.deepEqual(catalog.items[0].schoolMeals, changed.schoolMeals);

  const beforeRejectedWrites = joinWrites;
  for (const mealCodes of [["MISSING"], ["MEAL_2"], ["AFTERNOON"]]) {
    await assert.rejects(write({ mealCodes }, id(6)), {
      statusCode: 400,
      message: "Mã bữa ăn không thuộc trường hoặc bữa ăn không còn hoạt động.",
    });
  }
  assert.throws(() => write({ mealCodes: ["MEAL_1", "MEAL_1"] }), {
    statusCode: 400,
  });
  assert.equal(joinWrites, beforeRejectedWrites);

  const cleared = await write({ category: null, mealCodes: [] }, id(6));
  assert.equal(cleared.category, null);
  assert.equal(cleared.categoryLabel, null);
  assert.deepEqual(cleared.schoolMeals, []);
  assert.deepEqual(schoolMealIds, []);
  assert.deepEqual((await write({ mealCodes: [] })).schoolMeals, []);
  assert.throws(() => write({ category: "AUTOMATIC_FROM_NAME" }));
});

for (const references of [0, 1])
  void test(`catalog delete ${references ? "rejects referenced" : "removes only unused owned"} dishes`, async (t) => {
    const f = fixture(t);
    let removed = 0;
    Object.assign(f.tx, {
      dish: {
        findFirst: ({ where }: { where: { id: string; schoolId: string } }) => {
          assert.deepEqual(where, { id: id(6), schoolId: id(3) });
          return Promise.resolve({
            id: id(6),
            _count: {
              menuDayDishes: references,
              cookingBatches: 0,
              cookingBatchDishes: 0,
            },
          });
        },
        delete: () => {
          removed++;
          return Promise.resolve({ id: id(6) });
        },
      },
    });
    const operation = () =>
      createDishRecipeService(() => Promise.resolve(f.db)).remove(
        id(6),
        f.principal,
      );
    if (references) {
      await assert.rejects(operation, { statusCode: 409 });
      assert.equal(removed, 0);
    } else {
      assert.deepEqual(await operation(), { id: id(6) });
      assert.equal(removed, 1);
    }
  });

void test("POST reports no conflicts only after a successful empty database check", async (t) => {
  const f = fixture(t);
  f.allergyRows.splice(0);
  const result = await f.service.create(f.input, f.principal);
  assert.equal(result.hasUnresolvedAllergies, false);
  assert.deepEqual(result.allergyChecks[0].conflicts, []);
  assert.equal(f.counts().allergyReads, 1);
});

for (const existing of [false, true])
  void test(`POST menu reads school allergies for mains and seasonings in ${existing ? "existing" : "new"} draft`, async (t) => {
    const f = fixture(t, existing);
    const result = await f.service.create(f.input, f.principal);
    assert.equal(result.hasUnresolvedAllergies, true);
    assert.equal(result.allergyChecks[0].conflicts.length, 2);
    assert.equal(
      result.allergyChecks[0].conflicts[0].affectedClasses.length,
      2,
    );
    assert.equal(
      result.allergyChecks[0].conflicts[1].ingredientName,
      "Soy sauce",
    );
    assert.equal("affectedStudentsCount" in result.allergyChecks[0], false);
    assert.deepEqual(f.counts(), { committedWrites: 1, allergyReads: 1 });
  });

void test("POST does not treat a substitute dish that still has the allergen as covered", async (t) => {
  const f = fixture(t);
  const original = f.menu.menuDays[0].menuDayDishes[0];
  // Món thay thế vẫn dùng đúng nguyên liệu gây dị ứng của món gốc.
  f.menu.menuDays[0].menuDayDishes.push({
    ...original,
    dishId: id(21),
    Dish: { ...original.Dish, id: id(21), name: "Alternative" },
  });
  f.menu.menuDays[0].portionGroups = [
    {
      id: id(20),
      schoolMeal: { code: "LUNCH" },
      isDefault: false,
      avoidances: [{ ingredientEntryId: id(10) }],
      dishes: [{ dishId: id(21) }],
    },
  ] as (typeof f.menu.menuDays)[0]["portionGroups"];
  const result = await f.service.create(f.input, f.principal);
  assert.equal(result.hasUnresolvedAllergies, true);
  assert.equal(
    result.allergyChecks[0].conflicts[0].coveredBySeparateGroup,
    false,
  );
});

void test("POST keeps regular and substitute dishes and identifies an uncovered shared-seasoning allergy", async (t) => {
  const f = fixture(t);
  const original = f.menu.menuDays[0].menuDayDishes[0];
  f.menu.menuDays[0].menuDayDishes.push({
    ...original,
    dishId: id(21),
    Dish: { ...original.Dish, id: id(21), name: "Alternative" },
    ingredients: [
      {
        ...original.ingredients[0],
        ingredientId: id(22),
        ingredient: {
          ...original.ingredients[0].ingredient,
          id: id(22),
          name: "Rice",
        },
      },
    ],
  });
  f.menu.menuDays[0].portionGroups = [
    {
      id: id(20),
      schoolMeal: { code: "LUNCH" },
      isDefault: false,
      avoidances: [{ ingredientEntryId: id(10) }],
      dishes: [{ dishId: id(21) }],
    },
  ] as (typeof f.menu.menuDays)[0]["portionGroups"];
  const result = await f.service.create(f.input, f.principal);
  assert.equal(result.hasUnresolvedAllergies, true);
  assert.equal(result.allergyChecks[0].hasConflict, true);
  assert.equal(
    result.allergyChecks[0].conflicts[0].coveredBySeparateGroup,
    true,
  );
  assert.equal(
    result.allergyChecks[0].conflicts[1].coveredBySeparateGroup,
    false,
  );
  assert.deepEqual(
    result.menuDays[0].menuDayDishes.map((d) => d.dishId),
    [id(6), id(21)],
  );
});

void test("health permission is rechecked before create writes or allergy reads", async (t) => {
  const f = fixture(t, false, false);
  await assert.rejects(
    () =>
      f.service.create(f.input, {
        ...f.principal,
        permissions: [...f.principal.permissions, "class_allergy.view"],
      }),
    { statusCode: 403 },
  );
  assert.deepEqual(f.counts(), { committedWrites: 0, allergyReads: 0 });
});

void test("an allergy database failure rolls back the create transaction", async (t) => {
  const f = fixture(t);
  f.fail();
  await assert.rejects(() => f.service.create(f.input, f.principal), {
    statusCode: 503,
  });
  assert.deepEqual(f.counts(), { committedWrites: 0, allergyReads: 1 });
});

void test("only draft and returned weeks are editable; pending and approved weeks are read-only", () => {
  for (const status of ["DRAFT", "REVISION_REQUIRED"]) {
    assert.equal(canEditMenuDay(status, status), true);
    assert.equal(canEditMenuDay(status, "PENDING_APPROVAL"), false);
    assert.equal(canEditMenuDay(status, "APPROVED"), false);
  }
  assert.equal(canEditMenuDay("PENDING_APPROVAL", "PENDING_APPROVAL"), false);
  assert.equal(canEditMenuDay("APPROVED", "DRAFT"), false);
  assert.equal(canEditMenuDay("UNKNOWN", "DRAFT"), false);
});

function pendingRevision(t: TestContext) {
  const f = fixture(t, true);
  f.allergyRows.splice(0);
  f.menu.status = "REVISION_REQUIRED";
  f.menu.submittedAt = new Date("2026-11-09T01:00:00Z");
  f.menu.menuDays[0].approvalStatus = "REVISION_REQUIRED";
  t.mock.method(repository, "menuEditHeader", () => Promise.resolve(f.menu));
  t.mock.method(repository, "resetForEditing", () => {
    f.menu.status = "DRAFT";
    f.menu.submittedAt = null;
    f.menu.menuDays[0].approvalStatus = "DRAFT";
    return Promise.resolve(f.menu);
  });

  t.mock.method(repository, "submitDraftDays", () => {
    f.menu.menuDays.forEach((day) => {
      day.approvalStatus = "PENDING_APPROVAL";
    });
    return Promise.resolve({ count: f.menu.menuDays.length });
  });
  const submission = t.mock.method(
    repository,
    "submitWeeklyMenu",
    (_tx: unknown, menuId: string, submittedAt: Date) => {
      assert.equal(menuId, f.menu.id);
      f.menu.status = "PENDING_APPROVAL";
      f.menu.submittedAt = submittedAt;
      return Promise.resolve(f.menu);
    },
  );
  return { ...f, submission };
}

void test("a week waiting for approval cannot be edited or resubmitted", async (t) => {
  const f = pendingRevision(t);
  f.menu.status = "PENDING_APPROVAL";
  f.menu.menuDays[0].approvalStatus = "PENDING_APPROVAL";
  for (const write of [
    () => f.service.update(f.menu.id, f.input, f.principal),
    () => f.service.reviseAndSubmit(f.menu.id, f.input, f.principal),
  ])
    await assert.rejects(write, {
      statusCode: 409,
      message: "Thực đơn đang chờ duyệt, không sửa được.",
    });
  assert.equal(f.counts().committedWrites, 0);
  assert.equal(f.menu.status, "PENDING_APPROVAL");
  assert.equal(f.submission.mock.callCount(), 0);
});

void test("explicit draft save updates the same returned week and clears its submission", async (t) => {
  const f = pendingRevision(t);
  const result = await f.service.update(f.menu.id, f.input, f.principal);
  assert.equal(result.id, f.menu.id);
  assert.equal(result.status, "DRAFT");
  assert.equal(result.submittedAt, null);
  assert.equal(f.submission.mock.callCount(), 0);
  assert.equal(f.counts().committedWrites, 1);
});

void test("save and resubmit preserves the menu identity, checks every weekday and advances submission version", async (t) => {
  const f = pendingRevision(t);
  f.menu.menuDays[0].menuDayDishes.push({
    ...f.menu.menuDays[0].menuDayDishes[0],
    schoolMeal: { code: "AFTERNOON" },
  });
  f.menu.menuDays[0].mealSeasonings.push({
    ...f.menu.menuDays[0].mealSeasonings[0],
    schoolMeal: { code: "AFTERNOON" },
  });
  const previous = f.menu.submittedAt!;
  for (let offset = 1; offset < 5; offset++)
    f.menu.menuDays.push({
      ...f.menu.menuDays[0],
      id: id(40 + offset),
      menuDate: new Date(Date.UTC(2026, 10, 9 + offset)),
    });
  f.input.days = f.menu.menuDays.map((day) => ({
    ...structuredClone(f.input.days[0]),
    menuDate: day.menuDate,
  }));
  const result = await f.service.reviseAndSubmit(
    f.menu.id,
    f.input,
    f.principal,
  );
  assert.equal(result.id, f.menu.id);
  assert.equal(result.status, "PENDING_APPROVAL");
  assert.ok(result.submittedAt! > previous);
  assert.equal(f.submission.mock.callCount(), 1);
  assert.equal(
    result.menuDays.every((day) => day.approvalStatus === "PENDING_APPROVAL"),
    true,
  );
  assert.equal(f.counts().committedWrites, 5);
});

void test("incomplete resubmission rolls back writes rather than committing a draft", async (t) => {
  const f = pendingRevision(t);
  await assert.rejects(
    () => f.service.reviseAndSubmit(f.menu.id, f.input, f.principal),
    { statusCode: 422 },
  );
  assert.equal(f.counts().committedWrites, 0);
  assert.equal(f.menu.status, "REVISION_REQUIRED");
  assert.equal(f.menu.submittedAt?.toISOString(), "2026-11-09T01:00:00.000Z");
  assert.equal(f.submission.mock.callCount(), 0);
});

void test("five saved weekdays with lunch only cannot be submitted or approved", async (t) => {
  const f = pendingRevision(t);
  f.allergyRows.splice(0);
  f.menu.menuDays = Array.from({ length: 5 }, (_, index) => ({
    ...structuredClone(f.menu.menuDays[0]),
    id: id(40 + index),
    menuDate: new Date(Date.UTC(2026, 10, 9 + index)),
  }));
  f.menu.status = "DRAFT";
  await assert.rejects(f.service.submit(f.menu.id, f.principal), {
    statusCode: 422,
  });
  f.menu.status = "PENDING_APPROVAL";
  f.menu.menuDays.forEach((day) => {
    day.approvalStatus = "PENDING_APPROVAL";
  });
  const identity = await f.tx.user.findUnique();
  assert(identity);
  identity.Role.rolePermissions.push({
    permission: { code: "menu.approve", isActive: true },
  });
  const reviewer = {
    ...f.principal,
    permissions: [...f.principal.permissions, "menu.approve"],
  };
  await assert.rejects(
    f.service.review(
      f.menu.id,
      { decision: "APPROVED", feedback: null, menuDayId: null },
      reviewer,
    ),
    /ngày thiếu bữa/,
  );
  assert.equal(f.submission.mock.callCount(), 0);
});

void test("both save actions reject an approved week before any write", async (t) => {
  const f = fixture(t, true);
  f.menu.status = "APPROVED";
  for (const operation of [
    () => f.service.update(f.menu.id, f.input, f.principal),
    () => f.service.reviseAndSubmit(f.menu.id, f.input, f.principal),
  ]) {
    await assert.rejects(operation, {
      statusCode: 409,
    });
  }
  assert.equal(f.counts().committedWrites, 0);
});

function gradeFixture(
  t: TestContext,
  options: {
    missingSecond?: boolean;
    healthPermission?: boolean;
    updatePermission?: boolean;
  } = {},
) {
  const f = fixture(
    t,
    false,
    options.healthPermission,
    true,
    options.updatePermission,
  );
  f.menu.grades = [];
  f.allergyRows.length = 0;
  const grades = [
    { id: id(90), name: "Khối 1–3" },
    { id: id(91), name: "Khối 4–5" },
  ];
  let activeGrade = grades[0].id;
  const entry = (
    entryId: string,
    ingredientId: string,
    name: string,
    dryStockKind: "SEASONING" | "DRY_GOODS",
  ) => ({
    id: entryId,
    ingredientId,
    schoolId: id(3),
    status: "ACTIVE",
    handlingType: "DRY_STOCK",
    dryStockKind,
    Ingredient: {
      name,
      status: "ACTIVE",
      defaultUnit: "g",
      Supplier: {
        status: "ACTIVE",
        schoolSupplierRelationships: [{ schoolId: id(3) }],
      },
    },
  });
  const meat = entry(id(10), id(7), "Chicken", "DRY_GOODS"),
    soySauce = entry(id(8), id(9), "Soy sauce", "SEASONING");
  f.menu.menuDays[0].menuDayDishes[0].ingredients[0].ingredient.name =
    meat.Ingredient.name;
  // Mốc chuẩn 100 g: thịt 80 g, muối 2 g. Khối 1 dùng 100 g (thịt 80), khối 2 dùng 125 g (thịt 100).
  const profiles = grades
    .slice(0, options.missingSecond ? 1 : 2)
    .map((grade, index) => ({
      gradeId: grade.id,
      portionQuantity: new Prisma.Decimal(index ? "125" : "100"),
    }));
  const standardLines = [
    {
      ingredientEntryId: meat.id,
      ingredientRole: "MAIN",
      requiredQuantity: new Prisma.Decimal("80"),
      unit: "g",
      IngredientEntry: meat,
    },
    {
      ingredientEntryId: soySauce.id,
      ingredientRole: "SEASONING",
      requiredQuantity: new Prisma.Decimal("2"),
      unit: "g",
      IngredientEntry: soySauce,
    },
  ];
  t.mock.method(
    repository,
    "schoolGrades",
    (_tx: unknown, schoolId: string, ids: string[]) => {
      assert.equal(schoolId, id(3));
      return Promise.resolve(grades.filter((grade) => ids.includes(grade.id)));
    },
  );
  t.mock.method(
    dishRecipeRepository,
    "recipes",
    (_tx: unknown, schoolId: string) => {
      assert.equal(schoolId, id(3));
      return Promise.resolve([
        {
          id: id(6),
          name: "Thịt kho",
          standardQuantity: new Prisma.Decimal("100"),
          standardUnit: "g",
          gradeRecipes: profiles,
          dishIngredientEntries: standardLines,
        },
      ] as never);
    },
  );
  t.mock.method(dishRecipeRepository, "entries", () =>
    Promise.resolve([meat, soySauce] as never),
  );
  t.mock.method(
    repository,
    "createWeeklyMenu",
    (
      _tx: unknown,
      _school: string,
      _actor: string,
      _date: Date,
      _title: string | null,
      gradeIds: string[] = [],
    ) => {
      activeGrade = gradeIds[0];
      f.menu.id = activeGrade === id(90) ? id(40) : id(41);
      f.menu.grades = [
        {
          gradeId: activeGrade,
          grade: {
            name: grades.find((grade) => grade.id === activeGrade)!.name,
          },
        },
      ] as never;
      f.menu.optionalMeals = [];
      f.menu.menuDays[0].id = activeGrade === id(90) ? id(50) : id(51);
      return Promise.resolve(f.menu);
    },
  );
  t.mock.method(repository, "menuEditHeader", () =>
    Promise.resolve({
      status: "DRAFT",
      submittedAt: null,
      grades: [{ gradeId: activeGrade }],
    } as never),
  );
  t.mock.method(repository, "createDay", () =>
    Promise.resolve({ id: f.menu.menuDays[0].id } as never),
  );
  const insert = repository.insertDayIngredients.bind(repository);
  const writes: { gradeId: string; quantity: string }[] = [];
  t.mock.method(
    repository,
    "insertDayIngredients",
    async (
      tx: Parameters<typeof repository.insertDayIngredients>[0],
      lines: Parameters<typeof repository.insertDayIngredients>[1],
    ) => {
      await insert(tx, lines);
      writes.push({
        gradeId: activeGrade,
        quantity: lines[0].quantityPerPortion,
      });
      f.menu.menuDays[0].menuDayDishes[0].ingredients[0].quantityPerPortion =
        lines[0].quantityPerPortion as never;
      return { count: lines.length };
    },
  );
  return {
    ...f,
    writes,
    grades,
    batch: {
      ...f.input,
      gradeIds: grades.map((grade) => grade.id),
      submit: false,
    },
  };
}

void test("batch request validation rejects duplicate grades, arbitrary tenant data and duplicate submit IDs", () => {
  const body = {
    weekStartDate: "2026-11-09",
    gradeIds: [id(90), id(91)],
    days: [
      {
        menuDate: "2026-11-09",
        meals: [
          {
            mealType: "LUNCH",
            useDishRecipes: true,
            dishes: [{ dishId: id(6) }],
          },
        ],
      },
    ],
  };
  assert.equal(validateMenuGradeBatch(body).submit, false);
  assert.throws(() =>
    validateMenuGradeBatch({ ...body, gradeIds: [id(90), id(90)] }),
  );
  assert.throws(() => validateMenuGradeBatch({ ...body, schoolId: id(3) }));
  assert.throws(() => validateMenuSubmitGroup({ menuIds: [id(40), id(40)] }));
});

void test("group submission checks ownership first and rolls back a successful first submission if a later menu is incomplete", async (t) => {
  const f = fixture(t);
  f.menu.menuDays[0].menuDayDishes.push({
    ...f.menu.menuDays[0].menuDayDishes[0],
    schoolMeal: { code: "AFTERNOON" },
  });
  f.menu.menuDays[0].mealSeasonings.push({
    ...f.menu.menuDays[0].mealSeasonings[0],
    schoolMeal: { code: "AFTERNOON" },
  });
  f.allergyRows.length = 0;
  f.menu.grades = [];
  const before = structuredClone(f.menu);
  const complete = Array.from({ length: 5 }, (_, index) => ({
    ...structuredClone(f.menu.menuDays[0]),
    id: id(60 + index),
    menuDate: new Date(Date.UTC(2026, 10, 9 + index)),
  }));
  t.mock.method(repository, "ownedMenu", (_tx: unknown, menuId: string) =>
    Promise.resolve(
      menuId === id(99)
        ? null
        : ({
            ...f.menu,
            id: menuId,
            menuDays:
              menuId === id(40) ? complete : structuredClone(before.menuDays),
          } as never),
    ),
  );
  const submission = t.mock.method(repository, "submitWeeklyMenu", () => {
    f.menu.status = "PENDING_APPROVAL";
    return Promise.resolve(f.menu);
  });
  t.mock.method(repository, "submitDraftDays", () =>
    Promise.resolve({ count: 5 }),
  );
  await assert.rejects(
    f.service.submitGroup({ menuIds: [id(40), id(99)] }, f.principal),
    { statusCode: 404 },
  );
  assert.equal(submission.mock.callCount(), 0);
  await assert.rejects(
    f.service.submitGroup({ menuIds: [id(40), id(41)] }, f.principal),
    { statusCode: 422 },
  );
  assert.equal(submission.mock.callCount(), 1);
  assert.deepEqual(f.menu, before);
});

void test("reopening an unchanged per-grade draft keeps frozen norms rather than current catalogue quantities", async (t) => {
  const f = gradeFixture(t);
  t.mock.method(repository, "dayBatchCount", () => Promise.resolve(0));
  t.mock.method(repository, "daySeasoningLotCount", () => Promise.resolve(0));
  t.mock.method(repository, "updateDayNote", () =>
    Promise.resolve({ id: f.menu.menuDays[0].id } as never),
  );
  f.menu.grades = [{ gradeId: id(90), grade: { name: "Khối 1–3" } }] as never;
  t.mock.method(repository, "menuForWeek", () => Promise.resolve(f.menu));
  t.mock.method(repository, "menuDayHeaders", () =>
    Promise.resolve([
      {
        id: f.menu.menuDays[0].id,
        menuDate: f.menu.menuDays[0].menuDate,
        approvalStatus: "DRAFT",
      },
    ] as never),
  );
  const recipeRead = t.mock.method(dishRecipeRepository, "recipes", () => {
    throw new Error("Unchanged snapshots cannot reload catalogue recipes");
  });
  await f.service.saveGradeBatch(
    { ...f.batch, gradeIds: [id(90)] },
    f.principal,
  );
  assert.equal(recipeRead.mock.callCount(), 0);
  assert.equal(f.writes[0].quantity, "80");
  f.menu.status = "APPROVED";
  await assert.rejects(
    f.service.saveGradeBatch({ ...f.batch, gradeIds: [id(90)] }, f.principal),
    { statusCode: 409 },
  );
});

function completeGradeWeek(t: TestContext, f: ReturnType<typeof gradeFixture>) {
  f.menu.menuDays[0].menuDayDishes.push({
    ...f.menu.menuDays[0].menuDayDishes[0],
    schoolMeal: { code: "AFTERNOON" },
  });
  f.menu.menuDays[0].mealSeasonings.push({
    ...f.menu.menuDays[0].mealSeasonings[0],
    schoolMeal: { code: "AFTERNOON" },
  });
  const stored = new Map<string, typeof f.menu>();
  f.menu.menuDays = Array.from({ length: 5 }, (_, index) => ({
    ...structuredClone(f.menu.menuDays[0]),
    id: id(60 + index),
    menuDate: new Date(Date.UTC(2026, 10, 9 + index)),
  }));
  f.batch.days = f.menu.menuDays.map((day) => ({
    ...structuredClone(f.input.days[0]),
    menuDate: day.menuDate,
    meals: (["LUNCH", "AFTERNOON"] as const).map((mealType) => ({
      ...structuredClone(f.input.days[0].meals[0]),
      mealType,
    })),
  }));
  t.mock.method(
    repository,
    "createDay",
    (_tx: unknown, _weeklyId: string, date: Date) =>
      Promise.resolve({
        id: f.menu.menuDays.find((day) => +day.menuDate === +date)!.id,
      } as never),
  );
  t.mock.method(repository, "ownedMenu", (_tx: unknown, menuId: string) => {
    if (menuId === f.menu.id) stored.set(menuId, structuredClone(f.menu));
    return Promise.resolve(stored.get(menuId)!);
  });
  t.mock.method(repository, "submitDraftDays", () =>
    Promise.resolve({ count: 5 }),
  );
  t.mock.method(
    repository,
    "submitWeeklyMenu",
    (_tx: unknown, menuId: string) => {
      stored.get(menuId)!.status = "PENDING_APPROVAL";
      if (menuId === f.menu.id) f.menu.status = "PENDING_APPROVAL";
      return Promise.resolve(stored.get(menuId)!);
    },
  );
}

function declareGradeAllergy(
  t: TestContext,
  f: ReturnType<typeof gradeFixture>,
  name: "Chicken" | "Soy sauce",
) {
  const chicken = name === "Chicken";
  t.mock.method(f.tx.classAllergy, "findMany", () =>
    Promise.resolve(
      f.menu.grades[0].gradeId !== id(90)
        ? []
        : [
            {
              classId: id(11),
              groupNo: 1,
              affectedCount: 2,
              Class: { name: "1A" },
              ingredientEntryId: id(chicken ? 10 : 8),
              IngredientEntry: {
                ingredientId: id(chicken ? 7 : 9),
                Ingredient: { name },
              },
            },
          ],
    ),
  );
}

function addSeparatePortionGroups(
  t: TestContext,
  f: ReturnType<typeof gradeFixture>,
  avoidedName: "Chicken" | "Soy sauce",
) {
  const alternateDishId = id(21);
  const riceEntryId = id(22);
  const riceId = id(23);
  const avoided =
    avoidedName === "Chicken"
      ? { entryId: id(10), ingredientId: id(7) }
      : { entryId: id(8), ingredientId: id(9) };
  const readRecipes = dishRecipeRepository.recipes.bind(dishRecipeRepository);
  const readEntries = dishRecipeRepository.entries.bind(dishRecipeRepository);
  const rice = (entry: Awaited<ReturnType<typeof readEntries>>[number]) => ({
    ...entry,
    id: riceEntryId,
    ingredientId: riceId,
    Ingredient: { ...entry.Ingredient, name: "Rice" },
  });
  t.mock.method(
    dishRecipeRepository,
    "recipes",
    async (...args: Parameters<typeof readRecipes>) => {
      const rows = await readRecipes(...args);
      const base = rows[0];
      return [
        ...rows,
        {
          ...base,
          id: alternateDishId,
          name: "Rice dish",
          dishIngredientEntries: [
            {
              ...base.dishIngredientEntries[0],
              ingredientEntryId: riceEntryId,
              IngredientEntry: rice(
                base.dishIngredientEntries[0].IngredientEntry,
              ),
            },
          ],
        },
      ];
    },
  );
  t.mock.method(
    dishRecipeRepository,
    "entries",
    async (...args: Parameters<typeof readEntries>) => {
      const entries = await readEntries(...args);
      return [...entries, rice(entries[0])];
    },
  );
  t.mock.method(repository, "linkedIngredients", () =>
    Promise.resolve([
      { id: id(7), defaultUnit: "g" },
      { id: riceId, defaultUnit: "g" },
    ]),
  );

  const group = {
    regular: {
      id: undefined,
      name: "Regular",
      isDefault: true,
      dishIds: [id(6)],
    },
    separate: {
      id: undefined,
      name: "Separate",
      isDefault: false,
      dishIds: [alternateDishId],
    },
  };
  for (const day of f.batch.days) {
    for (const meal of day.meals) {
      meal.dishes.push({ ...meal.dishes[0], dishId: alternateDishId });
      meal.portionGroups = [
        { ...group.regular, avoidedIngredientEntryIds: [] },
        { ...group.separate, avoidedIngredientEntryIds: [avoided.entryId] },
      ];
    }
  }

  for (const day of f.menu.menuDays) {
    for (const dish of day.menuDayDishes)
      Object.assign(dish.Dish, { schoolId: id(3) });
    day.menuDayDishes.push(
      ...day.menuDayDishes.map((dish) => ({
        ...dish,
        dishId: alternateDishId,
        Dish: { ...dish.Dish, id: alternateDishId, name: "Rice dish" },
        ingredients: [
          {
            ...dish.ingredients[0],
            ingredientId: riceId,
            ingredient: {
              ...dish.ingredients[0].ingredient,
              id: riceId,
              name: "Rice",
            },
          },
        ],
      })),
    );
  }

  type PortionGroup =
    MenuDetailRow["menuDays"][number]["portionGroups"][number];
  const savedGroups = new Map<string, PortionGroup>();
  const dayById = (menuDayId: string) =>
    f.menu.menuDays.find((day) => day.id === menuDayId)!;
  t.mock.method(repository, "dailyGroupCount", () => Promise.resolve(0));
  t.mock.method(repository, "portionGroupIds", () => Promise.resolve([]));
  t.mock.method(
    repository,
    "activeAvoidanceCount",
    (_tx: unknown, ids: string[]) =>
      Promise.resolve(
        ids.filter((entryId) => entryId === avoided.entryId).length,
      ),
  );
  for (const method of [
    "clearDefaultGroups",
    "removeObsoleteGroups",
    "clearGroupDishes",
    "clearGroupAvoidances",
  ] as const) {
    t.mock.method(repository, method, () => Promise.resolve(undefined));
  }
  t.mock.method(
    repository,
    "createGroup",
    (_tx: unknown, data: Parameters<typeof repository.createGroup>[1]) => {
      const row = {
        ...data,
        schoolMeal: {
          code: defaultSchoolMeals.find(({ id }) => id === data.schoolMealId)!
            .code,
        },
        id: id(100 + savedGroups.size),
        dishes: [],
        avoidances: [],
      } as unknown as PortionGroup;
      savedGroups.set(row.id, row);
      dayById(data.menuDayId).portionGroups.push(row);
      return Promise.resolve(row);
    },
  );
  t.mock.method(
    repository,
    "insertGroupDishes",
    (
      _tx: unknown,
      key: Parameters<typeof repository.insertGroupDishes>[1],
      groupId: string,
      dishIds: string[],
    ) => {
      const rows = dayById(key.menuDayId).menuDayDishes;
      const code = defaultSchoolMeals.find(
        ({ id }) => id === key.schoolMealId,
      )!.code;
      savedGroups.get(groupId)!.dishes = dishIds.map((dishId) => ({
        dishId,
        menuDayDish: rows.find(
          (dish) => dish.dishId === dishId && dish.schoolMeal.code === code,
        ),
      }));
      return Promise.resolve();
    },
  );
  t.mock.method(
    repository,
    "insertGroupAvoidances",
    (_tx: unknown, groupId: string, ids: string[]) => {
      savedGroups.get(groupId)!.avoidances = ids.map((ingredientEntryId) => {
        assert.equal(ingredientEntryId, avoided.entryId);
        return {
          ingredientEntryId,
          ingredientEntry: {
            schoolId: id(3),
            ingredientId: avoided.ingredientId,
            Ingredient: { name: avoidedName },
          },
        };
      });
      return Promise.resolve();
    },
  );

  type MealKey = {
    where: { menuDayId: string; schoolMeal: { code: string } };
  };
  t.mock.method(f.tx.menuMealPortionGroup, "findMany", ({ where }: MealKey) =>
    Promise.resolve(
      dayById(where.menuDayId).portionGroups.filter(
        (row) => row.schoolMeal.code === where.schoolMeal.code,
      ),
    ),
  );
  Object.assign(f.tx, {
    menuDayDish: {
      findMany: ({ where }: MealKey) =>
        Promise.resolve(
          dayById(where.menuDayId).menuDayDishes.filter(
            (row) => row.schoolMeal.code === where.schoolMeal.code,
          ),
        ),
    },
  });
  t.mock.method(f.tx.menuMealSeasoning, "findMany", ({ where }: MealKey) =>
    Promise.resolve(
      dayById(where.menuDayId)
        .mealSeasonings.filter(
          (row) => row.schoolMeal.code === where.schoolMeal.code,
        )
        .map((row) => ({
          ingredientEntry: { ...row.ingredientEntry, schoolId: id(3) },
        })),
    ),
  );
}

void test("creatMenu UTCID01 saves two grade drafts with separate recipe quantities", async (t) => {
  const f = gradeFixture(t);
  const result = await f.service.saveGradeBatch(f.batch, f.principal);
  assert.deepEqual(f.writes, [
    { gradeId: id(90), quantity: "80" },
    { gradeId: id(91), quantity: "100" },
  ]);
  assert.deepEqual(
    result.menus.map((menu) => menu.gradeIds),
    [[id(90)], [id(91)]],
  );
  assert.deepEqual(
    result.menus.map((menu) => menu.id),
    [id(40), id(41)],
  );
  assert.deepEqual(
    result.allergyChecks.map((check) => check.gradeName),
    ["Khối 1–3", "Khối 4–5"],
  );
  assert.equal(result.submitted, false);
  assert.deepEqual(
    result.menus.map((menu) => menu.status),
    ["DRAFT", "DRAFT"],
  );
  assert.equal(result.hasUnresolvedAllergies, false);
  assert.equal(f.counts().committedWrites, 2);
  assert.equal(
    f.input.days[0].meals[0].dishes[0].ingredients[0].quantityPerPortion,
    "80",
  );
});

void test("creatMenu UTCID02 submits a complete two-grade batch together", async (t) => {
  const f = gradeFixture(t);
  const unitLookup = t.mock.method(measurementUnitMock, "findUnique");
  const unitNormLookup = t.mock.method(repository, "existingUnitNorms");
  completeGradeWeek(t, f);
  const result = await f.service.saveGradeBatch(
    { ...f.batch, submit: true },
    f.principal,
  );
  assert.equal(result.submitted, true);
  assert.deepEqual(
    result.menus.map((menu) => ({ id: menu.id, status: menu.status })),
    [
      { id: id(40), status: "PENDING_APPROVAL" },
      { id: id(41), status: "PENDING_APPROVAL" },
    ],
  );
  assert.equal(result.hasUnresolvedAllergies, false);
  assert.equal(f.counts().committedWrites, 20);
  assert.equal(f.counts().allergyReads, 2);
  assert.equal(unitLookup.mock.callCount(), 1);
  assert.equal(unitNormLookup.mock.callCount(), 0);
});

void test("creatMenu UTCID03 keeps all drafts when one grade has a dish allergy", async (t) => {
  const f = gradeFixture(t);
  completeGradeWeek(t, f);
  declareGradeAllergy(t, f, "Chicken");
  const result = await f.service.saveGradeBatch(
    { ...f.batch, submit: true },
    f.principal,
  );
  assert.equal(result.hasUnresolvedAllergies, true);
  assert.equal(result.submitted, false);
  assert.deepEqual(
    result.menus.map((menu) => menu.status),
    ["DRAFT", "DRAFT"],
  );
  assert.deepEqual(
    [
      ...new Set(
        result.allergyChecks
          .filter((check) => check.hasConflict)
          .map((check) => check.gradeId),
      ),
    ],
    [id(90)],
  );
  assert.deepEqual(result.allergyChecks[0].conflicts[0].affectedClasses, [
    { classId: id(11), className: "1A", count: 2 },
  ]);
  assert.equal(f.counts().committedWrites, 20);
});

void test("creatMenu UTCID04 keeps a draft when a shared seasoning causes an allergy", async (t) => {
  const f = gradeFixture(t);
  completeGradeWeek(t, f);
  declareGradeAllergy(t, f, "Soy sauce");
  const result = await f.service.saveGradeBatch(
    { ...f.batch, gradeIds: [id(90)], submit: true },
    f.principal,
  );
  assert.equal(result.submitted, false);
  assert.equal(result.menus[0].status, "DRAFT");
  assert.equal(result.hasUnresolvedAllergies, true);
  assert.deepEqual(
    result.allergyChecks[0].conflicts.map(
      ({ ingredientName, affectedClasses }) => ({
        ingredientName,
        affectedClasses,
      }),
    ),
    [
      {
        ingredientName: "Soy sauce",
        affectedClasses: [{ classId: id(11), className: "1A", count: 2 }],
      },
    ],
  );
  assert.equal(f.counts().committedWrites, 10);
});

void test("creatMenu UTCID05 submits after a safe separate portion resolves the dish allergy", async (t) => {
  const f = gradeFixture(t);
  completeGradeWeek(t, f);
  declareGradeAllergy(t, f, "Chicken");
  addSeparatePortionGroups(t, f, "Chicken");
  const result = await f.service.saveGradeBatch(
    { ...f.batch, gradeIds: [id(90)], submit: true },
    f.principal,
  );
  assert.equal(result.submitted, true);
  assert.equal(result.menus[0].status, "PENDING_APPROVAL");
  assert.equal(result.hasUnresolvedAllergies, false);
  assert.equal(result.allergyChecks.length, 10);
  for (const check of result.allergyChecks) {
    assert.deepEqual(
      check.conflicts.map(({ ingredientName, coveredBySeparateGroup }) => ({
        ingredientName,
        coveredBySeparateGroup,
      })),
      [{ ingredientName: "Chicken", coveredBySeparateGroup: true }],
    );
  }
});

void test("creatMenu UTCID06 rejects a foreign grade before creating a menu", async (t) => {
  const f = gradeFixture(t);
  const createMenu = t.mock.method(repository, "createWeeklyMenu");
  await assert.rejects(
    f.service.saveGradeBatch({ ...f.batch, gradeIds: [id(99)] }, f.principal),
    {
      statusCode: 422,
      message: "Khối đã chọn không thuộc trường đang đăng nhập",
    },
  );
  assert.equal(createMenu.mock.callCount(), 0);
  assert.equal(f.counts().committedWrites, 0);
});

void test("creatMenu UTCID07 rolls back earlier writes when a later grade lacks a recipe", async (t) => {
  const f = gradeFixture(t, { missingSecond: true });
  const before = structuredClone(f.menu);
  await assert.rejects(
    f.service.saveGradeBatch(f.batch, f.principal),
    /Khối 4–5.*thiếu khẩu phần/,
  );
  assert.equal(f.writes.length, 1);
  assert.equal(f.counts().committedWrites, 0);
  assert.deepEqual(f.menu, before);
});

void test("creatMenu UTCID08 rejects an actor without class allergy viewing permission", async (t) => {
  const f = gradeFixture(t, { healthPermission: false });
  const createMenu = t.mock.method(repository, "createWeeklyMenu");
  await assert.rejects(
    f.service.saveGradeBatch({ ...f.batch, gradeIds: [id(90)] }, f.principal),
    { statusCode: 403, message: "Bạn không có quyền thực hiện thao tác này" },
  );
  assert.equal(createMenu.mock.callCount(), 0);
  assert.deepEqual(f.counts(), { committedWrites: 0, allergyReads: 0 });
});

void test("creatMenu UTCID09 rejects submission without menu update permission", async (t) => {
  const f = gradeFixture(t, { updatePermission: false });
  completeGradeWeek(t, f);
  const createMenu = t.mock.method(repository, "createWeeklyMenu");
  await assert.rejects(
    f.service.saveGradeBatch(
      { ...f.batch, gradeIds: [id(90)], submit: true },
      f.principal,
    ),
    { statusCode: 403, message: "Bạn không có quyền thực hiện thao tác này" },
  );
  assert.equal(createMenu.mock.callCount(), 0);
  assert.deepEqual(f.counts(), { committedWrites: 0, allergyReads: 0 });
});

void test("creatMenu UTCID10 rolls back submission for an incomplete school week", async (t) => {
  const f = gradeFixture(t);
  const before = structuredClone(f.menu);
  await assert.rejects(
    f.service.saveGradeBatch({ ...f.batch, submit: true }, f.principal),
    { statusCode: 422, message: /Thực đơn còn 5 ngày thiếu bữa/ },
  );
  assert.equal(f.counts().committedWrites, 0);
  assert.deepEqual(f.menu, before);
});

void test("creatMenu UTCID11 saves a draft on the Sunday deadline", async (t) => {
  const f = gradeFixture(t);
  const service = createMenuService(
    undefined,
    () => Promise.resolve(f.db),
    () => "2026-11-08",
  );
  const result = await service.saveGradeBatch(
    { ...f.batch, gradeIds: [id(90)] },
    f.principal,
  );
  assert.equal(result.submitted, false);
  assert.equal(result.hasUnresolvedAllergies, false);
  assert.deepEqual(
    result.menus.map((menu) => menu.status),
    ["DRAFT"],
  );
  assert.equal(f.counts().committedWrites, 1);
});

void test("creatMenu UTCID12 rejects creation on the first locked Monday", async (t) => {
  const f = gradeFixture(t);
  const service = createMenuService(
    undefined,
    () => Promise.resolve(f.db),
    () => "2026-11-09",
  );
  const createMenu = t.mock.method(repository, "createWeeklyMenu");
  await assert.rejects(
    service.saveGradeBatch({ ...f.batch, gradeIds: [id(90)] }, f.principal),
    { statusCode: 422, message: /Đã quá hạn lập và gửi duyệt thực đơn tuần/ },
  );
  assert.equal(createMenu.mock.callCount(), 0);
  assert.equal(f.counts().committedWrites, 0);
});

void test("creatMenu UTCID13 rejects a menu day on a school holiday", async (t) => {
  const f = gradeFixture(t);
  const createMenu = t.mock.method(repository, "createWeeklyMenu");
  t.mock.method(repository, "academicYears", () =>
    Promise.resolve([
      {
        startDate: new Date("2026-09-07"),
        endDate: new Date("2027-05-31"),
        holidays: [{ date: "2026-11-09" }],
      },
    ]),
  );
  await assert.rejects(
    f.service.saveGradeBatch({ ...f.batch, gradeIds: [id(90)] }, f.principal),
    { statusCode: 422, message: /Không lập thực đơn vào ngày nghỉ/ },
  );
  assert.equal(createMenu.mock.callCount(), 0);
  assert.equal(f.counts().committedWrites, 0);
});

void test("creatMenu UTCID14 rolls back all grades and returns 503 when an allergy lookup fails", async (t) => {
  const f = gradeFixture(t);
  const before = structuredClone(f.menu);
  t.mock.method(f.tx.classAllergy, "findMany", () => {
    if (f.menu.grades[0].gradeId === id(91))
      return Promise.reject(new Error("Allergy lookup failed"));
    return Promise.resolve([]);
  });
  const errorLog = t.mock.method(console, "error", () => undefined);
  await assert.rejects(f.service.saveGradeBatch(f.batch, f.principal), {
    statusCode: 503,
    message: "Không thể xử lý phân quyền. Vui lòng thử lại sau.",
  });
  assert.deepEqual(
    errorLog.mock.calls.map((call) => call.arguments),
    [["Database operation failed"]],
  );
  assert.deepEqual(
    f.writes.map((write) => write.gradeId),
    [id(90), id(91)],
  );
  assert.equal(f.counts().committedWrites, 0);
  assert.deepEqual(f.menu, before);
});

void test("creatMenu UTCID15 rolls back when a separate portion shares an avoided seasoning", async (t) => {
  const f = gradeFixture(t);
  completeGradeWeek(t, f);
  declareGradeAllergy(t, f, "Soy sauce");
  addSeparatePortionGroups(t, f, "Soy sauce");
  const before = structuredClone(f.menu);
  await assert.rejects(
    f.service.saveGradeBatch(
      { ...f.batch, gradeIds: [id(90)], submit: true },
      f.principal,
    ),
    {
      statusCode: 422,
      message: /Món hoặc gia vị chung có chất gây dị ứng. Liên hệ Y tế/,
    },
  );
  assert.ok(f.writes.length > 0);
  assert.equal(f.counts().committedWrites, 0);
  assert.deepEqual(f.menu, before);
});

const conflict = (message: string) => (error: unknown) =>
  error instanceof HttpError &&
  error.statusCode === 409 &&
  error.message === message;

void test("a new or renamed dish cannot reuse another dish name", () => {
  assert.doesNotThrow(() => assertDishNameFree(null));
  assert.throws(
    () => assertDishNameFree({ id: "a", status: "ACTIVE" }),
    conflict(DUPLICATE_DISH_NAME),
  );
  assert.throws(
    () => assertDishNameFree({ id: "a", status: "ACTIVE" }, "b"),
    conflict(DUPLICATE_DISH_NAME),
  );
  assert.doesNotThrow(() =>
    assertDishNameFree({ id: "a", status: "INACTIVE" }),
  );
});

void test("saving a dish under its own name is allowed", () => {
  assert.doesNotThrow(() =>
    assertDishNameFree({ id: "a", status: "ACTIVE" }, "a"),
  );
});

void test("a concurrent unique violation is reported as a duplicate name", () => {
  assert.throws(
    () => dishWriteError({ code: "P2002" }),
    conflict(DUPLICATE_DISH_NAME),
  );
  const other = new Error("other");
  assert.throws(
    () => dishWriteError(other),
    (error) => error === other,
  );
});

void test("saveGradeBatch updates and submits an existing school-wide menu when all grades are selected", async (t) => {
  const f = gradeFixture(t);
  completeGradeWeek(t, f);
  f.menu.isSchoolWide = true;
  f.menu.status = "REVISION_REQUIRED";
  f.menu.grades = [];
  t.mock.method(f.tx.schoolMeal, "findMany", () =>
    Promise.resolve([...defaultSchoolMeals, optionalMeal]),
  );
  for (const day of f.menu.menuDays)
    day.menuDayDishes.push({
      ...day.menuDayDishes[0],
      schoolMeal: { code: optionalMeal.code },
    });
  t.mock.method(repository, "menuForWeek", () => Promise.resolve(f.menu));
  t.mock.method(repository, "countSchoolGrades", () => Promise.resolve(2));
  t.mock.method(repository, "updateDayNote", () =>
    Promise.resolve({ id: f.menu.menuDays[0].id } as never),
  );
  t.mock.method(repository, "menuDayHeaders", () =>
    Promise.resolve([] as never),
  );

  // Thiếu 1 khối trong thực đơn Toàn trường: báo lỗi rõ ràng thay vì lỗi riêng khối đầu tiên
  await assert.rejects(
    f.service.saveGradeBatch({ ...f.batch, gradeIds: [id(91)] }, f.principal),
    {
      statusCode: 409,
      message: "Tuần này đã có thực đơn Toàn trường.",
    },
  );

  // Chọn đủ toàn trường: cập nhật và gửi duyệt lại thực đơn Toàn trường thành công
  const selectedAll = [lunch.id, afternoonMeal.id, optionalMeal.id];
  const result = await f.service.saveGradeBatch(
    {
      ...f.batch,
      gradeIds: [id(90), id(91)],
      optionalMealIds: selectedAll,
      submit: true,
    },
    f.principal,
  );
  assert.equal(result.submitted, true);
  assert.equal(result.menus.length, 1);
  assert.deepEqual(result.menus[0].gradeIds, []);
  assert.deepEqual(result.menus[0].gradeNames, ["Toàn trường"]);
  assert.deepEqual(result.menus[0].optionalMealIds, selectedAll);
  assert.equal(result.menus[0].status, "PENDING_APPROVAL");
});

void test("meal selection is validated, defaulted for new menus, persisted for a grade, and returned by the write and read DTOs", async (t) => {
  const f = fixture(t);
  const hidden = { ...optionalMeal, id: id(204), isActive: false };
  const deleted = {
    ...optionalMeal,
    id: id(205),
    deletedAt: new Date("2026-10-01"),
  };
  t.mock.method(f.tx.schoolMeal, "findMany", () =>
    Promise.resolve([...defaultSchoolMeals, optionalMeal, hidden, deleted]),
  );
  t.mock.method(repository, "schoolGrades", () =>
    Promise.resolve([{ id: id(90), name: "Khối 1" }]),
  );
  const input = { ...f.input, gradeIds: [id(90)] };
  for (const invalid of [hidden.id, deleted.id, id(206)]) {
    await assert.rejects(
      f.service.create({ ...input, optionalMealIds: [invalid] }, f.principal),
      {
        statusCode: 422,
        message: /^Bữa không hợp lệ: /,
      },
    );
  }
  await assert.rejects(
    f.service.create({ ...input, optionalMealIds: [] }, f.principal),
    {
      statusCode: 422,
      message: "Thực đơn cần chọn ít nhất một bữa.",
    },
  );
  const body = {
    weekStartDate: "2026-11-09",
    gradeIds: input.gradeIds,
    days: [
      {
        menuDate: "2026-11-09",
        meals: [lunch, afternoonMeal, optionalMeal].map(({ code }) => ({
          mealType: code,
          dishes: [{ dishId: id(6) }],
        })),
      },
    ],
    optionalMealIds: [lunch.id, optionalMeal.id],
  };
  assert.equal(validateMenuWrite(body).days[0].meals.length, 3);
  for (const validate of [validateMenuWrite, validateMenuGradeBatch]) {
    assert.throws(() => validate({ ...body, optionalMealIds: [] }), {
      statusCode: 400,
      fields: [
        {
          field: "optionalMealIds",
          message: "Thực đơn cần chọn ít nhất một bữa.",
        },
      ],
    });
    assert.throws(
      () =>
        validate({
          ...body,
          optionalMealIds: [optionalMeal.id, optionalMeal.id],
        }),
      {
        statusCode: 400,
        fields: [{ field: "optionalMealIds", message: "Bữa bị trùng" }],
      },
    );
  }

  const defaulted = await f.service.create(input, f.principal);
  assert.deepEqual(defaulted.optionalMealIds, [
    lunch.id,
    afternoonMeal.id,
    optionalMeal.id,
  ]);

  const created = await f.service.create(
    { ...input, optionalMealIds: [lunch.id, optionalMeal.id] },
    f.principal,
  );
  assert.deepEqual(
    f.createWeeklyMenuStub.mock.calls[0].arguments.at(-1),
    input.gradeIds,
  );
  assert.deepEqual(created.optionalMealIds, [lunch.id, optionalMeal.id]);
  assert.equal("optionalMeals" in created, false);
  t.mock.method(repository, "scopedMenu", () => Promise.resolve(f.menu));
  t.mock.method(repository, "listMenus", () => Promise.resolve([f.menu]));
  t.mock.method(repository, "countMenus", () => Promise.resolve(1));
  assert.deepEqual(
    (await f.service.getOne(f.menu.id, f.principal)).optionalMealIds,
    [lunch.id, optionalMeal.id],
  );
  assert.deepEqual(
    (await f.service.list(validateMenuFilters({}), f.principal)).items[0]
      .optionalMealIds,
    [lunch.id, optionalMeal.id],
  );
});

void test("draft and revision preserve omitted selections and clear explicitly removed meals on edited days", async (t) => {
  const f = fixture(t, true);
  t.mock.method(f.tx.schoolMeal, "findMany", () =>
    Promise.resolve([...defaultSchoolMeals, optionalMeal]),
  );
  f.menu.optionalMeals = [
    { schoolMealId: lunch.id },
    { schoolMealId: optionalMeal.id },
  ];
  const day = f.menu.menuDays[0];
  day.menuDayDishes.push({
    ...day.menuDayDishes[0],
    schoolMeal: { code: optionalMeal.code },
  });
  const createMany = t.mock.method(f.tx.weeklyMenuOptionalMeal, "createMany");
  const deleteMany = t.mock.method(f.tx.weeklyMenuOptionalMeal, "deleteMany");
  assert.deepEqual(
    (await f.service.create(f.input, f.principal)).optionalMealIds,
    [lunch.id, optionalMeal.id],
  );
  assert.deepEqual(
    (await f.service.update(f.menu.id, f.input, f.principal)).optionalMealIds,
    [lunch.id, optionalMeal.id],
  );
  assert.equal(createMany.mock.callCount(), 0);
  assert.equal(deleteMany.mock.callCount(), 0);
  const saved = await f.service.create(
    { ...f.input, optionalMealIds: [lunch.id] },
    f.principal,
  );
  assert.deepEqual(saved.optionalMealIds, [lunch.id]);
  assert.equal(deleteMany.mock.callCount(), 1);
  assert.deepEqual(f.menu.optionalMeals, [{ schoolMealId: lunch.id }]);
});

void test("deselecting a meal with dishes on a past or approved day is rejected", async (t) => {
  const f = fixture(t, true);
  t.mock.method(f.tx.schoolMeal, "findMany", () =>
    Promise.resolve([...defaultSchoolMeals, optionalMeal]),
  );
  t.mock.method(repository, "revisionRequestCount", () => Promise.resolve(1));
  f.menu.optionalMeals = [
    { schoolMealId: lunch.id },
    { schoolMealId: optionalMeal.id },
  ];
  const day = f.menu.menuDays[0];
  day.menuDayDishes.push({
    ...day.menuDayDishes[0],
    schoolMeal: { code: optionalMeal.code },
  });
  const pastService = createMenuService(
    undefined,
    () => Promise.resolve(f.db),
    () => "2026-11-10",
  );
  const input = {
    ...f.input,
    optionalMealIds: [lunch.id],
    days: [{ ...f.input.days[0], menuDate: new Date("2026-11-11") }],
  };
  const error = {
    statusCode: 422,
    message: "Không bỏ được bữa Bữa sáng: ngày đã qua còn món ở bữa này.",
  };
  await assert.rejects(pastService.create(input, f.principal), error);
  await assert.rejects(
    pastService.update(f.menu.id, input, f.principal),
    error,
  );
  f.menu.menuDays[0].approvalStatus = "APPROVED";
  await assert.rejects(f.service.update(f.menu.id, input, f.principal), error);
  assert.deepEqual(f.menu.optionalMeals, [
    { schoolMealId: lunch.id },
    { schoolMealId: optionalMeal.id },
  ]);
});

void test("unselected meal dishes are rejected in sent days and in untouched stored days", async (t) => {
  const f = fixture(t, true);
  t.mock.method(f.tx.schoolMeal, "findMany", () =>
    Promise.resolve([...defaultSchoolMeals, optionalMeal]),
  );
  const otherDay = { ...f.input.days[0], menuDate: new Date("2026-11-10") };
  const error = {
    statusCode: 422,
    message: "Bữa Bữa sáng chưa được chọn cho thực đơn này.",
  };
  const withOptionalDish = {
    ...otherDay,
    meals: [{ ...otherDay.meals[0], mealType: optionalMeal.code }],
  };
  await assert.rejects(
    f.service.create({ ...f.input, days: [withOptionalDish] }, f.principal),
    error,
  );
  const day = f.menu.menuDays[0];
  day.menuDayDishes.push({
    ...day.menuDayDishes[0],
    schoolMeal: { code: optionalMeal.code },
  });
  await assert.rejects(
    f.service.create({ ...f.input, days: [otherDay] }, f.principal),
    error,
  );
});

for (const action of ["create", "update"] as const) {
  void test(`${action} clears deselected meal dishes and seasonings on days omitted from the request`, async (t) => {
    const f = fixture(t, true);
    t.mock.method(f.tx.schoolMeal, "findMany", () =>
      Promise.resolve([...defaultSchoolMeals, optionalMeal]),
    );
    f.menu.optionalMeals = [
      { schoolMealId: lunch.id },
      { schoolMealId: optionalMeal.id },
    ];
    const monday = f.menu.menuDays[0];
    monday.menuDayDishes[0].schoolMeal = { code: optionalMeal.code };
    monday.mealSeasonings[0].schoolMeal = { code: optionalMeal.code };
    monday.portionGroups.push({
      schoolMeal: { code: optionalMeal.code },
    } as (typeof monday.portionGroups)[number]);
    const tuesday = {
      ...structuredClone(monday),
      id: id(51),
      menuDate: new Date("2026-11-10"),
      portionGroups: [],
    };
    f.menu.menuDays.push(tuesday);
    const findDay = (dayId: string) =>
      f.menu.menuDays.find((day) => day.id === dayId)!;
    t.mock.method(repository, "menuDayHeaders", () =>
      Promise.resolve(f.menu.menuDays),
    );
    const leaveDays = t.mock.method(repository, "deleteDay", () => {
      assert.fail("Ngày bỏ bữa vẫn giữ bản ghi ngày");
    });
    t.mock.method(repository, "updateDayNote", (_tx: unknown, dayId: string) =>
      Promise.resolve(findDay(dayId)),
    );
    t.mock.method(repository, "dailyGroupCount", () => Promise.resolve(0));
    t.mock.method(
      repository,
      "removeObsoleteGroups",
      (
        _tx: unknown,
        meal: { menuDayId: string; mealType: string },
        groups: unknown[],
      ) => {
        assert.deepEqual(meal, {
          menuDayId: monday.id,
          mealType: optionalMeal.code,
        });
        assert.deepEqual(groups, []);
        findDay(meal.menuDayId).portionGroups = [];
        return Promise.resolve({ count: 1 });
      },
    );
    t.mock.method(
      repository,
      "deleteDaySeasonings",
      (_tx: unknown, dayId: string) => {
        findDay(dayId).mealSeasonings = [];
        return Promise.resolve({ count: 1 });
      },
    );
    t.mock.method(
      repository,
      "removedMealDishes",
      (_tx: unknown, dayId: string, desired: unknown[]) => {
        assert.deepEqual(desired, []);
        return Promise.resolve(findDay(dayId).menuDayDishes);
      },
    );
    t.mock.method(
      repository,
      "referencedMealDishCount",
      (_tx: unknown, dayId: string) =>
        Promise.resolve(findDay(dayId).portionGroups.length),
    );
    t.mock.method(
      repository,
      "deleteRemovedMealDishes",
      (_tx: unknown, dayId: string, desired: unknown[]) => {
        assert.deepEqual(desired, []);
        findDay(dayId).menuDayDishes = [];
        return Promise.resolve({ count: 1 });
      },
    );
    t.mock.method(repository, "createDay", () =>
      Promise.resolve({ id: id(52) }),
    );
    const writtenDish = t.mock.method(repository, "createMealDishes");
    const remainingMeal = f.input.days[0].meals[0];
    const input = {
      ...f.input,
      optionalMealIds: [lunch.id],
      days: [
        {
          ...f.input.days[0],
          menuDate: new Date("2026-11-11"),
          meals: [
            remainingMeal,
            { ...remainingMeal, mealType: optionalMeal.code },
          ],
        },
      ],
    };
    const result =
      action === "create"
        ? await f.service.create(input, f.principal)
        : await f.service.update(f.menu.id, input, f.principal);
    assert.deepEqual(result.optionalMealIds, [lunch.id]);
    assert.deepEqual(f.menu.optionalMeals, [{ schoolMealId: lunch.id }]);
    assert.equal(leaveDays.mock.callCount(), 0);
    assert.deepEqual(
      [monday, tuesday].map((day) => [
        day.menuDayDishes.length,
        day.mealSeasonings.length,
        day.portionGroups.length,
      ]),
      [
        [0, 0, 0],
        [0, 0, 0],
      ],
    );
    assert.equal(writtenDish.mock.callCount(), 1);
    assert.equal(writtenDish.mock.calls[0].arguments[1].schoolMealId, lunch.id);
  });
}

void test("school-wide submission requires selected meals and skips unrelated meals", async (t) => {
  const f = pendingRevision(t);
  f.menu.isSchoolWide = true;
  f.menu.grades = [];
  t.mock.method(f.tx.schoolMeal, "findMany", () =>
    Promise.resolve([...defaultSchoolMeals, optionalMeal]),
  );
  const monday = f.menu.menuDays[0];
  monday.menuDayDishes.push({
    ...monday.menuDayDishes[0],
    schoolMeal: { code: afternoonMeal.code },
  });
  f.menu.menuDays = Array.from({ length: 5 }, (_, index) => ({
    ...structuredClone(monday),
    id: id(60 + index),
    menuDate: new Date(Date.UTC(2026, 10, 9 + index)),
  }));
  f.menu.optionalMeals = [
    { schoolMealId: lunch.id },
    { schoolMealId: afternoonMeal.id },
    { schoolMealId: optionalMeal.id },
  ];
  await assert.rejects(f.service.submit(f.menu.id, f.principal), {
    statusCode: 422,
    message: /Thực đơn còn 5 ngày thiếu bữa: .*Bữa sáng/,
  });
  f.menu.optionalMeals = [
    { schoolMealId: lunch.id },
    { schoolMealId: afternoonMeal.id },
  ];
  const unselected = await f.service.submitGroup(
    { menuIds: [f.menu.id] },
    f.principal,
  );
  assert.deepEqual(unselected.menus[0].optionalMealIds, [
    lunch.id,
    afternoonMeal.id,
  ]);
  f.menu.status = "REVISION_REQUIRED";
  f.menu.optionalMeals = [
    { schoolMealId: lunch.id },
    { schoolMealId: afternoonMeal.id },
    { schoolMealId: optionalMeal.id },
  ];
  for (const day of f.menu.menuDays)
    day.menuDayDishes.push({
      ...day.menuDayDishes[0],
      schoolMeal: { code: optionalMeal.code },
    });
  assert.deepEqual(
    (await f.service.submit(f.menu.id, f.principal)).optionalMealIds,
    [lunch.id, afternoonMeal.id, optionalMeal.id],
  );
});

void test("grade batch with all grades and no existing menus creates grade drafts, applies selection, and locks once", async (t) => {
  const f = gradeFixture(t);
  const createMenu = t.mock.method(repository, "createWeeklyMenu");
  t.mock.method(repository, "countSchoolGrades", () =>
    Promise.resolve(f.grades.length),
  );
  t.mock.method(f.tx.schoolMeal, "findMany", () =>
    Promise.resolve([...defaultSchoolMeals, optionalMeal]),
  );
  const calls: string[] = [];
  t.mock.method(
    f.tx,
    "$executeRaw",
    (sql: TemplateStringsArray, schoolId: string, week: string) => {
      assert.match(
        sql.join("?"),
        /pg_advisory_xact_lock.*hashtextextended.*\?::uuid.*\?::text/,
      );
      assert.equal(schoolId, f.menu.schoolId);
      assert.equal(week, "2026-11-09");
      calls.push("lock");
      return Promise.resolve(1);
    },
  );
  t.mock.method(repository, "menuForWeek", (tx: unknown) => {
    assert.equal(tx, f.tx);
    calls.push("read");
    return Promise.resolve(null);
  });
  const saved = await f.service.saveGradeBatch(
    { ...f.batch, optionalMealIds: [lunch.id, optionalMeal.id] },
    f.principal,
  );
  assert.deepEqual(
    saved.menus.map((menu) => menu.optionalMealIds),
    [
      [lunch.id, optionalMeal.id],
      [lunch.id, optionalMeal.id],
    ],
  );
  assert.deepEqual(
    saved.menus.map((menu) => menu.gradeIds),
    [[id(90)], [id(91)]],
  );
  assert.deepEqual(
    createMenu.mock.calls.map(({ arguments: args }) => args[5]),
    [[id(90)], [id(91)]],
  );
  assert.deepEqual(calls, ["lock", "read", "read", "read"]);
});

void test("grade batch with all grades updates separate existing grade menus", async (t) => {
  const f = gradeFixture(t);
  const menus = f.grades.map((grade, index) => ({
    ...structuredClone(f.menu),
    id: id(40 + index),
    grades: [{ gradeId: grade.id, grade: { name: grade.name } }],
  })) as (typeof f.menu)[];
  t.mock.method(repository, "countSchoolGrades", () =>
    Promise.resolve(f.grades.length),
  );
  t.mock.method(repository, "gradesWithMenusForWeek", () =>
    Promise.resolve(menus.flatMap((menu) => menu.grades)),
  );
  t.mock.method(
    repository,
    "menuForWeek",
    (_tx: unknown, _schoolId: string, _week: Date, gradeIds: string[]) =>
      Promise.resolve(
        menus.find((menu) => gradeIds.includes(menu.grades[0].gradeId)) ?? null,
      ),
  );
  t.mock.method(repository, "ownedMenu", (_tx: unknown, menuId: string) =>
    Promise.resolve(menus.find((menu) => menu.id === menuId) ?? null),
  );
  const save = t.mock.method(repository, "resetForEditing");
  const create = t.mock.method(repository, "createWeeklyMenu");
  const result = await f.service.saveGradeBatch(f.batch, f.principal);
  assert.deepEqual(
    result.menus.map((row) => row.id),
    menus.map((menu) => menu.id),
  );
  assert.deepEqual(
    result.menus.map((row) => row.gradeIds),
    [[id(90)], [id(91)]],
  );
  assert.deepEqual(
    save.mock.calls.map(({ arguments: args }) => args[1]),
    menus.map((menu) => menu.id),
  );
  assert.equal(create.mock.callCount(), 0);
});

void test("week scope conflicts use exact messages for single and batch writes", async (t) => {
  const f = fixture(t, true);
  t.mock.method(
    repository,
    "schoolGrades",
    (_tx: unknown, _schoolId: string, ids: string[]) =>
      Promise.resolve(ids.map((gradeId) => ({ id: gradeId, name: "Khối 1" }))),
  );
  t.mock.method(repository, "countSchoolGrades", () => Promise.resolve(2));
  f.menu.isSchoolWide = true;
  const lock = t.mock.method(f.tx, "$executeRaw");
  t.mock.method(repository, "menuForWeek", (tx: unknown) => {
    assert.equal(tx, f.tx);
    assert.equal(lock.mock.callCount(), 1);
    return Promise.resolve(f.menu);
  });
  const grades = { ...f.input, gradeIds: [id(90)], submit: false };
  const schoolWideConflict = {
    statusCode: 409,
    message: "Tuần này đã có thực đơn Toàn trường.",
  };
  await assert.rejects(
    f.service.create(grades, f.principal),
    schoolWideConflict,
  );
  lock.mock.resetCalls();
  await assert.rejects(
    f.service.saveGradeBatch(grades, f.principal),
    schoolWideConflict,
  );

  f.menu.isSchoolWide = false;
  t.mock.method(
    repository,
    "gradesWithMenusForWeek",
    (tx: unknown, schoolId: string, week: Date) => {
      assert.equal(tx, f.tx);
      assert.equal(schoolId, f.menu.schoolId);
      assert.deepEqual(week, f.menu.weekStartDate);
      return Promise.resolve([
        { grade: { name: "1" } },
        { grade: { name: "2" } },
      ]);
    },
  );
  const gradeConflict = {
    statusCode: 409,
    message:
      "Khối 1, 2 đã có thực đơn tuần này, không tạo được thực đơn Toàn trường.",
  };
  await assert.rejects(f.service.create(f.input, f.principal), gradeConflict);
});

void test("deleting a draft menu removes portion groups before the menu", async (t) => {
  const f = fixture(t, true);
  const calls: string[] = [];
  let batches = 1;
  f.menu.status = "DRAFT";
  t.mock.method(repository, "weeklyReviewCount", () => Promise.resolve(0));
  t.mock.method(repository, "dayBatchCount", () => Promise.resolve(batches));
  t.mock.method(repository, "deleteMenuPortionGroups", () => {
    calls.push("groups");
    return Promise.resolve({ count: 1 });
  });
  t.mock.method(repository, "deleteWeeklyMenu", () => {
    calls.push("menu");
    return Promise.resolve(f.menu);
  });

  await assert.rejects(f.service.remove(f.menu.id, f.principal), HttpError);
  assert.deepEqual(calls, []);

  batches = 0;
  assert.deepEqual(await f.service.remove(f.menu.id, f.principal), {
    id: f.menu.id,
    deleted: true,
  });
  assert.deepEqual(calls, ["groups", "menu"]);
});

void test("removing a draft day deletes its portion groups before the day", async (t) => {
  const f = fixture(t, true);
  const monday = f.menu.menuDays[0];
  const removed = {
    ...structuredClone(monday),
    id: id(51),
    menuDate: new Date("2026-11-12"),
  };
  const calls: [string, string][] = [];
  t.mock.method(repository, "menuDayHeaders", () =>
    Promise.resolve([monday, removed]),
  );
  t.mock.method(repository, "dayReviewCount", () => Promise.resolve(0));
  t.mock.method(repository, "updateDayNote", () => Promise.resolve(monday));
  t.mock.method(
    repository,
    "deleteDayPortionGroups",
    (_tx: unknown, dayId: string) => {
      calls.push(["groups", dayId]);
      return Promise.resolve({ count: 1 });
    },
  );
  t.mock.method(repository, "deleteDay", (_tx: unknown, dayId: string) => {
    calls.push(["day", dayId]);
    return Promise.resolve(removed);
  });

  await f.service.update(f.menu.id, f.input, f.principal);

  assert.deepEqual(calls, [
    ["groups", removed.id],
    ["day", removed.id],
  ]);
});
