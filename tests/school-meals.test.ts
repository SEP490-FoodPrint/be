import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import express, { type RequestHandler } from "express";
import { INITIAL_ROLE_PERMISSIONS } from "../src/constants/permission-catalog";
import type { PrismaClient } from "../src/generated/prisma/client";
import { globalErrorHandler } from "../src/middlewares/error.middleware";
import type { SchoolMealRow } from "../src/modules/school-meal/school-meal.repository";
import { createSchoolMealRouter } from "../src/modules/school-meal/school-meal.routes";
import { createSchoolMealService } from "../src/modules/school-meal/school-meal.service";
import {
  validateSchoolMealCreate,
  validateSchoolMealQuery,
  validateSchoolMealUpdate,
} from "../src/modules/school-meal/school-meal.validation";
import { createApiRouter } from "../src/routes";
import type { AuthPrincipal } from "../src/types/auth";
import { HttpError } from "../src/utils/http-error";
import {
  MISSING_SERVING_END,
  MISSING_SERVING_START,
  earlyCookPointMessage,
  missingSecondBatchMealMessage,
} from "../src/utils/meal-timeline";
import { RequestValidationError } from "../src/utils/request-validation";

const schoolId = "10000000-0000-4000-8000-000000000001";
const otherSchoolId = "10000000-0000-4000-8000-000000000002";
const permission = "school_meal.manage";
const board: AuthPrincipal = {
  id: "10000000-0000-4000-8000-000000000003",
  username: "board",
  fullName: "Ban Giám hiệu",
  roleId: "role-board",
  role: "SCHOOL_MANAGEMENT_BOARD",
  orgType: "SCHOOL",
  schoolId,
  supplierId: null,
  communeFoodSafetyUnitId: null,
  permissions: [permission],
};
const teacher: AuthPrincipal = {
  ...board,
  role: "HOMEROOM_TEACHER",
  permissions: [],
};
const system: AuthPrincipal = {
  ...board,
  role: "SYSTEM_ADMIN",
  orgType: "SYSTEM",
  schoolId: null,
  permissions: [],
};
const schoolAdmin: AuthPrincipal = {
  ...board,
  role: "SCHOOL_ADMINISTRATION",
  permissions: ["dashboard.view", "school.manage", "school_user.manage"],
};

const date = (value: string) => new Date(`${value}T00:00:00.000Z`);
const time = (value: string) => new Date(`1970-01-01T${value}:00.000Z`);
const isHttp = (status: number, message?: RegExp) => (error: unknown) =>
  error instanceof HttpError &&
  error.statusCode === status &&
  (!message || message.test(error.message));

type StoredMeal = SchoolMealRow & {
  schoolId: string;
  deletedAt: Date | null;
};

function meal(
  number: number,
  code: string,
  name: string,
  overrides: Partial<StoredMeal> = {},
): StoredMeal {
  return {
    id: `20000000-0000-4000-8000-${String(number).padStart(12, "0")}`,
    schoolId,
    code,
    name,
    servingStart: null,
    servingEnd: null,
    sortOrder: number,
    isActive: true,
    deletedAt: null,
    ...overrides,
  };
}

const lunch = meal(1, "LUNCH", "Bữa trưa", {
  servingStart: time("11:00"),
  servingEnd: time("12:00"),
});
const afternoon = meal(2, "AFTERNOON", "Bữa xế");
const breakfast = meal(3, "MEAL_3", "Bữa sáng");
const standardWindows = {
  SUPPLY_REQUEST_BATCH_1: "05:30",
  DELIVERY_RECEIPT_BATCH_1: "07:00",
  SUPPLY_REQUEST_BATCH_2: "09:00",
  DELIVERY_RECEIPT_BATCH_2: "10:30",
};

type MealRead = {
  where: { schoolId: string; id?: string; deletedAt?: null };
  select: {
    menuDayDishs?: {
      take: number;
      where: {
        MenuDay: {
          WeeklyMenu: { schoolId: string; weekStartDate: { gte: Date } };
        };
      };
    };
    weeklyMenuOptionalMeals?: {
      take: number;
      where: { schoolId: string; weekStartDate: { gte: Date } };
    };
  };
  orderBy?: [{ sortOrder: "asc" }, { code: "asc" }];
};

