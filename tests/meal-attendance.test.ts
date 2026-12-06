import assert from "node:assert/strict";
import { test } from "node:test";
import type { Prisma, PrismaClient } from "../src/generated/prisma/client";
import { createMealAttendanceService } from "../src/modules/meal-attendance/meal-attendance.service";
import {
  validateDailyMealPortion,
  validateMealSummaryQuery,
} from "../src/modules/meal-attendance/meal-attendance.validation";
import { summarizeAttendance } from "../src/utils/meal-attendance-day";
import {
  batch1AttendanceDeadline,
  isBatch1Meal,
} from "../src/modules/school-time-window/batch1-meal";
import {
  clock,
  database,
  DATE,
  draftInput,
  LUNCH_ID,
  THIRD_MEAL_ID,
  teacher,
} from "./meal-attendance.fixture";

void test("TC19-39: upserts legacy and new attendance drafts by school meal ID", async () => {
  const request = {
    date: "2026-11-04",
    mealType: "MEAL_3",
    totalPortions: 25,
    allergies: [{ groupNo: 1, portionCount: 0 }],
  };
  assert.equal(validateDailyMealPortion(request).mealType, "MEAL_3");
  assert.equal(
    validateMealSummaryQuery({ date: request.date, mealType: "MEAL_3" })
      .mealType,
    "MEAL_3",
  );
  for (const validate of [
    () => validateDailyMealPortion({ ...request, mealType: "meal_3" }),
    () => validateMealSummaryQuery({ date: request.date, mealType: "meal_3" }),
  ])
    assert.throws(validate, {
      statusCode: 400,
      message: "Mã bữa ăn không hợp lệ",
    });

  for (const status of ["NONE", "DRAFT"] as const) {
    const { db, writes } = database(status);
    const service = createMealAttendanceService(
      undefined,
      () => Promise.resolve(db),
      undefined,
      clock,
    );
    await service.saveDraft(draftInput(), teacher);
    const write = writes[0];
    assert.equal(write.operation, "upsert");
    const args = write.args as {
      where: {
        classId_mealDate_schoolMealId: { mealDate: Date; schoolMealId: string };
      };
      create: { schoolMealId: string };
    };
    assert.equal(
      args.where.classId_mealDate_schoolMealId.schoolMealId,
      LUNCH_ID,
    );
    assert.equal(args.create.schoolMealId, LUNCH_ID);
  }

  const third = database("NONE", { mealType: "MEAL_3" });
  const thirdService = createMealAttendanceService(
    undefined,
    () => Promise.resolve(third.db),
    undefined,
    clock,
  );
  const saved = await thirdService.saveDraft(
    validateDailyMealPortion(request),
    teacher,
  );
  assert.equal(saved.mealType, "MEAL_3");
  const write = third.writes[0];
  assert.equal(write.operation, "upsert");
  const thirdArgs = write.args as {
    where: {
      classId_mealDate_schoolMealId: {
        classId: string;
        mealDate: Date;
        schoolMealId: string;
      };
    };
    create: { schoolMealId: string };
  };
  assert.deepEqual(thirdArgs.where.classId_mealDate_schoolMealId, {
    classId: saved.classId,
    mealDate: DATE,
    schoolMealId: THIRD_MEAL_ID,
  });
  assert.equal(thirdArgs.create.schoolMealId, THIRD_MEAL_ID);
  assert.equal("mealType" in thirdArgs.create, false);

  const missing = database("NONE", { missingSchoolMeal: true });
  const service = createMealAttendanceService(
    undefined,
    () => Promise.resolve(missing.db),
    undefined,
    clock,
  );
  await assert.rejects(service.saveDraft(draftInput(), teacher), {
    statusCode: 409,
  });
  assert.equal(missing.writes.length, 0);
});

const G1 = "grade-1";
const schoolMeals = [
  { code: "LUNCH", sortOrder: 1 },
  { code: "AFTERNOON", sortOrder: 2 },
];

