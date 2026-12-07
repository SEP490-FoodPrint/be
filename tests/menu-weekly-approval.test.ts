import {
  assertCompleteMenuWeek,
  assertMenuDaysEditable,
  assertMenuWeekOpen,
  assertNoHolidayMenuDays,
  menuWeekLock,
} from "../src/utils/menu-week";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Prisma, PrismaClient } from "../src/generated/prisma/client";
import { ROLES } from "../src/constants/roles";
import {
  createMenuApprovalService,
  type MenuApprovalService,
  type MenuDecisionNotifier,
} from "../src/modules/menu-approval/menu-approval.service";
import type {
  ApprovalDecisionRow,
  ApprovalDetailRow,
  MenuApprovalRepository,
} from "../src/modules/menu-approval/menu-approval.repository";
import { validateMenuApprovalDecision } from "../src/modules/menu-approval/menu-approval.validation";
import type { AuthPrincipal } from "../src/types/auth";
import { HttpError } from "../src/utils/http-error";
import { RequestValidationError } from "../src/utils/request-validation";

const schoolId = "00000000-0000-4000-8000-0000000000a1";
const menuId = "00000000-0000-4000-8000-0000000000a2";
const reviewerId = "00000000-0000-4000-8000-0000000000b1";
const decisionMeal = (code: string, name: string, sortOrder: number) => ({
  id: `00000000-0000-4000-8000-${String(sortOrder).padStart(12, "0")}`,
  code,
  name,
  sortOrder,
  isActive: true,
  deletedAt: null,
});
const lunchDecisionMeal = decisionMeal("LUNCH", "trưa", 1);
const afternoonDecisionMeal = decisionMeal("AFTERNOON", "xế", 2);
const breakfast = decisionMeal("MEAL_3", "Bữa sáng", 3);

const board: AuthPrincipal = {
  id: reviewerId,
  username: "school_bgh",
  fullName: "Ban Giám hiệu",
  roleId: "00000000-0000-4000-8000-0000000000b2",
  role: ROLES.SCHOOL_MANAGEMENT_BOARD,
  orgType: "SCHOOL",
  schoolId,
  supplierId: null,
  communeFoodSafetyUnitId: null,
  permissions: ["menu.view", "menu.review", "menu.approve"],
};

function transactionDatabase(actor: AuthPrincipal): PrismaClient {
  const identity = {
    id: actor.id,
    username: actor.username,
    fullName: actor.fullName,
    roleId: actor.roleId,
    schoolId: actor.schoolId,
    supplierId: null,
    communeFoodSafetyUnitId: null,
    status: "ACTIVE",
    Role: {
      code: actor.role,
      type: "SCHOOL",
      rolePermissions: actor.permissions.map((code) => ({
        permission: { code, isActive: true },
      })),
    },
    permissionDenials: [],
  };
  const tx = {
    $queryRaw: () => Promise.resolve([]),
    user: { findUnique: () => Promise.resolve(identity) },
    school: { findUnique: () => Promise.resolve({ status: "ACTIVE" }) },
  };
  return {
    $transaction: (operation: (client: typeof tx) => Promise<unknown>) =>
      operation(tx),
  } as unknown as PrismaClient;
}

function decisionWeek(
  status: ApprovalDecisionRow["status"] = "PENDING_APPROVAL",
  ready = true,
): ApprovalDecisionRow {
  return {
    id: menuId,
    schoolId,
    status,
    optionalMeals: [
      { schoolMealId: lunchDecisionMeal.id },
      { schoolMealId: afternoonDecisionMeal.id },
    ],
    School: {
      schoolMeals: [lunchDecisionMeal, afternoonDecisionMeal],
    },
    weekStartDate: new Date("2026-11-02"),
    menuDays: ready
      ? Array.from({ length: 5 }, (_, index) => ({
          menuDate: new Date(Date.UTC(2026, 10, 2 + index)),
          approvalStatus: "PENDING_APPROVAL",
          mealSeasonings: [],
          menuDayDishes: ["LUNCH", "AFTERNOON"].map((mealType) => ({
            schoolMeal: { code: mealType },
            Dish: { status: "ACTIVE" },
            ingredients: [{}],
          })),
        }))
      : [],
  } as unknown as ApprovalDecisionRow;
}