function fakeDatabase(
  initial: StoredMeal[] = [lunch, afternoon],
  options: {
    status?: "ACTIVE" | "INACTIVE";
    actor?: AuthPrincipal;
    windows?: Record<string, string>;
    usage?: { schoolMealId: string; schoolId: string; weekStartDate: Date }[];
    optionalUsage?: {
      schoolMealId: string;
      schoolId: string;
      weekStartDate: Date;
    }[];
  } = {},
) {
  const rows = initial.map((row) => ({ ...row }));
  const transactions: unknown[] = [];
  const schoolWrites: unknown[] = [];
  const mealWrites: { id: string; data: Partial<StoredMeal> }[] = [];
  let lockedSchoolId: string | undefined;
  const actor = options.actor ?? board;

  function read(args: MealRead) {
    const matching = rows.filter(
      (row) =>
        row.schoolId === args.where.schoolId &&
        (args.where.id === undefined || row.id === args.where.id) &&
        (args.where.deletedAt === undefined || row.deletedAt === null),
    );
    if (args.orderBy) {
      assert.deepEqual(args.orderBy, [{ sortOrder: "asc" }, { code: "asc" }]);
      matching.sort(
        (a, b) => a.sortOrder - b.sortOrder || a.code.localeCompare(b.code),
      );
    }
    const usage = args.select.menuDayDishs;
    const optionalUsage = args.select.weeklyMenuOptionalMeals;
    if (!usage) return matching.map((row) => ({ ...row }));
    assert.equal(usage.take, 1);
    const filter = usage.where.MenuDay.WeeklyMenu;
    assert.deepEqual(optionalUsage, {
      take: 1,
      select: { weeklyMenuId: true },
      where: filter,
    });
    return matching.map((row) => ({
      ...row,
      menuDayDishs: (options.usage ?? [])
        .filter(
          (link) =>
            link.schoolMealId === row.id &&
            link.schoolId === filter.schoolId &&
            link.weekStartDate >= filter.weekStartDate.gte,
        )
        .slice(0, usage.take),
      weeklyMenuOptionalMeals: (options.optionalUsage ?? [])
        .filter(
          (link) =>
            link.schoolMealId === row.id &&
            link.schoolId === filter.schoolId &&
            link.weekStartDate >= filter.weekStartDate.gte,
        )
        .slice(0, 1),
    }));
  }

  const tx = {
    $queryRaw: (sql: TemplateStringsArray, id: string) => {
      assert.match(sql.join(""), /foodprint\.schools.*FOR UPDATE/);
      lockedSchoolId = id;
      return Promise.resolve([]);
    },
    user: {
      findUnique: ({ where }: { where: { id: string } }) => {
        assert.equal(where.id, actor.id);
        return Promise.resolve({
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
        });
      },
    },
    school: {
      findUnique: (args: { where: { id: string } }) => {
        assert.equal(args.where.id, schoolId);
        return Promise.resolve({ status: options.status ?? "ACTIVE" });
      },
      update: ({ where, data }: { where: { id: string }; data: unknown }) => {
        assert.equal(where.id, lockedSchoolId);
        schoolWrites.push(data);
        return Promise.resolve({ id: where.id });
      },
      // specs/batch1-auto-send: có bữa giữa Đợt 1 và Đợt 2 thì chuyển trường sang nhập theo ngày.
      updateMany: ({ where }: { where: { id: string } }) => {
        assert.equal(where.id, lockedSchoolId);
        return Promise.resolve({ count: 0 });
      },
    },
    schoolProcessWindow: {
      findMany: ({ where }: { where: { schoolId: string } }) => {
        assert.equal(where.schoolId, lockedSchoolId);
        return Promise.resolve(
          Object.entries(options.windows ?? {}).map(([process, clock]) => ({
            process,
            timeOfDay: time(clock),
          })),
        );
      },
    },
    schoolMeal: {
      findMany: (args: MealRead) => Promise.resolve(read(args)),
      findFirst: (args: MealRead) => {
        assert.equal(args.where.schoolId, lockedSchoolId);
        return Promise.resolve(read(args)[0] ?? null);
      },
      create: ({ data }: { data: Omit<StoredMeal, "id" | "deletedAt"> }) => {
        assert.equal(data.schoolId, lockedSchoolId);
        const { code, name, ...fields } = data;
        assert(fields.sortOrder >= 1 && fields.sortOrder <= 32767);
        const row = meal(99, code, name, fields);
        mealWrites.push({ id: row.id, data });
        rows.push(row);
        return Promise.resolve({ ...row });
      },
      update: ({
        where,
        data,
      }: {
        where: { id: string; schoolId: string; deletedAt: null };
        data: Partial<StoredMeal>;
      }) => {
        assert.equal(where.schoolId, lockedSchoolId);
        assert.equal(where.deletedAt, null);
        const row = rows.find(
          (item) =>
            item.id === where.id &&
            item.schoolId === where.schoolId &&
            item.deletedAt === null,
        );
        assert.ok(row);
        if (data.sortOrder !== undefined)
          assert(data.sortOrder >= 1 && data.sortOrder <= 32767);
        mealWrites.push({ id: row.id, data });
        Object.assign(row, data);
        return Promise.resolve({ ...row });
      },
    },
  };
  const db = {
    $transaction: async (
      operation: (client: typeof tx) => Promise<unknown>,
      config: { isolationLevel: string },
    ) => {
      lockedSchoolId = undefined;
      transactions.push(config.isolationLevel);
      return operation(tx);
    },
  } as unknown as PrismaClient;
  return {
    rows,
    transactions,
    schoolWrites,
    mealWrites,
    service: createSchoolMealService(undefined, () => Promise.resolve(db)),
  };
}