void test("TC19-25: điểm danh xếp bữa theo thứ tự của trường và ưu tiên mã từ quan hệ", () => {
  const third = { schoolMeal: { code: "MEAL_3" } };
  const menus = [
    {
      isSchoolWide: true,
      grades: [],
      menuDays: [
        {
          menuDayDishes: [
            { schoolMeal: { code: "AFTERNOON" } },
            third,
            { schoolMeal: { code: "LUNCH" } },
          ],
        },
      ],
    },
  ];
  const classes = [
    {
      name: "1A",
      gradeId: G1,
      dailyMealPortions: [
        { schoolMeal: { code: "LUNCH" }, totalPortions: 28 },
        {
          schoolMeal: { code: "AFTERNOON" },
          totalPortions: 27,
        },
        { ...third, totalPortions: 20 },
      ],
    },
  ];
  const legacy = summarizeAttendance(
    classes,
    [
      {
        ...menus[0],
        menuDays: [
          {
            menuDayDishes: [
              { schoolMeal: { code: "AFTERNOON" } },
              { schoolMeal: { code: "LUNCH" } },
            ],
          },
        ],
      },
    ],
    schoolMeals,
  );
  assert.deepEqual([...legacy.mealsFor(G1)], ["LUNCH", "AFTERNOON"]);
  assert.deepEqual([...legacy.actualByMeal.keys()], ["LUNCH", "AFTERNOON"]);
  assert.deepEqual(legacy.pending, []);
  for (const [sortOrder, order] of [
    [0, ["MEAL_3", "LUNCH", "AFTERNOON"]],
    [3, ["LUNCH", "AFTERNOON", "MEAL_3"]],
  ] as const) {
    const summary = summarizeAttendance(classes, menus, [
      ...schoolMeals,
      { code: "MEAL_3", sortOrder },
    ]);
    assert.deepEqual([...summary.mealsFor(G1)], order);
    assert.deepEqual([...summary.actualByMeal.keys()], order);
    assert.deepEqual(summary.pending, []);
    assert.equal(summary.actualByMeal.get("MEAL_3")?.get(G1), 20);
    assert.equal(summary.actualByMeal.get("LUNCH")?.get(G1), 28);
  }
});

