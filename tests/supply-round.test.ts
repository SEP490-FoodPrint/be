import assert from "node:assert/strict";
import { test } from "node:test";
import { ROLES } from "../src/constants/roles";
import { Prisma, type PrismaClient } from "../src/generated/prisma/client";
import { currentAcademicYear } from "../src/modules/class/academic-year";
import { readRunningMealDay } from "../src/modules/class/class-meal-lock";
import { applyWaitingWasteRates } from "../src/modules/waste-rate-request/waste-rate-apply";
import type { WasteRateRequestRepository } from "../src/modules/waste-rate-request/waste-rate-request.repository";
import { createIngredientService } from "../src/modules/ingredient/ingredient.service";
import { createMealAttendanceService } from "../src/modules/meal-attendance/meal-attendance.service";
import { createOrganizationService } from "../src/modules/organization/organization.service";
import { createSchoolAcademicYearService } from "../src/modules/school-academic-year/school-academic-year.service";
import {
  planCookingBatches,
  reserveMealSeasonings,
} from "../src/modules/kitchen/kitchen.service";
import { computeFreshDemand } from "../src/modules/supply-order/fresh-demand.service";
import {
  dishWaiting,
  isRoundActionable,
  isRoundPast,
  nextPreparationStage,
  requestWaitingStage,
  supplyRoundService,
} from "../src/modules/supply-round/supply-round.service";
import {
  createRoundNotifier,
  recipientsWithPermission,
  supplierStageNotices,
} from "../src/modules/supply-round/supply-round-notification";
import { newRoundEvents } from "../src/modules/supply-round/round-events";
import { roundSampleRepository } from "../src/modules/supply-round/supply-round.repository";
import {
  TOP_UP_APPROVED_STATUSES,
  TOP_UP_PREVIEW_STATUSES,
  incomingLotWhere,
  topUpLineWhere,
} from "../src/modules/supply-round/top-up";
import {
  applyBatchSample,
  round1Deficit,
  roundDishRecipeLines,
} from "../src/modules/supply-round/round-dish-planning";
import { splitLotByDemand } from "../src/modules/kitchen/lot-batch-planner";
import {
  roundApprovalSchema,
  roundQuerySchema,
  validateRoundInput,
} from "../src/modules/supply-round/supply-round.validation";
import type { AuthPrincipal } from "../src/types/auth";
import { HttpError } from "../src/utils/http-error";
import {
  formatDateDMY,
  isoDateOnly,
  vietnamToday,
} from "../src/utils/date-time";
import { measurementUnitMock } from "./helpers/measurement-unit-mock";

void test("TC19-30 điểm danh đợt giao dùng thứ tự bữa của trường", async () => {
  const schoolId = "school-1";
  let reads = 0;
  const portions = [
    { mealType: "LUNCH", schoolMeal: { code: "MEAL_3" }, totalPortions: 8 },
    { mealType: "LUNCH", schoolMeal: { code: "LUNCH" }, totalPortions: 12 },
  ];
  const tx = {
    schoolMeal: {
      findMany: ({ where }: Prisma.SchoolMealFindManyArgs) => {
        reads++;
        assert.deepEqual(where, { schoolId });
        return Promise.resolve([
          { code: "LUNCH", sortOrder: 20 },
          { code: "MEAL_3", sortOrder: 10 },
        ]);
      },
    },
    class: {
      findMany: () =>
        Promise.resolve([
          { name: "1A", gradeId: "grade-1", dailyMealPortions: portions },
        ]),
    },
    weeklyMenu: {
      findMany: () =>
        Promise.resolve([
          {
            isSchoolWide: true,
            grades: [],
            menuDays: [{ menuDayDishes: portions }],
          },
        ]),
    },
  } as unknown as Prisma.TransactionClient;
  const summary = await roundSampleRepository.attendanceByMeal(
    tx,
    schoolId,
    new Date("2026-11-25"),
  );
  assert.equal(reads, 1);
  assert.deepEqual([...summary.actualByMeal.keys()], ["MEAL_3", "LUNCH"]);
  assert.equal(summary.actualByMeal.get("MEAL_3")?.get("grade-1"), 8);
  assert.deepEqual(summary.pending, []);
});

const BOX_UNIT_ID = "20000000-0000-4000-8000-000000000001";
const board: AuthPrincipal = {
  id: "00000000-0000-4000-8000-0000000000b1",
  username: "school_bgh",
  fullName: "BGH",
  roleId: "role",
  role: ROLES.SCHOOL_MANAGEMENT_BOARD,
  orgType: "SCHOOL",
  schoolId: "10000000-0000-4000-8000-000000000001",
  supplierId: null,
  communeFoodSafetyUnitId: null,
  permissions: ["cooking_plan.view", "cooking_plan.approve"],
};
const hasStatus = (status: number) => (error: unknown) =>
  error instanceof HttpError && error.statusCode === status;

type PipelineStage =
  | "empty"
  | "open"
  | "served"
  | "dry"
  | "dry-round"
  | "lunch-only"
  | "two-served"
  | "past"
  | "pending-menu"
  | "two-schools";

