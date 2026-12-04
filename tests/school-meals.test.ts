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
  validateSchoolMealUpdate,
} from "../src/modules/school-meal/school-meal.validation";
import { createApiRouter } from "../src/routes";
import type { AuthPrincipal } from "../src/types/auth";
import { HttpError } from "../src/utils/http-error";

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
    cookCutoff: null,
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
  };
  orderBy?: [{ sortOrder: "asc" }, { code: "asc" }];
};

function fakeDatabase(
  initial: StoredMeal[] = [lunch, afternoon],
  options: {
    status?: "ACTIVE" | "INACTIVE";
    actor?: AuthPrincipal;
    usage?: { schoolMealId: string; schoolId: string; weekStartDate: Date }[];
  } = {},
) {
  const rows = initial.map((row) => ({ ...row }));
  const transactions: unknown[] = [];
  const schoolWrites: unknown[] = [];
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
    if (!usage) return matching;
    assert.equal(usage.take, 1);
    const filter = usage.where.MenuDay.WeeklyMenu;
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
        const row = meal(99, code, name, fields);
        rows.push(row);
        return Promise.resolve(row);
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
        Object.assign(row, data);
        return Promise.resolve(row);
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
    service: createSchoolMealService(undefined, () => Promise.resolve(db)),
  };
}

void test("TC19-3: create trims the name, allocates code and defaults sort order under a school lock", async () => {
  const { service, rows, transactions } = fakeDatabase();
  const result = await service.create(
    validateSchoolMealCreate({
      name: "  Bữa sáng  ",
      servingStart: "07:00",
      servingEnd: "08:00",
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
    cookCutoff: "07:00",
    sortOrder: 3,
    isActive: true,
    isDefault: false,
    inUse: false,
  });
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
  assert.equal(result.sortOrder, 21);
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
    { servingStart: "10:00", cookCutoff: "10:01" },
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
  const { service, rows } = fakeDatabase(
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
  await assert.rejects(service.remove(lunch.id, board), isHttp(409));
  await assert.rejects(patch(afternoon.id, { isActive: false }), isHttp(409));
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

void test("sort order stays within smallint limits, including when the next default would overflow", async () => {
  const { service } = fakeDatabase([lunch, { ...afternoon, sortOrder: 32767 }]);
  const create = (body: unknown) =>
    service.create(validateSchoolMealCreate(body), board);
  for (const sortOrder of [0, 1.5, 32768]) {
    assert.throws(() => create({ name: "Bữa mới", sortOrder }), isHttp(400));
  }
  for (const name of ["   ", "a".repeat(101)]) {
    assert.throws(() => create({ name }), isHttp(400));
  }
  await assert.rejects(create({ name: "Bữa mới" }), isHttp(400));
  assert.equal((await create({ name: "Bữa mới", sortOrder: 1 })).sortOrder, 1);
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
  const result = await patch({ servingEnd: null, isActive: true });
  assert.equal(result.servingStart, "11:30");
  assert.equal(result.servingEnd, null);
  assert.equal(result.isActive, true);
});

void test("TC19-26: editing or clearing the default meal start mirrors School in the same transaction", async () => {
  const { service, rows, transactions, schoolWrites } = fakeDatabase();
  for (const servingStart of ["11:15", null]) {
    const updated = await service.update(
      lunch.id,
      validateSchoolMealUpdate({ servingStart }),
      board,
    );
    assert.equal(updated.servingStart, servingStart);
  }
  assert.equal(rows.find((row) => row.id === lunch.id)?.servingStart, null);
  assert.deepEqual(transactions, ["Serializable", "Serializable"]);
  assert.deepEqual(schoolWrites, [
    { lunchTime: time("11:15") },
    { lunchTime: null },
  ]);
});

void test("GET sorts and projects school meals, with inUse through Friday in Việt Nam", async (context) => {
  context.mock.timers.enable({
    apis: ["Date"],
    now: new Date("2026-12-04T16:59:59Z"),
  });
  const { service } = fakeDatabase(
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
    friday.map(({ code, isDefault, inUse }) => [code, isDefault, inUse]),
    [
      ["AFTERNOON", true, false],
      ["LUNCH", true, true],
      ["MEAL_3", false, false],
    ],
  );
  assert.equal(friday[1].servingEnd, "12:00");
  assert.equal(friday[0].servingEnd, null);
  assert.ok(!("schoolId" in friday[0]) && !("deletedAt" in friday[0]));
  context.mock.timers.tick(1000);
  const saturday = await service.list(teacher);
  assert.equal(saturday[1].inUse, false);
});

void test("TC19-5: router requires management permission for writes and school scope for reads", async (context) => {
  const { service } = fakeDatabase();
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
  actor = { ...teacher, permissions: [permission] };
  assert.equal(
    (await fetch(path, json("POST", { name: "Bữa tối" }))).status,
    403,
  );
  actor = board;
  assert.equal(
    (await fetch(path, json("POST", { name: "Bữa tối", servingEnd: "24:00" })))
      .status,
    400,
  );
  const created = await fetch(path, json("POST", { name: "Bữa tối" }));
  assert.equal(created.status, 201);
  const body = (await created.json()) as { data: { id: string; code: string } };
  assert.equal(body.data.code, "MEAL_3");
  assert.equal(
    (await fetch(`${path}/${body.data.id}`, json("PATCH", { name: "Bữa đêm" })))
      .status,
    200,
  );
  assert.equal(
    (await fetch(`${path}/${body.data.id}`, { method: "DELETE" })).status,
    200,
  );
});
