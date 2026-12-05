import assert from "node:assert/strict";
import { test } from "node:test";
import express, { type RequestHandler } from "express";
import { Prisma } from "../src/generated/prisma/client";
import {
  globalErrorHandler,
  notFoundHandler,
} from "../src/middlewares/error.middleware";
import { createMenuService } from "../src/modules/menu/menu.service";
import { createMenuRouter } from "../src/modules/menu/menu.routes";
import {
  validateMenuFilters,
  validateMenuWeekSchedule,
  validateAllergyCheck,
} from "../src/modules/menu/menu.validation";
import {
  menuRepository,
  createMenuSummaryRepository,
} from "../src/modules/menu/menu.repository";
import {
  createKitchenService,
  readPlanningStock,
} from "../src/modules/kitchen/kitchen.service";
import { createKitchenRouter } from "../src/modules/kitchen/kitchen.routes";
import { validateKitchenFilters } from "../src/modules/kitchen/kitchen.validation";
import { createRetainedSampleService } from "../src/modules/retained-sample/retained-sample.service";
import { createRetainedSampleRouter } from "../src/modules/retained-sample/retained-sample.routes";
import {
  validateFoodSample,
  validateRetainedSampleListQuery,
} from "../src/modules/retained-sample/retained-sample.validation";
import { HttpError } from "../src/utils/http-error";
import { RequestValidationError } from "../src/utils/request-validation";
import { testStaff, testAdmin } from "./helpers/authorization";
import { startHttp } from "./helpers/http";

const principal = {
  ...testStaff,
  permissions: ["menu.view", "cooking_batch.view", "retained_sample.view"],
};
const authenticate: RequestHandler = (req, _res, next) => {
  req.auth = principal;
  next();
};

const breakfastId = "00000000-0000-4000-8000-000000000103";

function academicCalendarDatabase(configured = true) {
  const calls: Record<string, unknown>[] = [];
  const row = {
    id: "00000000-0000-4000-8000-000000000099",
    academicYear: "2026-2027",
    startDate: new Date("2026-09-09T00:00:00Z"),
    endDate: new Date("2027-05-28T00:00:00Z"),
    holidays: [
      { date: "2027-01-01", reason: "Tết Dương lịch", internal: "hidden" },
    ],
    secret: "hidden",
  };
  return {
    calls,
    db: {
      schoolMeal: {
        findMany: () =>
          Promise.resolve(
            [
              {
                id: "00000000-0000-4000-8000-000000000101",
                code: "LUNCH",
                name: "Bữa trưa",
                sortOrder: 1,
                isRequired: true,
              },
              {
                id: "00000000-0000-4000-8000-000000000102",
                code: "AFTERNOON",
                name: "Bữa xế",
                sortOrder: 2,
                isRequired: true,
              },
              {
                id: breakfastId,
                code: "MEAL_3",
                name: "Bữa sáng",
                sortOrder: 0,
                isRequired: false,
              },
            ].map((meal) => ({ ...meal, isActive: true, deletedAt: null })),
          ),
      },
      schoolAcademicYear: {
        findMany: (args: Record<string, unknown>) => {
          calls.push(args);
          return Promise.resolve(configured ? [row] : []);
        },
      },
      weeklyMenu: { findMany: () => Promise.resolve([]) },
      // Hạn chót tuần: chưa có biên bản BGH yêu cầu sửa.
      menuReviewRecord: { count: () => Promise.resolve(0) },
    },
  };
}

