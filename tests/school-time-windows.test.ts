import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import express, { type RequestHandler } from "express";
import {
  INITIAL_PERMISSIONS,
  INITIAL_ROLES,
  INITIAL_ROLE_PERMISSIONS,
} from "../src/constants/permission-catalog";
import type { PrismaClient } from "../src/generated/prisma/client";
import { SchoolProcess } from "../src/generated/prisma/enums";
import { globalErrorHandler } from "../src/middlewares/error.middleware";
import {
  DEFAULT_SCHOOL_REMINDER_ROLES,
  DELIVERY_RECEIPT_PROCESSES,
  SCHOOL_PROCESSES,
  SCHOOL_WINDOW_PROCESSES,
} from "../src/modules/school-time-window/school-process";
import {
  schoolTimeWindowRepository,
  type SchoolTimeWindowRepository,
} from "../src/modules/school-time-window/school-time-window.repository";
import {
  createProcessReminderRouter,
  createSchoolTimeWindowRouter,
} from "../src/modules/school-time-window/school-time-window.routes";
import {
  createSchoolTimeWindowService,
  type SchoolTimeWindowService,
} from "../src/modules/school-time-window/school-time-window.service";
import {
  validateProcessReminder,
  validateSchoolTimeWindows,
} from "../src/modules/school-time-window/school-time-window.validation";
import { createApiRouter } from "../src/routes";
import type { AuthPrincipal } from "../src/types/auth";
import { HttpError } from "../src/utils/http-error";
import {
  batchOrderMessage,
  earlyCookPointMessage,
  missingSecondBatchMealMessage,
} from "../src/utils/meal-timeline";
import { RequestValidationError } from "../src/utils/request-validation";
import type { AuditEntry } from "../src/modules/audit-log/audit-log.service";

/** Nhật ký thao tác giả: ghi lại các dòng thay vì ghi vào DB. */
const auditLog = {
  entries: [] as AuditEntry[],
  writer: {
    record: (
      _tx: unknown,
      _actor: unknown,
      _schoolId: string,
      entry: AuditEntry,
    ) => {
      auditLog.entries.push(entry);
      return Promise.resolve();
    },
  },
};

const schoolId = "10000000-0000-4000-8000-000000000001";

const board: AuthPrincipal = {
  id: "00000000-0000-4000-8000-0000000000b1",
  username: "school_bgh",
  fullName: "BGH",
  roleId: "role-board",
  role: "SCHOOL_MANAGEMENT_BOARD",
  orgType: "SCHOOL",
  schoolId,
  supplierId: null,
  communeFoodSafetyUnitId: null,
  permissions: ["school_time_windows.view", "school_time_windows.manage"],
};

const teacher: AuthPrincipal = {
  ...board,
  id: "00000000-0000-4000-8000-0000000000c1",
  username: "teacher",
  role: "HOMEROOM_TEACHER",
  roleId: "role-teacher",
  permissions: ["school_time_windows.view"],
};

const admin: AuthPrincipal = {
  id: "00000000-0000-4000-8000-0000000000a1",
  username: "admin",
  fullName: "System Admin",
  roleId: "role-admin",
  role: "SYSTEM_ADMIN",
  orgType: "SYSTEM",
  schoolId: null,
  supplierId: null,
  communeFoodSafetyUnitId: null,
  permissions: ["process_reminder.manage"],
};

const isHttp = (status: number) => (error: unknown) =>
  error instanceof HttpError && error.statusCode === status;

function fieldsOf(fn: () => unknown) {
  try {
    fn();
  } catch (error) {
    assert(error instanceof RequestValidationError);
    assert.equal(error.statusCode, 400);
    return error.fields;
  }
  assert.fail("Expected validation error");
}

function validWindows() {
  return [
    { process: "MENU_SUBMISSION", dayOfWeek: 5, time: "16:00" },
    { process: "SUPPLY_REQUEST_BATCH_1", time: "05:30" },
    { process: "DELIVERY_RECEIPT_BATCH_1", time: "07:00" },
    { process: "MEAL_ATTENDANCE", time: "06:30" },
    { process: "SUPPLY_REQUEST_BATCH_2", time: "09:00" },
    { process: "DELIVERY_RECEIPT_BATCH_2", dayOfWeek: null, time: "10:30" },
  ];
}

const withWindow = (index: number, patch: Record<string, unknown>) =>
  validWindows().map((window, i) =>
    i === index ? { ...window, ...patch } : window,
  );