function decisionHarness(options?: {
  actor?: AuthPrincipal;
  week?: ApprovalDecisionRow;
  years?: Awaited<ReturnType<MenuApprovalRepository["academicYears"]>>;
  notifier?: MenuDecisionNotifier;
}) {
  const actor = options?.actor ?? board;
  const writes = {
    reviews: [] as Array<Record<string, unknown>>,
    days: [] as Array<{ id: string; status: string }>,
    weeks: [] as Array<{
      id: string;
      status: string;
      approvedAt: Date | null;
    }>,
  };
  const repository: MenuApprovalRepository = {
    connect: () => Promise.resolve(transactionDatabase(actor)),
    academicYears: (_tx, requestedSchoolId) => {
      assert.equal(requestedSchoolId, actor.schoolId);
      return Promise.resolve(options?.years ?? []);
    },
    findRegisteredPortions: () => Promise.resolve(0),
    findWeekDetails: () => Promise.resolve([]),
    listSubmittedWeeks: () => Promise.resolve([]),
    findForDecision: () => Promise.resolve(options?.week ?? decisionWeek()),
    createReview: (_tx, input) => {
      writes.reviews.push(input);
      return Promise.resolve({
        reviewedAt: new Date("2026-11-04T01:00:00.000Z"),
        User: { id: reviewerId, fullName: "Ban Giám hiệu" },
      });
    },
    updateAllDays: (_tx, id, status) => {
      writes.days.push({ id, status });
      return Promise.resolve();
    },
    updateWeek: (_tx, id, status, approvedAt) => {
      writes.weeks.push({ id, status, approvedAt });
      return Promise.resolve();
    },
  };
  return {
    writes,
    service: createMenuApprovalService(repository, options?.notifier),
  };
}

void test("approval persists its email in the decision transaction before returning", async () => {
  let notifications = 0;
  const { service, writes } = decisionHarness({
    notifier: (_id, decision, dependencies) => {
      assert.ok(dependencies?.db);
      assert.equal(writes.weeks.length, 1);
      assert.equal(decision.status, "APPROVED");
      notifications++;
      return Promise.resolve(1);
    },
  });
  await service.decide(
    menuId,
    validateMenuApprovalDecision({ decision: "APPROVED" }),
    board,
  );
  assert.equal(notifications, 1);
});

void test("decision validation rejects menuDayId and requires revision feedback", () => {
  assert.throws(
    () =>
      validateMenuApprovalDecision({
        menuDayId: "00000000-0000-4000-8000-0000000000d1",
        decision: "APPROVED",
      }),
    RequestValidationError,
  );
  assert.throws(
    () => validateMenuApprovalDecision({ decision: "REVISION_REQUESTED" }),
    RequestValidationError,
  );
  assert.deepEqual(validateMenuApprovalDecision({ decision: "APPROVED" }), {
    decision: "APPROVED",
    feedback: null,
  });
});

void test("review refuses a stale submission version before recording a decision", async () => {
  const week = {
    ...decisionWeek(),
    submittedAt: new Date("2026-11-13T10:00:00Z"),
  };
  const { service, writes } = decisionHarness({ week });
  await assert.rejects(
    () =>
      service.decide(
        menuId,
        validateMenuApprovalDecision({
          decision: "APPROVED",
          submissionVersion: "2026-11-13T09:00:00.000Z",
        }),
        board,
      ),
    { statusCode: 409 },
  );
  assert.deepEqual(writes, { reviews: [], days: [], weeks: [] });
  await service.decide(
    menuId,
    validateMenuApprovalDecision({
      decision: "APPROVED",
      submissionVersion: week.submittedAt.toISOString(),
    }),
    board,
  );
  assert.equal(writes.reviews.length, 1);
});