void test("week schedule keeps grade menus separate and selects only an exact grade set or menu ID", async () => {
  const { db } = academicCalendarDatabase();
  const first = {
    id: testStaff.id,
    title: "Khối nhỏ",
    status: "APPROVED",
    isSchoolWide: false,
    grades: [{ gradeId: testAdmin.id, grade: { name: "Khối 1" } }],
    optionalMeals: [],
    menuDays: [
      {
        id: "day-one",
        menuDate: new Date("2026-11-09"),
        approvalStatus: "APPROVED",
        note: null,
        menuDayDishes: [
          { dishId: "rice", mealType: "LUNCH", schoolMeal: { code: "LUNCH" } },
        ],
      },
    ],
  };
  const second = {
    ...first,
    id: testAdmin.id,
    title: "Khối lớn",
    grades: [{ gradeId: testStaff.id, grade: { name: "Khối 5" } }],
    optionalMeals: [{ schoolMealId: breakfastId }],
    menuDays: [{ ...first.menuDays[0], id: "day-two" }],
  };
  db.weeklyMenu.findMany = (() => Promise.resolve([first, second])) as never;
  const service = createMenuService(undefined, () =>
    Promise.resolve(db as never),
  );
  const unselected = await service.getWeekSchedule("2026-11-09", principal);
  assert.equal(unselected.weeklyMenuId, null);
  assert.equal(unselected.availableMenus.length, 2);
  assert.deepEqual(unselected.optionalMealIds, []);
  assert.deepEqual(
    unselected.availableMenus.map((menu) => menu.optionalMealIds),
    [[], [breakfastId]],
  );
  assert(unselected.days.every((day) => !day.hasMenu));
  const selected = await service.getWeekSchedule("2026-11-09", principal, {
    menuId: second.id,
  });
  assert.equal(selected.days[0].menuDayId, "day-two");
  assert.deepEqual(selected.optionalMealIds, [breakfastId]);
  assert.equal(selected.targetScope, "Khối 5");
  assert.equal(selected.completedDays, 0);
  assert.equal(selected.days[0].isComplete, false);
  assert.equal(selected.isWeekComplete, false);
  assert.equal(selected.missingDays.length, 5);
  const exact = await service.getWeekSchedule("2026-11-09", principal, {
    gradeIds: [testAdmin.id],
  });
  assert.equal(exact.weeklyMenuId, first.id);
  const different = await service.getWeekSchedule("2026-11-09", principal, {
    gradeIds: [testStaff.id, testAdmin.id],
  });
  assert.equal(different.weeklyMenuId, null);
  await assert.rejects(
    service.getWeekSchedule("2026-11-09", principal, {
      menuId: "foreign-menu",
    }),
    (error: unknown) => error instanceof HttpError && error.statusCode === 404,
  );
});

void test("weekly choices hide unassigned records while preserving real school-wide menus", async () => {
  const { db } = academicCalendarDatabase();
  const row = {
    id: testStaff.id,
    title: "Legacy",
    status: "DRAFT",
    isSchoolWide: false,
    grades: [],
    optionalMeals: [],
    menuDays: [],
  };
  db.weeklyMenu.findMany = ((args: { where: { AND: unknown[] } }) => {
    assert.deepEqual(args.where.AND[0], { schoolId: principal.schoolId });
    assert.deepEqual(args.where.AND[2], {
      OR: [{ isSchoolWide: true }, { grades: { some: {} } }],
    });
    return Promise.resolve(row.isSchoolWide ? [row] : []);
  }) as never;
  const service = createMenuService(undefined, () =>
    Promise.resolve(db as never),
  );
  const schedule = await service.getWeekSchedule("2026-11-09", principal);
  assert.equal(schedule.targetScope, "");
  assert.equal(schedule.isSchoolWide, false);
  assert.deepEqual(schedule.availableMenus, []);
  assert.equal(schedule.weeklyMenuId, null);
  row.isSchoolWide = true;
  assert.equal(
    (await service.getWeekSchedule("2026-11-09", principal)).targetScope,
    "Toàn trường",
  );
});

void test("menu summaries filter scope before applying the pagination window", async () => {
  const schoolId = principal.schoolId;
  assert(schoolId);
  const repository = createMenuSummaryRepository((args) => {
    assert.deepEqual(args.where, {
      AND: [
        { schoolId: principal.schoolId },
        { OR: [{ isSchoolWide: true }, { grades: { some: {} } }] },
      ],
    });
    assert.equal(args.skip, 2);
    assert.equal(args.take, 3);
    return Promise.resolve([]);
  });
  assert.deepEqual(
    await repository.list({ page: 2, limit: 2 }, { schoolId }),
    [],
  );
});

void test("allergy preview filters classes by validated school grades and rejects foreign grades", async () => {
  let where: unknown;
  const tx = {
    schoolGrade: { findMany: () => Promise.resolve([{ id: testAdmin.id }]) },
    ingredient: {
      findMany: () => Promise.resolve([{ id: testStaff.id, name: "Thịt" }]),
    },
    classAllergy: {
      findMany: (args: { where: unknown }) => {
        where = args.where;
        return Promise.resolve([]);
      },
    },
  };
  const db = {
    $transaction: (operation: (client: typeof tx) => Promise<unknown>) =>
      operation(tx),
  };
  const service = createMenuService(undefined, () =>
    Promise.resolve(db as never),
  );
  const actor = {
    ...principal,
    permissions: [...principal.permissions, "class_allergy.view"],
  };
  const input = validateAllergyCheck({
    ingredientIds: [testStaff.id],
    gradeIds: [testAdmin.id],
  });
  await service.allergyCheck(input, actor);
  assert.deepEqual((where as { Class: unknown }).Class, {
    schoolId: principal.schoolId,
    status: "ACTIVE",
    gradeId: { in: [testAdmin.id] },
  });
  tx.schoolGrade.findMany = () => Promise.resolve([]);
  await assert.rejects(
    service.allergyCheck(input, actor),
    (error: unknown) => error instanceof HttpError && error.statusCode === 422,
  );
});