void test("D10: checks consecutive populated batch points and reports the original body index", () => {
  const batchIndexes = [1, 2, 4, 5];
  const validate = (clocks: (string | null)[]) =>
    validateSchoolTimeWindows({
      windows: validWindows()
        .map((window, index) => {
          const batchIndex = batchIndexes.indexOf(index);
          return batchIndex === -1
            ? window
            : { ...window, time: clocks[batchIndex] };
        })
        .reverse(),
      dryStockMinShelfDays: 7,
    });
  for (const clocks of [
    ["05:30", "07:00", "07:00", "10:30"],
    ["05:30", "07:00", null, "10:30"],
    [null, null, "09:00", null],
  ])
    assert.doesNotThrow(() => validate(clocks));

  assert.deepEqual(
    fieldsOf(() => validate(["07:00", "07:00", "09:00", "10:30"])),
    [
      {
        field: "windows.3.time",
        message: batchOrderMessage("SUPPLY_REQUEST_BATCH_1", "07:00", false),
      },
    ],
  );
  assert.deepEqual(
    fieldsOf(() => validate(["05:30", "07:00", "06:59", "10:30"])),
    [
      {
        field: "windows.1.time",
        message: batchOrderMessage("DELIVERY_RECEIPT_BATCH_1", "07:00", true),
      },
    ],
  );
  for (const clocks of [
    ["05:30", "07:00", "10:30", "10:30"],
    ["05:30", "07:00", "10:30", "10:29"],
  ])
    assert.deepEqual(
      fieldsOf(() => validate(clocks)),
      [
        {
          field: "windows.0.time",
          message: batchOrderMessage("SUPPLY_REQUEST_BATCH_2", "10:30", false),
        },
      ],
    );
  assert.deepEqual(
    fieldsOf(() => validate(["05:30", "07:00", null, "07:00"])),
    [
      {
        field: "windows.0.time",
        message: batchOrderMessage("DELIVERY_RECEIPT_BATCH_1", "07:00", false),
      },
    ],
  );
});

void test("school-process constants match the Prisma enum and the role catalog", () => {
  assert.deepEqual(
    [...SCHOOL_PROCESSES].sort(),
    Object.values(SchoolProcess).sort(),
  );
  const schoolRoles = new Set<string>(
    INITIAL_ROLES.filter((role) => role.type === "SCHOOL").map(
      (role) => role.code,
    ),
  );
  for (const roles of Object.values(DEFAULT_SCHOOL_REMINDER_ROLES)) {
    assert(roles.length > 0);
    for (const role of roles) assert(schoolRoles.has(role), role);
  }
  for (const process of DELIVERY_RECEIPT_PROCESSES)
    assert(!(process in DEFAULT_SCHOOL_REMINDER_ROLES));
});

void test("permission catalog grants FR-005 roles only", () => {
  const grants: readonly (readonly [string, string])[] =
    INITIAL_ROLE_PERMISSIONS;
  const granted = (code: string) => {
    assert(
      INITIAL_PERMISSIONS.some((row) => row.code === code),
      code,
    );
    return grants
      .filter((row) => row[1] === code)
      .map((row) => row[0])
      .sort();
  };
  assert.deepEqual(granted("school_time_windows.manage"), [
    "SCHOOL_MANAGEMENT_BOARD",
  ]);
  assert.deepEqual(
    granted("school_time_windows.view"),
    INITIAL_ROLES.filter((role) => role.type === "SCHOOL")
      .map((role) => role.code)
      .sort(),
  );
  assert.deepEqual(granted("process_reminder.manage"), ["SYSTEM_ADMIN"]);
});

void test("time-window body: accepts a full replacement and normalizes nulls", () => {
  assert.deepEqual(
    validateSchoolTimeWindows({
      windows: validWindows(),
      dryStockMinShelfDays: 30,
    }),
    { windows: validWindows(), dryStockMinShelfDays: 30 },
  );
  assert.equal(
    validateSchoolTimeWindows({
      windows: withWindow(0, { dayOfWeek: null, time: null }),
      dryStockMinShelfDays: null,
    }).dryStockMinShelfDays,
    null,
  );
  // Thứ Bảy 23:59 và Chủ nhật 23:58 vẫn trước hạn khoá thực đơn.
  for (const patch of [
    { dayOfWeek: 6, time: "23:59" },
    { dayOfWeek: 7, time: "23:58" },
  ])
    assert.doesNotThrow(() =>
      validateSchoolTimeWindows({
        windows: withWindow(0, patch),
        dryStockMinShelfDays: 1,
      }),
    );
});