function pipelineFixture(stage: PipelineStage, existingSampleCount?: string) {
  const today = vietnamToday();
  const day = new Date(
    today.getTime() + (stage === "past" ? -1 : 1) * 86400000,
  );
  const dry = stage === "dry" || stage === "dry-round";
  const dayKey = isoDateOnly(day);
  const schoolId = board.schoolId!;
  const otherSchoolId = "10000000-0000-4000-8000-000000000003";
  const supplierId = "10000000-0000-4000-8000-000000000002";
  const admin = {
    ...board,
    permissions: [
      "school_cooking_mode.manage",
      "school_sample_policy.manage",
      "ingredient_waste_rate.manage",
      "school_academic_year.manage",
    ],
  };
  const teacher = {
    ...board,
    role: ROLES.HOMEROOM_TEACHER,
    permissions: ["daily_meal_portion.update"],
  };
  const supplier = {
    ...board,
    role: ROLES.INGREDIENT_SUPPLIER_ADMIN,
    schoolId: null,
    supplierId,
    orgType: "SUPPLIER",
    permissions: ["ingredient.manage"],
  } satisfies AuthPrincipal;
  const mealTypes =
    stage === "lunch-only" || stage === "two-served"
      ? ["LUNCH", "AFTERNOON"]
      : ["LUNCH"];
  const portions = mealTypes.map((mealType) => ({
    mealType,
    schoolMeal: { code: mealType },
    status: "FINALIZED",
    totalPortions: 30,
    MealAllocation: {
      status:
        stage === "served" ||
        stage === "two-served" ||
        (stage === "lunch-only" && mealType === "LUNCH")
          ? mealType === "LUNCH"
            ? "DISTRIBUTED"
            : "FINALIZED"
          : "PLANNED",
    },
  }));
  const entry = {
    id: "entry",
    ingredientId: "ingredient",
    handlingType: dry ? "DRY_STOCK" : "DIRECT_USE",
    wasteRate: new Prisma.Decimal("0.1"),
    Ingredient: { name: "Gạo", defaultUnit: "kg" },
  };
  const ingredient = {
    id: entry.ingredientId,
    supplierId,
    name: entry.Ingredient.name,
    defaultUnit: "kg",
    status: "ACTIVE",
    imageDescription: [],
    createdAt: today,
    updatedAt: today,
  };
  const calendar = {
    id: "calendar",
    schoolId,
    academicYear: currentAcademicYear(day),
    startDate: new Date(day.getTime() - 86400000),
    endDate: new Date(day.getTime() + 86400000),
    createdAt: today,
    updatedAt: today,
    holidays: [],
  };
  let writes = 0;
  const save = <T>(row: T) => {
    writes++;
    return Promise.resolve(row);
  };
  // TASK-35: mức đếm lưu theo từng đơn vị; fixture chỉ có đơn vị "hộp".
  const countRow = (quantity: string) => ({
    measurementUnitId: BOX_UNIT_ID,
    sampleQuantity: new Prisma.Decimal(quantity),
    measurementUnit: { symbol: "hộp" },
  });
  let currentSamplePolicy: {
    sampleGrams: Prisma.Decimal;
    sampleMilliliters: Prisma.Decimal;
    countUnits: ReturnType<typeof countRow>[];
    updatedAt: Date;
    updatedByUser: { fullName: string };
  } | null =
    existingSampleCount === undefined
      ? null
      : {
          sampleGrams: new Prisma.Decimal(100),
          sampleMilliliters: new Prisma.Decimal(150),
          countUnits: [countRow(existingSampleCount)],
          updatedAt: today,
          updatedByUser: { fullName: board.fullName },
        };
  const noRows = () => Promise.resolve([]);
  const zero = () => Promise.resolve(0);
  const group = {
    id: "regular",
    isDefault: true,
    avoidances: [],
    dishes: [
      { dishId: "dish", menuDayDish: { ingredients: [], Dish: { schoolId } } },
    ],
  };
  const tx = {
    $queryRaw: noRows,
    school: {
      findUnique: () => Promise.resolve({ status: "ACTIVE" }),
      findUniqueOrThrow: () => Promise.resolve({ cookingMode: "COMBINE_LOTS" }),
      update: ({ data }: Prisma.SchoolUpdateArgs) => save(data),
    },
    schoolSamplePolicy: {
      findUnique: () => Promise.resolve(currentSamplePolicy),
      findUniqueOrThrow: () => Promise.resolve(currentSamplePolicy),
      upsert: ({ create, update }: Prisma.SchoolSamplePolicyUpsertArgs) => {
        const values = (currentSamplePolicy ? update : create) as {
          sampleGrams: string;
          sampleMilliliters: string;
        };
        currentSamplePolicy = {
          countUnits: currentSamplePolicy?.countUnits ?? [],
          sampleGrams: new Prisma.Decimal(values.sampleGrams),
          sampleMilliliters: new Prisma.Decimal(values.sampleMilliliters),
          updatedAt: today,
          updatedByUser: { fullName: board.fullName },
        };
        return save({ schoolId });
      },
    },
    schoolSampleCountUnitPolicy: {
      upsert: ({ create }: { create: { sampleQuantity: string } }) => {
        if (currentSamplePolicy)
          currentSamplePolicy.countUnits = [countRow(create.sampleQuantity)];
        return save({});
      },
    },
    measurementUnit: {
      findMany: ({ where }: { where: { id?: { in: string[] } } }) =>
        Promise.resolve(
          (where.id?.in ?? [BOX_UNIT_ID])
            .filter((id) => id === BOX_UNIT_ID)
            .map((id) => ({ id, symbol: "hộp", name: "Hộp" })),
        ),
    },
    ingredientEntry: {
      findFirst: () => Promise.resolve(entry),
      update: ({ data }: { data: { wasteRate: string } }) =>
        save({ ...entry, wasteRate: new Prisma.Decimal(data.wasteRate) }),
    },
    ingredient: {
      findFirst: () => Promise.resolve(ingredient),
      updateMany: ({ data }: Prisma.IngredientUpdateManyArgs) => {
        Object.assign(ingredient, data);
        return save({ count: 1 });
      },
    },
    supplier: { findUnique: () => Promise.resolve({ status: "ACTIVE" }) },
    measurementUnitAlias: measurementUnitMock,
    schoolAcademicYear: {
      findFirst: () => Promise.resolve(calendar),
      findMany: () => Promise.resolve([calendar]),
      update: ({ data }: Prisma.SchoolAcademicYearUpdateArgs) =>
        save({ ...calendar, ...data }),
    },
    supplyRequest: {
      findMany: ({ where }: Prisma.SupplyRequestFindManyArgs) => {
        assert.deepEqual(where?.status, { notIn: ["DRAFT", "CANCELLED"] });
        assert.deepEqual(where?.requestedDeliveryDate, { gte: today });
        if (stage === "two-schools") {
          assert.equal(where?.schoolId, undefined);
          return Promise.resolve([
            { schoolId: otherSchoolId, requestedDeliveryDate: day },
            { schoolId, requestedDeliveryDate: day },
          ]);
        }
        return Promise.resolve(
          dry ||
            stage === "empty" ||
            stage === "past" ||
            stage === "pending-menu"
            ? []
            : [{ schoolId, requestedDeliveryDate: day }],
        );
      },
      findFirst: ({ where }: Prisma.SupplyRequestFindFirstArgs) => {
        assert.deepEqual(where, {
          schoolId,
          orderType: "DIRECT_USE",
          batchNo: 2,
          status: { notIn: ["DRAFT", "CANCELLED"] },
          requestedDeliveryDate: day,
        });
        return Promise.resolve(
          stage === "empty" ? null : { id: "round-2-order" },
        );
      },
    },
    delivery: { findMany: noRows },
    supplyRound: {
      findMany: ({ where }: Prisma.SupplyRoundFindManyArgs) => {
        assert.deepEqual(where?.status, { notIn: ["CLOSED", "NOT_NEEDED"] });
        return Promise.resolve(
          stage === "dry-round" ? [{ deliveryDate: day }] : [],
        );
      },
    },
    menuDay: {
      findFirst: ({ where }: Prisma.MenuDayFindFirstArgs) => {
        if (where?.id) return Promise.resolve({ approvalStatus: "APPROVED" });
        assert.deepEqual(where?.approvalStatus, {
          in: ["PENDING_APPROVAL", "APPROVED"],
        });
        return Promise.resolve(
          stage === "pending-menu" ? { menuDate: day } : null,
        );
      },
      findMany: ({ where }: Prisma.MenuDayFindManyArgs) => {
        if (stage !== "two-schools")
          assert.deepEqual(where?.WeeklyMenu, { schoolId });
        if (where?.cookingBatches) {
          assert.deepEqual(where.cookingBatches.some?.status, {
            notIn: ["COMPLETED", "CONFIRMED", "CANCELLED"],
          });
          return Promise.resolve(stage === "dry" ? [{ menuDate: day }] : []);
        }
        assert.deepEqual(where?.menuDate, day);
        return Promise.resolve([
          {
            WeeklyMenu: { isSchoolWide: true, grades: [] },
            menuDayDishes: mealTypes.map((mealType) => ({
              mealType,
              schoolMeal: { code: mealType },
            })),
          },
        ]);
      },
    },
    class: {
      findMany: ({ where }: Prisma.ClassFindManyArgs) => {
        if (stage === "two-schools" && where?.schoolId === otherSchoolId)
          return Promise.resolve([
            {
              gradeId: null,
              dailyMealPortions: portions.map((portion) => ({
                ...portion,
                MealAllocation: { status: "DISTRIBUTED" },
              })),
            },
          ]);
        assert.equal(where?.schoolId, schoolId);
        return Promise.resolve([
          { gradeId: null, dailyMealPortions: portions },
        ]);
      },
    },
    dailyMealPortion: {
      findFirst: () =>
        Promise.resolve({
          classId: "class",
          mealType: "LUNCH",
          schoolMeal: { code: "LUNCH" },
          mealDate: day,
          status: "FINALIZED",
          totalPortions: 30,
          portionGroups: [],
          dailyAllergyPortions: [],
        }),
    },
    classHomeroomAssignment: {
      findFirst: () => Promise.resolve({ id: "assignment" }),
    },
    menuMealPortionGroup: { findMany: () => Promise.resolve([group]) },
    menuDayDish: { findMany: () => Promise.resolve([{ dishId: "dish" }]) },
    menuMealSeasoning: { findMany: noRows },
    // TASK-28: truy vấn liên kết với trường khi ẩn nguyên liệu (A5).
    supplierContractItem: { findMany: noRows },
    dishIngredientEntry: { findMany: noRows },
    classAllergy: { findMany: noRows },
    cookingBatch: { count: zero },
    menuMealSeasoningLot: { count: zero },
    mealAllocation: { count: zero },
    dailyMealPortionGroup: { upsert: () => save({}), findMany: noRows },
  };
  const connect = (actor: AuthPrincipal) => () =>
    Promise.resolve({
      $transaction: (run: (tx: Prisma.TransactionClient) => Promise<unknown>) =>
        run({
          ...tx,
          user: {
            findUnique: () =>
              Promise.resolve({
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
              }),
          },
        } as unknown as Prisma.TransactionClient),
    } as unknown as PrismaClient);
  const organization = createOrganizationService(undefined, connect(admin));
  const ingredients = createIngredientService(undefined, connect(supplier));
  const calendarService = createSchoolAcademicYearService(
    undefined,
    connect(admin),
  );
  return {
    day,
    entry,
    classLock: () =>
      readRunningMealDay(
        tx as unknown as Prisma.TransactionClient,
        schoolId,
        calendar.academicYear,
        today,
      ),
    writes: () => writes,
    locked: (error: unknown) =>
      error instanceof HttpError &&
      error.statusCode === 409 &&
      error.message.includes(formatDateDMY(day)),
    A1: () =>
      organization.updateCookingMode({ cookingMode: "SEPARATE_BY_LOT" }, admin),
    A2: () =>
      organization.updateSamplePolicy(
        { sampleGrams: "120", sampleMilliliters: "150" },
        admin,
      ),
    updateCountPolicy: (quantity?: string, unitId = BOX_UNIT_ID) =>
      organization.updateSamplePolicy(
        {
          sampleGrams: "100",
          sampleMilliliters: "150",
          ...(quantity === undefined
            ? {}
            : { countUnits: [{ unitId, quantity }] }),
        },
        admin,
      ),
    // TASK-30: tỷ lệ hao hụt chỉ đổi khi áp dụng đề xuất đã duyệt; nguyên liệu khoá thì dòng chờ.
    A3: async () => {
      const result = await applyWaitingWasteRates(
        tx as unknown as Prisma.TransactionClient,
        schoolId,
        admin,
        {
          audit: { record: () => Promise.resolve() },
          repository: {
            waitingItems: () =>
              Promise.resolve([
                {
                  id: "item",
                  requestId: "request",
                  ingredientEntryId: entry.id,
                  oldRate: entry.wasteRate,
                  newRate: new Prisma.Decimal("0.2"),
                  IngredientEntry: {
                    id: entry.id,
                    status: "ACTIVE",
                    wasteRate: entry.wasteRate,
                    Ingredient: { name: "Thịt" },
                  },
                },
              ]),
            setWasteRate: (
              db: Prisma.TransactionClient,
              id: string,
              wasteRate: Prisma.Decimal,
            ) =>
              db.ingredientEntry.update({ where: { id }, data: { wasteRate } }),
            markApplied: () => Promise.resolve(),
            markSuperseded: () => Promise.resolve(),
          } as unknown as WasteRateRequestRepository,
        },
      );
      if (result.waiting.length)
        throw new HttpError(
          409,
          `Khoá đến ngày ${result.waiting[0].lockedDay}`,
        );
    },
    A5: () =>
      ingredients.changeStatus(
        { ingredientId: ingredient.id },
        { status: "INACTIVE" },
        supplier,
      ),
    A5Unit: () =>
      ingredients.update(
        { ingredientId: ingredient.id },
        { defaultUnit: "g" },
        supplier,
      ),
    A6: () =>
      createMealAttendanceService(
        undefined,
        connect(teacher),
      ).savePortionGroups(
        "daily",
        {
          menuDayId: "menu",
          groups: [{ portionGroupId: group.id, portionCount: 30 }],
        },
        teacher,
      ),
    B2: () =>
      calendarService.update(
        calendar.id,
        {
          startDate: isoDateOnly(calendar.startDate),
          endDate: isoDateOnly(calendar.endDate),
          holidays: [
            { startDate: dayKey, endDate: dayKey, reason: "Ngày nghỉ" },
          ],
        },
        admin,
      ),
    B2Range: () =>
      calendarService.update(
        calendar.id,
        {
          startDate: isoDateOnly(calendar.endDate),
          endDate: isoDateOnly(calendar.endDate),
          holidays: [],
        },
        admin,
      ),
  };
}