void test("menu day allergy queries share the same school and grade scope as kitchen demand", async () => {
  let query: unknown;
  await menuRepository.classAllergies(
    {
      classAllergy: {
        findMany: (args: unknown) => {
          query = args;
          return Promise.resolve([]);
        },
      },
    } as never,
    principal.schoolId!,
    "menu-day",
  );
  const classFilter = (
    query as { where: { Class: { schoolId: string; OR: unknown[] } } }
  ).where.Class;
  // Dị ứng chỉ tính nguyên liệu của NCC đang liên kết với trường.
  assert.deepEqual(
    (query as { where: { IngredientEntry: unknown } }).where.IngredientEntry,
    {
      schoolId: principal.schoolId,
      Ingredient: {
        Supplier: {
          schoolSupplierRelationships: {
            some: { schoolId: principal.schoolId, status: "ACTIVE" },
          },
        },
      },
    },
  );
  assert.equal(classFilter.schoolId, principal.schoolId);
  assert.equal(classFilter.OR.length, 2);
  assert(JSON.stringify(classFilter).includes("menu-day"));
  assert(JSON.stringify(classFilter).includes("isSchoolWide"));
});

void test("nutrition context reads current school meal times with menu.view and rejects tenant overrides", async (context) => {
  const calls: Record<string, unknown>[] = [];
  const db = {
    school: {
      findFirst: (args: Record<string, unknown>) => {
        calls.push(args);
        return Promise.resolve({
          id: principal.schoolId,
          name: "Scoped school",
          cookingMode: "COMBINE_LOTS",
          schoolMeals: [
            {
              id: breakfastId,
              code: "MEAL_3",
              name: "Bữa sáng",
              sortOrder: 1,
              isRequired: false,
              servingStart: new Date("1970-01-01T07:15:00Z"),
              servingEnd: new Date("1970-01-01T08:00:00Z"),
              cookCutoff: null,
            },
          ],
          academicYears: [],
        });
      },
    },
  };
  const service = createMenuService(undefined, () =>
    Promise.resolve(db as never),
  );
  const result = await service.getContext(principal);
  assert.equal("lunchTime" in result, false);
  assert.equal("afternoonMealTime" in result, false);
  assert.deepEqual(calls[0].where, {
    id: principal.schoolId,
    status: "ACTIVE",
  });
  const app = express();
  app.use("/api/v1/menus", createMenuRouter(service, authenticate, true));
  app.use(globalErrorHandler);
  const http = await startHttp(app);
  context.after(() => http.close());
  assert.equal(
    (await http.request("/api/v1/menus/context?schoolId=other")).status,
    400,
  );
  assert.equal(calls.length, 1);
  assert.equal((await http.request("/api/v1/menus/context")).status, 200);
  await assert.rejects(
    service.getContext({ ...principal, permissions: [] }),
    HttpError,
  );
  const kitchenService = createKitchenService(undefined, () =>
    Promise.resolve(db as never),
  );
  const kitchen = await kitchenService.getContext({
    ...principal,
    permissions: ["cooking_batch.view"],
  });
  assert.deepEqual(result.meals, kitchen.meals);
  assert.deepEqual(kitchen.meals, [
    {
      id: breakfastId,
      code: "MEAL_3",
      name: "Bữa sáng",
      sortOrder: 1,
      isRequired: false,
      servingStart: "07:15",
      servingEnd: "08:00",
      cookCutoff: null,
    },
  ]);
});