void test("TC19-3: create trims the name, allocates code and ranks by serving time under a school lock", async () => {
  const { service, rows, transactions, mealWrites } = fakeDatabase();
  const result = await service.create(
    validateSchoolMealCreate({
      name: "  Bữa sáng  ",
      servingStart: "07:00",
      servingEnd: "08:00",
      // TASK-22: client cũ còn gửi cookCutoff; máy chủ nhận nhưng bỏ qua.
      cookCutoff: "07:00",
    }),
    board,
  );
  assert.deepEqual(result, {
    id: rows[2].id,
    code: "MEAL_3",
    name: "Bữa sáng",
    servingStart: "07:00",
    servingEnd: "08:00",
    sortOrder: 1,
    isActive: true,
    inUse: false,
    isDeleted: false,
  });
  assert.equal("isRequired" in result, false);
  assert.equal("isRequired" in mealWrites[0].data, false);
  assert.deepEqual(rows[2].servingStart, time("07:00"));
  assert.deepEqual(transactions, ["Serializable"]);
});

void test("code allocation skips deleted meals and fills the first available code", async () => {
  const deleted = meal(3, "MEAL_3", "Bữa sáng", {
    deletedAt: date("2026-12-03"),
    servingStart: time("07:00"),
    servingEnd: time("08:00"),
  });
  const { service } = fakeDatabase([
    lunch,
    afternoon,
    deleted,
    meal(5, "MEAL_5", "Bữa phụ", { sortOrder: 20 }),
    meal(4, "MEAL_4", "Bữa khác", { schoolId: otherSchoolId }),
  ]);
  const result = await service.create(
    validateSchoolMealCreate({
      name: "Bữa sáng",
      servingStart: "07:00",
      servingEnd: "08:00",
    }),
    board,
  );
  assert.equal(result.code, "MEAL_4");
  assert.equal(result.sortOrder, 1);
});

void test("TC19-3: rejects duplicate names, overlapping active windows and invalid times", async () => {
  const { service, rows } = fakeDatabase();
  const create = (body: unknown) =>
    service.create(validateSchoolMealCreate(body), board);
  await assert.rejects(create({ name: "  bỮA TRƯA " }), isHttp(409));
  await assert.rejects(
    create({ name: "Bữa mới", servingStart: "11:30", servingEnd: "12:30" }),
    isHttp(400, /Bữa trưa/),
  );
  for (const times of [
    { servingStart: "10:00", servingEnd: "10:00" },
    { servingStart: "10:00", servingEnd: "09:59" },
  ]) {
    await assert.rejects(create({ name: "Bữa mới", ...times }), isHttp(400));
  }
  for (const servingStart of ["7:00", "24:00", "10:60", "10:00\n"]) {
    assert.throws(() => create({ name: "Bữa mới", servingStart }), isHttp(400));
  }
  assert.equal(rows.length, 2);
  const touching = await create({
    name: "Bữa mới",
    servingStart: "12:00",
    servingEnd: "13:00",
  });
  assert.equal(touching.servingStart, "12:00");
});