const pipelinePoints = [
  "A1",
  "A2",
  "A3",
  "A5",
  "A5Unit",
  "A6",
  "B2",
  "B2Range",
] as const;

void test("TC6: omitting the count policy preserves the stored value and count-only changes respect the pipeline lock", async () => {
  const boxQuantity = (policy: { countUnits: { quantity: string }[] }) =>
    policy.countUnits[0]?.quantity;
  const open = pipelineFixture("open", "2.5");
  await assert.rejects(() => open.updateCountPolicy("0.5"), open.locked);
  assert.equal(open.writes(), 0);
  assert.equal(boxQuantity(await open.updateCountPolicy()), "2.5");
  assert.equal(boxQuantity(await open.updateCountPolicy("2.5")), "2.5");

  const empty = pipelineFixture("empty");
  assert.equal(boxQuantity(await empty.updateCountPolicy()), "1");
  const updated = await empty.updateCountPolicy("0.5");
  assert.equal(boxQuantity(updated), "0.5");
  assert.deepEqual(updated.warnings, [
    "Thấp hơn 1 đơn vị (nguyên một quả/hộp/cái): hộp",
  ]);
  await assert.rejects(
    () => empty.updateCountPolicy("2", "20000000-0000-4000-8000-0000000000ff"),
    (error: unknown) =>
      error instanceof HttpError &&
      error.statusCode === 400 &&
      error.message === "Đơn vị không thuộc nhóm đơn vị đếm",
  );
});