void test("academic weeks start at one from the configured school start and continue through January", async (context) => {
  // Monday in Vietnam while the UTC clock is still Sunday.
  context.mock.method(Date, "now", () => Date.parse("2026-11-08T18:00:00Z"));
  const { db, calls } = academicCalendarDatabase();
  const service = createMenuService(undefined, () =>
    Promise.resolve(db as never),
  );
  const {
    academicYears: [year],
  } = await service.getAcademicCalendar({}, principal);
  assert.deepEqual(calls[0].where, { schoolId: principal.schoolId });
  assert.equal(year.academicYear, "2026-2027");
  assert.equal(year.startDate, "2026-09-09");
  assert.equal(year.isCurrent, true);
  assert.equal(year.weeks[0].weekStartDate, "2026-09-07");
  assert.equal(year.weeks[0].weekNumber, 1);
  assert.equal(
    year.weeks.find((week) => week.weekStartDate === "2026-11-02")?.weekNumber,
    9,
  );
  assert.equal(year.weeks.find((week) => week.isCurrentWeek)?.weekNumber, 10);
  assert.equal(
    year.weeks.find((week) => week.weekStartDate === "2027-01-04")?.weekNumber,
    18,
  );
  assert.equal(year.weeks.at(-1)?.weekEndDate, "2027-05-28");
  assert(!JSON.stringify(year).includes("hidden"));
  assert.equal(
    validateMenuWeekSchedule({}).date.toISOString().slice(0, 10),
    "2026-11-09",
  );
  for (const [date, expected] of [
    ["2026-08-31", null],
    ["2026-09-07", 1],
    ["2026-11-02", 9],
    ["2027-01-03", 17],
    ["2027-01-04", 18],
    ["2027-05-31", null],
  ] as const) {
    const schedule = await service.getWeekSchedule(date, principal);
    assert.equal(schedule.weekNumber, expected);
    assert.equal(
      schedule.weekLabel,
      expected === null ? null : `Tuần ${expected}`,
    );
    assert.equal(schedule.academicYear, expected === null ? null : "2026-2027");
  }
});

void test("missing calendar stays empty and cannot be replaced by ISO numbering or another school scope", async () => {
  const { db } = academicCalendarDatabase(false);
  let connections = 0;
  const service = createMenuService(undefined, () => {
    connections++;
    return Promise.resolve(db as never);
  });
  assert.deepEqual(await service.getAcademicCalendar({}, principal), {
    academicYears: [],
  });
  const schedule = await service.getWeekSchedule("2026-11-09", principal);
  assert.equal(schedule.weekNumber, null);
  assert.equal(schedule.academicYear, null);
  assert.equal(schedule.weekStartDate, "2026-11-09");
  const previousConnections = connections;
  for (const actor of [
    { ...principal, permissions: [] },
    { ...testAdmin, permissions: ["menu.view"] },
  ]) {
    await assert.rejects(service.getAcademicCalendar({}, actor), HttpError);
  }
  assert.equal(connections, previousConnections);
});

void test("academic-calendar and week-schedule routes validate input before querying and return school calendar data", async (context) => {
  const { db, calls } = academicCalendarDatabase();
  const app = express();
  app.use(
    "/api/v1/menus",
    createMenuRouter(
      createMenuService(undefined, () => Promise.resolve(db as never)),
      authenticate,
      true,
    ),
  );
  app.use(globalErrorHandler);
  const http = await startHttp(app);
  context.after(() => http.close());
  for (const path of [
    "/academic-calendar?schoolId=foreign-school",
    "/week-schedule?date=2026-02-30",
    "/week-schedule?date=2026-11-09&date=2026-11-16",
  ])
    assert.equal((await http.request("/api/v1/menus" + path)).status, 400);
  assert.equal(calls.length, 0);
  const response = await http.request("/api/v1/menus/academic-calendar");
  assert.equal(response.status, 200);
  const calendarBody = response.body as {
    data: { academicYears: { weeks: { weekNumber: number }[] }[] };
  };
  assert.equal(calendarBody.data.academicYears[0].weeks[0].weekNumber, 1);
  const schedule = await http.request(
    "/api/v1/menus/week-schedule?date=2027-01-04",
  );
  assert.equal(schedule.status, 200);
  assert.equal(
    (schedule.body as { data: { weekNumber: number } }).data.weekNumber,
    18,
  );
});

void test("list validators reject tenant overrides, malformed pagination, search and reversed date ranges", () => {
  for (const validate of [
    validateMenuFilters,
    validateKitchenFilters,
    validateRetainedSampleListQuery,
  ]) {
    assert.equal(validate({}).limit, 20);
    assert.equal(validate({ search: "  " }).search, undefined);
    for (const input of [
      { page: "0" },
      { limit: "101" },
      { page: "214748365", limit: "100" },
      { search: ["x"] },
      { search: "x".repeat(101) },
      { schoolId: testAdmin.id },
    ]) {
      assert.throws(() => validate(input), HttpError);
    }
  }
  assert.throws(
    () =>
      validateKitchenFilters({
        startDate: "2026-11-09",
        endDate: "2026-11-08",
      }),
    (error: unknown) =>
      error instanceof RequestValidationError &&
      error.fields.some((field) => field.field === "endDate"),
  );
  assert.throws(
    () => validateKitchenFilters({ startDate: "2026-02-30" }),
    HttpError,
  );
  assert.throws(
    () => validateKitchenFilters({ status: "DRAFT", mealType: "breakfast" }),
    (error: unknown) =>
      error instanceof RequestValidationError && error.fields.length === 2,
  );
});

