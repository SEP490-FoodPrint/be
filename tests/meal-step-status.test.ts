import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import express from "express";
import type {
  DeliveryStatus,
  Prisma,
  PrismaClient,
} from "../src/generated/prisma/client";
import { globalErrorHandler } from "../src/middlewares/error.middleware";
import { mealStepStatuses } from "../src/modules/school-meal/meal-step-status";
import { createSchoolMealRouter } from "../src/modules/school-meal/school-meal.routes";
import { createSchoolMealService } from "../src/modules/school-meal/school-meal.service";
import type { AuthPrincipal } from "../src/types/auth";
import { parseMealTime } from "../src/utils/school-meal-code";
import { testStaff } from "./helpers/authorization";

const day = new Date("2026-12-04");
const vn = (time: string) => new Date(`2026-12-04T${time}+07:00`);
const lunch = {
  id: "meal-lunch",
  code: "LUNCH",
  name: "Bữa trưa",
  sortOrder: 1,
  servingStart: parseMealTime("11:00"),
  servingEnd: parseMealTime("12:00"),
  cookingBatchs: [
    {
      status: "COMPLETED",
      dishes: [
        { retainedFoodSamples: ["sample-1"] },
        { retainedFoodSamples: ["sample-2"] },
      ],
    },
  ],
  dailyMealPortions: [
    { totalPortions: 30, MealAllocation: { status: "ALLOCATED" } },
  ],
};
const order = (...statuses: DeliveryStatus[]) => ({
  deliveries: statuses.map((status) => ({ status })),
});

void test("TC1: chọn bước đầu còn dở và dùng mọi đơn, mẻ, món và lớp có suất", () => {
  const received = order("RECEIVED");
  const noSecondSample = {
    ...lunch,
    cookingBatchs: [
      {
        status: "COMPLETED",
        dishes: [
          { retainedFoodSamples: ["sample-1"] },
          { retainedFoodSamples: [] },
        ],
      },
    ],
  };
  const distributed = {
    ...lunch,
    dailyMealPortions: [
      { totalPortions: 10, MealAllocation: { status: "DISTRIBUTED" } },
      { totalPortions: 20, MealAllocation: { status: "FINALIZED" } },
      { totalPortions: 0, MealAllocation: null },
    ],
  };
  const cases = [
    { supplyRequests: [received, order()], meal: lunch, step: 1 },
    { supplyRequests: [received, order("PREPARING")], meal: lunch, step: 1 },
    { supplyRequests: [received, order("IN_TRANSIT")], meal: lunch, step: 2 },
    {
      supplyRequests: [order("REJECTED", "PENDING_APPROVAL")],
      meal: lunch,
      step: 2,
    },
    {
      supplyRequests: [received, order("REJECTED")],
      meal: { ...lunch, cookingBatchs: [] },
      step: 3,
    },
    {
      supplyRequests: [],
      meal: { ...lunch, cookingBatchs: [{ status: "CANCELLED", dishes: [] }] },
      step: 3,
    },
    {
      supplyRequests: [],
      meal: {
        ...lunch,
        cookingBatchs: [
          ...lunch.cookingBatchs,
          { status: "CONFIRMED", dishes: [] },
        ],
      },
      step: 3,
    },
    { supplyRequests: [], meal: noSecondSample, step: 4 },
    {
      supplyRequests: [],
      meal: {
        ...lunch,
        cookingBatchs: [
          ...lunch.cookingBatchs,
          { status: "CANCELLED", dishes: [] },
        ],
      },
      step: 5,
    },
    {
      supplyRequests: [],
      meal: {
        ...distributed,
        dailyMealPortions: [
          ...distributed.dailyMealPortions,
          ...lunch.dailyMealPortions,
        ],
      },
      step: 5,
    },
    { supplyRequests: [], meal: distributed, step: null },
    { supplyRequests: [order("PREPARING")], meal: distributed, step: null },
  ];
  for (const { supplyRequests, meal, step } of cases) {
    const [status] = mealStepStatuses(
      { supplyRequests, schoolMeals: [meal] },
      day,
      vn("12:01:00"),
    );
    assert.equal(status.currentStep, step);
    assert.equal(status.overdue, step !== null);
  }
});