void test("revision request records one week decision and updates every day", async () => {
  const { service, writes } = decisionHarness();
  const result = await service.decide(
    menuId,
    { decision: "REVISION_REQUESTED", feedback: "Đổi món thứ Ba" },
    board,
  );
  assert.equal(result.weeklyStatus, "REVISION_REQUIRED");
  assert.deepEqual(writes.days, [{ id: menuId, status: "REVISION_REQUIRED" }]);
  assert.deepEqual(writes.weeks, [
    { id: menuId, status: "REVISION_REQUIRED", approvedAt: null },
  ]);
  assert.deepEqual(writes.reviews, [
    {
      weeklyMenuId: menuId,
      reviewerUserId: reviewerId,
      decision: "REVISION_REQUESTED",
      feedback: "Đổi món thứ Ba",
    },
  ]);
});

void test("approval synchronizes the week and stores the review timestamp", async () => {
  const { service, writes } = decisionHarness();
  const result = await service.decide(
    menuId,
    { decision: "APPROVED", feedback: null },
    board,
  );
  const reviewedAt = new Date("2026-11-04T01:00:00.000Z");
  assert.equal(result.weeklyStatus, "APPROVED");
  assert.equal(result.reviewedAt, reviewedAt.toISOString());
  assert.deepEqual(writes.days, [{ id: menuId, status: "APPROVED" }]);
  assert.deepEqual(writes.weeks, [
    { id: menuId, status: "APPROVED", approvedAt: reviewedAt },
  ]);
});

void test("approval refuses an incomplete week before writing", async () => {
  const { service, writes } = decisionHarness({
    week: decisionWeek("PENDING_APPROVAL", false),
  });
  await assert.rejects(
    service.decide(menuId, { decision: "APPROVED", feedback: null }, board),
    (error: unknown) => error instanceof HttpError && error.statusCode === 422,
  );
  assert.equal(writes.reviews.length, 0);
  assert.equal(writes.days.length, 0);
  assert.equal(writes.weeks.length, 0);
});

void test("TC19-40: thiếu bữa đã chọn làm thực đơn chưa đầy đủ", () => {
  const week = decisionWeek();
  const menu = {
    ...week,
    menuDays: week.menuDays.map((day) => ({
      ...day,
      menuDayDishes: day.menuDayDishes.map((dish) => ({
        mealType: dish.schoolMeal.code,
      })),
    })),
  };
  const schoolMeals = week.School.schoolMeals;
  const selectedIds = [...schoolMeals.map((meal) => meal.id), breakfast.id];
  assert.throws(
    () =>
      assertCompleteMenuWeek(
        menu,
        [],
        [...schoolMeals, breakfast],
        selectedIds,
      ),
    {
      statusCode: 422,
      message: /thiếu bữa.*Bữa sáng/,
    },
  );
  assert.doesNotThrow(() =>
    assertCompleteMenuWeek(
      menu,
      [],
      [...schoolMeals, { ...breakfast, isActive: false }],
      selectedIds,
    ),
  );
  assert.doesNotThrow(() =>
    assertCompleteMenuWeek(
      menu,
      [],
      [...schoolMeals, { ...breakfast, deletedAt: new Date() }],
      selectedIds,
    ),
  );
  assert.throws(() => assertCompleteMenuWeek(menu, [], schoolMeals, []), {
    statusCode: 422,
    message: "Thực đơn cần chọn ít nhất một bữa.",
  });
});