void test("recalculating a legacy g batch uses its stored ratio and still rounds count lines up", async () => {
  const sampleRatio = new Prisma.Decimal("0.5");
  const sampleQuantity = new Prisma.Decimal(100);
  const snapshot = { sampleRatio, sampleQuantity, sampleUnit: "g" };
  const tx = {
    cookingBatch: {
      findUniqueOrThrow: ({
        select,
      }: Prisma.CookingBatchFindUniqueOrThrowArgs) => {
        assert.ok(typeof select?.dishes === "object");
        assert.equal(select.dishes.select?.sampleUnit, true);
        return Promise.resolve({
          status: "ROUND1_APPROVED",
          schoolMeal: { code: "LUNCH" },
          dishes: [
            {
              ...snapshot,
              dishId: "dish",
              Dish: {
                standardUnit: "cái",
                dishIngredientEntries: [
                  {
                    ingredientEntryId: "entry",
                    ingredientRole: "MAIN",
                    requiredQuantity: new Prisma.Decimal(1),
                    unit: "cái",
                    IngredientEntry: {
                      Ingredient: { name: "Bánh mì" },
                      handlingType: "DIRECT_USE",
                      wasteRate: new Prisma.Decimal(0),
                    },
                  },
                ],
              },
            },
          ],
          cookingBatchLots: [
            {
              dishId: "dish",
              ingredientLotId: "lot",
              quantityUsed: new Prisma.Decimal(10),
              unit: "cái",
              IngredientLot: { DeliveryItem: { ingredientEntryId: "entry" } },
            },
          ],
        });
      },
    },
    menuMealSeasoning: { findMany: () => Promise.resolve([]) },
    $queryRaw: (sql: TemplateStringsArray, aliases: Prisma.Sql) => {
      assert.match(sql.join("?"), /FROM foodprint\.measurement_unit_aliases/);
      assert.deepEqual(aliases.values, ["g"]);
      return Promise.resolve([{ alias: "g", group: "MASS" }]);
    },
    cookingBatchLot: {
      update: ({ data }: Prisma.CookingBatchLotUpdateArgs) => {
        assert.deepEqual(data, {
          quantityUsed: { decrement: new Prisma.Decimal(1) },
          sampleQuantity: { increment: new Prisma.Decimal(1) },
        });
        return Promise.resolve({});
      },
    },
  };
  const cut = await applyBatchSample(
    tx as unknown as Prisma.TransactionClient,
    "batch",
    "school",
    { fresh: "CUT", stock: "CUT" },
  );
  assert.equal(cut.get("entry")?.quantity.toString(), "1");
});

// specs/supply-round-qa-fixes FR-B004: mỗi nguồn cung trong mẻ một mẫu; hai lô khác nguồn lưu hai mẫu,
// hai lô cùng nguồn (vd. Đợt 1 và Đợt 2) chung một mẫu.
void test("mẻ có hai lô của cùng nguyên liệu: khác nguồn hai mẫu, cùng nguồn một mẫu", async () => {
  const batchWithLots = (
    status: string,
    facilities: (string | null)[] = [null, null],
  ) => ({
    status: "ROUND1_APPROVED",
    schoolMeal: { code: "LUNCH" },
    dishes: [
      {
        dishId: "dish",
        sampleRatio: new Prisma.Decimal("0.5"),
        sampleQuantity: new Prisma.Decimal(100),
        sampleUnit: null,
        Dish: {
          dishIngredientEntries: [
            {
              ingredientEntryId: "pork",
              ingredientRole: "MAIN",
              requiredQuantity: new Prisma.Decimal(300),
              unit: "g",
              IngredientEntry: {
                Ingredient: { name: "Thịt lợn" },
                handlingType: "DIRECT_USE",
                wasteRate: new Prisma.Decimal(0),
              },
            },
          ],
        },
      },
    ],
    cookingBatchLots: ["farm-a", "farm-b"].map((lot, index) => ({
      dishId: "dish",
      ingredientLotId: lot,
      quantityUsed: new Prisma.Decimal(5),
      unit: "kg",
      IngredientLot: {
        status,
        sourceFacilityId: facilities[index],
        DeliveryItem: {
          ingredientEntryId: "pork",
          sourceFacilityId: facilities[index],
        },
      },
    })),
  });
  const run = async (
    status: string,
    policy: { fresh: "CUT" | "TOP_UP"; stock: "CUT" | "STOCK" },
    facilities?: (string | null)[],
  ) => {
    const updates: { lot: string; data: unknown }[] = [];
    const tx = {
      cookingBatch: {
        findUniqueOrThrow: () =>
          Promise.resolve(batchWithLots(status, facilities)),
      },
      menuMealSeasoning: { findMany: () => Promise.resolve([]) },
      cookingBatchLot: {
        update: ({ where, data }: Prisma.CookingBatchLotUpdateArgs) => {
          updates.push({
            lot: where.cookingBatchId_dishId_ingredientLotId!.ingredientLotId,
            data,
          });
          return Promise.resolve({});
        },
      },
    };
    const cut = await applyBatchSample(
      tx as unknown as Prisma.TransactionClient,
      "batch",
      "school",
      policy,
    );
    return { updates, cut };
  };
  // Mẫu 0,15 kg (300 g × 0,5). Hai lô khác nguồn (không khai cơ sở = nguồn riêng): cắt trên cả hai lô.
  const cutting = await run("RECEIVED", { fresh: "CUT", stock: "CUT" });
  assert.deepEqual(
    cutting.updates.map(({ lot }) => lot),
    ["farm-a", "farm-b"],
  );
  assert.equal(cutting.cut.get("pork")?.quantity.toString(), "0.3");
  // NCC lấy thêm mẫu trên từng lô đang chờ giao.
  const topUp = await run("BLOCKED", { fresh: "TOP_UP", stock: "STOCK" });
  assert.deepEqual(topUp.updates, [
    {
      lot: "farm-a",
      data: { sampleQuantity: { increment: new Prisma.Decimal("0.15") } },
    },
    {
      lot: "farm-b",
      data: { sampleQuantity: { increment: new Prisma.Decimal("0.15") } },
    },
  ]);
  // Hai lô cùng cơ sở cung ứng (vd. hàng Đợt 1 và Đợt 2 gộp một mẻ): chỉ một mẫu.
  const sameSource = await run("RECEIVED", { fresh: "CUT", stock: "CUT" }, [
    "facility-1",
    "facility-1",
  ]);
  assert.equal(sameSource.updates.length, 1);
  assert.equal(sameSource.cut.get("pork")?.quantity.toString(), "0.15");
  const sameSourceTopUp = await run(
    "BLOCKED",
    { fresh: "TOP_UP", stock: "STOCK" },
    ["facility-1", "facility-1"],
  );
  assert.equal(sameSourceTopUp.updates.length, 1);
});