void test("menu search, status and dates combine with school scope for both paged rows and total count", async () => {
  const calls: Record<string, unknown>[] = [];
  const db = {
    weeklyMenu: {
      findMany: (args: Record<string, unknown>) => {
        calls.push(args);
        return Promise.resolve([]);
      },
      count: (args: Record<string, unknown>) => {
        calls.push(args);
        return Promise.resolve(7);
      },
    },
  };
  const service = createMenuService(undefined, () =>
    Promise.resolve(db as never),
  );
  const query = validateMenuFilters({
    page: "2",
    limit: "2",
    status: "APPROVED",
    date: "2026-11-10",
    weekStartDate: "2026-11-09",
    search: "  Cá  ",
  });
  const result = await service.list(query, principal);
  const where = calls[0].where as {
    AND: [unknown, Record<string, unknown>, unknown];
  };
  assert.deepEqual(where.AND[0], { schoolId: principal.schoolId });
  assert.equal(where.AND[1].status, "APPROVED");
  assert.deepEqual(where.AND[1].weekStartDate, query.weekStartDate);
  assert.deepEqual(where.AND[1].menuDays, { some: { menuDate: query.date } });
  assert.deepEqual(where.AND[1].OR, [
    { title: { contains: "Cá", mode: "insensitive" } },
    {
      menuDays: {
        some: {
          menuDayDishes: {
            some: { Dish: { name: { contains: "Cá", mode: "insensitive" } } },
          },
        },
      },
    },
  ]);
  assert.deepEqual(calls[1].where, calls[0].where);
  assert.deepEqual(where.AND[2], {
    OR: [{ isSchoolWide: true }, { grades: { some: {} } }],
  });
  assert.equal(calls[0].skip, 2);
  assert.equal(calls[0].take, 2);
  assert.deepEqual(calls[0].orderBy, [
    { weekStartDate: "desc" },
    { id: "asc" },
  ]);
  assert.equal(result.pagination.totalItems, 7);
});

void test("kitchen batch list returns every menu a shared batch serves from the join table", async () => {
  const menuA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const menuB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const batchRow = (
    id: string,
    menuDishes: { menuDayId: string }[] | undefined,
  ) => ({
    id,
    batchCode: `FP-CB-${id}`,
    batchNumber: 1,
    batchGroupId: "group",
    BatchGroup: { id: "group", batchCode: "FP-BG-00001", supplyRoundId: null },
    menuDayId: menuA,
    dishId: "dish",
    mealType: "LUNCH",
    schoolMeal: { code: "LUNCH", name: "Bữa trưa" },
    cookingModeApplied: "SEPARATE_BY_LOT",
    status: "COMPLETED",
    plannedPortions: null,
    note: null,
    confirmedAt: null,
    completedAt: null,
    createdAt: new Date("2026-12-18T01:00:00Z"),
    updatedAt: new Date("2026-12-18T01:00:00Z"),
    Dish: { name: "Thịt kho tàu" },
    MenuDay: { menuDate: new Date("2026-12-18T00:00:00Z") },
    cookingBatchLots: [],
    RetainedFoodSample: [],
    dishes: [
      {
        dishId: "dish",
        plannedPortions: null,
        sampleQuantity: null,
        Dish: { name: "Thịt kho tàu" },
        ...(menuDishes ? { menuDishes } : {}),
      },
    ],
  });
  const tx = {
    cookingBatch: {
      findMany: () =>
        Promise.resolve([
          // Mẻ nấu chung 2 khối: thực đơn chính là A nhưng phục vụ cả A và B.
          batchRow("shared", [{ menuDayId: menuB }, { menuDayId: menuA }]),
          // Mẻ cũ chưa có dòng nối: chỉ phục vụ thực đơn chính.
          batchRow("legacy", undefined),
        ]),
      count: () => Promise.resolve(2),
    },
  };
  const db = {
    $transaction: (operation: (client: typeof tx) => Promise<unknown>) =>
      operation(tx),
  };
  const service = createKitchenService(undefined, () =>
    Promise.resolve(db as never),
  );
  const result = await service.list(validateKitchenFilters({}), principal);
  assert.deepEqual(
    result.items.map((item) => [item.menuDayId, item.menuDayIds]),
    [
      [menuA, [menuA, menuB]],
      [menuA, [menuA]],
    ],
  );
});