// ---------------------------------------------------------------------------
// specs/batch1-meal-attendance: bữa giữa Đợt 1 và Đợt 2 điểm danh từ hôm trước
// ---------------------------------------------------------------------------
const time = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00.000Z`);
const batch1Calendar = {
  mealType: "MEAL_3" as const,
  thirdMealServingStart: time("07:00"),
  windows: [
    { process: "DELIVERY_RECEIPT_BATCH_1", timeOfDay: time("06:00") },
    { process: "DELIVERY_RECEIPT_BATCH_2", timeOfDay: time("09:00") },
    { process: "SUPPLY_REQUEST_BATCH_1", timeOfDay: time("14:00") },
  ],
};
const THURSDAY = new Date("2026-11-05T00:00:00.000Z");

void test("bữa giữa Đợt 1 và Đợt 2: hạn là mốc tạo yêu cầu Đợt 1 hôm trước trừ 60 phút; Thứ Hai hạn Chủ nhật", () => {
  assert.equal(
    isBatch1Meal(time("07:00"), {
      deliveryReceiptBatch1: time("06:00"),
      deliveryReceiptBatch2: time("09:00"),
    }),
    true,
  );
  assert.equal(
    isBatch1Meal(time("11:00"), {
      deliveryReceiptBatch1: time("06:00"),
      deliveryReceiptBatch2: time("09:00"),
    }),
    false,
  );
  assert.equal(
    isBatch1Meal(time("07:00"), {
      deliveryReceiptBatch1: time("06:00"),
      deliveryReceiptBatch2: null,
    }),
    false,
  );
  // Ăn Thứ Năm 05/11, mốc 14:00 -> hạn 13:00 Thứ Tư 04/11 (06:00Z).
  assert.equal(
    batch1AttendanceDeadline(THURSDAY, time("14:00")).toISOString(),
    "2026-11-04T06:00:00.000Z",
  );
  // Ăn Thứ Hai 09/11 -> hạn 13:00 Chủ nhật 08/11.
  assert.equal(
    batch1AttendanceDeadline(
      new Date("2026-11-09T00:00:00.000Z"),
      time("14:00"),
    ).toISOString(),
    "2026-11-08T06:00:00.000Z",
  );
});

void test("bữa giữa Đợt 1 và Đợt 2: GVCN khai cho ngày học kế tiếp trước hạn, không khai trong ngày, quá hạn bị chặn", async () => {
  const { db, writes } = database("NONE", batch1Calendar);
  const service = createMealAttendanceService(
    undefined,
    () => Promise.resolve(db),
    undefined,
    clock,
  );
  await service.saveDraft(
    draftInput({ date: THURSDAY, mealType: "MEAL_3" }),
    teacher,
  );
  assert.equal(writes[0].operation, "upsert");

  await assert.rejects(
    service.saveDraft(draftInput({ mealType: "MEAL_3" }), teacher),
    { statusCode: 422, message: /điểm danh từ hôm trước.*05\/11\/2026/ },
  );

  // 14:00 Thứ Tư (07:00Z) đã quá hạn 13:00.
  const late = database("NONE", batch1Calendar);
  const lateService = createMealAttendanceService(
    undefined,
    () => Promise.resolve(late.db),
    undefined,
    () => new Date("2026-11-04T07:00:00.000Z"),
  );
  await assert.rejects(
    lateService.saveDraft(
      draftInput({ date: THURSDAY, mealType: "MEAL_3" }),
      teacher,
    ),
    {
      statusCode: 422,
      message: /quá hạn điểm danh Bữa sáng \(13:00 04\/11\/2026\)/,
    },
  );

  const schedule = await service.getMySchedule(teacher);
  const breakfast = schedule.meals.find((meal) => meal.mealType === "MEAL_3");
  assert.equal(breakfast?.nextDay, true);
  assert.equal(breakfast?.date, "2026-11-05");
  assert.equal(breakfast?.deadline, "2026-11-04T06:00:00.000Z");
});

void test("T21-5: điểm danh chỉ đòi a, b, c cho khối 1 và a, b, d cho khối 2", () => {
  const catalog = [
    ...schoolMeals,
    { code: "MEAL_3", sortOrder: 3 },
    { code: "MEAL_4", sortOrder: 4 },
  ];
  const g2 = "grade-2";
  const required = ["LUNCH", "AFTERNOON"];
  const menu = (gradeId: string | null, extra: string) => ({
    isSchoolWide: gradeId === null,
    grades: gradeId ? [{ gradeId }] : [],
    menuDays: [
      {
        menuDayDishes: [...required, extra].map((code) => ({
          schoolMeal: { code },
        })),
      },
    ],
  });
  const classes = [
    [G1, "MEAL_3"],
    [g2, "MEAL_4"],
  ].map(([gradeId, extra]) => ({
    gradeId,
    name: gradeId,
    dailyMealPortions: [...required, extra].map((code) => ({
      schoolMeal: { code },
      totalPortions: 20,
    })),
  }));
  const split = summarizeAttendance(
    classes,
    [menu(G1, "MEAL_3"), menu(g2, "MEAL_4")],
    catalog,
  );
  assert.deepEqual(split.pending, []);
  assert.deepEqual([...split.mealsFor(G1)], [...required, "MEAL_3"]);
  assert.deepEqual([...split.mealsFor(g2)], [...required, "MEAL_4"]);
  assert.deepEqual([...split.actualByMeal.get("MEAL_3")!], [[G1, 20]]);
  assert.deepEqual([...split.actualByMeal.get("MEAL_4")!], [[g2, 20]]);

  const wholeSchool = summarizeAttendance(
    classes,
    [menu(null, "MEAL_3")],
    catalog,
  );
  assert.deepEqual(wholeSchool.pending, [g2]);
  assert.deepEqual([...wholeSchool.mealsFor(g2)], [...required, "MEAL_3"]);
  assert.equal(wholeSchool.actualByMeal.has("MEAL_4"), false);
});

void test("T21-5: tổng hợp điểm danh chỉ trả lớp có bữa và giới hạn lớp của GVCN", async () => {
  const schoolId = teacher.schoolId!;
  const classes = [
    { id: "1A", name: "1A", gradeId: G1, owner: "other-teacher" },
    { id: "2A", name: "2A", gradeId: "grade-2", owner: teacher.id },
  ].map((row) => ({
    ...row,
    grade: null,
    registeredMealPortions: 20,
    homeroomAssignments: [],
  }));
  const menuDay = (extra: string) => ["LUNCH", "AFTERNOON", extra];
  const coverage = new Map([
    [G1, menuDay("MEAL_3")],
    ["grade-2", menuDay("MEAL_4")],
  ]);
  let schoolWide = false;
  let selected: typeof classes = [];
  let expectedClassWhere: Prisma.ClassWhereInput;
  const tx = {
    class: {
      findMany: ({ where }: Prisma.ClassFindManyArgs) => {
        assert.deepEqual(where, expectedClassWhere);
        return Promise.resolve(selected);
      },
    },
    dailyMealPortion: {
      aggregate: ({ where }: Prisma.DailyMealPortionAggregateArgs) => {
        assert.deepEqual(where?.Class, expectedClassWhere);
        return Promise.resolve({ _sum: { totalPortions: 0 }, _count: 0 });
      },
      count: ({ where }: Prisma.DailyMealPortionCountArgs) => {
        assert.deepEqual(where?.Class, expectedClassWhere);
        return Promise.resolve(0);
      },
      findMany: ({ where }: Prisma.DailyMealPortionFindManyArgs) => {
        assert.deepEqual(where?.Class, expectedClassWhere);
        return Promise.resolve([]);
      },
    },
  };
  const db = {
    $transaction: (run: (client: typeof tx) => Promise<unknown>) => run(tx),
  } as unknown as PrismaClient;
  const service = createMealAttendanceService(undefined, () =>
    Promise.resolve(db),
  );
  const staff = { ...teacher, role: "SCHOOL_KITCHEN_STAFF" } as const;
  const summary = async (mealType: string, actor: typeof teacher = staff) => {
    const menu = {
      schoolId,
      menuDays: {
        some: {
          menuDate: DATE,
          approvalStatus: "APPROVED",
          menuDayDishes: { some: { schoolMeal: { code: mealType } } },
        },
      },
    } satisfies Prisma.WeeklyMenuWhereInput;
    expectedClassWhere = {
      schoolId,
      status: "ACTIVE",
      OR: [
        { School: { weeklyMenus: { some: { ...menu, isSchoolWide: true } } } },
        { grade: { weeklyMenus: { some: { weeklyMenu: menu } } } },
      ],
      ...(actor === teacher && {
        homeroomAssignments: {
          some: { teacherUserId: actor.id, endedAt: null },
        },
      }),
    };
    selected = classes.filter(
      (row) =>
        (schoolWide ? menuDay("MEAL_3") : coverage.get(row.gradeId))?.includes(
          mealType,
        ) &&
        (actor !== teacher || row.owner === actor.id),
    );
    const result = await service.summary({ date: DATE, mealType }, actor);
    return result.classes.map(({ classId, status }) => [classId, status]);
  };
  assert.deepEqual(await summary("MEAL_3"), [["1A", "NOT_REPORTED"]]);
  assert.deepEqual(await summary("MEAL_4"), [["2A", "NOT_REPORTED"]]);
  assert.deepEqual(await summary("MEAL_3", teacher), []);
  schoolWide = true;
  assert.deepEqual(await summary("MEAL_3"), [
    ["1A", "NOT_REPORTED"],
    ["2A", "NOT_REPORTED"],
  ]);
  assert.deepEqual(await summary("MEAL_4"), []);
});

void test("T21-5 Bổ sung 1: lớp chỉ có hasMenu khi bữa có món trong ngày thực đơn đã duyệt", async () => {
  const schoolId = teacher.schoolId!;
  const class1 = { id: "1A", gradeId: G1, teacher };
  const class2 = {
    id: "2A",
    gradeId: "grade-2",
    teacher: { ...teacher, id: "teacher-2" },
  };
  const menu = (
    gradeId: string | null,
    extra: string,
    approvalStatus = "APPROVED",
  ) => ({
    gradeId,
    approvalStatus,
    meals: ["LUNCH", "AFTERNOON", extra],
  });
  let menus = [menu(class1.gradeId, "MEAL_3"), menu(class2.gradeId, "MEAL_4")];
  let expectedClassWhere: Prisma.ClassWhereInput;
  let requestedMealType: string;
  const db = {
    classHomeroomAssignment: {
      findFirst: ({ where }: Prisma.ClassHomeroomAssignmentFindFirstArgs) => {
        const assigned = [class1, class2].find(
          (row) => row.teacher.id === where?.teacherUserId,
        );
        assert.ok(assigned);
        return Promise.resolve({
          Class: {
            id: assigned.id,
            name: assigned.id,
            academicYear: "2026-2027",
            registeredMealPortions: 20,
            classAllergies: [],
          },
        });
      },
    },
    class: {
      findFirst: ({ where }: Prisma.ClassFindFirstArgs) => {
        assert.deepEqual(where, expectedClassWhere);
        const assigned = [class1, class2].find((row) => row.id === where?.id);
        assert.ok(assigned);
        const matches = menus.some(
          (row) =>
            (row.gradeId === null || row.gradeId === assigned.gradeId) &&
            row.approvalStatus === "APPROVED" &&
            row.meals.includes(requestedMealType),
        );
        return Promise.resolve(matches ? { id: assigned.id } : null);
      },
    },
    dailyMealPortion: { findFirst: () => Promise.resolve(null) },
  } as unknown as PrismaClient;
  const service = createMealAttendanceService(undefined, () =>
    Promise.resolve(db),
  );
  const read = async (assigned: typeof class1, mealType: string) => {
    requestedMealType = mealType;
    const menuFilter = {
      schoolId,
      menuDays: {
        some: {
          menuDate: DATE,
          approvalStatus: "APPROVED",
          menuDayDishes: { some: { schoolMeal: { code: mealType } } },
        },
      },
    } satisfies Prisma.WeeklyMenuWhereInput;
    expectedClassWhere = {
      id: assigned.id,
      schoolId,
      status: "ACTIVE",
      OR: [
        {
          School: {
            weeklyMenus: { some: { ...menuFilter, isSchoolWide: true } },
          },
        },
        { grade: { weeklyMenus: { some: { weeklyMenu: menuFilter } } } },
      ],
    };
    const result = await service.getMyClass(
      { date: DATE, mealType },
      assigned.teacher,
    );
    assert.equal(result.class.id, assigned.id);
    assert.equal(result.submission, null);
    return result.hasMenu;
  };

  assert.equal(await read(class1, "MEAL_3"), true);
  assert.equal(await read(class2, "MEAL_3"), false);
  assert.equal(await read(class1, "MEAL_4"), false);
  assert.equal(await read(class2, "MEAL_4"), true);

  menus = [menu(null, "MEAL_3")];
  assert.equal(await read(class1, "MEAL_3"), true);
  assert.equal(await read(class2, "MEAL_3"), true);

  menus = [
    menu(class1.gradeId, "MEAL_3", "PENDING_APPROVAL"),
    menu(class2.gradeId, "MEAL_4"),
  ];
  assert.equal(await read(class1, "MEAL_3"), false);
});