void test("approval rejects one saved day and a full week missing afternoon meals without recording a review", async () => {
  for (const mode of ["one-day", "lunch-only"]) {
    const week = decisionWeek();
    if (mode === "one-day") week.menuDays = week.menuDays.slice(0, 1);
    else
      week.menuDays.forEach((day) => {
        day.menuDayDishes = day.menuDayDishes.filter(
          (dish) => dish.schoolMeal.code === "LUNCH",
        );
      });
    const { service, writes } = decisionHarness({ week });
    await assert.rejects(
      service.decide(menuId, { decision: "APPROVED", feedback: null }, board),
      { statusCode: 422 },
    );
    assert.deepEqual(writes, { reviews: [], days: [], weeks: [] });
  }
});

void test("approval ignores unselected meals and requires selected meals", async () => {
  const week = decisionWeek();
  week.School.schoolMeals.push(breakfast);
  const decide = (service: MenuApprovalService) =>
    service.decide(menuId, { decision: "APPROVED", feedback: null }, board);
  const unselected = decisionHarness({ week });
  assert.equal((await decide(unselected.service)).weeklyStatus, "APPROVED");

  week.optionalMeals = [...week.optionalMeals, { schoolMealId: breakfast.id }];
  const selected = decisionHarness({ week });
  await assert.rejects(decide(selected.service), {
    statusCode: 422,
    message: /Thực đơn còn 5 ngày thiếu bữa: .*Bữa sáng/,
  });
  assert.equal(selected.writes.reviews.length, 0);
  for (const day of week.menuDays)
    day.menuDayDishes.push({
      ...day.menuDayDishes[0],
      schoolMeal: { code: breakfast.code },
    });
  assert.equal((await decide(selected.service)).weeklyStatus, "APPROVED");

  week.optionalMeals = [
    { schoolMealId: lunchDecisionMeal.id },
    { schoolMealId: afternoonDecisionMeal.id },
  ];
  const unexpected = decisionHarness({ week });
  await assert.rejects(decide(unexpected.service), {
    statusCode: 422,
    message: "Bữa Bữa sáng chưa được chọn cho thực đơn này.",
  });
  assert.equal(unexpected.writes.reviews.length, 0);

  week.optionalMeals = [];
  for (const day of week.menuDays) day.menuDayDishes = [];
  const empty = decisionHarness({ week });
  await assert.rejects(decide(empty.service), {
    statusCode: 422,
    message: "Thực đơn cần chọn ít nhất một bữa.",
  });
  assert.equal(empty.writes.reviews.length, 0);
});

void test("school holidays exempt missing weekdays but not a missing meal on an open day", async () => {
  const week = decisionWeek();
  week.menuDays = week.menuDays.slice(0, 1);
  const years = [
    {
      startDate: new Date("2026-09-01"),
      endDate: new Date("2027-06-01"),
      holidays: [
        {
          startDate: "2026-11-03",
          endDate: "2026-11-06",
          reason: "School closure",
        },
      ],
    },
  ];
  const { service, writes } = decisionHarness({ week, years });
  assert.equal(
    (
      await service.decide(
        menuId,
        { decision: "APPROVED", feedback: null },
        board,
      )
    ).weeklyStatus,
    "APPROVED",
  );
  assert.equal(writes.reviews.length, 1);
  week.menuDays[0].menuDayDishes = week.menuDays[0].menuDayDishes.slice(0, 1);
  const invalid = decisionHarness({ week, years });
  await assert.rejects(
    invalid.service.decide(
      menuId,
      { decision: "APPROVED", feedback: null },
      board,
    ),
    { statusCode: 422 },
  );
  assert.equal(invalid.writes.reviews.length, 0);
});

void test("only a pending week can be decided", async () => {
  const { service, writes } = decisionHarness({
    week: decisionWeek("APPROVED"),
  });
  await assert.rejects(
    service.decide(
      menuId,
      { decision: "REVISION_REQUESTED", feedback: "Sửa lại" },
      board,
    ),
    (error: unknown) => error instanceof HttpError && error.statusCode === 409,
  );
  assert.equal(writes.reviews.length, 0);
});