void test("time-window body: rejects Sunday 23:59, bad times and wrong day usage with Vietnamese field errors", () => {
  const cases: [unknown, string][] = [
    [
      { windows: withWindow(0, { dayOfWeek: 7, time: "23:59" }) },
      "windows.0.time",
    ],
    [{ windows: withWindow(3, { time: "7:30" }) }, "windows.3.time"],
    [{ windows: withWindow(3, { time: "24:00" }) }, "windows.3.time"],
    [{ windows: withWindow(0, { dayOfWeek: 8 }) }, "windows.0.dayOfWeek"],
    [{ windows: withWindow(0, { dayOfWeek: 1.5 }) }, "windows.0.dayOfWeek"],
    [{ windows: withWindow(0, { dayOfWeek: null }) }, "windows.0.dayOfWeek"],
    [{ windows: withWindow(0, { time: null }) }, "windows.0.dayOfWeek"],
    [{ windows: withWindow(1, { dayOfWeek: 2 }) }, "windows.1.dayOfWeek"],
    // Trùng quy trình: báo ở lần xuất hiện sau.
    [
      { windows: withWindow(2, { process: "SUPPLY_REQUEST_BATCH_2" }) },
      "windows.4.process",
    ],
    [{ windows: withWindow(2, { process: "BREAKFAST" }) }, "windows.2.process"],
    [{ windows: validWindows().slice(1) }, "windows"],
  ];
  for (const [patch, field] of cases) {
    const fields = fieldsOf(() =>
      validateSchoolTimeWindows({
        dryStockMinShelfDays: 7,
        ...(patch as object),
      }),
    );
    assert(
      fields.some((item) => item.field === field),
      `${field}: ${JSON.stringify(fields)}`,
    );
    for (const item of fields) assert.match(item.message, /[^ -~]/);
  }
  for (const dryStockMinShelfDays of [0, 366, 1.5, "30", undefined])
    assert.deepEqual(
      fieldsOf(() =>
        validateSchoolTimeWindows({
          windows: validWindows(),
          dryStockMinShelfDays,
        }),
      ).map((item) => item.field),
      ["dryStockMinShelfDays"],
    );
  assert.deepEqual(
    fieldsOf(() =>
      validateSchoolTimeWindows({
        windows: validWindows(),
        dryStockMinShelfDays: 7,
        schoolId,
      }),
    ).map((item) => item.field),
    ["schoolId"],
  );
  assert.throws(
    () =>
      validateSchoolTimeWindows({
        windows: withWindow(1, { schoolId }),
        dryStockMinShelfDays: 7,
      }),
    RequestValidationError,
  );
});

void test("process-reminder body: limits, duplicates, receipt roles and strict keys", () => {
  const reminders = [1, 15, 30, 60, 10080].map((minutesBefore) => ({
    minutesBefore,
    isActive: minutesBefore !== 60,
  }));
  assert.deepEqual(
    validateProcessReminder({
      process: "MEAL_ATTENDANCE",
      reminders,
      roleCodes: ["HOMEROOM_TEACHER"],
    }),
    { process: "MEAL_ATTENDANCE", reminders, roleCodes: ["HOMEROOM_TEACHER"] },
  );
  assert.doesNotThrow(() =>
    validateProcessReminder({
      process: "DELIVERY_RECEIPT_BATCH_1",
      reminders: [{ minutesBefore: 30, isActive: true }],
      roleCodes: [],
    }),
  );
  const cases: [unknown, string][] = [
    [
      {
        process: "MEAL_ATTENDANCE",
        reminders: [...reminders, { minutesBefore: 5, isActive: true }],
        roleCodes: [],
      },
      "reminders",
    ],
    [
      {
        process: "MEAL_ATTENDANCE",
        reminders: [
          { minutesBefore: 15, isActive: true },
          { minutesBefore: 15, isActive: false },
        ],
        roleCodes: [],
      },
      "reminders.1.minutesBefore",
    ],
    [
      {
        process: "MEAL_ATTENDANCE",
        reminders: [{ minutesBefore: 0, isActive: true }],
        roleCodes: [],
      },
      "reminders.0.minutesBefore",
    ],
    [
      {
        process: "MEAL_ATTENDANCE",
        reminders: [{ minutesBefore: 10081, isActive: true }],
        roleCodes: [],
      },
      "reminders.0.minutesBefore",
    ],
    [
      {
        process: "MEAL_ATTENDANCE",
        reminders: [{ minutesBefore: 15 }],
        roleCodes: [],
      },
      "reminders.0.isActive",
    ],
    [
      {
        process: "DELIVERY_RECEIPT_BATCH_2",
        reminders: [],
        roleCodes: ["INGREDIENT_MANAGEMENT_DEPARTMENT"],
      },
      "roleCodes",
    ],
    [
      {
        process: "MEAL_ATTENDANCE",
        reminders: [],
        roleCodes: ["HOMEROOM_TEACHER", "HOMEROOM_TEACHER"],
      },
      "roleCodes.1",
    ],
    [
      { process: "MEAL_ATTENDANCE", reminders: [], roleCodes: ["teacher"] },
      "roleCodes.0",
    ],
    [
      {
        process: "MEAL_ATTENDANCE",
        reminders: [],
        roleCodes: [],
        schoolId,
      },
      "schoolId",
    ],
  ];
  for (const [body, field] of cases) {
    const fields = fieldsOf(() => validateProcessReminder(body));
    assert(
      fields.some((item) => item.field === field),
      `${field}: ${JSON.stringify(fields)}`,
    );
  }
});

/** Fake PrismaClient chạy callback transaction với cùng một tx và nạp lại actor từ `identities`. */
const time = (value: string) => new Date(`1970-01-01T${value}:00.000Z`);

const lunch = {
  id: "lunch-id",
  code: "LUNCH",
  name: "Bữa trưa",
  servingStart: time("10:30"),
  servingEnd: time("12:00"),
  sortOrder: 1,
  isActive: true,
  menuDayDishs: [{ schoolMealId: "lunch-id" }],
};
const afternoon = {
  ...lunch,
  id: "afternoon-id",
  code: "AFTERNOON",
  name: "Bữa xế",
  servingStart: null,
  servingEnd: null,
  sortOrder: 2,
};