void test("TC19-4: locks used and default meals, isolates tenants and soft-deletes unused meals", async () => {
  const used = meal(4, "MEAL_4", "Bữa tối");
  const foreign = meal(5, "MEAL_5", "Bữa phụ", { schoolId: otherSchoolId });
  const { service, rows, mealWrites } = fakeDatabase(
    [lunch, afternoon, breakfast, used, foreign],
    {
      usage: [
        { schoolMealId: used.id, schoolId, weekStartDate: date("2099-01-05") },
      ],
    },
  );
  const patch = (id: string, body: unknown) =>
    service.update(id, validateSchoolMealUpdate(body), board);
  const usedError = isHttp(
    409,
    /^Bữa đang được thực đơn sử dụng, không sửa\/xóa được\.$/,
  );
  await assert.rejects(patch(used.id, { name: "Tên mới" }), usedError);
  await assert.rejects(service.remove(used.id, board), usedError);
  // Bữa đang có trong thực đơn từ tuần này trở đi: không dừng được.
  await assert.rejects(
    patch(used.id, { isActive: false }),
    isHttp(409, /chưa dừng được/),
  );
  assert.deepEqual(mealWrites, []);
  assert.equal(
    (await patch(lunch.id, { name: "Bữa chính" })).name,
    "Bữa chính",
  );

  await assert.rejects(patch(foreign.id, { name: "Tên mới" }), isHttp(404));
  await assert.rejects(service.remove(foreign.id, board), isHttp(404));
  await service.remove(breakfast.id, board);
  assert.ok(
    rows.find((row) => row.id === breakfast.id)?.deletedAt instanceof Date,
  );
  await assert.rejects(patch(breakfast.id, { name: "Tên mới" }), isHttp(404));
  await assert.rejects(service.remove(breakfast.id, board), isHttp(404));
});

void test("sort order stays within smallint limits with legacy rank 32767 and accepts but ignores client rank", async () => {
  const { service, rows } = fakeDatabase([
    lunch,
    { ...afternoon, sortOrder: 32767 },
  ]);
  const create = (body: unknown) =>
    service.create(validateSchoolMealCreate(body), board);
  for (const sortOrder of [0, 1.5, 32768]) {
    assert.throws(() => create({ name: "Bữa mới", sortOrder }), isHttp(400));
  }
  for (const name of ["   ", "a".repeat(101)]) {
    assert.throws(() => create({ name }), isHttp(400));
  }
  const result = await create({
    name: "Bữa mới",
    servingStart: "12:00",
    servingEnd: "13:00",
    sortOrder: 1,
  });
  assert.equal(result.sortOrder, 2);
  assert.equal(rows[1].sortOrder, 3);
});

void test("PATCH merges existing times, clears nullable times and checks overlap on activation", async () => {
  const inactive = meal(3, "MEAL_3", "Bữa khác", {
    isActive: false,
    servingStart: time("11:30"),
    servingEnd: time("12:30"),
  });
  const { service } = fakeDatabase([lunch, inactive]);
  const patch = (body: unknown) =>
    service.update(inactive.id, validateSchoolMealUpdate(body), board);
  await assert.rejects(patch({ servingEnd: "11:00" }), isHttp(400));
  await assert.rejects(patch({ isActive: true }), isHttp(400, /Bữa trưa/));
  const result = await patch({ servingEnd: null });
  assert.equal(result.servingStart, "11:30");
  assert.equal(result.servingEnd, null);
  assert.equal(result.isActive, false);
  await assert.rejects(patch({ isActive: true }), {
    fields: [{ field: "servingEnd", message: MISSING_SERVING_END }],
  });
});

void test("TC19-26: editing the default meal start writes only the meal and clearing it is rejected", async () => {
  const { service, rows, transactions, schoolWrites } = fakeDatabase();
  const patchStart = (servingStart: string | null) =>
    service.update(lunch.id, validateSchoolMealUpdate({ servingStart }), board);
  assert.equal((await patchStart("11:15")).servingStart, "11:15");
  await assert.rejects(patchStart(null), {
    fields: [{ field: "servingStart", message: MISSING_SERVING_START }],
  });
  assert.deepEqual(
    rows.find((row) => row.id === lunch.id)?.servingStart,
    time("11:15"),
  );
  assert.deepEqual(transactions, ["Serializable", "Serializable"]);
  assert.deepEqual(schoolWrites, []);
});