void test("a non-board account cannot decide even with the permission", async () => {
  const nonBoard = { ...board, role: ROLES.SCHOOL_ADMINISTRATION };
  const { service, writes } = decisionHarness({ actor: nonBoard });
  await assert.rejects(
    service.decide(
      menuId,
      { decision: "REVISION_REQUESTED", feedback: "Sửa lại" },
      nonBoard,
    ),
    (error: unknown) => error instanceof HttpError && error.statusCode === 403,
  );
  assert.equal(writes.reviews.length, 0);
});

function detailRow(): ApprovalDetailRow {
  const monday = new Date("2026-11-02T00:00:00.000Z");
  return {
    id: menuId,
    title: "Tuần 45",
    optionalMeals: [],
    status: "PENDING_APPROVAL",
    submittedAt: new Date("2026-10-30T01:00:00.000Z"),
    weekStartDate: monday,
    School: { name: "Trường A", schoolMeals: [] },
    User: { fullName: "Nguyễn Dinh Dưỡng" },
    menuDays: [
      {
        id: "00000000-0000-4000-8000-0000000000d1",
        menuDate: monday,
        menuDayDishes: [],
      },
    ],
    menuReviewRecords: [
      {
        decision: "REVISION_REQUESTED",
        feedback: "Nhận xét cũ",
        reviewedAt: new Date("2026-10-20T01:00:00.000Z"),
        User: {
          fullName: "Ban Giám hiệu",
          Role: { code: ROLES.SCHOOL_MANAGEMENT_BOARD },
        },
      },
    ],
  } as unknown as ApprovalDetailRow;
}

const submittedWeek = () =>
  Promise.resolve([
    {
      weekStartDate: new Date("2026-11-02T00:00:00.000Z"),
      status: "PENDING_APPROVAL" as const,
      count: 1,
    },
  ]);

void test("approval week shows registered meal portions of active classes", async () => {
  const scopes: { schoolId: string; gradeIds?: string[] }[] = [];
  const repository = {
    connect: () => Promise.resolve(transactionDatabase(board)),
    findWeekDetails: () => Promise.resolve([detailRow()]),
    listSubmittedWeeks: submittedWeek,
    findRegisteredPortions: (
      requestedSchoolId: string,
      gradeIds?: string[],
    ) => {
      scopes.push({ schoolId: requestedSchoolId, gradeIds });
      return Promise.resolve(420);
    },
    findForDecision: () => Promise.resolve(null),
    academicYears: () => Promise.resolve([]),
    createReview: () => Promise.reject(new Error("not used")),
    updateAllDays: () => Promise.reject(new Error("not used")),
    updateWeek: () => Promise.reject(new Error("not used")),
  } satisfies MenuApprovalRepository;
  const service: MenuApprovalService = createMenuApprovalService(repository);
  const [detail] = (await service.getWeek({}, board)).menus;
  assert.equal(scopes[0]?.schoolId, schoolId);
  // Số suất lớp đăng ký bán trú, giống nhau mọi ngày (không theo điểm danh).
  assert.equal(detail.days[0]?.portions, 420);
  assert.equal(detail.canDecide, true);
  assert.equal(detail.approval.approver, null);
  assert.equal(detail.approval.note, "");
  assert.equal(detail.summary.proposer, "Nguyễn Dinh Dưỡng");
  assert.equal(
    detail.summary.proposerDetail,
    "Nhân viên Dinh dưỡng · Trường A",
  );
  assert.equal("medicalReview" in detail, false);
});