function fakeDatabase(
  identities: Record<string, AuthPrincipal>,
  initialMeals: ((typeof lunch | typeof afternoon) & { deletedAt?: Date })[] = [
    lunch,
    afternoon,
  ],
) {
  const transactions: unknown[] = [];
  const meals = initialMeals.map((meal) => ({ ...meal }));
  const mealWrites: { id: string; servingStart: Date | null }[] = [];
  const tx = {
    user: {
      findUnique: ({ where }: { where: { id: string } }) => {
        const principal = identities[where.id];
        return Promise.resolve(
          principal
            ? {
                id: principal.id,
                username: principal.username,
                fullName: principal.fullName,
                status: "ACTIVE",
                roleId: principal.roleId,
                schoolId: principal.schoolId,
                supplierId: principal.supplierId,
                communeFoodSafetyUnitId: principal.communeFoodSafetyUnitId,
                Role: {
                  code: principal.role,
                  type: principal.orgType,
                  rolePermissions: principal.permissions.map((code) => ({
                    permission: { code, isActive: true },
                  })),
                },
                permissionDenials: [],
              }
            : null,
        );
      },
    },
    school: { findUnique: () => Promise.resolve({ status: "ACTIVE" }) },
    schoolMeal: {
      findMany: ({
        where,
        select,
      }: {
        where: { schoolId: string; isActive: boolean; deletedAt: null };
        select: { isActive: boolean; servingStart: boolean };
      }) => {
        assert.deepEqual(where, { schoolId, isActive: true, deletedAt: null });
        assert.equal(select.isActive, true);
        assert.equal(select.servingStart, true);
        return Promise.resolve(
          meals.filter((meal) => meal.isActive && !meal.deletedAt),
        );
      },
      update: ({
        where,
        data,
      }: {
        where: { id: string; schoolId: string };
        data: { servingStart: Date | null };
      }) => {
        assert.equal(where.schoolId, schoolId);
        const meal = meals.find((row) => row.id === where.id);
        assert.ok(meal);
        meal.servingStart = data.servingStart;
        mealWrites.push({ id: meal.id, servingStart: meal.servingStart });
        return Promise.resolve({ id: meal.id });
      },
    },
    $queryRaw: () => Promise.resolve([]),
  };
  const db = {
    $transaction: (
      operation: (client: typeof tx) => Promise<unknown>,
      options?: unknown,
    ) => {
      transactions.push(options);
      return operation(tx);
    },
  } as unknown as PrismaClient;
  return { db, tx, transactions, meals, mealWrites };
}

const settingsRow = {
  schoolMeals: [{ ...lunch, servingStart: time("10:45") }, afternoon],
  dryStockMinShelfDays: 30,
};

void test("time-window reads return the six school-configured windows for the session school only", async () => {
  const seen: string[] = [];
  const repository = {
    findSchoolSettings: (_tx: unknown, id: string) => {
      seen.push(id);
      return Promise.resolve(settingsRow);
    },
    listWindows: (_tx: unknown, id: string) => {
      seen.push(id);
      return Promise.resolve([
        {
          process: "MENU_SUBMISSION",
          dayOfWeek: 5,
          timeOfDay: new Date("1970-01-01T16:00:00.000Z"),
        },
        {
          process: "MEAL_ATTENDANCE",
          dayOfWeek: null,
          timeOfDay: new Date("1970-01-01T07:30:00.000Z"),
        },
      ]);
    },
  } as unknown as SchoolTimeWindowRepository;
  const { db, transactions } = fakeDatabase({});
  const service = createSchoolTimeWindowService(
    repository,
    () => Promise.resolve(db),
    auditLog.writer,
  );
  const result = await service.getMine(teacher);
  assert.deepEqual(seen, [schoolId, schoolId]);
  assert.deepEqual(transactions, [
    { isolationLevel: "RepeatableRead", maxWait: 10_000, timeout: 30_000 },
  ]);
  assert.deepEqual(
    result.windows.map((window) => window.process),
    [...SCHOOL_WINDOW_PROCESSES],
  );
  assert.deepEqual(result.windows[0], {
    process: "MENU_SUBMISSION",
    label: "Tạo thực đơn",
    dayOfWeek: 5,
    time: "16:00",
  });
  assert.deepEqual(
    result.windows.map((window) => window.time),
    ["16:00", null, null, "07:30", null, null],
  );
  assert.equal(result.dryStockMinShelfDays, 30);

  for (const principal of [
    { ...teacher, permissions: [] },
    { ...admin, permissions: ["school_time_windows.view"] },
    { ...teacher, orgType: "SUPPLIER" as const, schoolId: null },
  ])
    await assert.rejects(service.getMine(principal), isHttp(403));
});

