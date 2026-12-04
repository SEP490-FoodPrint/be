import assert from "node:assert/strict";
import { test } from "node:test";
import { createMealAttendanceService } from "../src/modules/meal-attendance/meal-attendance.service";
import {
  validateDailyMealPortion,
  validateMealSummaryQuery,
} from "../src/modules/meal-attendance/meal-attendance.validation";
import { summarizeAttendance } from "../src/utils/meal-attendance-day";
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
    create: { mealType: string | null; schoolMealId: string };
  };
  assert.deepEqual(thirdArgs.where.classId_mealDate_schoolMealId, {
    classId: saved.classId,
    mealDate: DATE,
    schoolMealId: THIRD_MEAL_ID,
  });
  assert.equal(thirdArgs.create.schoolMealId, THIRD_MEAL_ID);
  assert.equal(thirdArgs.create.mealType, null);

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
  const third = { mealType: "LUNCH", schoolMeal: { code: "MEAL_3" } };
  const menus = [
    {
      isSchoolWide: true,
      grades: [],
      menuDays: [
        {
          menuDayDishes: [
            { mealType: "AFTERNOON", schoolMeal: { code: "AFTERNOON" } },
            third,
            { mealType: "LUNCH", schoolMeal: { code: "LUNCH" } },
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
        { mealType: "LUNCH", schoolMeal: { code: "LUNCH" }, totalPortions: 28 },
        {
          mealType: "AFTERNOON",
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
              { mealType: "AFTERNOON", schoolMeal: { code: "AFTERNOON" } },
              { mealType: "LUNCH", schoolMeal: { code: "LUNCH" } },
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