void test("TCB-5: the active order locks the rate used to plan the cooking batch", async () => {
  const fixture = pipelineFixture("open");
  const { entry } = fixture;
  const quantityPerPortion = new Prisma.Decimal(90);
  const [ordered] = computeFreshDemand({
    batchNo: 1,
    grades: [{ id: "grade", name: "Grade" }],
    planned: new Map([["grade", 80]]),
    savedBatch1: null,
    actual: null,
    menus: [
      {
        id: "menu",
        title: null,
        isSchoolWide: true,
        gradeIds: [],
        dishes: [{ dishId: "dish", dishName: "Dish", mealType: "LUNCH" }],
      },
    ],
    recipes: new Map([
      [
        "dish:grade",
        [
          {
            ingredientEntryId: entry.id,
            ingredientId: entry.ingredientId,
            name: entry.Ingredient.name,
            handlingType: entry.handlingType,
            active: true,
            requiredQuantity: quantityPerPortion.toNumber(),
            wasteRate: entry.wasteRate.toNumber(),
            unit: "g",
            orderUnit: "kg",
            supplierId: "supplier",
            supplierName: "Supplier",
          },
        ],
      ],
    ]),
  }).items;
  assert.equal(ordered.orderQuantity, 4);
  await assert.rejects(fixture.A3(), fixture.locked);
  assert.equal(fixture.writes(), 0);

  const [recipe] = roundDishRecipeLines({
    ingredients: [
      {
        menuDayId: "menu",
        dishId: "dish",
        schoolMealId: "school-lunch",
        ingredientId: entry.ingredientId,
        ingredient: {
          name: entry.Ingredient.name,
          ingredientEntries: [
            {
              ...entry,
              handlingType: "DIRECT_USE",
            },
          ],
        },
        quantityPerPortion,
        unit: "g",
      },
    ],
  });
  assert.equal(recipe.quantityPerPortion.toString(), "100");
  const [batch] = planCookingBatches(
    40,
    "COMBINE_LOTS",
    [
      {
        ...recipe,
        quantityPerPortion: recipe.quantityPerPortion.toString(),
      },
    ],
    [
      {
        id: "lot",
        ingredientEntryId: entry.id,
        availableQuantity: String(ordered.orderQuantity),
        reservedQuantity: "0",
        unit: "kg",
      },
    ],
  );
  assert.equal(batch.lots[0].quantityUsed, "4.000");
});

for (const point of pipelinePoints) {
  for (const stage of [
    "empty",
    "open",
    point === "A6" ? "past" : "served",
  ] as const) {
    void test(`T01 ${point}: ${stage}`, async () => {
      const fixture = pipelineFixture(stage);
      if (stage === "open") {
        await assert.rejects(fixture[point], fixture.locked);
        assert.equal(fixture.writes(), 0);
      } else {
        await fixture[point]();
        assert.equal(fixture.writes(), 1);
      }
    });
  }
}

for (const point of ["A1", "A2", "A3"] as const) {
  void test(`T01 ${point}: đã lập mẻ cho ngày chỉ có đồ khô`, async () => {
    const fixture = pipelineFixture("dry");
    await assert.rejects(fixture[point], fixture.locked);
    assert.equal(fixture.writes(), 0);
    assert.deepEqual(await fixture.classLock(), fixture.day);
  });
}

void test("T01: chỉ có đồ khô và Đợt 1 đang mở", async () => {
  const fixture = pipelineFixture("dry-round");
  await assert.rejects(fixture.A1, fixture.locked);
  await assert.rejects(fixture.A2, fixture.locked);
  assert.deepEqual(await fixture.classLock(), fixture.day);
});

void test("TCA-1: hai bữa, chỉ bữa trưa đã bàn giao", async () => {
  const fixture = pipelineFixture("lunch-only");
  for (const point of pipelinePoints)
    await assert.rejects(fixture[point], fixture.locked);
  assert.equal(fixture.writes(), 0);
});

void test("TCA-2: hai bữa đã bàn giao", async () => {
  const fixture = pipelineFixture("two-served");
  const points = ["A1", "A2", "A3", "A5", "B2", "B2Range"] as const;
  for (const point of points) await fixture[point]();
  assert.equal(await fixture.classLock(), null);
  assert.equal(fixture.writes(), points.length);
});

void test("T01 A5: thực đơn chờ duyệt giữ nguyên đơn vị chuẩn", async () => {
  const fixture = pipelineFixture("pending-menu");
  await assert.rejects(fixture.A5Unit, fixture.locked);
  assert.equal(fixture.writes(), 0);
});

void test("T01 A5: kiểm tra từng trường kể cả khi trùng ngày giao", async () => {
  const fixture = pipelineFixture("two-schools");
  await assert.rejects(
    fixture.A5,
    (error: unknown) =>
      fixture.locked(error) &&
      error instanceof HttpError &&
      !error.message.includes("10000000"),
  );
  assert.equal(fixture.writes(), 0);
});

void test("round two extends shared seasoning once and preserves the retained sample", async () => {
  const decimal = (value: number) => new Prisma.Decimal(value);
  const date = new Date("2026-12-07T00:00:00Z");
  const meal = { menuDayId: "menu", mealType: "LUNCH" } as const;
  const row = {
    id: "reservation",
    ingredientEntryId: "seasoning",
    ingredientLotId: "lot",
    plannedPortions: 32,
    quantityUsed: decimal(32),
    sampleQuantity: decimal(5),
    unit: "g",
    usedAt: null,
  };
  const lot = {
    id: "lot",
    unit: "g",
    availableQuantity: decimal(64),
    DeliveryItem: { ingredientEntryId: "seasoning" },
  };
  let quantityWrites = 0;
  const tx = {
    menuMealSeasoning: {
      findMany: () =>
        Promise.resolve([
          {
            ingredientEntryId: "seasoning",
            ingredientEntry: {
              schoolId: board.schoolId,
              handlingType: "DRY_STOCK",
            },
            quantityPerPortion: decimal(1),
            unit: "g",
          },
        ]),
    },
    dailyAllergyPortion: { findFirst: () => Promise.resolve(null) },
    menuDay: { findUniqueOrThrow: () => Promise.resolve({ menuDate: date }) },
    menuMealSeasoningLot: {
      findMany: () => Promise.resolve([row]),
      updateMany: ({ data }: { data: { plannedPortions: number } }) => {
        row.plannedPortions = data.plannedPortions;
        return Promise.resolve({ count: 1 });
      },
      update: ({
        data,
      }: {
        data: { quantityUsed: { increment: Prisma.Decimal } };
      }) => {
        quantityWrites += 1;
        row.quantityUsed = row.quantityUsed.add(data.quantityUsed.increment);
        return Promise.resolve(row);
      },
    },
    ingredientLot: { findMany: () => Promise.resolve([lot]) },
    cookingBatchLot: { findMany: () => Promise.resolve([]) },
    $queryRawUnsafe: () => Promise.resolve([]),
  } as unknown as Prisma.TransactionClient;
  const reserve = (extend: boolean) =>
    reserveMealSeasonings(
      tx,
      meal,
      board.schoolId!,
      date,
      60,
      "SEPARATE_BY_LOT",
      { extend },
    );

  await assert.rejects(reserve(false), hasStatus(409));
  await assert.rejects(reserve(true), hasStatus(409));
  assert.equal(row.plannedPortions, 32);
  assert.equal(quantityWrites, 0);

  lot.availableQuantity = decimal(65);
  await reserve(true);
  await reserve(true);
  assert.equal(row.plannedPortions, 60);
  assert.equal(row.quantityUsed.toString(), "60");
  assert.equal(row.sampleQuantity.toString(), "5");
  assert.equal(quantityWrites, 1);
});