void test("kitchen date ranges are inclusive, override single date, and remain identical in list and KPI queries", async () => {
  const calls: { operation: string; args: Record<string, unknown> }[] = [];
  const transactionOptions: Record<string, unknown>[] = [];
  const capture = (operation: string) => (args: Record<string, unknown>) => {
    calls.push({ operation, args });
    return Promise.resolve([]);
  };
  const tx = {
    cookingBatch: {
      findMany: capture("list"),
      groupBy: capture("states"),
      count: (args: Record<string, unknown>) => {
        calls.push({ operation: "count", args });
        return Promise.resolve(0);
      },
    },
    retainedFoodSample: { groupBy: capture("samples") },
  };
  const db = {
    $transaction: async (
      operation: (client: typeof tx) => Promise<unknown>,
      options: Record<string, unknown>,
    ) => {
      transactionOptions.push(options);
      return operation(tx);
    },
  };
  const service = createKitchenService(undefined, () =>
    Promise.resolve(db as never),
  );
  const query = validateKitchenFilters({
    startDate: "2026-11-09",
    endDate: "2026-11-13",
    date: "2026-11-02",
    search: "99999999999999999999",
    page: "3",
    limit: "10",
  });
  await service.list(query, principal);
  await service.stats(query, principal);
  assert.deepEqual(transactionOptions, [
    { isolationLevel: "RepeatableRead", timeout: 20_000 },
    { isolationLevel: "RepeatableRead", timeout: 20_000 },
  ]);
  const list = calls.find((call) => call.operation === "list")!.args;
  const where = list.where as {
    AND: [unknown, { serviceDate: unknown; OR: unknown[] }];
  };
  assert.deepEqual(where.AND[0], { schoolId: principal.schoolId });
  assert.deepEqual(where.AND[1].serviceDate, {
    gte: query.startDate,
    lte: query.endDate,
  });
  assert.equal(
    where.AND[1].OR.length,
    3,
    "an out-of-range integer is only a text search",
  );
  assert.equal(list.skip, 20);
  assert.equal(list.take, 10);
  assert.deepEqual(
    calls.find((call) => call.operation === "states")!.args.where,
    where,
  );
  assert.deepEqual(
    calls.find((call) => call.operation === "samples")!.args.where,
    { CookingBatch: where },
  );
  assert.deepEqual(
    calls.find((call) => call.operation === "states")!.args.skip,
    undefined,
  );
});

function sampleDatabase(fail = false) {
  const calls: { operation: string; args: Record<string, unknown> }[] = [];
  const sampledAt = new Date("2026-11-08T05:00:00.000Z");
  const row = {
    id: testStaff.id,
    cookingBatchId: testAdmin.id,
    dishId: testAdmin.id,
    CookingBatchDish: { plannedPortions: 120, Dish: { name: "Cá kho" } },
    recordedByUserId: testStaff.id,
    sampledAt,
    quantity: new Prisma.Decimal("100.000"),
    unit: "g",
    storageLocation: "Tủ 01",
    status: "STORED",
    disposedAt: null,
    disposalNote: null,
    createdAt: sampledAt,
    updatedAt: sampledAt,
    CookingBatch: {
      batchCode: "CB-01",
      BatchGroup: { id: testAdmin.id, batchCode: "B-01" },
      mealType: "LUNCH",
      schoolMeal: { code: "LUNCH", name: "Bữa trưa" },
      plannedPortions: 120,
      Dish: { name: "Cá kho", internal: "hidden" },
    },
    internal: "hidden",
  };
  const tx = {
    retainedFoodSample: {
      findMany: (args: Record<string, unknown>) => {
        calls.push({ operation: "list", args });
        return Promise.resolve([row]);
      },
      count: (args: Record<string, unknown>) => {
        calls.push({ operation: "count", args });
        if (fail) return Promise.reject(new Error("sensitive database detail"));
        return Promise.resolve(3);
      },
    },
  };
  const db = {
    $transaction: async (
      operation: (client: typeof tx) => Promise<unknown>,
      options: Record<string, unknown>,
    ) => {
      assert.equal(options.isolationLevel, "RepeatableRead");
      return operation(tx);
    },
  };
  return { db, calls };
}

