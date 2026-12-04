import assert from "node:assert/strict";
import { test } from "node:test";
import { HttpError } from "../src/utils/http-error";
import { createMealAttendanceService } from "../src/modules/meal-attendance/meal-attendance.service";
import { validateDailyMealPortion } from "../src/modules/meal-attendance/meal-attendance.validation";

import {
  clock,
  database,
  DATE,
  DEMAND_ID,
  draftInput,
  teacher,
  type CalendarFixture,
} from "./meal-attendance.fixture";

const isHttp = (status: number) => (error: unknown) =>
  error instanceof HttpError && error.statusCode === status;

void test("daily portion input is aggregate-only and strictly validated", () => {
  assert.deepEqual(
    validateDailyMealPortion({
      date: "2026-11-04",
      mealType: "LUNCH",
      totalPortions: 25,
      allergyNotes: "  Không dùng lạc  ",
      allergies: [{ groupNo: 1, portionCount: 2 }],
    }),
    {
      date: DATE,
      mealType: "LUNCH",
      totalPortions: 25,
      allergyNotes: "Không dùng lạc",
      allergies: [{ groupNo: 1, portionCount: 2 }],
    },
  );
  assert.throws(
    () =>
      validateDailyMealPortion({
        date: "2026-11-04",
        mealType: "LUNCH",
        totalPortions: 1,
        allergies: [],
        studentIds: [],
      }),
    isHttp(400),
  );
  assert.throws(
    () =>
      validateDailyMealPortion({
        date: "2026-11-04",
        mealType: "LUNCH",
        totalPortions: 1,
        allergies: [{ groupNo: 1, portionCount: 2 }],
      }),
    isHttp(400),
  );
  // Mỗi nhóm dị ứng một dòng; tổng suất các nhóm không vượt tổng số suất.
  assert.throws(
    () =>
      validateDailyMealPortion({
        date: "2026-11-04",
        mealType: "LUNCH",
        totalPortions: 5,
        allergies: [
          { groupNo: 1, portionCount: 1 },
          { groupNo: 1, portionCount: 1 },
        ],
      }),
    isHttp(400),
  );
  assert.throws(
    () =>
      validateDailyMealPortion({
        date: "2026-11-04",
        mealType: "LUNCH",
        totalPortions: 2,
        allergies: [
          { groupNo: 1, portionCount: 1 },
          { groupNo: 2, portionCount: 1 },
          { groupNo: 3, portionCount: 1 },
        ],
      }),
    isHttp(400),
  );
});

void test("GVCN creates a draft for the assigned academic-year class", async () => {
  const { db, writes } = database();
  const service = createMealAttendanceService(
    undefined,
    () => Promise.resolve(db),
    undefined,
    clock,
  );
  const result = await service.saveDraft(
    {
      date: DATE,
      mealType: "LUNCH",
      totalPortions: 25,
      allergyNotes: null,
      allergies: [{ groupNo: 1, portionCount: 2 }],
    },
    teacher,
  );
  assert.equal(result.id, DEMAND_ID);
  assert.deepEqual(
    writes.map((row) => row.operation),
    ["upsert", "deleteAllergies", "createAllergies"],
  );
});

void test("finalized portions are immutable and finalization is idempotent", async () => {
  const finalized = database("FINALIZED");
  const service = createMealAttendanceService(
    undefined,
    () => Promise.resolve(finalized.db),
    undefined,
    clock,
  );
  await assert.rejects(
    service.saveDraft(
      {
        date: DATE,
        mealType: "LUNCH",
        totalPortions: 20,
        allergyNotes: null,
        allergies: [],
      },
      teacher,
    ),
    isHttp(409),
  );
  const result = await service.finalize(DEMAND_ID, teacher);
  assert.equal(result.status, "FINALIZED");
  assert.equal(finalized.writes.length, 0);
});

void test("GVCN không khai vượt số suất đăng ký của lớp", async () => {
  const { db, writes } = database();
  const service = createMealAttendanceService(
    undefined,
    () => Promise.resolve(db),
    undefined,
    clock,
  );
  // registeredMealPortions của lớp trong fixture là 30.
  await assert.rejects(
    service.saveDraft(draftInput({ totalPortions: 31 }), teacher),
    (error: unknown) =>
      isHttp(422)(error) && /Tối đa 30 suất/.test(String(error)),
  );
  assert.equal(writes.length, 0);
  const result = await service.saveDraft(
    draftInput({ totalPortions: 30 }),
    teacher,
  );
  assert.equal(result.id, DEMAND_ID);
});

void test("GVCN chỉ khai và chốt cho hôm nay, đúng ngày học có thực đơn", async () => {
  const build = (
    calendar: CalendarFixture = {},
    status: "NONE" | "DRAFT" = "NONE",
  ) => {
    const { db, writes } = database(status, calendar);
    return {
      writes,
      service: createMealAttendanceService(
        undefined,
        () => Promise.resolve(db),
        undefined,
        clock,
      ),
    };
  };
  const rejects = async (promise: Promise<unknown>, pattern: RegExp) =>
    assert.rejects(
      promise,
      (error: unknown) => isHttp(422)(error) && pattern.test(String(error)),
    );

  const yesterday = new Date("2026-11-03T00:00:00.000Z");
  const tomorrow = new Date("2026-11-05T00:00:00.000Z");
  await rejects(
    build().service.saveDraft(draftInput({ date: yesterday }), teacher),
    /hôm nay \(04\/11\/2026\)/,
  );
  await rejects(
    build().service.saveDraft(draftInput({ date: tomorrow }), teacher),
    /hôm nay/,
  );
  await rejects(
    build({
      holidays: [{ date: "2026-11-04", reason: "Nghỉ bù" }],
    }).service.saveDraft(draftInput(), teacher),
    /ngày nghỉ \(Nghỉ bù\)/,
  );
  await rejects(
    build({ hasYear: false }).service.saveDraft(draftInput(), teacher),
    /không thuộc năm học/,
  );
  await rejects(
    build({ hasMenu: false }).service.saveDraft(draftInput(), teacher),
    /chưa có thực đơn Bữa trưa/,
  );
  // Chốt cũng đi qua cùng bước kiểm tra ngày (ở đây: không có thực đơn).
  const stale = build({ hasMenu: false }, "DRAFT");
  await rejects(stale.service.finalize(DEMAND_ID, teacher), /chưa có thực đơn/);
  assert.equal(stale.writes.length, 0);
});

void test("GVCN phải nhập số suất cho mọi nhóm dị ứng của lớp", async () => {
  const { db, writes } = database();
  const service = createMealAttendanceService(
    undefined,
    () => Promise.resolve(db),
    undefined,
    clock,
  );
  await assert.rejects(
    service.saveDraft(draftInput({ allergies: [] }), teacher),
    (error: unknown) =>
      isHttp(422)(error) && /Nhập số suất nhóm Lạc/.test(String(error)),
  );
  // Vượt số học sinh của nhóm (nhóm 1 có 3 em) hoặc nhóm không tồn tại
  await assert.rejects(
    service.saveDraft(
      draftInput({ allergies: [{ groupNo: 1, portionCount: 4 }] }),
      teacher,
    ),
    isHttp(422),
  );
  await assert.rejects(
    service.saveDraft(
      draftInput({
        allergies: [
          { groupNo: 1, portionCount: 1 },
          { groupNo: 2, portionCount: 1 },
        ],
      }),
      teacher,
    ),
    isHttp(422),
  );
  assert.equal(writes.length, 0);
});