void test("TC19-26: time-window replace writes windows and shelf life in one transaction without changing meal times", async () => {
  const { db, tx, transactions, meals, mealWrites } = fakeDatabase({
    [board.id]: board,
  });
  const calls: { name: string; args: unknown[] }[] = [];
  const record =
    (name: string, value: unknown = undefined) =>
    (...args: unknown[]) => {
      calls.push({ name, args });
      return Promise.resolve(value);
    };
  const repository = {
    ...schoolTimeWindowRepository,
    replaceWindows: record("replaceWindows"),
    updateSchoolSettings: record("updateSchoolSettings", {
      schoolMeals: meals,
      dryStockMinShelfDays: 30,
    }),
    listWindows: record("listWindows", []),
  } as unknown as SchoolTimeWindowRepository;
  const service = createSchoolTimeWindowService(
    repository,
    () => Promise.resolve(db),
    auditLog.writer,
  );
  const input = validateSchoolTimeWindows({
    windows: withWindow(4, { time: null }),
    dryStockMinShelfDays: 30,
  });
  const result = await service.replaceMine(input, board);
  assert.deepEqual(transactions, [
    { isolationLevel: "Serializable", maxWait: 20000, timeout: 60000 },
  ]);
  assert.deepEqual(mealWrites, []);
  assert.deepEqual(meals, [lunch, afternoon]);
  assert.deepEqual(
    calls.map((call) => call.name),
    // Đọc mốc cũ trước để ghi nhật ký giá trị trước/sau (BC-07).
    ["listWindows", "replaceWindows", "updateSchoolSettings", "listWindows"],
  );
  assert.deepEqual(
    auditLog.entries
      .at(-1)
      ?.changes?.find((change) => change.field === "dryStockMinShelfDays"),
    {
      field: "dryStockMinShelfDays",
      label: "Hạn dùng tối thiểu của hàng khô",
      before: null,
      after: "30 ngày",
    },
  );
  for (const call of calls) {
    assert.equal(call.args[0], tx);
    assert.equal(call.args[1], schoolId);
  }
  assert.equal(calls[1].args[2], board.id);
  assert.deepEqual(calls[1].args[3], [
    {
      process: "MENU_SUBMISSION",
      dayOfWeek: 5,
      timeOfDay: new Date("1970-01-01T16:00:00.000Z"),
    },
    {
      process: "SUPPLY_REQUEST_BATCH_1",
      dayOfWeek: null,
      timeOfDay: time("05:30"),
    },
    {
      process: "DELIVERY_RECEIPT_BATCH_1",
      dayOfWeek: null,
      timeOfDay: time("07:00"),
    },
    {
      process: "MEAL_ATTENDANCE",
      dayOfWeek: null,
      timeOfDay: new Date("1970-01-01T06:30:00.000Z"),
    },
    {
      process: "DELIVERY_RECEIPT_BATCH_2",
      dayOfWeek: null,
      timeOfDay: time("10:30"),
    },
  ]);
  assert.deepEqual(calls[2].args[2], {
    dryStockMinShelfDays: 30,
  });
  assert.equal(result.windows.length, 6);
  assert.equal(result.windows[0].time, null);

  // Có quyền nhưng không phải BGH, hoặc quyền bị thu hồi giữa chừng: 403, không ghi.
  calls.length = 0;
  const administration = {
    ...board,
    id: "00000000-0000-4000-8000-0000000000d1",
    role: "SCHOOL_ADMINISTRATION",
  };
  await assert.rejects(service.replaceMine(input, administration), isHttp(403));
  await assert.rejects(service.replaceMine(input, teacher), isHttp(403));
  const revoked = fakeDatabase({
    [board.id]: { ...board, permissions: ["school_time_windows.view"] },
  });
  await assert.rejects(
    createSchoolTimeWindowService(
      repository,
      () => Promise.resolve(revoked.db),
      auditLog.writer,
    ).replaceMine(input, board),
    isHttp(403),
  );
  assert.equal(calls.length, 0);
});