void test("retained samples count the same scoped filters, search storage/batch/dish, and serialize expiry safely", async () => {
  const { db, calls } = sampleDatabase();
  const service = createRetainedSampleService(undefined, () =>
    Promise.resolve(db as never),
  );
  const result = await service.getAll(
    validateRetainedSampleListQuery({
      page: "2",
      limit: "1",
      status: "STORED",
      search: " Tủ 01 ",
    }),
    principal,
  );
  const list = calls.find((call) => call.operation === "list")!.args;
  const count = calls.find((call) => call.operation === "count")!.args;
  assert.deepEqual(list.where, count.where);
  const where = list.where as {
    AND: [unknown, { status: string; OR: unknown[] }];
  };
  assert.deepEqual(where.AND[0], {
    CookingBatch: { schoolId: principal.schoolId },
  });
  assert.equal(where.AND[1].status, "STORED");
  assert.deepEqual(where.AND[1].OR, [
    { storageLocation: { contains: "Tủ 01", mode: "insensitive" } },
    { CookingBatch: { batchCode: { contains: "Tủ 01", mode: "insensitive" } } },
    {
      CookingBatchDish: {
        Dish: { name: { contains: "Tủ 01", mode: "insensitive" } },
      },
    },
  ]);
  assert.equal(list.skip, 1);
  assert.equal(list.take, 1);
  assert.deepEqual(list.orderBy, [{ sampledAt: "desc" }, { id: "asc" }]);
  assert.deepEqual(result.pagination, {
    page: 2,
    limit: 1,
    totalItems: 3,
    hasNext: true,
  });
  assert.equal(result.items[0].sampledAt, "2026-11-08T05:00:00.000Z");
  assert.equal(result.items[0].expiresAt, "2026-11-09T05:00:00.000Z");
  assert.equal(result.items[0].quantity, "100");
  assert(!JSON.stringify(result).includes("hidden"));
});

void test("retained list database failures return a safe 503 while missing permission fails before connecting", async () => {
  const { db } = sampleDatabase(true);
  const service = createRetainedSampleService(undefined, () =>
    Promise.resolve(db as never),
  );
  await assert.rejects(
    service.getAll(validateRetainedSampleListQuery({}), principal),
    (error: unknown) =>
      error instanceof HttpError &&
      error.statusCode === 503 &&
      !error.message.includes("sensitive"),
  );
  let connected = false;
  const denied = createRetainedSampleService(undefined, () => {
    connected = true;
    return Promise.resolve(db as never);
  });
  await assert.rejects(
    denied.getAll(validateRetainedSampleListQuery({}), {
      ...principal,
      permissions: [],
    }),
    (error: unknown) => error instanceof HttpError && error.statusCode === 403,
  );
  assert.equal(connected, false);
});

void test("retained aliases apply validated search/status/pagination and return the same HTTP contract", async (context) => {
  const { db } = sampleDatabase();
  const service = createRetainedSampleService(undefined, () =>
    Promise.resolve(db as never),
  );
  const app = express();
  for (const alias of ["food-samples", "retained-samples"])
    app.use(
      `/api/v1/${alias}`,
      createRetainedSampleRouter(service, authenticate),
    );
  app.use(notFoundHandler, globalErrorHandler);
  const http = await startHttp(app);
  context.after(() => http.close());
  const suffix = "?page=2&limit=1&status=STORED&search=T%E1%BB%A7%2001";
  const first = await http.request("/api/v1/food-samples" + suffix);
  const second = await http.request("/api/v1/retained-samples" + suffix);
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.deepEqual(first.body, second.body);
});

void test("removed batch editing and export/print routes remain unavailable without calling the database", async (context) => {
  let connections = 0;
  const connect = () => {
    connections++;
    return Promise.reject(new Error("No database for removed features"));
  };
  const kitchens = createKitchenService(undefined, connect);
  assert.equal("update" in kitchens, false);
  const app = express();
  app.use("/api/v1/kitchen", createKitchenRouter(kitchens, authenticate, true));
  app.use(
    "/api/v1/menus",
    createMenuRouter(createMenuService(undefined, connect), authenticate, true),
  );
  app.use(
    "/api/v1/retained-samples",
    createRetainedSampleRouter(undefined, authenticate),
  );
  app.use(notFoundHandler, globalErrorHandler);
  const http = await startHttp(app);
  context.after(() => http.close());
  const routes = [
    ["PUT", `/kitchen/${testStaff.id}`],
    ...["kitchen", "menus", "retained-samples"].flatMap((feature) =>
      ["export", "print"].map((action) => [
        "GET",
        `/${feature}/${testStaff.id}/${action}`,
      ]),
    ),
  ];
  for (const [method, route] of routes)
    assert.equal(
      (await http.request("/api/v1" + route, { method })).status,
      404,
      `${method} ${route}`,
    );
  assert.equal(connections, 0);
});