void test("round batch becomes official only after the last required receipt and stock check", async () => {
  const date = new Date("2026-11-25T00:00:00.000Z");
  let round2Exists = false;
  let received = false;
  let available = new Prisma.Decimal(4);
  let marked = 0;
  const tx = {
    supplyRound: {
      findUnique: ({
        where,
      }: {
        where: { schoolId_deliveryDate_batchNo: { batchNo: number } };
      }) =>
        Promise.resolve(
          where.schoolId_deliveryDate_batchNo.batchNo === 1
            ? { id: "round1", status: "READY" }
            : round2Exists
              ? { id: "round2", status: "NOT_NEEDED" }
              : null,
        ),
    },
    supplyRequest: {
      findMany: () =>
        Promise.resolve([
          { deliveries: [{ status: received ? "RECEIVED" : "IN_TRANSIT" }] },
        ]),
    },
    cookingBatch: {
      findMany: () =>
        Promise.resolve([
          {
            id: "batch",
            menuDayId: "menu",
            mealType: "LUNCH",
            schoolMeal: { code: "LUNCH" },
            status: "ROUND1_APPROVED",
            plannedPortions: 10,
            cookingBatchLots: [{ ingredientLotId: "lot" }],
          },
        ]),
      updateMany: () => {
        marked += 1;
        return Promise.resolve({ count: 1 });
      },
    },
    cookingBatchRoundPart: { findMany: () => Promise.resolve([]) },
    menuDay: { findUniqueOrThrow: () => Promise.resolve({ menuDate: date }) },
    ingredientLot: {
      findMany: () =>
        Promise.resolve([
          {
            id: "lot",
            status: "AVAILABLE",
            unit: "kg",
            availableQuantity: available,
          },
        ]),
    },
    cookingBatchLot: {
      findMany: () =>
        Promise.resolve([
          {
            ingredientLotId: "lot",
            unit: "kg",
            quantityUsed: new Prisma.Decimal(4),
            sampleQuantity: new Prisma.Decimal(1),
          },
        ]),
    },
    cookingBatchRoundPartLot: { findMany: () => Promise.resolve([]) },
    menuMealSeasoningLot: { findMany: () => Promise.resolve([]) },
    $queryRawUnsafe: () => Promise.resolve([]),
  } as unknown as Prisma.TransactionClient;
  const finalize = () =>
    supplyRoundService.finalizeReceivedDay(tx, board.schoolId!, date, date);
  await finalize();
  round2Exists = true;
  await finalize();
  assert.equal(marked, 0);
  received = true;
  await assert.rejects(finalize(), hasStatus(409));
  assert.equal(marked, 0);
  available = new Prisma.Decimal(5);
  await finalize();
  assert.equal(marked, 1);
});

void test("supply round validates calendar dates, batch numbers and unknown query fields", () => {
  assert.deepEqual(
    validateRoundInput(roundQuerySchema, {
      date: "2026-11-25",
      batchNo: "1",
    }),
    { date: new Date("2026-11-25T00:00:00.000Z"), batchNo: 1 },
  );
  for (const query of [
    { date: "2026-02-30", batchNo: "1" },
    { date: "2026-11-25", batchNo: "3" },
    { date: "2026-11-25", batchNo: "1", schoolId: board.schoolId },
  ]) {
    assert.throws(
      () => validateRoundInput(roundQuerySchema, query),
      hasStatus(400),
    );
  }
});

void test("supply round approval requires a version and rejects unknown body fields", () => {
  const planVersion = "a".repeat(32);
  assert.deepEqual(validateRoundInput(roundApprovalSchema, { planVersion }), {
    planVersion,
  });
  for (const input of [
    {},
    { planVersion: "old" },
    { planVersion, schoolId: board.schoolId },
  ]) {
    assert.throws(
      () => validateRoundInput(roundApprovalSchema, input),
      hasStatus(400),
    );
  }
});

void test("supply round denials fail before accessing the database", async () => {
  const dish = { id: board.id, dishId: board.id };
  const query = { date: new Date("2026-11-25T00:00:00.000Z"), batchNo: 1 };
  await assert.rejects(
    supplyRoundService.get(query, { ...board, schoolId: null }),
    hasStatus(403),
  );
  await assert.rejects(
    supplyRoundService.get(query, { ...board, permissions: [] }),
    hasStatus(403),
  );
  await assert.rejects(supplyRoundService.retry(dish, board), hasStatus(403));
  await assert.rejects(
    supplyRoundService.approve(dish, { planVersion: "a".repeat(32) }, board),
    hasStatus(403),
  );
});

void test("lô Đợt 2 trả phần bù đúng phần còn thiếu sau Đợt 1 của từng thực đơn khối", () => {
  const D = (value: string | number) => new Prisma.Decimal(value);
  // Ca 28/12: cùng món ở Khối 1-3 (30 g/suất) và Khối 4-5 (45 g/suất); Đợt 1 cắt 2 mẫu × 75 g mỗi khối.
  const deficit13 = round1Deficit(
    D(181).mul(30),
    [
      { quantity: D("4.797"), unit: "kg" },
      { quantity: D("0.412"), unit: "kg" },
    ],
    "g",
  );
  const deficit45 = round1Deficit(
    D(127).mul(45),
    [
      { quantity: D("5.053"), unit: "kg" },
      { quantity: D("0.438"), unit: "kg" },
    ],
    "g",
  );
  assert.equal(deficit13.toString(), "221");
  assert.equal(deficit45.toString(), "224");
  // Lô Đợt 2 11,62 kg = nhu cầu Đợt 2 (182 × 30 g + 127 × 45 g) + 445 g bù.
  const [share13, share45] = splitLotByDemand(D("11.620"), [
    D(182).mul(30).add(deficit13),
    D(127).mul(45).add(deficit45),
  ]);
  // Tổng thành phẩm của mỗi khối khớp đúng suất × định lượng (trước đây Khối 1-3 thiếu 4 g).
  assert.equal(share13.add("4.797").add("0.412").toFixed(3), "10.890");
  assert.equal(share45.add("5.053").add("0.438").toFixed(3), "11.430");
  // Chia theo nhu cầu Đợt 2 thuần (cách cũ) làm Khối 1-3 thiếu.
  const [old13] = splitLotByDemand(D("11.620"), [
    D(182).mul(30),
    D(127).mul(45),
  ]);
  assert.ok(old13.add("4.797").add("0.412").lt("10.890"));
});

