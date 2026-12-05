import assert from "node:assert/strict";
import { test } from "node:test";
import {
  batchTimes,
  compareMealServingOrder,
  earlyCookPointMessage,
  mealCookPoint,
  timelineViolations,
} from "../src/utils/meal-timeline";
import { parseMealTime } from "../src/utils/school-meal-code";

const windows = [
  { process: "SUPPLY_REQUEST_BATCH_1", time: "05:30" },
  { process: "DELIVERY_RECEIPT_BATCH_1", time: "07:00" },
  { process: "SUPPLY_REQUEST_BATCH_2", time: "09:00" },
  { process: "DELIVERY_RECEIPT_BATCH_2", time: "10:30" },
];
const times = batchTimes(windows);

function meal(servingStart: string | null, cookCutoff: string | null = null) {
  return {
    name: "Bữa thử",
    isActive: true,
    isRequired: true,
    servingStart: parseMealTime(servingStart),
    cookCutoff: parseMealTime(cookCutoff),
  };
}

void test("D2: cook cutoff takes priority, falling back to serving start", () => {
  const afterBatch2 = meal("11:00", "10:30");
  const hiddenMeal = { ...meal("06:45"), isActive: false };
  const optionalMeal = { ...meal("07:30", "06:59"), isRequired: false };
  for (const [candidate, expected, rejected] of [
    [meal("07:30", "06:59"), "06:59", true],
    [optionalMeal, "06:59", true],
    [meal("07:30", "07:00"), "07:00", false],
    [meal("06:45"), "06:45", true],
    [meal("07:15"), "07:15", false],
    [hiddenMeal, "06:45", false],
    [meal(null), null, false],
  ] as const) {
    assert.equal(mealCookPoint(candidate), expected);
    assert.deepEqual(
      timelineViolations([candidate, afterBatch2], times),
      rejected
        ? [
            {
              process: "DELIVERY_RECEIPT_BATCH_1",
              meal: candidate,
              cookPoint: expected,
              receiptTime: "07:00",
            },
          ]
        : [],
    );
  }
});

void test("D3/D5: only active required meals count at the inclusive cutoff, and receipts may be absent", () => {
  for (const cutoff of ["10:30", "10:31"]) {
    assert.deepEqual(timelineViolations([meal("11:00", cutoff)], times), []);
  }
  const noLateMeal = [
    meal("11:00", "10:00"),
    { ...meal("11:00", "10:30"), isRequired: false },
    { ...meal("11:00"), isActive: false },
    meal(null),
  ];
  assert.deepEqual(timelineViolations(noLateMeal, times), [
    {
      process: "DELIVERY_RECEIPT_BATCH_2",
      message:
        "Cần ít nhất một bữa bắt buộc đang hoạt động có mốc nấu từ 10:30 (giờ nhận hàng đợt 2) trở đi.",
    },
  ]);
  const without = (process: string) =>
    batchTimes(windows.filter((window) => window.process !== process));
  assert.deepEqual(
    timelineViolations(
      [meal("06:45"), meal("11:00")],
      without("DELIVERY_RECEIPT_BATCH_1"),
    ),
    [],
  );
  assert.deepEqual(
    timelineViolations(noLateMeal, without("DELIVERY_RECEIPT_BATCH_2")),
    [],
  );
});

void test("D2: messages distinguish the edited meal, another meal and the receipt window", () => {
  const violation = {
    meal: meal("06:45"),
    cookPoint: "06:45",
    receiptTime: "07:00",
  };
  assert.equal(
    earlyCookPointMessage(violation, "currentMeal"),
    "Mốc nấu 06:45 sớm hơn giờ nhận hàng đợt 1 (07:00).",
  );
  assert.equal(
    earlyCookPointMessage(violation, "otherMeal"),
    'Cần sửa trước: bữa "Bữa thử" có mốc nấu 06:45 sớm hơn giờ nhận hàng đợt 1 (07:00).',
  );
  assert.equal(
    earlyCookPointMessage(violation, "windows"),
    'Bữa "Bữa thử" có mốc nấu 06:45 sớm hơn giờ nhận hàng đợt 1 (07:00).',
  );
});

void test("D9: untimed meals follow timed meals, with old rank then code as tie breakers", () => {
  const rows = [
    { ...meal(null), code: "MEAL_5", sortOrder: 2 },
    { ...meal(null), code: "MEAL_4", sortOrder: 2 },
    { ...meal(null), code: "MEAL_6", sortOrder: 1 },
    { ...meal("08:00"), code: "LUNCH", sortOrder: 8 },
  ];
  assert.deepEqual(
    rows.sort(compareMealServingOrder).map(({ code }) => code),
    ["LUNCH", "MEAL_6", "MEAL_4", "MEAL_5"],
  );
});