void test("approval uses selected grades for demand and suppliers from the saved menu ingredients", async () => {
  const menu = detailRow();
  menu.isSchoolWide = false;
  menu.optionalMeals = [{ schoolMealId: breakfast.id }];
  menu.School.schoolMeals = [
    { code: "LUNCH", name: "Bữa trưa", sortOrder: 20 },
    { code: "MEAL_3", name: "Bữa sáng", sortOrder: 10 },
  ];
  menu.grades = [{ gradeId: "grade-one", grade: { name: "Khối 1" } }] as never;
  menu.menuDays[0].menuDayDishes = [
    {
      schoolMeal: { code: "LUNCH" },
      Dish: { name: "Thịt", description: null, dishIngredientEntries: [] },
      ingredients: [
        {
          ingredient: {
            Supplier: { id: "supplier-snapshot", name: "NCC đã chọn" },
          },
        },
      ],
    },
    {
      schoolMeal: { code: "MEAL_3" },
      Dish: { name: "Sữa", description: null, dishIngredientEntries: [] },
      ingredients: [],
    },
  ] as never;
  let selectedGrades: string[] | undefined;
  const repository = {
    connect: () => Promise.resolve(transactionDatabase(board)),
    findWeekDetails: () => Promise.resolve([menu]),
    listSubmittedWeeks: submittedWeek,
    academicYears: () => Promise.resolve([]),
    findRegisteredPortions: (
      requestedSchoolId: string,
      gradeIds?: string[],
    ) => {
      assert.equal(requestedSchoolId, schoolId);
      selectedGrades = gradeIds;
      return Promise.resolve(0);
    },
  } as unknown as MenuApprovalRepository;
  const [detail] = (
    await createMenuApprovalService(repository).getWeek({}, board)
  ).menus;
  assert.deepEqual(detail.optionalMealIds, [breakfast.id]);
  assert.deepEqual(selectedGrades, ["grade-one"]);
  assert.equal(detail.summary.audience, "Khối 1");
  assert.equal(detail.summary.supplier, "1 nhà cung cấp");
  assert.equal(detail.days[0].lunch[0].supplier, "NCC đã chọn");
  assert.deepEqual(
    detail.days[0].lunch.map((dish) => dish.name),
    ["Thịt"],
  );
  assert.deepEqual(
    detail.days[0].meals.map(({ mealType, mealName, dishes }) => ({
      mealType,
      mealName,
      dishNames: dishes.map((dish) => dish.name),
    })),
    [
      { mealType: "MEAL_3", mealName: "Bữa sáng", dishNames: ["Sữa"] },
      { mealType: "LUNCH", mealName: "Bữa trưa", dishNames: ["Thịt"] },
    ],
  );
});

void test("approval week is restricted to the school management board", async () => {
  let reads = 0;
  const repository = {
    connect: () => Promise.resolve(transactionDatabase(board)),
    findWeekDetails: () => {
      reads += 1;
      return Promise.resolve([detailRow()]);
    },
    findRegisteredPortions: () => Promise.resolve(0),
    listSubmittedWeeks: submittedWeek,
    findForDecision: () => Promise.resolve(null),
    academicYears: () => Promise.resolve([]),
    createReview: () => Promise.reject(new Error("not used")),
    updateAllDays: () => Promise.reject(new Error("not used")),
    updateWeek: () => Promise.reject(new Error("not used")),
  } satisfies MenuApprovalRepository;
  const service = createMenuApprovalService(repository);
  await assert.rejects(
    service.getWeek(
      {},
      {
        ...board,
        role: ROLES.SCHOOL_ADMINISTRATION,
      },
    ),
    (error: unknown) => error instanceof HttpError && error.statusCode === 403,
  );
  assert.equal(reads, 0);
});

void test("BE từ chối lập thực đơn vào ngày nghỉ đã cấu hình", () => {
  const years = [
    {
      startDate: new Date("2026-09-07T00:00:00Z"),
      endDate: new Date("2027-05-28T00:00:00Z"),
      holidays: [
        { date: "2026-11-20", reason: "Ngày Nhà giáo Việt Nam" },
        { startDate: "2027-02-08", endDate: "2027-02-12", reason: "Tết" },
      ],
    },
  ];
  const day = (iso: string) => ({ menuDate: new Date(`${iso}T00:00:00Z`) });
  assert.doesNotThrow(() =>
    assertNoHolidayMenuDays([day("2026-11-16"), day("2026-11-19")], years),
  );
  assert.throws(
    () =>
      assertNoHolidayMenuDays([day("2026-11-19"), day("2026-11-20")], years),
    (error: unknown) =>
      error instanceof HttpError &&
      error.statusCode === 422 &&
      error.message.includes("20/11/2026 (Ngày Nhà giáo Việt Nam)"),
  );
  assert.throws(
    () => assertNoHolidayMenuDays([day("2027-02-10")], years),
    HttpError,
  );
});