void test("không có lô Đợt 1 hoặc đã nhận đủ thì không cộng phần bù", () => {
  const D = (value: string | number) => new Prisma.Decimal(value);
  assert.equal(round1Deficit(D(500), [], "g").toString(), "0");
  assert.equal(
    round1Deficit(D(500), [{ quantity: D("0.6"), unit: "kg" }], "g").toString(),
    "0",
  );
  assert.equal(
    round1Deficit(D(5), [{ quantity: D(3), unit: "hộp" }], "hộp").toString(),
    "2",
  );
});

void test("TASK-30: chuyến Đợt 2 nấu riêng sẵn sàng giao khi mọi món đã có mẻ (không còn bước xác nhận lấy thêm)", () => {
  assert.equal(
    nextPreparationStage(["APPROVED", "APPROVED"], ["APPROVED"]),
    "READY_TO_DISPATCH",
  );
  // Còn món chờ kho duyệt.
  assert.equal(
    nextPreparationStage(["APPROVED", "PENDING_WAREHOUSE"], []),
    "PENDING_WAREHOUSE",
  );
  // Chưa có món nào lập xong: giữ nguyên.
  assert.equal(nextPreparationStage(["WAITING_SUPPLIERS"], []), null);
  // Chuyến không gắn món nào không tự nhảy bước khi đợt còn món chưa duyệt.
  assert.equal(
    nextPreparationStage([], ["APPROVED", "PENDING_WAREHOUSE"]),
    null,
  );
  assert.equal(
    nextPreparationStage([], ["APPROVED", "APPROVED"]),
    "READY_TO_DISPATCH",
  );
  assert.equal(nextPreparationStage([], []), null);
});

void test("BUG-2: một định nghĩa lấy thêm dùng chung cho NCC, bước chuyển chuyến và tự duyệt món", () => {
  assert.deepEqual(topUpLineWhere(TOP_UP_APPROVED_STATUSES), {
    sampleQuantity: { gt: 0 },
    CookingBatch: {
      sampleStrategy: { not: "CUT" },
      status: { in: ["ROUND1_APPROVED", "ROUND2_APPROVED"] },
    },
  });
  assert.deepEqual(
    topUpLineWhere(TOP_UP_PREVIEW_STATUSES, {
      BatchGroup: { supplyRoundId: "round-2" },
    }).CookingBatch,
    {
      BatchGroup: { supplyRoundId: "round-2" },
      sampleStrategy: { not: "CUT" },
      status: {
        in: ["PENDING_APPROVAL", "ROUND1_APPROVED", "ROUND2_APPROVED"],
      },
    },
  );
  const day = new Date("2026-12-30T00:00:00Z");
  assert.deepEqual(
    incomingLotWhere({ schoolId: "s", deliveryDate: day, batchNo: 2 }),
    {
      DeliveryItem: {
        Delivery: {
          creationMode: "REQUEST",
          status: { notIn: ["REJECTED", "CANCELLED"] },
          SupplyRequest: {
            schoolId: "s",
            requestedDeliveryDate: day,
            batchNo: 2,
            orderType: "DIRECT_USE",
          },
        },
      },
    },
  );
});

void test("TASK-30 mail: báo NCC khi chuyến sẵn sàng giao, phân biệt có / không có phần lưu mẫu tự cộng", () => {
  const events = newRoundEvents();
  events.stageChanges.push(
    { deliveryId: "d1", from: "LOTS_DECLARED", to: "PENDING_WAREHOUSE" },
    {
      deliveryId: "d1",
      from: "PENDING_WAREHOUSE",
      to: "READY_TO_DISPATCH",
      topUp: true,
    },
    { deliveryId: "d2", from: "PENDING_WAREHOUSE", to: "READY_TO_DISPATCH" },
    { deliveryId: "d3", from: "LOTS_DECLARED", to: "PENDING_WAREHOUSE" },
    {
      deliveryId: "d4",
      from: "TOP_UP_PENDING",
      to: "READY_TO_DISPATCH",
      topUp: true,
    },
  );
  assert.deepEqual(supplierStageNotices(events), [
    { deliveryId: "d1", kind: "TOP_UP" },
    { deliveryId: "d2", kind: "NO_TOP_UP" },
    { deliveryId: "d4", kind: "TOP_UP" },
  ]);
});

void test("BUG-2 mail: người nhận theo quyền, loại trùng email và tài khoản thiếu email", async () => {
  let where: Record<string, unknown> | undefined;
  const db = {
    user: {
      findMany: (args: { where: Record<string, unknown> }) => {
        where = args.where;
        return Promise.resolve([
          { email: "kho@truong.vn", fullName: "Kho A" },
          { email: "KHO@truong.vn", fullName: "Kho A trùng" },
          { email: null, fullName: "Không email" },
        ]);
      },
    },
  };
  const recipients = await recipientsWithPermission(
    db as never,
    { schoolId: "s1" },
    "cooking_plan.approve",
  );
  assert.deepEqual(recipients, [{ email: "kho@truong.vn", fullName: "Kho A" }]);
  assert.deepEqual(where, {
    schoolId: "s1",
    status: "ACTIVE",
    Role: {
      rolePermissions: {
        some: { permission: { code: "cooking_plan.approve", isActive: true } },
      },
    },
  });
});

void test("BUG-2 mail: gửi E1 cho kho, E3 cho NCC; tắt cấu hình email thì không gửi; lỗi gửi không lộ email", async () => {
  const key = {
    schoolId: "s1",
    deliveryDate: new Date("2026-12-30T00:00:00Z"),
    batchNo: 2,
  };
  const events = newRoundEvents();
  events.pendingDishes.push({
    roundId: "r2",
    dishId: "dish-1",
    planVersion: "v1",
  });
  events.stageChanges.push({
    deliveryId: "del-1",
    from: "PENDING_WAREHOUSE",
    to: "READY_TO_DISPATCH",
  });
  const db = {
    user: {
      findMany: (args: { where: { schoolId?: string } }) =>
        Promise.resolve([
          args.where.schoolId
            ? { email: "kho@truong.vn", fullName: "Kho" }
            : { email: "ncc@dongdo.vn", fullName: "NCC" },
        ]),
    },
    school: { findUnique: () => Promise.resolve({ name: "Minh Khai" }) },
    dish: {
      findMany: () => Promise.resolve([{ id: "dish-1", name: "Test trưa" }]),
    },
    cookingBatchLot: {
      findMany: () =>
        Promise.resolve([
          {
            sampleQuantity: new Prisma.Decimal("0.075"),
            unit: "kg",
            IngredientLot: {
              DeliveryItem: {
                ingredientNameSnapshot: "Sườn non heo",
                Ingredient: { name: "Sườn non heo" },
                Delivery: { Supplier: { name: "An Nhiên" } },
              },
            },
          },
        ]),
    },
    delivery: {
      findUnique: () =>
        Promise.resolve({
          deliveryNo: "FP-DE-1",
          supplierId: "sup-1",
          supplyRequestId: "req-1",
          School: { name: "Minh Khai" },
          SupplyRequest: { requestedDeliveryDate: key.deliveryDate },
        }),
    },
  };
  const sent: {
    to: unknown;
    subject: string;
    idempotencyKey?: string;
    text?: string;
  }[] = [];
  const logs: string[] = [];
  const notify = createRoundNotifier({
    connect: () => Promise.resolve(db as never),
    send: (mail) => {
      sent.push(mail);
      return Promise.resolve({ id: "m" });
    },
    configured: () => true,
    log: (message) => logs.push(message),
  });
  await notify(key, events);
  assert.equal(sent.length, 2);
  assert.equal(sent[0].to, "kho@truong.vn");
  assert.match(
    sent[0].subject,
    /Đợt 2 ngày 30\/12\/2026 cần duyệt bổ sung lưu mẫu \(1 món\)/,
  );
  assert.match(sent[0].text ?? "", /Sườn non heo · An Nhiên: 0,075 kg/);
  assert.match(sent[0].idempotencyKey ?? "", /^bug2-e1:/);
  assert.equal(sent[1].to, "ncc@dongdo.vn");
  assert.match(sent[1].subject, /không cần bổ sung lưu mẫu/);
  assert.match(sent[1].idempotencyKey ?? "", /^bug2-e3:del-1:/);

  sent.length = 0;
  await createRoundNotifier({
    connect: () => Promise.resolve(db as never),
    send: () => Promise.reject(new Error("down")),
    configured: () => true,
    log: (message) => logs.push(message),
  })(key, events);
  assert.ok(logs.length >= 2);
  assert.ok(logs.every((message) => !message.includes("@")));

  let connected = false;
  await createRoundNotifier({
    connect: () => {
      connected = true;
      return Promise.resolve(db as never);
    },
    configured: () => false,
  })(key, events);
  assert.equal(connected, false);
});