void test("D4/D13/D15: replacing windows rechecks the whole timeline before writing", async () => {
  const early = {
    ...lunch,
    name: "Bữa sáng",
    id: "early-id",
    servingStart: time("07:30"),
    servingEnd: time("08:00"),
  };
  const deleted = {
    ...lunch,
    id: "deleted-id",
    servingStart: time("12:30"),
    servingEnd: time("13:00"),
    deletedAt: new Date("2026-12-01"),
  };
  const hidden = {
    ...early,
    id: "hidden-id",
    servingStart: time("05:30"),
    isActive: false,
  };
  const writes: string[] = [];
  const repository = {
    ...schoolTimeWindowRepository,
    replaceWindows: () => {
      writes.push("windows");
      return Promise.resolve();
    },
    updateSchoolSettings: (
      _tx: unknown,
      _schoolId: string,
      data: { dryStockMinShelfDays: number | null },
    ) => {
      writes.push("settings");
      return Promise.resolve(data);
    },
    listWindows: () => Promise.resolve([]),
  } as unknown as SchoolTimeWindowRepository;
  const withMeals = (...earlyMeals: (typeof early)[]) => {
    const { db } = fakeDatabase({ [board.id]: board }, [
      lunch,
      afternoon,
      ...earlyMeals,
      deleted,
      hidden,
    ]);
    const service = createSchoolTimeWindowService(
      repository,
      () => Promise.resolve(db),
      auditLog.writer,
    );
    return (windows = validWindows(), dryStockMinShelfDays = 30) =>
      service.replaceMine(
        validateSchoolTimeWindows({
          windows: [...windows].reverse(),
          dryStockMinShelfDays,
        }),
        board,
      );
  };
  const replace = withMeals(early);
  const dr1Error = (
    meal: typeof early,
    cookPoint: string,
    receiptTime: string,
  ) => ({
    statusCode: 400,
    fields: [
      {
        field: "windows.3.time",
        message: earlyCookPointMessage(
          { meal, cookPoint, receiptTime },
          "windows",
        ),
      },
    ],
  });
  await assert.rejects(
    replace(
      validWindows().map((window, index) =>
        index === 2 ? { ...window, time: "08:00" } : window,
      ),
    ),
    dr1Error(early, "07:30", "08:00"),
  );
  await assert.rejects(
    replace(
      validWindows().map((window, index) =>
        index === 5 ? { ...window, time: "12:00" } : window,
      ),
    ),
    {
      statusCode: 400,
      fields: [
        {
          field: "windows.0.time",
          message: missingSecondBatchMealMessage("12:00"),
        },
      ],
    },
  );

  const legacy = { ...early, servingStart: time("06:45") };
  const replaceLegacy = withMeals(legacy);
  await assert.rejects(
    replaceLegacy(validWindows(), 31),
    dr1Error(legacy, "06:45", "07:00"),
  );
  assert.deepEqual(writes, []);
  const earlierReceipt = validWindows().map((window, index) =>
    index === 2 ? { ...window, time: "06:30" } : window,
  );
  assert.equal(
    (await replaceLegacy(earlierReceipt, 31)).dryStockMinShelfDays,
    31,
  );
  assert.deepEqual(writes, ["windows", "settings"]);

  const secondLegacy = {
    ...legacy,
    id: "second-early-id",
    name: "Bữa sáng thứ hai",
    servingStart: time("06:35"),
  };
  const replaceTwoLegacy = withMeals(legacy, secondLegacy);
  assert.equal(
    (await replaceTwoLegacy(earlierReceipt, 32)).dryStockMinShelfDays,
    32,
  );
});

void test("TC19-26: time-window validation rejects all meal codes and reminder validation accepts MEAL", () => {
  for (const process of ["LUNCH", "AFTERNOON_MEAL", "MEAL"]) {
    const fields = fieldsOf(() =>
      validateSchoolTimeWindows({
        windows: withWindow(5, { process }),
        dryStockMinShelfDays: 30,
      }),
    );
    assert.equal(fields[0].field, "windows.5.process");
  }
  const body = {
    reminders: [{ minutesBefore: 15, isActive: true }],
    roleCodes: ["SCHOOL_KITCHEN_STAFF"],
  };
  for (const process of ["LUNCH", "AFTERNOON_MEAL"]) {
    assert.equal(
      fieldsOf(() => validateProcessReminder({ ...body, process }))[0].field,
      "process",
    );
  }
  assert.equal(
    validateProcessReminder({ ...body, process: "MEAL" }).process,
    "MEAL",
  );
});

