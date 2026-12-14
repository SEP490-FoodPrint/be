/**
 * specs/batch1-order-finalize-breakfast: tạo yêu cầu Đợt 1 thì lớp chưa điểm danh bữa sáng (bữa giữa hai mốc
 * nhận hàng) của ngày giao được chốt đủ sĩ số bán trú, dị ứng đủ số em; lớp đã chốt và bữa khác không đụng tới.
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { Prisma } from "../src/generated/prisma/client";
import { createMealAttendanceService } from "../src/modules/meal-attendance/meal-attendance.service";
import type { MealAttendanceRepository } from "../src/modules/meal-attendance/meal-attendance.repository";

const schoolId = "00000000-0000-4000-8000-0000000000a1";
const actorId = "00000000-0000-4000-8000-0000000000b1";
const teacherId = "00000000-0000-4000-8000-0000000000c1";
const day = new Date("2026-12-15T00:00:00.000Z");
const time = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00.000Z`);

function setup(options: { breakfastWindow?: boolean } = {}) {
  const finalized: {
    classId: string;
    meal: string;
    total: number;
    by: string;
    allergies: number[];
  }[] = [];
  const drafts = new Map<
    string,
    { classId: string; total: number; by: string }
  >();
  const allergiesOf = new Map<string, number[]>();
  const repository = {
    findAcademicYearOn: () =>
      Promise.resolve({ academicYear: "2026-2027", holidays: [] }),
    findActiveMeals: () =>
      Promise.resolve([
        { code: "MEAL_3", name: "Bữa sáng", servingStart: time("01:15") },
        { code: "LUNCH", name: "Bữa trưa", servingStart: time("04:00") },
      ]),
    findClassesForAutoFinalize: () =>
      Promise.resolve([
        {
          id: "1A",
          registeredMealPortions: 32,
          classAllergies: [
            { groupNo: 1, ingredientEntryId: "tom", affectedCount: 2 },
          ],
          homeroomAssignments: [{ teacherUserId: teacherId }],
        },
        {
          id: "1B",
          registeredMealPortions: 30,
          classAllergies: [],
          homeroomAssignments: [],
        },
        {
          id: "1C",
          registeredMealPortions: 28,
          classAllergies: [],
          homeroomAssignments: [{ teacherUserId: teacherId }],
        },
        {
          id: "4A",
          registeredMealPortions: 35,
          classAllergies: [],
          homeroomAssignments: [{ teacherUserId: teacherId }],
        },
      ]),
    // 1C đã điểm danh bữa sáng; khối 4 không có thực đơn bữa sáng.
    findSubmissionState: (_tx: unknown, key: { classId: string }) =>
      Promise.resolve(key.classId === "1C" ? { status: "FINALIZED" } : null),
    findClassMenuDay: (_tx: unknown, key: { classId: string }) =>
      Promise.resolve(key.classId === "4A" ? null : { id: "menu-day" }),
    findSchoolMeal: (_tx: unknown, _schoolId: string, code: string) =>
      Promise.resolve({ id: `meal-${code}`, name: code }),
    saveDraft: (
      _tx: unknown,
      key: { classId: string },
      _fields: unknown,
      input: { confirmedByUserId: string; totalPortions: number },
    ) => {
      const id = `${key.classId}-draft`;
      drafts.set(id, {
        classId: key.classId,
        total: input.totalPortions,
        by: input.confirmedByUserId,
      });
      return Promise.resolve({ id });
    },
    replaceAllergies: (
      _tx: unknown,
      id: string,
      _classId: string,
      rows: { portionCount: number }[],
    ) => {
      allergiesOf.set(
        id,
        rows.map((row) => row.portionCount),
      );
      return Promise.resolve();
    },
    finalizeSubmission: (_tx: unknown, id: string, schoolMealId: string) => {
      const draft = drafts.get(id)!;
      finalized.push({
        classId: draft.classId,
        meal: schoolMealId,
        total: draft.total,
        by: draft.by,
        allergies: allergiesOf.get(id) ?? [],
      });
      return Promise.resolve({ id });
    },
  } as unknown as MealAttendanceRepository;
  const tx = {
    schoolProcessWindow: {
      findMany: () =>
        Promise.resolve(
          options.breakfastWindow === false
            ? []
            : [
                {
                  process: "DELIVERY_RECEIPT_BATCH_1",
                  timeOfDay: time("00:30"),
                },
                {
                  process: "DELIVERY_RECEIPT_BATCH_2",
                  timeOfDay: time("02:30"),
                },
              ],
        ),
    },
    schoolMeal: {
      findMany: () =>
        Promise.resolve([
          { code: "MEAL_3", servingStart: time("01:15") },
          { code: "LUNCH", servingStart: time("04:00") },
        ]),
    },
    // Chia nhóm suất: bản chốt chưa có thực đơn nhóm trong dữ liệu giả thì bỏ qua.
    dailyMealPortion: {
      findUniqueOrThrow: () =>
        Promise.resolve({ status: "FINALIZED", _count: { portionGroups: 1 } }),
    },
  } as unknown as Prisma.TransactionClient;
  const service = createMealAttendanceService(
    undefined,
    undefined,
    repository,
    () => new Date("2026-12-14T10:00:00.000Z"),
  );
  return { service, tx, finalized };
}

void test("chốt bữa sáng đủ sĩ số cho lớp chưa điểm danh, dị ứng đủ số em; người chốt là GVCN, thiếu GVCN thì người tạo đơn", async () => {
  const { service, tx, finalized } = setup();
  const count = await service.finalizeBatch1MealsForOrder(
    tx,
    schoolId,
    day,
    actorId,
  );
  assert.equal(count, 2);
  assert.deepEqual(finalized, [
    {
      classId: "1A",
      meal: "meal-MEAL_3",
      total: 32,
      by: teacherId,
      allergies: [2],
    },
    {
      classId: "1B",
      meal: "meal-MEAL_3",
      total: 30,
      by: actorId,
      allergies: [],
    },
  ]);
});

void test("trường không có bữa giữa hai mốc nhận hàng: không chốt gì", async () => {
  const { service, tx, finalized } = setup({ breakfastWindow: false });
  assert.equal(
    await service.finalizeBatch1MealsForOrder(tx, schoolId, day, actorId),
    0,
  );
  assert.deepEqual(finalized, []);
});