void test("TC1: quá giờ tính theo cả ngày và mốc serving_end giờ Việt Nam", () => {
  const statuses = (now: Date, meal = lunch) =>
    mealStepStatuses({ supplyRequests: [], schoolMeals: [meal] }, day, now);
  assert.deepEqual(statuses(vn("12:00:00")), [
    {
      schoolMealId: lunch.id,
      code: "LUNCH",
      name: "Bữa trưa",
      sortOrder: 1,
      servingStart: "11:00",
      servingEnd: "12:00",
      currentStep: 5,
      overdue: false,
    },
  ]);
  assert.equal(statuses(vn("11:59:59"))[0].overdue, false);
  assert.equal(statuses(vn("12:00:01"))[0].overdue, true);
  assert.equal(
    statuses(new Date("2026-12-05T00:01:00+07:00"))[0].overdue,
    true,
  );
  assert.equal(
    statuses(vn("23:59:00"), { ...lunch, servingEnd: null })[0].overdue,
    false,
  );
});

void test("GET /api/school-meals/overdue kiểm tra quyền, scope, ngày mặc định và dạng phản hồi", async (context) => {
  const supplierId = "supplier-a";
  const otherSchoolId = "school-b";
  const stepTwoSchoolId = "school-c";
  const schoolId = testStaff.schoolId!;
  const schools = [
    {
      id: schoolId,
      name: "Trường A",
      suppliers: [supplierId],
      supplyRequests: [order()],
    },
    {
      id: otherSchoolId,
      name: "Trường B",
      suppliers: ["supplier-b"],
      supplyRequests: [order()],
    },
    {
      id: stepTwoSchoolId,
      name: "Trường C",
      suppliers: [supplierId],
      supplyRequests: [order("ARRIVED")],
    },
    {
      id: "school-d",
      name: "Trường D",
      suppliers: [supplierId],
      supplyRequests: [order("RECEIVED")],
    },
  ];
  const queries: Prisma.SchoolFindManyArgs[] = [];
  const mealQueries: Prisma.SchoolMealFindManyArgs[] = [];
  const tx = {
    school: {
      findMany: (query: Prisma.SchoolFindManyArgs) => {
        queries.push(query);
        const target = query.where?.id;
        const supplier = query.where?.supplyRequests?.some?.supplierId;
        return Promise.resolve(
          schools.filter(
            (school) =>
              school.id === target ||
              (typeof supplier === "string" &&
                school.suppliers.includes(supplier)),
          ),
        );
      },
    },
    schoolMeal: {
      findMany: (query: Prisma.SchoolMealFindManyArgs) => {
        mealQueries.push(query);
        return Promise.resolve([
          lunch,
          { ...lunch, id: "unconfigured", servingEnd: null },
        ]);
      },
    },
  };
  const db = {
    $transaction: (run: (client: typeof tx) => Promise<unknown>) => run(tx),
  } as unknown as PrismaClient;
  const service = createSchoolMealService(
    undefined,
    () => Promise.resolve(db),
    () => new Date("2026-12-04T17:30:00Z"),
  );
  const schoolActor = { ...testStaff, permissions: ["meal_allocation.view"] };
  const supplierActor: AuthPrincipal = {
    ...testStaff,
    orgType: "SUPPLIER",
    role: "INGREDIENT_SUPPLIER_STAFF",
    schoolId: null,
    supplierId,
    permissions: ["delivery.view"],
  };
  let actor: AuthPrincipal | undefined = schoolActor;
  const app = express();
  app.use(
    "/api/school-meals",
    createSchoolMealRouter(service, (req, _res, next) => {
      if (actor) req.auth = actor;
      next();
    }),
  );
  app.use(globalErrorHandler);
  const server = app.listen(0);
  context.after(() => server.close());
  await once(server, "listening");
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/school-meals/overdue`;

  const expected = {
    schoolMealId: lunch.id,
    code: "LUNCH",
    name: "Bữa trưa",
    servingEnd: "12:00",
    currentStep: 1,
  };
  const schoolResponse = await fetch(`${url}?date=2026-12-04`);
  assert.equal(schoolResponse.status, 200);
  assert.deepEqual(((await schoolResponse.json()) as { data: unknown }).data, [
    expected,
  ]);
  assert.deepEqual(queries[0].where, { id: schoolId, status: "ACTIVE" });
  assert.deepEqual(mealQueries[0].where, {
    schoolId,
    menuDayDishs: {
      some: { MenuDay: { menuDate: day, WeeklyMenu: { schoolId } } },
    },
  });
  const defaultDate = await fetch(url);
  assert.equal(defaultDate.status, 200);
  assert.deepEqual(((await defaultDate.json()) as { data: unknown }).data, []);
  const fresh = (
    queries[1].select?.supplyRequests as Prisma.School$supplyRequestsArgs
  ).where;
  assert.equal(fresh?.orderType, "DIRECT_USE");
  assert.deepEqual(fresh?.requestedDeliveryDate, new Date("2026-12-05"));

  actor = supplierActor;
  const supplierResponse = await fetch(`${url}?date=2026-12-04`);
  assert.equal(supplierResponse.status, 200);
  assert.deepEqual(
    ((await supplierResponse.json()) as { data: unknown }).data,
    [
      { ...expected, schoolId, schoolName: "Trường A" },
      {
        ...expected,
        currentStep: 2,
        schoolId: stepTwoSchoolId,
        schoolName: "Trường C",
      },
    ],
  );
  assert.equal(queries[2].where?.supplyRequests?.some?.supplierId, supplierId);
  assert.deepEqual(
    mealQueries.slice(2).map((query) => query.where?.schoolId),
    [schoolId, stepTwoSchoolId, "school-d"],
  );
  for (const query of [
    "date=2026-02-29",
    "date=2026-2-04",
    "date=2026-12-04&date=2026-12-05",
    "schoolId=another",
  ]) {
    assert.equal((await fetch(`${url}?${query}`)).status, 400);
  }
  for (const principal of [
    { ...schoolActor, permissions: [] },
    { ...supplierActor, permissions: [] },
    { ...supplierActor, role: "SYSTEM_ADMIN" },
    { ...schoolActor, schoolId: null },
  ]) {
    actor = principal;
    assert.equal((await fetch(url)).status, 403);
  }
  actor = undefined;
  assert.equal((await fetch(url)).status, 401);
  assert.equal(queries.length, 3);
});

void test("T21-5: quá hạn chỉ xét bữa có món của ít nhất một khối trong ngày", async () => {
  const schoolId = testStaff.schoolId!;
  const catalog = ["LUNCH", "AFTERNOON", "MEAL_3", "MEAL_4"].map(
    (code, index) => ({
      ...lunch,
      id: code,
      code,
      name: code,
      sortOrder: index,
    }),
  );
  const dates = [day, new Date("2026-12-07"), new Date("2026-12-08")];
  const menus = [
    { date: dates[0], grades: ["g1"], meals: ["LUNCH", "AFTERNOON", "MEAL_3"] },
    { date: dates[0], grades: ["g2"], meals: ["LUNCH", "AFTERNOON", "MEAL_4"] },
    {
      date: dates[1],
      grades: ["g1", "g2"],
      meals: ["LUNCH", "AFTERNOON", "MEAL_3"],
    },
  ];
  const tx = {
    school: {
      findMany: () =>
        Promise.resolve([
          { id: schoolId, name: "Trường", supplyRequests: [order()] },
        ]),
    },
    schoolMeal: {
      findMany: ({ where }: Prisma.SchoolMealFindManyArgs) => {
        const menuDay = where?.menuDayDishs?.some
          ?.MenuDay as Prisma.MenuDayWhereInput;
        assert.deepEqual(menuDay.WeeklyMenu, { schoolId });
        return Promise.resolve(
          catalog.filter(({ code }) =>
            menus.some(
              (row) =>
                row.date.getTime() === (menuDay.menuDate as Date).getTime() &&
                row.meals.includes(code),
            ),
          ),
        );
      },
    },
  };
  const db = {
    $transaction: (run: (client: typeof tx) => Promise<unknown>) => run(tx),
  } as unknown as PrismaClient;
  const service = createSchoolMealService(
    undefined,
    () => Promise.resolve(db),
    () => new Date("2026-12-08T08:00:00Z"),
  );
  const principal = { ...testStaff, permissions: ["meal_allocation.view"] };
  const overdue = async (date: Date) =>
    (
      await service.overdue(
        { date: date.toISOString().slice(0, 10) },
        principal,
      )
    ).map(({ code }) => code);
  assert.deepEqual(await overdue(dates[0]), [
    "LUNCH",
    "AFTERNOON",
    "MEAL_3",
    "MEAL_4",
  ]);
  assert.deepEqual(await overdue(dates[1]), ["LUNCH", "AFTERNOON", "MEAL_3"]);
  assert.deepEqual(await overdue(dates[2]), []);
});