void test("process reminders list seven processes with defaults and replace MEAL for System Admin", async () => {
  const replaced: unknown[][] = [];
  let schoolRoleCodes = ["HOMEROOM_TEACHER", "SCHOOL_MANAGEMENT_BOARD"];
  const repository = {
    loadLockedActor: (_tx: unknown, id: string) =>
      Promise.resolve(id === admin.id ? admin : null),
    listReminderRules: () =>
      Promise.resolve([
        { process: "MEAL_ATTENDANCE", minutesBefore: 30, isActive: false },
        { process: "MEAL_ATTENDANCE", minutesBefore: 15, isActive: true },
      ]),
    listReminderRoles: () =>
      Promise.resolve([
        { process: "MEAL_ATTENDANCE", roleCode: "SCHOOL_MANAGEMENT_BOARD" },
        { process: "MEAL_ATTENDANCE", roleCode: "HOMEROOM_TEACHER" },
      ]),
    findSchoolRoleCodes: (_tx: unknown, codes: string[]) =>
      Promise.resolve(codes.filter((code) => schoolRoleCodes.includes(code))),
    replaceProcessReminders: (...args: unknown[]) => {
      replaced.push(args.slice(1));
      return Promise.resolve();
    },
  } as unknown as SchoolTimeWindowRepository;
  const { db } = fakeDatabase({});
  const service = createSchoolTimeWindowService(
    repository,
    () => Promise.resolve(db),
    auditLog.writer,
  );
  const result = await service.listReminders(admin);
  assert.deepEqual(
    result.processes.map((item) => item.process),
    [...SCHOOL_PROCESSES],
  );
  const attendance = result.processes[3];
  assert.deepEqual(attendance, {
    process: "MEAL_ATTENDANCE",
    label: "Điểm danh",
    rolesConfigurable: true,
    reminders: [
      { minutesBefore: 15, isActive: true },
      { minutesBefore: 30, isActive: false },
    ],
    roleCodes: ["HOMEROOM_TEACHER", "SCHOOL_MANAGEMENT_BOARD"],
    defaultRoleCodes: ["HOMEROOM_TEACHER"],
  });
  assert.deepEqual(result.processes[2], {
    process: "DELIVERY_RECEIPT_BATCH_1",
    label: "Nhận đơn hàng đợt 1",
    rolesConfigurable: false,
    reminders: [],
    roleCodes: [],
    defaultRoleCodes: [
      "INGREDIENT_SUPPLIER_ADMIN",
      "INGREDIENT_SUPPLIER_STAFF",
    ],
  });
  assert.deepEqual(result.processes[0].defaultRoleCodes, [
    "SCHOOL_NUTRITION_OFFICER",
  ]);
  assert.deepEqual(result.processes[6], {
    process: "MEAL",
    label: "Bữa ăn",
    rolesConfigurable: true,
    reminders: [],
    roleCodes: [],
    defaultRoleCodes: ["SCHOOL_KITCHEN_STAFF"],
  });

  const input = validateProcessReminder({
    process: "MEAL",
    reminders: [{ minutesBefore: 15, isActive: true }],
    roleCodes: ["HOMEROOM_TEACHER"],
  });
  await service.replaceReminders(input, admin);
  assert.deepEqual(replaced, [
    ["MEAL", [{ minutesBefore: 15, isActive: true }], ["HOMEROOM_TEACHER"]],
  ]);

  // Vai trò không thuộc nhóm trường: 400 theo field, không ghi.
  schoolRoleCodes = ["HOMEROOM_TEACHER"];
  await assert.rejects(
    service.replaceReminders(
      validateProcessReminder({
        process: "MEAL_ATTENDANCE",
        reminders: [],
        roleCodes: ["HOMEROOM_TEACHER", "INGREDIENT_SUPPLIER_ADMIN"],
      }),
      admin,
    ),
    (error: unknown) =>
      error instanceof RequestValidationError &&
      error.fields.length === 1 &&
      error.fields[0].field === "roleCodes.1",
  );
  assert.equal(replaced.length, 1);

  for (const principal of [
    board,
    { ...board, permissions: ["process_reminder.manage"] },
    { ...admin, permissions: [] },
  ]) {
    await assert.rejects(service.listReminders(principal), isHttp(403));
    await assert.rejects(
      service.replaceReminders(input, principal),
      isHttp(403),
    );
  }
  assert.equal(replaced.length, 1);
});