void test("GET sorts and projects school meals, with inUse through Friday in Việt Nam", async (context) => {
  context.mock.timers.enable({
    apis: ["Date"],
    now: new Date("2026-12-04T16:59:59Z"),
  });
  const { service, mealWrites } = fakeDatabase(
    [
      { ...lunch, sortOrder: 2 },
      breakfast,
      afternoon,
      meal(4, "MEAL_4", "Bữa đã xóa", { deletedAt: date("2026-12-01") }),
      meal(5, "MEAL_5", "Bữa trường khác", { schoolId: otherSchoolId }),
    ],
    {
      usage: [
        { schoolMealId: lunch.id, schoolId, weekStartDate: date("2026-11-30") },
        {
          schoolMealId: afternoon.id,
          schoolId,
          weekStartDate: date("2026-11-23"),
        },
        {
          schoolMealId: breakfast.id,
          schoolId: otherSchoolId,
          weekStartDate: date("2026-11-30"),
        },
      ],
    },
  );
  const friday = await service.list(teacher);
  assert.deepEqual(
    friday.map(({ code, inUse }) => [code, inUse]),
    [
      ["AFTERNOON", false],
      ["LUNCH", true],
      ["MEAL_3", false],
    ],
  );
  assert.equal(
    friday.some((item) => "isRequired" in item),
    false,
  );
  assert.equal(friday[1].servingEnd, "12:00");
  assert.equal(friday[0].servingEnd, null);
  assert.ok(!("schoolId" in friday[0]) && !("deletedAt" in friday[0]));
  context.mock.timers.tick(1000);
  const saturday = await service.list(teacher);
  assert.equal(saturday[1].inUse, false);
  assert.deepEqual(mealWrites, []);
});

void test("a weekly optional selection alone prevents changing, hiding, or deleting the meal", async (context) => {
  context.mock.timers.enable({
    apis: ["Date"],
    now: new Date("2026-12-04T16:59:59Z"),
  });
  const { service, mealWrites } = fakeDatabase([lunch, afternoon, breakfast], {
    optionalUsage: [
      {
        schoolMealId: breakfast.id,
        schoolId,
        weekStartDate: date("2026-11-30"),
      },
    ],
  });
  assert.equal(
    (await service.list(teacher)).find(({ id }) => id === breakfast.id)?.inUse,
    true,
  );
  const error = {
    statusCode: 409,
    message: "Bữa đang được thực đơn sử dụng, không sửa/xóa được.",
  };
  await assert.rejects(
    service.update(breakfast.id, { name: "Tên mới" }, board),
    error,
  );
  await assert.rejects(
    service.update(breakfast.id, { isActive: false }, board),
    {
      statusCode: 409,
      message:
        "Bữa đang có trong thực đơn từ tuần này trở đi, chưa dừng được. Dừng sau khi các thực đơn đó đã qua.",
    },
  );
  await assert.rejects(service.remove(breakfast.id, board), error);
  assert.deepEqual(mealWrites, []);
  context.mock.timers.tick(1000);
  assert.equal(
    (await service.list(teacher)).find(({ id }) => id === breakfast.id)?.inUse,
    false,
  );
});