void test("không lập hoặc đổi món cho ngày đã qua, không lập ngoài năm học", () => {
  const years = [
    {
      startDate: new Date("2026-09-07T00:00:00Z"),
      endDate: new Date("2027-05-28T00:00:00Z"),
      holidays: [],
    },
  ];
  const today = "2026-11-18";
  const day = (iso: string, dishIds: string[]) => ({
    menuDate: new Date(`${iso}T00:00:00Z`),
    meals: [
      { mealType: "LUNCH", dishes: dishIds.map((dishId) => ({ dishId })) },
    ],
  });
  const stored = [
    {
      menuDate: new Date("2026-11-16T00:00:00Z"),
      menuDayDishes: [{ mealType: "LUNCH", dishId: "rice" }],
    },
  ];
  const rejects = (fn: () => void, pattern: RegExp) =>
    assert.throws(
      fn,
      (error: unknown) =>
        error instanceof HttpError &&
        error.statusCode === 422 &&
        pattern.test(error.message),
    );
  // Tuần hiện tại: gửi lại thứ Hai (đã qua) y nguyên và sửa thứ Năm là hợp lệ.
  assert.doesNotThrow(() =>
    assertMenuDaysEditable(
      [day("2026-11-16", ["rice"]), day("2026-11-19", ["soup"])],
      stored,
      years,
      today,
    ),
  );
  rejects(
    () =>
      assertMenuDaysEditable(
        [day("2026-11-17", ["rice"])],
        stored,
        years,
        today,
      ),
    /Không lập thực đơn cho ngày đã qua: 17\/11\/2026/,
  );
  rejects(
    () =>
      assertMenuDaysEditable(
        [day("2026-11-16", ["fish"])],
        stored,
        years,
        today,
      ),
    /Không sửa thực đơn của ngày đã qua: 16\/11\/2026/,
  );
  rejects(
    () =>
      assertMenuDaysEditable([day("2027-06-07", ["rice"])], [], years, today),
    /ngoài năm học: 07\/06\/2027/,
  );
});

void test("thực đơn tuần phải tạo và gửi duyệt trước hết Chủ nhật trước tuần đó", () => {
  const week = new Date("2026-11-23T00:00:00Z");
  // Đến hết Chủ nhật 22/11 vẫn được tạo, sửa, gửi duyệt.
  assert.doesNotThrow(() => assertMenuWeekOpen(week, "2026-11-22", false));
  // Từ thứ Hai 23/11 tuần bị khóa.
  assert.throws(
    () => assertMenuWeekOpen(week, "2026-11-23", false),
    (error: unknown) =>
      error instanceof HttpError &&
      error.statusCode === 422 &&
      error.message ===
        "Đã quá hạn lập và gửi duyệt thực đơn tuần 23/11/2026–27/11/2026 (hạn chót hết Chủ nhật 22/11/2026)",
  );
  // BGH đã yêu cầu sửa thì vẫn được sửa và gửi lại trong tuần.
  assert.doesNotThrow(() => assertMenuWeekOpen(week, "2026-11-25", true));
  // week-schedule trả hạn chót và trạng thái khóa cho FE.
  assert.deepEqual(menuWeekLock(week, "2026-11-22", false), {
    deadline: "2026-11-22",
    locked: false,
    reason: null,
  });
  assert.equal(menuWeekLock(week, "2026-11-24", false).locked, true);
  assert.equal(menuWeekLock(week, "2026-11-24", true).locked, false);
});