async function listen(
  context: { after: (fn: () => void) => void },
  app: express.Express,
) {
  const server = app.listen(0);
  context.after(() => server.close());
  await once(server, "listening");
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

void test("D3: PUT requires any active meal at or after the new DR2 cutoff", async (context) => {
  const late = {
    ...lunch,
    id: "late-id",
    code: "MEAL_3",
    name: "Bữa muộn",
    servingStart: time("12:00"),
    servingEnd: time("13:00"),
    isActive: false,
  };
  const { db, meals } = fakeDatabase({ [board.id]: board }, [lunch, late]);
  const writes: string[] = [];
  const repository = {
    ...schoolTimeWindowRepository,
    replaceWindows: () => {
      writes.push("windows");
      return Promise.resolve();
    },
    updateSchoolSettings: () => {
      writes.push("settings");
      return Promise.resolve({ dryStockMinShelfDays: 30 });
    },
    listWindows: () => Promise.resolve([]),
  } as unknown as SchoolTimeWindowRepository;
  const service = createSchoolTimeWindowService(
    repository,
    () => Promise.resolve(db),
    auditLog.writer,
  );
  const app = express();
  app.use(express.json());
  app.use(
    "/school-time-windows",
    createSchoolTimeWindowRouter(service, (req, _res, next) => {
      req.auth = board;
      next();
    }),
  );
  app.use(globalErrorHandler);
  const url = `${await listen(context, app)}/school-time-windows/me`;
  const body = {
    windows: withWindow(5, { time: "12:00" }),
    dryStockMinShelfDays: 30,
  };
  const rejected = await fetch(url, json("PUT", body));
  assert.equal(rejected.status, 400);
  const rejectedBody = (await rejected.json()) as {
    error: { fields: unknown[] };
  };
  assert.deepEqual(rejectedBody.error.fields, [
    {
      field: "windows.5.time",
      message:
        "Cần ít nhất một bữa đang hoạt động có giờ bắt đầu chế biến từ 12:00 (giờ nhận hàng đợt 2) trở đi.",
    },
  ]);
  assert.deepEqual(writes, []);

  meals[1].isActive = true;
  const accepted = await fetch(url, json("PUT", body));
  assert.equal(accepted.status, 200);
  assert.deepEqual(writes, ["windows", "settings"]);
});

void test("HTTP routes enforce permissions and validate before the service", async (context) => {
  const calls: string[] = [];
  const service = {
    getMine: () => {
      calls.push("getMine");
      return Promise.resolve({ windows: [], dryStockMinShelfDays: null });
    },
    replaceMine: () => {
      calls.push("replaceMine");
      return Promise.resolve({ windows: [], dryStockMinShelfDays: null });
    },
    listReminders: () => {
      calls.push("listReminders");
      return Promise.resolve({ processes: [] });
    },
    replaceReminders: () => {
      calls.push("replaceReminders");
      return Promise.resolve({ processes: [] });
    },
  } as unknown as SchoolTimeWindowService;
  let principal: AuthPrincipal = board;
  const auth: RequestHandler = (req, _res, next) => {
    req.auth = principal;
    next();
  };
  const app = express();
  app.use(express.json());
  app.use("/school-time-windows", createSchoolTimeWindowRouter(service, auth));
  app.use("/process-reminders", createProcessReminderRouter(service, auth));
  app.use(globalErrorHandler);
  const base = await listen(context, app);
  const windows = `${base}/school-time-windows/me`;
  const reminders = `${base}/process-reminders`;
  const validBody = { windows: validWindows(), dryStockMinShelfDays: 30 };
  const reminderBody = {
    process: "MEAL_ATTENDANCE",
    reminders: [{ minutesBefore: 15, isActive: true }],
    roleCodes: [],
  };

  assert.equal((await fetch(windows)).status, 200);
  assert.equal((await fetch(windows, json("PUT", validBody))).status, 200);
  const invalid = await fetch(
    windows,
    json("PUT", {
      ...validBody,
      windows: withWindow(0, { dayOfWeek: 7, time: "23:59" }),
    }),
  );
  assert.equal(invalid.status, 400);
  assert.deepEqual(
    ((await invalid.json()) as { error: { fields: unknown } }).error.fields,
    [
      {
        field: "windows.0.time",
        message:
          "Mốc tạo thực đơn phải trước hạn khoá thực đơn (23:59 Chủ nhật)",
      },
    ],
  );
  assert.equal((await fetch(`${windows}?schoolId=${schoolId}`)).status, 400);
  assert.equal((await fetch(reminders)).status, 403);
  assert.deepEqual(calls, ["getMine", "replaceMine"]);

  principal = teacher;
  assert.equal((await fetch(windows)).status, 200);
  assert.equal((await fetch(windows, json("PUT", validBody))).status, 403);

  principal = { ...teacher, permissions: [] };
  assert.equal((await fetch(windows)).status, 403);

  principal = admin;
  assert.equal((await fetch(windows)).status, 403);
  assert.equal((await fetch(reminders)).status, 200);
  assert.equal((await fetch(reminders, json("PUT", reminderBody))).status, 200);
  assert.equal(
    (
      await fetch(
        reminders,
        json("PUT", {
          ...reminderBody,
          reminders: [1, 2, 3, 4, 5, 6].map((minutesBefore) => ({
            minutesBefore,
            isActive: true,
          })),
        }),
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await fetch(
        reminders,
        json("PUT", {
          ...reminderBody,
          process: "DELIVERY_RECEIPT_BATCH_1",
          roleCodes: ["HOMEROOM_TEACHER"],
        }),
      )
    ).status,
    400,
  );
  assert.deepEqual(calls, [
    "getMine",
    "replaceMine",
    "getMine",
    "listReminders",
    "replaceReminders",
  ]);
});

void test("API router mounts both endpoints behind permission checks", async (context) => {
  const auth: RequestHandler = (req, _res, next) => {
    req.auth = { ...board, permissions: [] };
    next();
  };
  const app = express();
  app.use(express.json());
  app.use("/api", createApiRouter(auth));
  app.use(globalErrorHandler);
  const base = await listen(context, app);
  for (const [path, init] of [
    ["/api/school-time-windows/me", undefined],
    ["/api/school-time-windows/me", json("PUT", {})],
    ["/api/process-reminders", undefined],
    ["/api/process-reminders", json("PUT", {})],
  ] as const)
    assert.equal((await fetch(base + path, init)).status, 403, path);
});

void test("giờ điểm danh phải trước mốc tạo yêu cầu nhập hàng Đợt 2 (specs/foodprint-updates mục 6)", () => {
  const validate = (attendance: string | null, sr2: string | null) =>
    validateSchoolTimeWindows({
      windows: validWindows().map((window) =>
        window.process === "MEAL_ATTENDANCE"
          ? { ...window, time: attendance }
          : window.process === "SUPPLY_REQUEST_BATCH_2"
            ? { ...window, time: sr2 }
            : window,
      ),
      dryStockMinShelfDays: 7,
    });
  // Trước thì hợp lệ; thiếu một trong hai mốc thì không kiểm tra
  assert.doesNotThrow(() => validate("07:59", "08:00"));
  assert.doesNotThrow(() => validate(null, "09:00"));
  assert.doesNotThrow(() => validate("09:30", null));
  // Bằng hoặc sau thì báo lỗi ở ô điểm danh (chỉ số 3)
  for (const attendance of ["08:00", "08:01", "23:59"]) {
    let fields: { field: string; message: string }[] = [];
    try {
      validate(attendance, "08:00");
      assert.fail("Expected validation error");
    } catch (error) {
      assert(error instanceof RequestValidationError);
      fields = error.fields;
    }
    assert.deepEqual(
      fields.map(({ field }) => field),
      ["windows.3.time"],
      attendance,
    );
    assert.match(
      fields[0].message,
      /Giờ điểm danh phải trước Tạo yêu cầu nhập hàng đợt 2 \(08:00\)/,
    );
  }
});