void test("BUG-2: nhãn chờ của món theo tiến độ NCC và kho", () => {
  const request = (
    status: string,
    deliveries: { status: string; preparationStage: string | null }[],
  ) =>
    ({
      status,
      deliveries: deliveries.map((delivery, index) => ({
        id: `d${index}`,
        createdByUserId: "u",
        ...delivery,
      })),
    }) as never;
  // Đợt 1 / Đợt 2 nấu chung.
  assert.equal(requestWaitingStage(request("SENT", []), false), "DECLARE");
  assert.equal(requestWaitingStage(request("ACCEPTED", []), false), "DECLARE");
  assert.equal(
    requestWaitingStage(
      request("IN_PROGRESS", [{ status: "PREPARING", preparationStage: null }]),
      false,
    ),
    "DELIVER",
  );
  assert.equal(
    requestWaitingStage(
      request("IN_PROGRESS", [
        { status: "PENDING_APPROVAL", preparationStage: null },
      ]),
      false,
    ),
    "RECEIVE",
  );
  assert.equal(
    requestWaitingStage(
      request("COMPLETED", [{ status: "RECEIVED", preparationStage: null }]),
      false,
    ),
    null,
  );
  // Đợt 2 nấu riêng chỉ chờ khai báo lô.
  assert.equal(
    requestWaitingStage(
      request("IN_PROGRESS", [
        { status: "PREPARING", preparationStage: "LOTS_DECLARED" },
      ]),
      true,
    ),
    null,
  );
  assert.equal(requestWaitingStage(request("ACCEPTED", []), true), "DECLARE");

  assert.deepEqual(
    dishWaiting([
      { supplierName: "An Nhiên", stage: "RECEIVE" },
      { supplierName: "Đông Đô", stage: "DELIVER" },
      { supplierName: "Ba Vì", stage: "DELIVER" },
    ]),
    { waitingStage: "DELIVER", waitingSuppliers: ["Đông Đô", "Ba Vì"] },
  );
  assert.deepEqual(dishWaiting([{ supplierName: "An Nhiên", stage: null }]), {
    waitingStage: "PLANNING",
    waitingSuppliers: [],
  });
});

void test("BUG-2: kho chỉ xử lý đợt có ngày giao là hôm nay theo giờ Việt Nam", () => {
  const day = new Date("2026-12-30T00:00:00Z");
  assert.equal(isRoundActionable(day, new Date("2026-12-29T17:00:00Z")), true);
  assert.equal(isRoundActionable(day, new Date("2026-12-30T16:59:00Z")), true);
  assert.equal(isRoundActionable(day, new Date("2026-12-29T16:59:00Z")), false);
  assert.equal(isRoundActionable(day, new Date("2026-12-30T17:00:00Z")), false);
});

void test("Xem đợt của ngày đã qua không tự lập lại kế hoạch Đợt 1", () => {
  const day = new Date("2026-12-30T00:00:00Z");
  assert.equal(isRoundPast(day, new Date("2026-12-29T16:59:00Z")), false);
  assert.equal(isRoundPast(day, new Date("2026-12-30T16:59:00Z")), false);
  assert.equal(isRoundPast(day, new Date("2026-12-30T17:00:00Z")), true);
});

void test("TC19-20 | lô gia vị dùng ID bữa từ định mức", async () => {
  const date = new Date("2026-12-07T00:00:00Z");
  const meal = { menuDayId: "menu", mealType: "LUNCH" };
  const schoolId = board.schoolId!;
  const schoolMealId = "school-lunch";
  const writes: { schoolMealId: string }[] = [];
  let lookups = 0;
  const tx = {
    menuMealSeasoning: {
      findMany: () =>
        Promise.resolve([
          {
            ingredientEntryId: "salt",
            ingredientEntry: { schoolId, handlingType: "DRY_STOCK" },
            schoolMealId: "school-lunch",
            quantityPerPortion: new Prisma.Decimal(1),
            unit: "g",
          },
        ]),
    },
    schoolMeal: {
      findMany: ({ where }: { where: { schoolId: string } }) => {
        assert.equal(where.schoolId, schoolId);
        lookups += 1;
        return Promise.resolve([{ id: schoolMealId, code: meal.mealType }]);
      },
    },
    menuMealSeasoningLot: {
      findMany: () => Promise.resolve([]),
      create: ({ data }: { data: (typeof writes)[number] }) => {
        writes.push(data);
        return Promise.resolve(data);
      },
    },
    dailyAllergyPortion: { findFirst: () => Promise.resolve(null) },
    ingredientLot: {
      findMany: () =>
        Promise.resolve(
          ["lot-1", "lot-2"].map((id) => ({
            id,
            status: "AVAILABLE",
            unit: "g",
            availableQuantity: new Prisma.Decimal(5),
            DeliveryItem: { ingredientEntryId: "salt" },
          })),
        ),
    },
    cookingBatchLot: { findMany: () => Promise.resolve([]) },
    $queryRawUnsafe: () => Promise.resolve([]),
  } as unknown as Prisma.TransactionClient;
  await reserveMealSeasonings(tx, meal, schoolId, date, 10, "COMBINE_LOTS");
  assert.equal(lookups, 0);
  assert.deepEqual(
    writes.map((row) => row.schoolMealId),
    [schoolMealId, schoolMealId],
  );
});