void test("approval week returns every submitted grade menu of the week in one call", async () => {
  const gradeRow = (id: string, gradeId: string, name: string) =>
    ({
      ...detailRow(),
      id,
      isSchoolWide: false,
      grades: [{ gradeId, grade: { name } }],
    }) as unknown as ApprovalDetailRow;
  let requestedWeek: string | undefined;
  const portionScopes: string[][] = [];
  const repository = {
    connect: () => Promise.resolve(transactionDatabase(board)),
    findWeekDetails: (
      scope: Prisma.WeeklyMenuWhereInput,
      weekStartDate: Date,
    ) => {
      assert.deepEqual(scope, { schoolId });
      requestedWeek = weekStartDate.toISOString().slice(0, 10);
      return Promise.resolve([
        gradeRow("00000000-0000-4000-8000-0000000000e2", "g10", "Khối 10"),
        gradeRow("00000000-0000-4000-8000-0000000000e1", "g2", "Khối 2"),
      ]);
    },
    listSubmittedWeeks: () =>
      Promise.resolve([
        {
          weekStartDate: new Date("2026-11-09T00:00:00.000Z"),
          status: "APPROVED" as const,
          count: 1,
        },
        {
          weekStartDate: new Date("2026-11-02T00:00:00.000Z"),
          status: "PENDING_APPROVAL" as const,
          count: 2,
        },
      ]),
    findRegisteredPortions: (_schoolId: string, gradeIds: string[] = []) => {
      portionScopes.push(gradeIds);
      return Promise.resolve(0);
    },
    findForDecision: () => Promise.resolve(null),
    academicYears: () =>
      Promise.resolve([
        {
          startDate: new Date("2026-09-07T00:00:00.000Z"),
          endDate: new Date("2027-05-28T00:00:00.000Z"),
          holidays: [],
        },
      ]),
    createReview: () => Promise.reject(new Error("not used")),
    updateAllDays: () => Promise.reject(new Error("not used")),
    updateWeek: () => Promise.reject(new Error("not used")),
  } satisfies MenuApprovalRepository;
  const service = createMenuApprovalService(repository);

  // Không truyền ngày: chọn tuần còn chờ duyệt mới nhất
  const week = await service.getWeek({}, board);
  assert.equal(requestedWeek, "2026-11-02");
  assert.equal(week.weekEndDate, "2026-11-06");
  assert.equal(week.weekNumber, 9);
  assert.deepEqual(
    week.weeks.map((item) => [
      item.weekStartDate,
      item.weekNumber,
      item.total,
      item.pending,
    ]),
    [
      ["2026-11-09", 10, 1, 0],
      ["2026-11-02", 9, 2, 2],
    ],
  );
  assert.deepEqual(
    week.menus.map((menu) => menu.grades.map((grade) => grade.name)),
    [["Khối 2"], ["Khối 10"]],
  );
  assert.deepEqual(portionScopes.sort(), [["g10"], ["g2"]]);

  // Ngày bất kỳ trong tuần (thứ Sáu) được quy về thứ Hai
  await service.getWeek({ date: new Date("2026-11-13T00:00:00.000Z") }, board);
  assert.equal(requestedWeek, "2026-11-09");
});

void test("approval week is empty when nothing has been submitted", async () => {
  const repository = {
    connect: () => Promise.reject(new Error("not used")),
    findWeekDetails: () => Promise.reject(new Error("not used")),
    listSubmittedWeeks: () => Promise.resolve([]),
    findRegisteredPortions: () => Promise.resolve(0),
    findForDecision: () => Promise.resolve(null),
    academicYears: () => Promise.resolve([]),
    createReview: () => Promise.reject(new Error("not used")),
    updateAllDays: () => Promise.reject(new Error("not used")),
    updateWeek: () => Promise.reject(new Error("not used")),
  } satisfies MenuApprovalRepository;
  const week = await createMenuApprovalService(repository).getWeek({}, board);
  assert.equal(week.weekStartDate, null);
  assert.deepEqual(week.menus, []);
});
