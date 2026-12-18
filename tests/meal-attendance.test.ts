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
// specs/batch1-meal-attendance + specs/next-day-attendance: trường có bữa sáng
// ---------------------------------------------------------------------------
const time = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00.000Z`);
// Thứ tự mốc trong ngày: tạo Đợt 1 05:00 → nhận Đợt 1 06:00 → bữa sáng 07:00 → nhận Đợt 2 09:00.
const batch1Calendar = {
  mealType: "MEAL_3" as const,
  thirdMealServingStart: time("07:00"),
  windows: [
    { process: "SUPPLY_REQUEST_BATCH_1", timeOfDay: time("05:00") },
    { process: "DELIVERY_RECEIPT_BATCH_1", timeOfDay: time("06:00") },
    { process: "DELIVERY_RECEIPT_BATCH_2", timeOfDay: time("09:00") },
  ],
};
const THURSDAY = new Date("2026-11-05T00:00:00.000Z");
const afterAfternoonEnd = () => new Date("2026-11-04T09:05:00.000Z"); // 16:05 Thứ Tư (sau giờ hoàn thành phân bổ bữa chiều 16:00)

const serviceAt = (
  now: () => Date,
  today: "none" | "pending" | "allocated" | "served" = "none",
  extra: Partial<Parameters<typeof database>[1]> = {},
) => {
  const { db, writes } = database("NONE", {
    ...batch1Calendar,
    today,
    ...extra,
  });
  return {
    writes,
    service: createMealAttendanceService(
      undefined,
      () => Promise.resolve(db),
      undefined,
      now,
    ),
  };
};

void test("bữa giữa Đợt 1 và Đợt 2: hạn điểm danh là mốc tạo yêu cầu Đợt 1 của chính ngày ăn (đóng đúng mốc)", () => {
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
  // Ăn Thứ Năm 05/11, Đợt 1 tạo 05:00 Thứ Năm -> hạn 05:00 Thứ Năm (22:00Z hôm trước).
  assert.equal(
    batch1AttendanceDeadline(THURSDAY, time("05:00")).toISOString(),
    "2026-11-04T22:00:00.000Z",
  );
  // Ăn Thứ Hai 09/11 -> hạn 05:00 Thứ Hai.
  assert.equal(
    batch1AttendanceDeadline(
      new Date("2026-11-09T00:00:00.000Z"),
      time("05:00"),
    ).toISOString(),
    "2026-11-08T22:00:00.000Z",
  );
});

void test("specs/next-day-attendance: điểm danh Thứ Năm mở sau giờ hoàn thành phân bổ của bữa cuối có thực đơn Thứ Tư, sửa được tới 05:00 Thứ Năm", async () => {
  // Trước 16:00 (08:00 Thứ Tư): dù Thứ Tư đã bàn giao xong vẫn chưa mở điểm danh Thứ Năm vì chưa qua 16:00 (Bữa chiều).
  const beforeEnd = serviceAt(clock, "served");
  await assert.rejects(
    beforeEnd.service.saveDraft(draftInput({ date: THURSDAY }), teacher),
    {
      statusCode: 422,
      message:
        /mở sau 16:00 04\/11\/2026 \(giờ hoàn thành phân bổ Bữa chiều của ngày học trước đó\)/,
    },
  );
  const waiting = await beforeEnd.service.getMySchedule(teacher);
  assert.ok(waiting.meals.every((meal) => !meal.opened));
  assert.equal(waiting.meals[0]?.opensAt, "2026-11-04T09:00:00.000Z");
  assert.equal(waiting.meals[0]?.lastMealName, "Bữa chiều");

  // Thứ Tư không có thực đơn đã duyệt: mở ngay lúc 08:00.
  const noMenu = serviceAt(clock, "none");
  await noMenu.service.saveDraft(draftInput({ date: THURSDAY }), teacher);
  assert.equal(noMenu.writes[0].operation, "upsert");

  // Thứ Tư chỉ có thực đơn Bữa trưa (servingEnd 11:30): 12:00 Thứ Tư đã mở.
  const lunchOnly = serviceAt(
    () => new Date("2026-11-04T05:00:00.000Z"),
    "pending",
    { menuMeals: ["LUNCH"] },
  );
  await lunchOnly.service.saveDraft(draftInput({ date: THURSDAY }), teacher);
  assert.equal(lunchOnly.writes[0].operation, "upsert");

  // Sau 16:00 (16:05 Thứ Tư): dù trạng thái phân bổ đang pending vẫn mở điểm danh mọi bữa cho Thứ Năm.
  const afterEnd = serviceAt(afterAfternoonEnd, "pending");
  await afterEnd.service.saveDraft(draftInput({ date: THURSDAY }), teacher);
  await afterEnd.service.saveDraft(
    draftInput({ date: THURSDAY, mealType: "MEAL_3" }),
    teacher,
  );
  assert.equal(afterEnd.writes.length > 0, true);
  // Thứ Tư đã qua hạn 05:00 Thứ Tư.
  await assert.rejects(afterEnd.service.saveDraft(draftInput(), teacher), {
    statusCode: 422,
    message: /quá hạn điểm danh ngày 04\/11\/2026 \(05:00 04\/11\/2026\)/,
  });
  const schedule = await afterEnd.service.getMySchedule(teacher);
  assert.deepEqual(
    schedule.meals.map((meal) => [
      meal.mealType,
      meal.nextDay,
      meal.date,
      meal.opened,
      meal.deadline,
    ]),
    [
      ["LUNCH", true, "2026-11-05", true, "2026-11-04T22:00:00.000Z"],
      ["MEAL_3", true, "2026-11-05", true, "2026-11-04T22:00:00.000Z"],
    ],
  );

  // 04:00 Thứ Năm: GVCN vẫn điều chỉnh điểm danh Thứ Năm.
  const early = serviceAt(() => new Date("2026-11-04T21:00:00.000Z"), "served");
  await early.service.saveDraft(draftInput({ date: THURSDAY }), teacher);
  assert.equal(early.writes[0].operation, "upsert");

  // 05:01 Thứ Năm: đã quá hạn 05:00, chuyển sang điểm danh Thứ Sáu.
  const late = serviceAt(() => new Date("2026-11-04T22:01:00.000Z"), "served");
  await assert.rejects(
    late.service.saveDraft(draftInput({ date: THURSDAY }), teacher),
    {
      statusCode: 422,
      message: /quá hạn điểm danh ngày 05\/11\/2026 \(05:00 05\/11\/2026\)/,
    },
  );
  const next = await late.service.getMySchedule(teacher);
  assert.equal(next.meals[0].date, "2026-11-06");
});

void test("specs/next-day-attendance: đã gửi bếp vẫn gửi lại được trước hạn, hệ thống chốt lại và chia lại nhóm suất", async () => {
  const { db, writes } = database("FINALIZED", {
    ...batch1Calendar,
    today: "served",
  });
  const service = createMealAttendanceService(
    undefined,
    () => Promise.resolve(db),
    undefined,
    afterAfternoonEnd,
  );
  const result = await service.saveDraft(
    draftInput({ date: THURSDAY, totalPortions: 20 }),
    teacher,
  );
  assert.equal(result.status, "FINALIZED");
  assert.deepEqual(
    writes.map((row) => row.operation),
    ["clearPortionGroups", "upsert", "deleteAllergies", "update"],
  );

  // Quá hạn 05:00 Thứ Năm: không gửi lại được.
  const late = database("FINALIZED", { ...batch1Calendar, today: "served" });
  await assert.rejects(
    createMealAttendanceService(
      undefined,
      () => Promise.resolve(late.db),
      undefined,
      () => new Date("2026-11-04T22:01:00.000Z"),
    ).saveDraft(draftInput({ date: THURSDAY }), teacher),
    { statusCode: 422, message: /quá hạn/ },
  );
  assert.equal(late.writes.length, 0);

  // Đã có đơn đồ tươi cho Thứ Năm (BQL NL tạo sớm): số điểm danh đã được dùng, không gửi lại.
  const ordered = database("FINALIZED", {
    ...batch1Calendar,
    today: "served",
    orderSent: true,
  });
  await assert.rejects(
    createMealAttendanceService(
      undefined,
      () => Promise.resolve(ordered.db),
      undefined,
      afterAfternoonEnd,
    ).saveDraft(draftInput({ date: THURSDAY }), teacher),
    { statusCode: 409, message: /đã đặt hàng hoặc lập mẻ/ },
  );
  assert.equal(ordered.writes.length, 0);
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