void test("kitchen planning stock and detail support received standalone lots without SupplyRequestItem", async () => {
  let capturedWhere: Record<string, unknown> | undefined;
  const lotRow = {
    id: "lot-std-1",
    lotCode: "LOT-STD-1",
    unit: "kg",
    availableQuantity: new Prisma.Decimal("10.000"),
    DeliveryItem: {
      ingredientEntryId: "entry-std-1",
      Ingredient: { name: "Thịt bò" },
      IngredientEntry: { Ingredient: { name: "Thịt bò" } },
      SupplyRequestItem: null,
    },
  };
  const stockTx = {
    ingredientLot: {
      findMany: (args: { where: Record<string, unknown> }) => {
        capturedWhere = args.where;
        return Promise.resolve([lotRow]);
      },
    },
    cookingBatchLot: {
      findMany: () => Promise.resolve([]),
    },
    menuMealSeasoningLot: {
      findMany: () => Promise.resolve([]),
    },
  } as unknown as Prisma.TransactionClient;
  const available = await readPlanningStock(
    stockTx,
    testStaff.schoolId!,
    new Date("2026-11-15"),
    ["entry-std-1"],
  );
  assert.deepEqual(
    (capturedWhere as { DeliveryItem: { Delivery: unknown } }).DeliveryItem
      .Delivery,
    { status: "RECEIVED", schoolId: testStaff.schoolId },
  );
  assert.deepEqual(available, [
    {
      id: "lot-std-1",
      lotCode: "LOT-STD-1",
      ingredientName: "Thịt bò",
      unit: "kg",
      ingredientEntryId: "entry-std-1",
      availableQuantity: "10",
      reservedQuantity: "0",
      sourceFacilityId: null,
    },
  ]);

  const batchTx = {
    cookingBatch: {
      findFirst: () =>
        Promise.resolve({
          id: "batch-1",
          batchCode: "CB-1",
          batchGroupId: "group-1",
          BatchGroup: { id: "group-1", batchCode: "CBG-1" },
          menuDayId: "day-1",
          mealType: "LUNCH",
          schoolMeal: { code: "LUNCH", name: "Bữa trưa" },
          dishId: "dish-1",
          cookingModeApplied: "SEPARATE_BY_LOT",
          status: "CONFIRMED",
          plannedPortions: 50,
          note: null,
          confirmedAt: new Date("2026-11-15T01:00:00Z"),
          completedAt: null,
          createdAt: new Date("2026-11-15T01:00:00Z"),
          updatedAt: new Date("2026-11-15T01:00:00Z"),
          Dish: { name: "Bò xào" },
          MenuDay: { menuDate: new Date("2026-11-15") },
          dishes: [
            {
              dishId: "dish-1",
              plannedPortions: 50,
              Dish: { name: "Bò xào" },
            },
          ],
          cookingBatchLots: [
            {
              dishId: "dish-1",
              ingredientLotId: "lot-std-1",
              quantityUsed: new Prisma.Decimal("5.000"),
              unit: "kg",
              IngredientLot: {
                lotCode: "LOT-STD-1",
                expiryDate: null,
                DeliveryItem: {
                  Ingredient: { name: "Thịt bò" },
                  IngredientEntry: null,
                  SupplyRequestItem: null,
                },
              },
            },
          ],
        }),
    },
    menuMealSeasoningLot: {
      findMany: () => Promise.resolve([]),
    },
    cookingBatchMenuDish: { findMany: () => Promise.resolve([]) },
  };
  const service = createKitchenService(undefined, () =>
    Promise.resolve(batchTx as never),
  );
  const detail = await service.getOne("batch-1", {
    ...principal,
    permissions: ["cooking_batch.view"],
  });
  assert.equal(detail.cookingBatchLots[0].ingredientName, "Thịt bò");
});

void test("mẫu lưu phải đạt lượng tối thiểu theo QĐ 1246 (100 g đặc, 150 ml lỏng)", () => {
  const base = {
    storageUnitId: "00000000-0000-4000-8000-0000000000aa",
    storageLocation: "Ngăn 1",
    sampledAt: "2026-11-18T05:00:00.000Z",
  };
  const fieldErrors = (body: Record<string, unknown>) => {
    try {
      validateFoodSample({ ...base, ...body });
      return [];
    } catch (error) {
      assert.ok(error instanceof RequestValidationError);
      return error.fields.map((issue) => issue.field);
    }
  };
  assert.deepEqual(fieldErrors({ quantity: 99.999, unit: "g" }), ["quantity"]);
  assert.deepEqual(fieldErrors({ quantity: 149, unit: "ml" }), ["quantity"]);
  assert.deepEqual(fieldErrors({ quantity: "100", unit: "g" }), []);
  assert.deepEqual(fieldErrors({ quantity: 150, unit: "ML" }), []);
  assert.deepEqual(fieldErrors({ quantity: 120, unit: "ml" }), ["quantity"]);
});