void test("TC19-5: router requires management permission for writes and school scope for reads", async (context) => {
  const { service, mealWrites } = fakeDatabase();
  const inactive = fakeDatabase(undefined, { status: "INACTIVE" });
  await assert.rejects(inactive.service.list(teacher), isHttp(403));
  const revoked = fakeDatabase(undefined, {
    actor: { ...board, permissions: [] },
  });
  await assert.rejects(
    revoked.service.create(
      validateSchoolMealCreate({ name: "Bữa tối" }),
      board,
    ),
    isHttp(403),
  );
  assert.deepEqual(
    INITIAL_ROLE_PERMISSIONS.filter(([, code]) => code === permission),
    [["SCHOOL_MANAGEMENT_BOARD", permission]],
  );
  let actor = teacher;
  const auth: RequestHandler = (req, _res, next) => {
    req.auth = actor;
    next();
  };
  const app = express();
  app.use(express.json());
  app.use("/school-meals", createSchoolMealRouter(service, auth));
  app.use("/api", createApiRouter(auth));
  app.use(globalErrorHandler);
  const server = app.listen(0);
  context.after(() => server.close());
  await once(server, "listening");
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const json = (method: string, body: unknown): RequestInit => ({
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  for (const prefix of ["", "/api"]) {
    const path = `${url}${prefix}/school-meals`;
    assert.equal(
      (await fetch(path, json("POST", { name: "Bữa tối" }))).status,
      403,
    );
    assert.equal(
      (
        await fetch(
          `${path}/${afternoon.id}`,
          json("PATCH", { name: "Tên mới" }),
        )
      ).status,
      403,
    );
    assert.equal(
      (await fetch(`${path}/${afternoon.id}`, { method: "DELETE" })).status,
      403,
    );
  }
  const path = `${url}/school-meals`;
  assert.equal((await fetch(path)).status, 200);
  assert.equal((await fetch(`${path}?schoolId=${otherSchoolId}`)).status, 400);
  actor = system;
  assert.equal((await fetch(path)).status, 403);
  assert.equal((await fetch(`${url}/api/school-meals`)).status, 403);
  actor = schoolAdmin;
  assert.equal((await fetch(path)).status, 403);
  assert.equal((await fetch(`${url}/api/school-meals`)).status, 403);
  assert.equal((await fetch(`${url}/api/dishes/catalog`)).status, 403);
  assert.equal((await fetch(`${url}/api/dishes/recipe-options`)).status, 403);
  assert.equal((await fetch(`${url}/api/v1/menus/context`)).status, 403);
  actor = { ...teacher, permissions: [permission] };
  assert.equal(
    (await fetch(path, json("POST", { name: "Bữa tối" }))).status,
    403,
  );
  actor = board;
  assert.equal(mealWrites.length, 0);
  const patchedAfternoon = await fetch(
    `${path}/${afternoon.id}`,
    json("PATCH", { servingStart: "14:00", servingEnd: "15:00" }),
  );
  assert.equal(patchedAfternoon.status, 200);
  const patchedAfternoonBody = (await patchedAfternoon.json()) as {
    data: Record<string, unknown>;
  };
  assert.equal("isRequired" in patchedAfternoonBody.data, false);
  assert.equal(
    (await fetch(path, json("POST", { name: "Bữa tối", servingEnd: "24:00" })))
      .status,
    400,
  );
  const missingEnd = await fetch(
    path,
    json("POST", { name: "Bữa tối", servingStart: "17:00" }),
  );
  assert.equal(missingEnd.status, 400);
  const missingEndBody = (await missingEnd.json()) as {
    error: { fields: unknown[] };
  };
  assert.deepEqual(missingEndBody.error.fields, [
    { field: "servingEnd", message: MISSING_SERVING_END },
  ]);
  for (const response of [
    await fetch(path, json("POST", { name: "Bữa tối", isRequired: false })),
    await fetch(path, json("POST", { name: "Bữa tối", isRequired: "false" })),
    await fetch(`${path}/${lunch.id}`, json("PATCH", { isRequired: false })),
    await fetch(`${path}/${lunch.id}`, json("PATCH", { isRequired: null })),
  ]) {
    assert.equal(response.status, 400);
  }
  const created = await fetch(
    path,
    json("POST", {
      name: "Bữa tối",
      servingStart: "17:00",
      servingEnd: "18:00",
      sortOrder: 32767,
    }),
  );
  assert.equal(created.status, 201);
  const body = (await created.json()) as {
    data: Record<string, unknown> & {
      id: string;
      code: string;
      sortOrder: number;
    };
  };
  assert.equal(body.data.code, "MEAL_3");
  assert.equal(body.data.sortOrder, 3);
  assert.equal("isRequired" in body.data, false);
  const updated = await fetch(
    `${path}/${body.data.id}`,
    json("PATCH", { name: "Bữa đêm" }),
  );
  assert.equal(updated.status, 200);
  const updatedBody = (await updated.json()) as {
    data: Record<string, unknown>;
  };
  assert.equal("isRequired" in updatedBody.data, false);
  const listed = await fetch(path);
  assert.equal(listed.status, 200);
  const listedBody = (await listed.json()) as {
    data: Record<string, unknown>[];
  };
  assert.equal(
    listedBody.data.some((item) => "isRequired" in item),
    false,
  );
  assert.equal(
    (await fetch(`${path}/${body.data.id}`, { method: "DELETE" })).status,
    200,
  );
});

void test("D2 (TASK-22): current meal errors point to the serving start", async () => {
  const { service, mealWrites } = fakeDatabase(undefined, {
    windows: standardWindows,
  });
  for (const [field, clock] of [
    ["servingStart", "06:59"],
    ["servingStart", "06:45"],
  ] as const) {
    const name = "Bữa sáng";
    await assert.rejects(
      service.create(
        validateSchoolMealCreate({
          name,
          servingStart: clock,
          servingEnd: "08:00",
        }),
        board,
      ),
      {
        statusCode: 400,
        fields: [
          {
            field,
            message: earlyCookPointMessage(
              {
                meal: { name },
                cookPoint: clock,
                receiptTime: "07:00",
              },
              "currentMeal",
            ),
          },
        ],
      },
    );
  }
  assert.deepEqual(mealWrites, []);
});

void test("D6/D15: configuring one default meal succeeds while the other has no serving times", async () => {
  const hidden = { ...breakfast, isActive: false };
  const { service } = fakeDatabase(
    [{ ...lunch, servingStart: null, servingEnd: null }, afternoon, hidden],
    { windows: standardWindows },
  );
  const updated = await service.update(
    lunch.id,
    {
      servingStart: "11:00",
      servingEnd: "12:00",
    },
    board,
  );
  assert.equal(updated.servingStart, "11:00");
  assert.equal(
    (await service.update(hidden.id, { name: "Bữa ẩn" }, board)).name,
    "Bữa ẩn",
  );
  await assert.rejects(service.update(hidden.id, { isActive: true }, board), {
    fields: [
      { field: "servingStart", message: MISSING_SERVING_START },
      { field: "servingEnd", message: MISSING_SERVING_END },
    ],
  });
});

void test("D3/D7: editing, hiding or removing the last active qualifying meal is rejected", async () => {
  const late = {
    ...breakfast,
    servingStart: time("10:30"),
    servingEnd: time("11:00"),
  };
  const deleted = meal(4, "MEAL_4", "Bữa đã xóa", {
    servingStart: time("13:00"),
    deletedAt: date("2026-12-01"),
  });
  const { service, mealWrites } = fakeDatabase([late, afternoon, deleted], {
    windows: standardWindows,
  });
  const error = {
    statusCode: 400,
    fields: [
      {
        field: "timeline",
        message:
          "Cần ít nhất một bữa đang hoạt động có giờ bắt đầu chế biến từ 10:30 (giờ nhận hàng đợt 2) trở đi.",
      },
    ],
  };
  await assert.rejects(
    service.update(late.id, { servingStart: "10:00" }, board),
    error,
  );
  await assert.rejects(
    service.update(late.id, { isActive: false }, board),
    error,
  );
  await assert.rejects(service.remove(late.id, board), error);
  assert.deepEqual(mealWrites, []);

  const withLunch = fakeDatabase([late, lunch, afternoon, deleted], {
    windows: standardWindows,
  }).service;
  assert.equal(
    (await withLunch.update(late.id, { isActive: false }, board)).isActive,
    false,
  );
  await withLunch.remove(late.id, board);
});

void test("D3: any active meal at or after DR2 satisfies the timeline and hidden meals do not count", async () => {
  const early = {
    ...lunch,
    servingStart: time("09:00"),
    servingEnd: time("10:29"),
  };
  const hidden = meal(4, "MEAL_4", "Bữa ẩn", {
    servingStart: time("13:00"),
    servingEnd: time("14:00"),
    isActive: false,
  });
  const { service, mealWrites } = fakeDatabase([early, afternoon, hidden], {
    windows: standardWindows,
  });
  await assert.rejects(
    service.create(
      {
        name: "Bữa sáng",
        servingStart: "07:30",
        servingEnd: "08:00",
      },
      board,
    ),
    {
      statusCode: 400,
      fields: [
        { field: "timeline", message: missingSecondBatchMealMessage("10:30") },
      ],
    },
  );
  assert.deepEqual(mealWrites, []);
  const created = await service.create(
    {
      name: "Bữa muộn",
      servingStart: "10:30",
      servingEnd: "11:00",
    },
    board,
  );
  assert.equal(created.servingStart, "10:30");
  assert.equal("isRequired" in created, false);
});

void test("D13/D14: unrelated or partial edits preserve all old violations in the error response", async () => {
  const early = {
    ...breakfast,
    servingStart: time("06:20"),
    servingEnd: time("06:30"),
  };
  const other = meal(4, "MEAL_4", "Bữa sớm", {
    servingStart: time("06:40"),
    servingEnd: time("06:55"),
  });
  const expected = (row: StoredMeal, cookPoint: string) => ({
    field: "timeline",
    message: earlyCookPointMessage(
      { meal: row, cookPoint, receiptTime: "07:00" },
      "otherMeal",
    ),
  });
  const { service, mealWrites } = fakeDatabase([early, other, lunch], {
    windows: standardWindows,
  });
  await assert.rejects(
    service.update(lunch.id, { name: "Bữa chính" }, board),
    (error) => {
      assert(error instanceof RequestValidationError);
      assert.deepEqual(error.fields, [
        expected(early, "06:20"),
        expected(other, "06:40"),
      ]);
      return true;
    },
  );
  const fix = { servingStart: "07:00", servingEnd: "07:30" };
  await assert.rejects(service.update(early.id, fix, board), {
    fields: [expected(other, "06:40")],
  });
  assert.deepEqual(mealWrites, []);

  const oneViolation = fakeDatabase([early, lunch], {
    windows: standardWindows,
  }).service;
  assert.equal(
    (await oneViolation.update(early.id, fix, board)).servingStart,
    "07:00",
  );
});

void test("D9: insert, reschedule and remove rank all non-deleted meals by serving time", async () => {
  const early = {
    ...breakfast,
    servingStart: time("07:30"),
    servingEnd: time("08:00"),
    sortOrder: 1,
  };
  const untimed = meal(5, "MEAL_5", "Bữa ẩn", {
    isActive: false,
    sortOrder: 2,
  });
  const deleted = meal(4, "MEAL_4", "Bữa cũ", {
    deletedAt: date("2026-12-01"),
    sortOrder: 99,
  });
  const { service, rows, mealWrites } = fakeDatabase(
    [early, { ...lunch, sortOrder: 2 }, untimed, deleted],
    { windows: standardWindows },
  );
  const ranks = () => rows.map((row) => row.sortOrder);
  const middle = await service.create(
    {
      name: "Bữa giữa",
      servingStart: "09:30",
      servingEnd: "10:00",
      sortOrder: 20,
    },
    board,
  );
  assert.equal(middle.sortOrder, 2);
  assert.deepEqual(ranks(), [1, 3, 4, 99, 2]);
  assert(mealWrites.every(({ id }) => id !== early.id && id !== deleted.id));
  const moved = await service.update(
    middle.id,
    { servingStart: "07:00", servingEnd: "07:30", sortOrder: 5 },
    board,
  );
  assert.equal(moved.sortOrder, 1);
  assert.deepEqual(ranks(), [2, 3, 4, 99, 1]);
  await service.remove(middle.id, board);
  assert.deepEqual(ranks(), [1, 2, 3, 99, 1]);
});

void test("không còn bữa mặc định: Trưa, Xế dừng hoặc xóa được, trường luôn còn ít nhất một bữa", async () => {
  const servedAfternoon = {
    ...afternoon,
    servingStart: time("14:30"),
    servingEnd: time("15:00"),
  };
  const { service, rows } = fakeDatabase([lunch, servedAfternoon]);
  const patch = (id: string, body: unknown) =>
    service.update(id, validateSchoolMealUpdate(body), board);
  // Bữa Xế được dừng khi không có thực đơn từ tuần hiện tại trở đi dùng bữa này.
  assert.equal(
    (await patch(servedAfternoon.id, { isActive: false })).isActive,
    false,
  );
  // Dừng hoặc xóa bữa đang hoạt động cuối cùng: bị chặn.
  const lastMeal = isHttp(409, /ít nhất một bữa đang hoạt động/);
  await assert.rejects(patch(lunch.id, { isActive: false }), lastMeal);
  await assert.rejects(service.remove(lunch.id, board), lastMeal);
  // Bật lại rồi xóa bữa Xế (trước đây là bữa mặc định).
  assert.equal(
    (await patch(servedAfternoon.id, { isActive: true })).isActive,
    true,
  );
  await service.remove(servedAfternoon.id, board);
  assert.ok(
    rows.find((row) => row.id === servedAfternoon.id)?.deletedAt instanceof
      Date,
  );
});

void test("includeDeleted=true trả cả bữa đã xóa để hiển thị tên của dữ liệu cũ", async () => {
  const deletedBreakfast = meal(3, "MEAL_3", "Bữa sáng", {
    deletedAt: new Date("2026-12-01T00:00:00.000Z"),
  });
  const { service } = fakeDatabase([lunch, afternoon, deletedBreakfast]);
  // Mặc định: chỉ bữa chưa xóa (màn Khung giờ vận hành, ô chọn bữa).
  assert.deepEqual(
    (await service.list(teacher)).map(({ code }) => code),
    ["LUNCH", "AFTERNOON"],
  );
  const all = await service.list(teacher, { includeDeleted: true });
  const deleted = all.find(({ code }) => code === "MEAL_3");
  assert.equal(all.length, 3);
  assert.equal(deleted?.name, "Bữa sáng");
  assert.equal(deleted?.isDeleted, true);
  assert.equal(deleted?.inUse, false);
  assert.ok(
    all.filter(({ code }) => code !== "MEAL_3").every((row) => !row.isDeleted),
  );
  assert.deepEqual(validateSchoolMealQuery({}), { includeDeleted: false });
  assert.deepEqual(validateSchoolMealQuery({ includeDeleted: "true" }), {
    includeDeleted: true,
  });
  assert.throws(() => validateSchoolMealQuery({ includeDeleted: "yes" }));
});
