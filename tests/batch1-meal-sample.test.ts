import assert from "node:assert/strict";
import { test } from "node:test";
import { ORG_TYPES, ROLES } from "../src/constants/roles";
import { Prisma, type PrismaClient } from "../src/generated/prisma/client";
import {
  batch1MealDishIds,
  batch1MealIngredientIds,
  batch1OnlyIngredientIds,
  requiresSupplyRoundSampleStep,
} from "../src/modules/school-time-window/batch1-meal";
import { createSupplierOrderService } from "../src/modules/supplier-order/supplier-order.service";
import type { SupplierOrderRepository } from "../src/modules/supplier-order/supplier-order.repository";
import {
  applySampleCompensation,
  loadFreshDemand,
} from "../src/modules/supply-order/fresh-demand.service";
import type { SupplyOrderRepository } from "../src/modules/supply-order/supply-order.repository";
import { createSupplyOrderService } from "../src/modules/supply-order/supply-order.service";
import {
  planRoundDish,
  refreshCompensations,
} from "../src/modules/supply-round/round-dish-planning";
import {
  roundSampleRepository,
  supplyRoundRepository,
} from "../src/modules/supply-round/supply-round.repository";
import { supplyRoundService } from "../src/modules/supply-round/supply-round.service";
import type { AuthPrincipal } from "../src/types/auth";

const D = (value: number | string | Prisma.Decimal) =>
  new Prisma.Decimal(value);
const ok = <T>(value: T) => Promise.resolve(value);

const SCHOOL_ID = "10000000-0000-4000-8000-000000000001";
const SUPPLIER_ID = "20000000-0000-4000-8000-000000000001";
const DELIVERY_DATE = new Date("2026-12-15T00:00:00.000Z");

const SUPPLIER_PRINCIPAL: AuthPrincipal = {
  id: "user-sup-1",
  username: "sup_admin",
  fullName: "NCC A",
  roleId: "role-sup-admin",
  role: ROLES.INGREDIENT_SUPPLIER_ADMIN,
  orgType: ORG_TYPES.SUPPLIER,
  schoolId: null,
  supplierId: SUPPLIER_ID,
  communeFoodSafetyUnitId: null,
  permissions: ["supply_request.view", "delivery.view", "delivery.manage"],
};

function batch1TimeWindows(hasBatch1Meal: boolean) {
  const mkTime = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00.000Z`);
  return {
    windows: [
      { process: "DELIVERY_RECEIPT_BATCH_1", timeOfDay: mkTime("05:30") },
      { process: "DELIVERY_RECEIPT_BATCH_2", timeOfDay: mkTime("07:00") },
    ],
    meals: [
      {
        code: "BREAKFAST",
        servingStart: hasBatch1Meal ? mkTime("06:15") : mkTime("07:30"),
      },
      { code: "LUNCH", servingStart: mkTime("11:00") },
    ],
  };
}

void test("T24-1 helpers & service: requiresSampleStep cho Đợt 1 đồ tươi trường nấu riêng đúng theo món bữa Đợt 1", async () => {
  const occurrences = [
    {
      dishId: "dish-pho",
      mealType: "BREAKFAST",
      ingredientEntryIds: ["beef", "salt"],
    },
    {
      dishId: "dish-beef-lunch",
      mealType: "LUNCH",
      ingredientEntryIds: ["beef", "tomato"],
    },
  ];
  const batch1Meals = new Set(["BREAKFAST"]);
  assert.deepEqual(
    [...batch1MealDishIds(occurrences, batch1Meals)],
    ["dish-pho"],
  );
  assert.deepEqual(
    [...batch1MealIngredientIds(occurrences, batch1Meals)].sort(),
    ["beef", "salt"],
  );
  assert.deepEqual(
    [...batch1OnlyIngredientIds(occurrences, batch1Meals)],
    ["salt"],
  );

  const batch1Entries = new Set(["beef", "salt"]);
  assert.equal(
    requiresSupplyRoundSampleStep({
      orderType: "DIRECT_USE",
      batchNo: 1,
      cookingMode: "SEPARATE_BY_LOT",
      requestedDeliveryDate: DELIVERY_DATE,
      requestIngredientEntryIds: ["tomato"],
      batch1MealIngredientEntryIds: batch1Entries,
    }),
    false,
  );
  assert.equal(
    requiresSupplyRoundSampleStep({
      orderType: "DIRECT_USE",
      batchNo: 1,
      cookingMode: "SEPARATE_BY_LOT",
      requestedDeliveryDate: DELIVERY_DATE,
      requestIngredientEntryIds: ["beef", "tomato"],
      batch1MealIngredientEntryIds: batch1Entries,
    }),
    true,
  );
  assert.equal(
    requiresSupplyRoundSampleStep({
      orderType: "DIRECT_USE",
      batchNo: 1,
      cookingMode: "COMBINE_LOTS",
      requestedDeliveryDate: DELIVERY_DATE,
      requestIngredientEntryIds: ["beef"],
      batch1MealIngredientEntryIds: batch1Entries,
    }),
    false,
  );
  assert.equal(
    requiresSupplyRoundSampleStep({
      orderType: "DRY_STOCK",
      batchNo: 1,
      cookingMode: "SEPARATE_BY_LOT",
      requestedDeliveryDate: DELIVERY_DATE,
      requestIngredientEntryIds: ["salt"],
      batch1MealIngredientEntryIds: batch1Entries,
    }),
    false,
  );
  assert.equal(
    requiresSupplyRoundSampleStep({
      orderType: "DIRECT_USE",
      batchNo: 2,
      cookingMode: "SEPARATE_BY_LOT",
      requestedDeliveryDate: DELIVERY_DATE,
      requestIngredientEntryIds: ["tomato"],
      batch1MealIngredientEntryIds: new Set(),
    }),
    true,
  );

  const baseDetail = {
    id: "req-1",
    requestNo: "FP-DR-00001",
    status: "ACCEPTED" as const,
    orderType: "DIRECT_USE",
    batchNo: 1,
    schoolId: SCHOOL_ID,
    supplierId: SUPPLIER_ID,
    School: { name: "Trường A", cookingMode: "SEPARATE_BY_LOT" },
    requestedDeliveryDate: DELIVERY_DATE,
    sentAt: new Date("2026-12-14T08:30:00.000Z"),
    note: null,
    createdAt: new Date("2026-12-14T08:00:00.000Z"),
    updatedAt: new Date("2026-12-14T09:00:00.000Z"),
    acceptedByUserId: SUPPLIER_PRINCIPAL.id,
    acceptedAt: new Date("2026-12-14T09:00:00.000Z"),
    _count: { deliveries: 0 },
    deliveries: [],
    supplyRequestItems: [
      {
        id: "item-1",
        ingredientEntryId: "beef",
        requestedQuantity: D(5),
        sampleTopUpQuantity: null,
        unit: "kg",
        note: null,
        IngredientEntry: {
          handlingType: "DIRECT_USE",
          Ingredient: { name: "Thịt bò" },
        },
      },
    ],
  };
  let returnedEntries = new Set(["beef"]);
  const mockRepo = {
    findDetailForSupplier: () => ok(baseDetail),
    findBatch1MealIngredientIds: () => ok(returnedEntries),
  } as unknown as SupplyOrderRepository;
  const orderService = createSupplyOrderService(mockRepo, {
    transaction: (fn) => fn({} as Prisma.TransactionClient),
    guard: { assertAccess: () => ok(SUPPLIER_PRINCIPAL) },
  });

  const qualifying = await orderService.getDetail(
    { id: "req-1" },
    SUPPLIER_PRINCIPAL,
  );
  assert.equal(qualifying.requiresSampleStep, true);

  returnedEntries = new Set(["other-only"]);
  const nonQualifying = await orderService.getDetail(
    { id: "req-1" },
    SUPPLIER_PRINCIPAL,
  );
  assert.equal(nonQualifying.requiresSampleStep, false);
});

void test("T24-1 supplier-order creation: Đợt 1 có nguyên liệu bữa Đợt 1 ở trường nấu riêng vào bước LOTS_DECLARED; trường nấu chung / không có bữa Đợt 1 không vào bước khai báo mẫu", async () => {
  const createdStages: (string | null | undefined)[] = [];
  let mode: "SEPARATE_BY_LOT" | "COMBINE_LOTS" = "SEPARATE_BY_LOT";
  let mealEntries = new Set(["beef"]);

  const requestId = "00000000-0000-4000-8000-000000000010";
  const requestItemId = "00000000-0000-4000-8000-000000000011";
  const facilityId = "00000000-0000-4000-8000-000000000020";

  const repo = {
    connect: () => ok({} as unknown as Prisma.TransactionClient),
    findByCreationKey: () => ok(null),
    findSupplyRequestForCreation: () =>
      ok({
        id: requestId,
        schoolId: SCHOOL_ID,
        supplierId: SUPPLIER_ID,
        status: "ACCEPTED",
        batchNo: 1,
        orderType: "DIRECT_USE",
        requestedDeliveryDate: DELIVERY_DATE,
        supplyRequestItems: [
          {
            id: requestItemId,
            ingredientEntryId: "beef",
            requestedQuantity: D(10),
            unit: "kg",
            note: null,
            IngredientEntry: {
              ingredientId: "00000000-0000-4000-8000-000000000012",
              handlingType: "DIRECT_USE",
              Ingredient: { name: "Thịt bò" },
            },
          },
        ],
      }),
    hasDeliveryForRequest: () => ok(false),
    lockSourceFacilities: () => ok(undefined),
    findSourceFacilitiesByIds: () =>
      ok([
        {
          id: facilityId,
          name: "Trang trại A",
          facilityCode: "FA",
          supplierId: SUPPLIER_ID,
          status: "ACTIVE",
        },
      ]),
    allocateDeliveryNo: () => ok("FP-DL-00001"),
    findSchoolDryStockMinShelfDays: () => ok(7),
    markSupplyRequestInProgress: () => ok(1),
    createDeliveryWithItems: (
      _tx: unknown,
      input: {
        preparationStage?: string | null;
      },
    ) => {
      createdStages.push(input.preparationStage ?? null);
      return ok({
        id: "00000000-0000-4000-8000-000000000099",
        schoolId: SCHOOL_ID,
        supplierId: SUPPLIER_ID,
        supplyRequestId: requestId,
        creationMode: "REQUEST",
        traceabilityVersion: 1,
        workflowVersion: 2,
        deliveryNo: "FP-DL-00001",
        status: "PREPARING",
        preparationStage: input.preparationStage ?? null,
        expectedArrivalAt: null,
        arrivedAt: null,
        receivedAt: null,
        vehiclePlate: null,
        note: null,
        createdByUserId: SUPPLIER_PRINCIPAL.id,
        createdAt: new Date("2026-12-14T12:00:00.000Z"),
        updatedAt: new Date("2026-12-14T12:00:00.000Z"),
        creationFingerprint: null,
        School: { name: "Trường A" },
        SupplyRequest: {
          id: requestId,
          requestNo: "FP-DR-00001",
          batchNo: 1,
          orderType: "DIRECT_USE",
          requestedDeliveryDate: DELIVERY_DATE,
          status: "IN_PROGRESS",
        },
        deliveryItems: [],
        blockchainProofs: [],
      });
    },
  } as unknown as SupplierOrderRepository;

  // Chế độ nấu và món bữa Đợt 1 đọc qua tx (Bữa sáng 07:10 nằm giữa mốc nhận Đợt 1 06:30 và Đợt 2 09:30).
  const time = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00.000Z`);
  const tx = {
    school: { findUnique: () => ok({ cookingMode: mode }) },
    schoolProcessWindow: {
      findMany: () =>
        ok([
          { process: "DELIVERY_RECEIPT_BATCH_1", timeOfDay: time("06:30") },
          { process: "DELIVERY_RECEIPT_BATCH_2", timeOfDay: time("09:30") },
        ]),
    },
    schoolMeal: {
      findMany: () =>
        ok([
          { code: "BREAKFAST", servingStart: time("07:10") },
          { code: "LUNCH", servingStart: time("10:30") },
        ]),
    },
    menuDayDish: {
      findMany: () =>
        ok([
          {
            dishId: "dish-breakfast",
            schoolMeal: { code: "BREAKFAST" },
            Dish: {
              dishIngredientEntries: [...mealEntries].map(
                (ingredientEntryId) => ({
                  ingredientEntryId,
                }),
              ),
            },
          },
        ]),
    },
  } as unknown as Prisma.TransactionClient;

  const service = createSupplierOrderService(repo, {
    transaction: (fn) => fn(tx),
    verifyActor: () => ok(SUPPLIER_PRINCIPAL),
    guard: {
      assertAccess: () => ok(SUPPLIER_PRINCIPAL),
      assertDeliveryContinuation: () =>
        ok({
          actor: SUPPLIER_PRINCIPAL,
          replayed: false,
          delivery: {} as never,
        }),
    },
    readOrigin: () => "https://foodprint.local",
    renderQrBatch: (urls) => ok(urls.map(() => "data:image/png;base64,ok")),
  });

  const body = {
    sourceType: "REQUEST" as const,
    supplyRequestId: requestId,
    sources: [
      {
        supplyRequestItemId: requestItemId,
        sourceFacilityId: facilityId,
        actualQuantity: "10",
        manufactureDate: null,
        expiryDate: null,
      },
    ],
    note: null,
  };

  await service.create({ idempotencyKey: "idem-1", body }, SUPPLIER_PRINCIPAL);
  mode = "COMBINE_LOTS";
  await service.create({ idempotencyKey: "idem-2", body }, SUPPLIER_PRINCIPAL);
  mode = "SEPARATE_BY_LOT";
  mealEntries = new Set();
  await service.create({ idempotencyKey: "idem-3", body }, SUPPLIER_PRINCIPAL);

  assert.deepEqual(createdStages, ["LOTS_DECLARED", null, null]);
});

function createRoundFlowHarness(input: {
  hasBatch1Meal: boolean;
  cookingMode?: "SEPARATE_BY_LOT" | "COMBINE_LOTS";
  drySharedDish?: boolean;
}) {
  const cookingMode = input.cookingMode ?? "SEPARATE_BY_LOT";
  const round1 = {
    id: "round-1",
    schoolId: SCHOOL_ID,
    deliveryDate: DELIVERY_DATE,
    batchNo: 1,
  };
  let firstStatus: string | null = input.drySharedDish ? null : "READY";
  let secondStatus: string | null = null;
  let lunchFinalized = !input.drySharedDish;
  const breakfastDish = {
    name: "Phở bò",
    standardQuantity: D(100),
    standardUnit: "g",
    dishIngredientEntries: [
      {
        ingredientEntryId: "beef",
        ingredientRole: "MAIN",
        requiredQuantity: D(50),
        unit: "g",
        IngredientEntry: {
          schoolId: SCHOOL_ID,
          handlingType: "DIRECT_USE",
          wasteRate: D(0),
          Ingredient: { name: "Thịt bò" },
        },
      },
      {
        ingredientEntryId: "noodle-dry",
        ingredientRole: "MAIN",
        requiredQuantity: D(40),
        unit: "g",
        IngredientEntry: {
          schoolId: SCHOOL_ID,
          handlingType: "DRY_STOCK",
          wasteRate: D(0),
          Ingredient: { name: "Bánh phở khô" },
        },
      },
    ],
  };
  const lunchDish = {
    name: "Bò xào",
    standardQuantity: D(100),
    standardUnit: "g",
    dishIngredientEntries: [
      {
        ingredientEntryId: "beef",
        ingredientRole: "MAIN",
        requiredQuantity: D(60),
        unit: "g",
        IngredientEntry: {
          schoolId: SCHOOL_ID,
          handlingType: "DIRECT_USE",
          wasteRate: D(0),
          Ingredient: { name: "Thịt bò" },
        },
      },
    ],
  };

  const occurrences = [
    {
      dishId: "dish-pho",
      menuDayId: "menu-1",
      mealType: "BREAKFAST" as const,
      schoolMeal: {
        id: "sm-breakfast",
        code: "BREAKFAST",
        servingStart: batch1TimeWindows(input.hasBatch1Meal).meals[0]
          .servingStart,
      },
      Dish: breakfastDish,
    },
    {
      dishId: "dish-lunch",
      menuDayId: "menu-1",
      mealType: "LUNCH" as const,
      schoolMeal: {
        id: "sm-lunch",
        code: "LUNCH",
        servingStart: batch1TimeWindows(input.hasBatch1Meal).meals[1]
          .servingStart,
      },
      Dish: lunchDish,
    },
  ];
  if (input.drySharedDish) {
    breakfastDish.dishIngredientEntries.shift();
    occurrences[1].dishId = occurrences[0].dishId;
    occurrences[1].Dish = breakfastDish;
  }

  // Thịt bò: 40 suất sáng * 50 g = 2 kg, 40 suất trưa * 60 g = 2.4 kg → lô Đợt 1 đặt 3.2 kg (2 kg sáng + 1.2 kg nửa trưa).
  const beefLot = {
    id: "lot-beef",
    lotCode: "FP-LO-BEEF",
    unit: "kg",
    status: "BLOCKED" as "BLOCKED" | "AVAILABLE",
    availableQuantity: D(0),
    receivedQuantity: D(3.2),
    sampleTopUpQuantity: D(0),
    sourceFacilityId: "fac-1",
    DeliveryItem: {
      id: "di-beef",
      deliveryId: "del-1",
      ingredientEntryId: "beef",
      ingredientNameSnapshot: "Thịt bò",
      sourceFacilityId: "fac-1",
      Ingredient: { name: "Thịt bò" },
      IngredientEntry: { Ingredient: { name: "Thịt bò" } },
      SupplyRequestItem: {
        ingredientEntryId: "beef",
        IngredientEntry: { Ingredient: { name: "Thịt bò" } },
      },
      Delivery: { status: "PREPARING" as "PREPARING" | "RECEIVED" },
    },
  };
  const dryLot = {
    id: "lot-dry",
    lotCode: "FP-LO-DRY",
    unit: "kg",
    status: "AVAILABLE" as const,
    availableQuantity: D(20),
    receivedQuantity: D(20),
    sampleTopUpQuantity: D(0),
    sourceFacilityId: null,
    DeliveryItem: {
      id: "di-dry",
      deliveryId: "del-dry",
      ingredientEntryId: "noodle-dry",
      ingredientNameSnapshot: "Bánh phở khô",
      sourceFacilityId: null,
      Ingredient: { name: "Bánh phở khô" },
      IngredientEntry: { Ingredient: { name: "Bánh phở khô" } },
      SupplyRequestItem: null,
      Delivery: { status: "RECEIVED" as const },
    },
  };
  const saltLot = {
    id: "lot-salt",
    lotCode: "FP-LO-SALT",
    unit: "g",
    status: "AVAILABLE" as const,
    availableQuantity: D(1000),
    receivedQuantity: D(1000),
    DeliveryItem: {
      ingredientEntryId: "salt",
      sourceFacilityId: null,
      Ingredient: { name: "Muối" },
      IngredientEntry: { Ingredient: { name: "Muối" } },
      SupplyRequestItem: null,
      Delivery: { schoolId: SCHOOL_ID, status: "RECEIVED" as const },
    },
  };

  type BatchRow = {
    id: string;
    batchCode: string;
    batchGroupId: string;
    dishId: string;
    menuDayId: string;
    mealType: string;
    schoolMealId: string;
    plannedPortions: Prisma.Decimal;
    status: string;
    sampleStrategy: string | null;
    supplyBatchNo: number;
    dishesCreate: Record<string, unknown>;
    cookingBatchLots: {
      cookingBatchId: string;
      dishId: string;
      ingredientLotId: string;
      quantityUsed: Prisma.Decimal;
      sampleQuantity: Prisma.Decimal;
      unit: string;
    }[];
  };

  const batches: BatchRow[] = [];
  const seasoningSamples: {
    id: string;
    ingredientEntryId: string;
    ingredientLotId: string;
    sampleQuantity: Prisma.Decimal;
    unit: string;
    menuDayId: string;
    mealType: string;
  }[] = [];
  const dishPlans: {
    supplyRoundId: string;
    dishId: string;
    status: string;
    planVersion: string | null;
    failureMessage: string | null;
  }[] = [];
  let compensations: {
    ingredientEntryId: string;
    kind: string;
    sampleQuantity: Prisma.Decimal;
    unit: string;
  }[] = [];
  let seq = 0;

  const entryById = new Map([
    [
      "beef",
      {
        id: "beef",
        handlingType: "DIRECT_USE",
        wasteRate: D(0),
        Ingredient: { name: "Thịt bò" },
      },
    ],
    [
      "noodle-dry",
      {
        id: "noodle-dry",
        handlingType: "DRY_STOCK",
        wasteRate: D(0),
        Ingredient: { name: "Bánh phở khô" },
      },
    ],
    [
      "salt",
      {
        id: "salt",
        handlingType: "DRY_STOCK",
        wasteRate: D(0),
        Ingredient: { name: "Muối" },
      },
    ],
  ]);

  const buildMenuDay = (menuDayId: string) => {
    const dayOccs = occurrences.filter((occ) => occ.menuDayId === menuDayId);
    return {
      id: menuDayId,
      WeeklyMenu: { isSchoolWide: false, grades: [{ gradeId: "grade-1" }] },
      menuDate: DELIVERY_DATE,
      approvalStatus: "APPROVED",
      mealSeasonings: input.drySharedDish
        ? []
        : [{ ingredientEntryId: "salt" }],
      menuDayDishes: dayOccs.map((occ) => ({
        dishId: occ.dishId,
        mealType: occ.mealType,
        schoolMealId: occ.schoolMeal.id,
        schoolMeal: occ.schoolMeal,
        Dish: { schoolId: SCHOOL_ID, status: "ACTIVE", name: occ.Dish.name },
        ingredients: occ.Dish.dishIngredientEntries.map((line) => ({
          ingredientId: line.ingredientEntryId,
          quantityPerPortion: line.requiredQuantity,
          unit: line.unit,
          ingredient: {
            name: line.IngredientEntry.Ingredient.name,
            ingredientEntries: [
              {
                id: line.ingredientEntryId,
                handlingType: line.IngredientEntry.handlingType,
                wasteRate: D(0),
              },
            ],
          },
        })),
      })),
    };
  };

  const toBatchView = (b: BatchRow) => {
    const dishDef = b.dishId === "dish-pho" ? breakfastDish : lunchDish;
    return {
      ...b,
      schoolMeal: { code: b.mealType },
      BatchGroup: { supplyRoundId: round1.id },
      MenuDay: { menuDate: DELIVERY_DATE },
      dishes: [
        {
          ...b.dishesCreate,
          dishId: b.dishId,
          Dish: {
            name: dishDef.name,
            dishIngredientEntries: dishDef.dishIngredientEntries,
          },
        },
      ],
      cookingBatchLots: b.cookingBatchLots.map((l) => ({
        ...l,
        IngredientLot: {
          status:
            l.ingredientLotId === "lot-beef" ? beefLot.status : "AVAILABLE",
          DeliveryItem: {
            ingredientEntryId:
              l.ingredientLotId === "lot-beef" ? "beef" : "noodle-dry",
            SupplyRequestItem: null,
          },
        },
      })),
    };
  };

  const tx = {
    $executeRaw: () => ok(1),
    $queryRawUnsafe: () => ok([]),
    $queryRaw: (query: TemplateStringsArray | Prisma.Sql) => {
      const sql = "sql" in query ? query.sql : query[0];
      if (sql.includes("foodprint.measurement_unit_aliases")) {
        return ok([{ alias: "g", group: "MASS" }]);
      }
      return ok([]);
    },
    school: {
      findFirst: () =>
        ok({
          id: SCHOOL_ID,
          cookingMode,
          schoolMeals: [
            {
              id: "sm-breakfast",
              code: "BREAKFAST",
              servingStart: batch1TimeWindows(input.hasBatch1Meal).meals[0]
                .servingStart,
            },
            {
              id: "sm-lunch",
              code: "LUNCH",
              servingStart: batch1TimeWindows(input.hasBatch1Meal).meals[1]
                .servingStart,
            },
          ],
        }),
      findUnique: () =>
        ok({
          cookingMode,
          sampleCountDefault: D(1),
          samplePercentDefault: null,
          sampleStandardGrams: D(100),
          sampleStandardMl: D(150),
          schoolMeals: [
            { id: "sm-breakfast", code: "BREAKFAST", sortOrder: 1 },
            { id: "sm-lunch", code: "LUNCH", sortOrder: 2 },
          ],
        }),
    },
    schoolSamplePolicy: { findUnique: () => ok(null) },
    dailyAllergyPortion: { findFirst: () => ok(null) },
    schoolMeal: {
      findMany: () =>
        ok([
          {
            id: "sm-breakfast",
            code: "BREAKFAST",
            sortOrder: 1,
            servingStart: batch1TimeWindows(input.hasBatch1Meal).meals[0]
              .servingStart,
          },
          {
            id: "sm-lunch",
            code: "LUNCH",
            sortOrder: 2,
            servingStart: batch1TimeWindows(input.hasBatch1Meal).meals[1]
              .servingStart,
          },
        ]),
    },
    schoolProcessWindow: {
      findMany: () =>
        ok([
          ...batch1TimeWindows(input.hasBatch1Meal).windows,
          ...(input.drySharedDish
            ? [
                {
                  process: "SUPPLY_REQUEST_BATCH_1",
                  timeOfDay: new Date("1970-01-01T05:00:00Z"),
                },
                {
                  process: "MEAL_ATTENDANCE",
                  timeOfDay: new Date("1970-01-01T06:30:00Z"),
                },
              ]
            : []),
        ]),
    },
    supplyRound: {
      findUnique: ({
        where,
      }: {
        where: { schoolId_deliveryDate_batchNo?: { batchNo: number } };
      }) =>
        ok(
          where.schoolId_deliveryDate_batchNo?.batchNo === 1
            ? firstStatus && { ...round1, status: firstStatus }
            : secondStatus && {
                ...round1,
                id: "round-2",
                batchNo: 2,
                status: secondStatus,
              },
        ),
      findFirst: () => ok({ ...round1, status: firstStatus }),
      create: () => {
        firstStatus = "COLLECTING";
        return ok({ ...round1, status: firstStatus });
      },
      update: ({ data }: { data: { status: string } }) => {
        firstStatus = data.status;
        return ok({ ...round1, status: firstStatus });
      },
      upsert: ({ create }: { create: { status: string } }) => {
        secondStatus = create.status;
        return ok({ ...round1, batchNo: 2, status: secondStatus });
      },
    },
    supplyRoundDishPlan: {
      findMany: () => ok(dishPlans),
      createMany: ({
        data,
      }: {
        data: Pick<(typeof dishPlans)[number], "supplyRoundId" | "dishId">[];
      }) => {
        for (const plan of data)
          if (!dishPlans.some(({ dishId }) => dishId === plan.dishId))
            dishPlans.push({
              ...plan,
              status: "WAITING_SUPPLIERS",
              planVersion: null,
              failureMessage: null,
            });
        return ok({ count: dishPlans.length });
      },
      update: ({
        where,
        data,
      }: {
        where: { supplyRoundId_dishId: { dishId: string } };
        data: Partial<(typeof dishPlans)[number]>;
      }) => {
        const plan = dishPlans.find(
          ({ dishId }) => dishId === where.supplyRoundId_dishId.dishId,
        )!;
        return ok(Object.assign(plan, data));
      },
    },
    supplyBatch1GradePortion: {
      findMany: () => ok([{ gradeId: "grade-1", portions: 40 }]),
    },
    class: {
      findMany: () =>
        ok([
          {
            id: "class-1",
            name: "1A",
            gradeId: "grade-1",
            isActive: true,
            grade: { isActive: true },
            dailyMealPortions: [
              {
                totalPortions: 40,
                mealType: "BREAKFAST",
                schoolMeal: { code: "BREAKFAST" },
              },
              ...(lunchFinalized
                ? [
                    {
                      totalPortions: 40,
                      mealType: "LUNCH",
                      schoolMeal: { code: "LUNCH" },
                    },
                  ]
                : []),
            ],
          },
        ]),
    },
    weeklyMenu: {
      findMany: () =>
        ok([
          {
            isSchoolWide: false,
            grades: [{ gradeId: "grade-1" }],
            menuDays: [{ menuDayDishes: occurrences }],
          },
        ]),
    },
    menuDay: {
      findFirst: ({
        where,
        select,
      }: {
        where: { id: string };
        select?: {
          menuDayDishes?: { where?: { schoolMeal?: { code: string } } };
        };
      }) => {
        if (where.id !== "menu-1") return ok(null);
        const menu = buildMenuDay("menu-1");
        const code = select?.menuDayDishes?.where?.schoolMeal?.code;
        if (input.drySharedDish && code)
          menu.menuDayDishes = menu.menuDayDishes.filter(
            ({ mealType }) => mealType === code,
          );
        return ok(menu);
      },
      findUniqueOrThrow: () => ok({ menuDate: DELIVERY_DATE }),
      findMany: () => ok([buildMenuDay("menu-1")]),
    },
    menuDayDish: {
      findMany: () => ok(occurrences),
    },
    menuMealSeasoning: { findMany: () => ok([]) },
    supplierRestriction: { findMany: () => ok([]) },
    ingredientEntry: {
      findMany: ({ where }: { where?: { id?: { in?: string[] } } }) => {
        const ids = where?.id?.in ?? [...entryById.keys()];
        return ok(ids.map((id) => entryById.get(id)).filter(Boolean));
      },
    },
    ingredientLot: {
      findMany: ({ where }: { where: Record<string, unknown> }) => {
        if ("id" in where) {
          const ids = (where.id as { in: string[] }).in;
          return ok(
            [beefLot, dryLot, saltLot].filter(
              (lot) => ids.includes(lot.id) && lot.status === "AVAILABLE",
            ),
          );
        }
        const raw = JSON.stringify(where);
        const wantsBeef = raw.includes('"beef"');
        const wantsDry = raw.includes('"noodle-dry"');
        const wantsSalt = raw.includes('"salt"');
        return ok(
          [beefLot, dryLot, saltLot].filter((lot) => {
            const entryId = lot.DeliveryItem.ingredientEntryId;
            if (entryId === "beef" && !wantsBeef) return false;
            if (entryId === "noodle-dry" && !wantsDry) return false;
            if (entryId === "salt" && !wantsSalt) return false;
            if (!raw.includes('"BLOCKED"') && lot.status !== "AVAILABLE") {
              return false;
            }
            return true;
          }),
        );
      },
      findUnique: ({ where }: { where: { id: string } }) =>
        ok(
          [beefLot, dryLot, saltLot].find((lot) => lot.id === where.id) ?? null,
        ),
    },
    menuMealSeasoningLot: {
      findMany: ({ where }: { where: Record<string, unknown> }) => {
        if (input.drySharedDish) return ok([]);
        if ("OR" in where) {
          return ok(
            seasoningSamples.map((s) => ({
              ...s,
              ingredientLot: {
                DeliveryItem: { ingredientEntryId: s.ingredientEntryId },
              },
            })),
          );
        }
        if ("usedAt" in where && "ingredientLotId" in where) {
          return ok([]);
        }
        return ok([
          {
            id: "msl-salt-1",
            menuDayId: "menu-1",
            mealType: "BREAKFAST",
            schoolMealId: "sm-breakfast",
            ingredientEntryId: "salt",
            ingredientLotId: saltLot.id,
            allocatedQuantity: D(50),
            sampleQuantity: D(0),
            unit: "g",
            usedAt: null,
          },
        ]);
      },
      update: ({
        where,
        data,
      }: {
        where: { id: string };
        data: { sampleQuantity: { increment: Prisma.Decimal } };
      }) => {
        seasoningSamples.push({
          id: where.id,
          ingredientEntryId: "salt",
          ingredientLotId: saltLot.id,
          sampleQuantity: data.sampleQuantity.increment,
          unit: "g",
          menuDayId: "menu-1",
          mealType: "BREAKFAST",
        });
        return ok({});
      },
    },
    supplyRequest: {
      count: () => ok(input.drySharedDish ? 0 : 1),
      findMany: () =>
        ok(
          input.drySharedDish
            ? []
            : [
                {
                  id: "req-1",
                  supplierId: SUPPLIER_ID,
                  orderType: "DIRECT_USE",
                  Supplier: { id: SUPPLIER_ID, name: "NCC Bò" },
                  items: [{ id: "ri-1", ingredientEntryId: "beef" }],
                  deliveries: [
                    {
                      id: "del-1",
                      status: beefLot.DeliveryItem.Delivery.status,
                      preparationStage: "LOTS_DECLARED",
                      createdByUserId: "user-sup-1",
                    },
                  ],
                },
              ],
        ),
    },
    delivery: {
      findUnique: () =>
        ok({
          schoolId: SCHOOL_ID,
          preparationStage: "LOTS_DECLARED",
          deliveryItems: [
            {
              ingredientEntryId: "beef",
              ingredientNameSnapshot: "Thịt bò",
              Ingredient: { name: "Thịt bò" },
            },
          ],
          SupplyRequest: {
            id: "req-1",
            orderType: "DIRECT_USE",
            batchNo: 1,
            requestedDeliveryDate: DELIVERY_DATE,
          },
        }),
    },
    businessCodeCounter: {
      upsert: () => ok({ lastSequence: (seq += 1) }),
    },
    cookingBatchGroup: {
      create: ({ data }: { data: { batchCode: string } }) =>
        ok({ id: `bg-${data.batchCode}` }),
      deleteMany: () => ok({ count: 0 }),
    },
    cookingBatch: {
      findFirst: ({ where }: { where: { dishId?: string } }) =>
        ok(
          batches.find(
            (b) => b.dishId === where.dishId && b.status !== "CANCELLED",
          ) ?? null,
        ),
      findUniqueOrThrow: ({ where }: { where: { id: string } }) => {
        const batch = batches.find((b) => b.id === where.id)!;
        return ok(toBatchView(batch));
      },
      findMany: ({
        where,
      }: {
        where: {
          status?: string | { in?: string[]; notIn?: string[] };
          dishId?: string;
          BatchGroup?: unknown;
          AND?: { schoolMeal: { code: string } }[];
        };
      }) => {
        const statusFilter = where?.status;
        const filtered = batches.filter((b) => {
          if (where.dishId && b.dishId !== where.dishId) return false;
          if (
            input.drySharedDish &&
            where.AND?.[0] &&
            b.mealType !== where.AND[0].schoolMeal.code
          )
            return false;
          if (typeof statusFilter === "string")
            return b.status === statusFilter;
          if (statusFilter && "in" in statusFilter && statusFilter.in) {
            return statusFilter.in.includes(b.status);
          }
          if (statusFilter && "notIn" in statusFilter && statusFilter.notIn) {
            return !statusFilter.notIn.includes(b.status);
          }
          return true;
        });
        return ok(filtered.map(toBatchView));
      },
      count: () => ok(batches.filter((b) => b.sampleStrategy === "CUT").length),
      create: ({
        data,
      }: {
        data: {
          batchCode: string;
          batchGroupId: string;
          dishId: string;
          menuDayId: string;
          mealType: string;
          schoolMealId: string;
          plannedPortions: Prisma.Decimal;
          status: string;
          sampleStrategy: string | null;
          supplyBatchNo: number;
          dishes: { create: Record<string, unknown> };
        };
      }) => {
        const id = `cb-${batches.length + 1}`;
        batches.push({
          id,
          batchCode: data.batchCode,
          batchGroupId: data.batchGroupId,
          dishId: data.dishId,
          menuDayId: data.menuDayId,
          mealType:
            data.schoolMealId === "sm-breakfast" ? "BREAKFAST" : "LUNCH",
          schoolMealId: data.schoolMealId,
          plannedPortions: new Prisma.Decimal(data.plannedPortions),
          status: data.status,
          sampleStrategy: data.sampleStrategy,
          supplyBatchNo: data.supplyBatchNo,
          dishesCreate: data.dishes.create,
          cookingBatchLots: [],
        });
        return ok({ id });
      },
      updateMany: ({
        where,
        data,
      }: {
        where: { id?: { in?: string[] }; dishId?: string };
        data: { status?: string; confirmedAt?: Date };
      }) => {
        const ids = where.id?.in;
        let count = 0;
        for (const b of batches) {
          if (ids && !ids.includes(b.id)) continue;
          if (where.dishId && b.dishId !== where.dishId) continue;
          if (data.status) b.status = data.status;
          count += 1;
        }
        return ok({ count });
      },
      deleteMany: () => ok({ count: 0 }),
    },
    cookingBatchLot: {
      createMany: ({
        data,
      }: {
        data: {
          cookingBatchId: string;
          dishId: string;
          ingredientLotId: string;
          quantityUsed: Prisma.Decimal;
          sampleQuantity: Prisma.Decimal;
          unit: string;
        }[];
      }) => {
        for (const row of data) {
          const b = batches.find((item) => item.id === row.cookingBatchId);
          if (b) {
            b.cookingBatchLots.push({
              ...row,
              quantityUsed: new Prisma.Decimal(row.quantityUsed),
              sampleQuantity: new Prisma.Decimal(row.sampleQuantity ?? 0),
            });
          }
        }
        return ok({ count: data.length });
      },
      update: ({
        where,
        data,
      }: {
        where: {
          cookingBatchId_dishId_ingredientLotId: {
            cookingBatchId: string;
            ingredientLotId: string;
          };
        };
        data: {
          quantityUsed?: { decrement: Prisma.Decimal };
          sampleQuantity?: { increment: Prisma.Decimal };
        };
      }) => {
        const key = where.cookingBatchId_dishId_ingredientLotId;
        const b = batches.find((item) => item.id === key.cookingBatchId);
        const lot = b?.cookingBatchLots.find(
          (l) => l.ingredientLotId === key.ingredientLotId,
        );
        if (lot && data.quantityUsed) {
          lot.quantityUsed = lot.quantityUsed.sub(data.quantityUsed.decrement);
        }
        if (lot && data.sampleQuantity) {
          lot.sampleQuantity = lot.sampleQuantity.add(
            data.sampleQuantity.increment,
          );
        }
        return ok(lot ?? {});
      },
      upsert: ({
        where,
        create,
        update,
      }: {
        where: {
          cookingBatchId_dishId_ingredientLotId: {
            cookingBatchId: string;
            dishId: string;
            ingredientLotId: string;
          };
        };
        create: {
          cookingBatchId: string;
          dishId: string;
          ingredientLotId: string;
          quantityUsed: Prisma.Decimal | number;
          sampleQuantity: Prisma.Decimal | number;
          unit: string;
        };
        update: {
          sampleQuantity?: { increment: Prisma.Decimal };
        };
      }) => {
        const key = where.cookingBatchId_dishId_ingredientLotId;
        const b = batches.find((item) => item.id === key.cookingBatchId);
        const existing = b?.cookingBatchLots.find(
          (l) => l.ingredientLotId === key.ingredientLotId,
        );
        if (existing) {
          if (update.sampleQuantity) {
            existing.sampleQuantity = existing.sampleQuantity.add(
              update.sampleQuantity.increment,
            );
          }
          return ok(existing);
        }
        const row = {
          cookingBatchId: create.cookingBatchId,
          dishId: create.dishId,
          ingredientLotId: create.ingredientLotId,
          quantityUsed: new Prisma.Decimal(create.quantityUsed),
          sampleQuantity: new Prisma.Decimal(create.sampleQuantity),
          unit: create.unit,
        };
        b?.cookingBatchLots.push(row);
        return ok(row);
      },
      findMany: ({ where }: { where: Record<string, unknown> }) => {
        if ("sampleQuantity" in where) {
          return ok(
            batches
              .filter((b) => b.sampleStrategy === "CUT")
              .flatMap((b) =>
                b.cookingBatchLots
                  .filter((l) => l.sampleQuantity.gt(0))
                  .map((l) => ({
                    sampleQuantity: l.sampleQuantity,
                    unit: l.unit,
                    CookingBatch: {
                      mealType: b.mealType,
                      schoolMeal: { code: b.mealType },
                    },
                    IngredientLot: {
                      DeliveryItem: {
                        ingredientEntryId: "beef",
                        SupplyRequestItem: null,
                      },
                    },
                  })),
              ),
          );
        }
        const raw = JSON.stringify(where);
        if ("ingredientLotId" in where && raw.includes('"in"')) {
          const lotIds = (where.ingredientLotId as { in: string[] }).in;
          return ok(
            batches
              .filter((b) =>
                [
                  "UNCONFIRMED",
                  "CONFIRMED",
                  "PENDING_APPROVAL",
                  "ROUND1_APPROVED",
                  "ROUND2_APPROVED",
                ].includes(b.status),
              )
              .flatMap((b) =>
                b.cookingBatchLots.filter((l) =>
                  lotIds.includes(l.ingredientLotId),
                ),
              ),
          );
        }
        return ok([]);
      },
      deleteMany: () => ok({ count: 0 }),
    },
    cookingBatchDish: {
      findMany: () => ok([]),
      deleteMany: () => ok({ count: 0 }),
    },
    cookingBatchMenuDish: {
      createMany: () => ok({ count: 1 }),
    },
    cookingBatchRoundPart: {
      findMany: () => ok([]),
      deleteMany: () => ok({ count: 0 }),
    },
    cookingBatchRoundPartLot: {
      findMany: () => ok([]),
    },
    supplyRoundLeftover: {
      findMany: () => ok([]),
      deleteMany: () => ok({ count: 0 }),
      createMany: () => ok({ count: 0 }),
    },
    supplyRoundCompensation: {
      findMany: () => ok(compensations),
      deleteMany: () => {
        compensations = [];
        return ok({ count: 0 });
      },
      createMany: ({ data }: { data: typeof compensations }) => {
        compensations = data;
        return ok({ count: data.length });
      },
    },
  } as unknown as Prisma.TransactionClient;

  return {
    tx,
    round1,
    occurrences,
    batches,
    dishPlans,
    getRoundStatuses: () => [firstStatus, secondStatus],
    finalizeLunch: () => {
      lunchFinalized = true;
    },
    beefLot,
    dryLot,
    getCompensations: () => compensations,
    setDeliveryReceived: () => {
      beefLot.DeliveryItem.Delivery.status = "RECEIVED";
      beefLot.status = "AVAILABLE";
      beefLot.receivedQuantity = D(3.4);
      beefLot.availableQuantity = D(3.4);
      beefLot.sampleTopUpQuantity = D(0.2);
    },
    setDishPlanStatus: (dishId: string, status: string) => {
      const existing = dishPlans.find((p) => p.dishId === dishId);
      if (existing) existing.status = status;
      else {
        dishPlans.push({
          supplyRoundId: round1.id,
          dishId,
          status,
          planVersion: "v1",
          failureMessage: null,
        });
      }
    },
  };
}

void test("Ngày không đồ tươi lập mẻ A trước, rồi lập thêm mẻ B của cùng món đã duyệt", async () => {
  const flow = createRoundFlowHarness({
    hasBatch1Meal: true,
    drySharedDish: true,
  });
  const database = {
    $transaction: (
      operation: (tx: Prisma.TransactionClient) => Promise<unknown>,
    ) => operation(flow.tx),
  } as unknown as PrismaClient;
  const progressAt = (time: string) =>
    supplyRoundService.afterDayProgress(
      {
        schoolId: SCHOOL_ID,
        deliveryDate: DELIVERY_DATE,
        actorId: "teacher",
      },
      () => ok(database),
      () => new Date(`2026-12-15T${time}:00+07:00`),
    );
  await progressAt("04:59");
  assert.deepEqual(flow.getRoundStatuses(), [null, null]);
  assert.equal(flow.batches.length, 0);

  await progressAt("05:01");
  assert.deepEqual(
    flow.dishPlans.map(({ dishId, status, failureMessage }) => [
      dishId,
      status,
      failureMessage,
    ]),
    [["dish-pho", "APPROVED", null]],
  );
  assert.deepEqual(
    flow.batches.map(({ dishId, mealType, status, sampleStrategy }) => [
      dishId,
      mealType,
      status,
      sampleStrategy,
    ]),
    [["dish-pho", "BREAKFAST", "CONFIRMED", "STOCK"]],
  );
  assert.deepEqual(flow.getRoundStatuses(), ["IN_REVIEW", null]);
  const batchA = flow.batches[0].id;
  await progressAt("05:30");
  assert.equal(flow.batches.length, 1);

  flow.finalizeLunch();
  await progressAt("06:00");
  assert.deepEqual(
    flow.batches.map(({ dishId, mealType, status }) => [
      dishId,
      mealType,
      status,
    ]),
    [
      ["dish-pho", "BREAKFAST", "CONFIRMED"],
      ["dish-pho", "LUNCH", "CONFIRMED"],
    ],
  );
  assert.equal(flow.batches[0].id, batchA);
  assert.deepEqual(flow.getRoundStatuses(), ["IN_REVIEW", null]);
  await progressAt("06:31");
  assert.deepEqual(flow.getRoundStatuses(), ["READY", "NOT_NEEDED"]);
  await progressAt("06:36");
  assert.equal(flow.batches.length, 2);
});

void test("T24-1 planning & early confirm: bữa Đợt 1 nấu riêng dùng TOP_UP + giữ đồ kho, Đợt 1 thường bỏ qua và vẫn CUT cho bữa trưa, chốt CONFIRMED sớm trước Đợt 2", async () => {
  const harness = createRoundFlowHarness({ hasBatch1Meal: true });
  const tx = harness.tx;

  // 1. Khi NCC Đợt 1 khai báo lô, chỉ món bữa Đợt 1 được lập với TOP_UP + PENDING_APPROVAL.
  await planRoundDish(
    tx,
    harness.round1,
    harness.occurrences.filter(
      (o) => o.dishId === "dish-pho",
    ) as unknown as Parameters<typeof planRoundDish>[2],
    "user-sup-1",
    "ROUND1_BATCH1",
  );
  assert.equal(harness.batches.length, 1);
  const phoBatch = harness.batches[0];
  assert.equal(phoBatch.dishId, "dish-pho");
  assert.equal(phoBatch.sampleStrategy, "TOP_UP");
  assert.equal(phoBatch.status, "PENDING_APPROVAL");
  // Đồ tươi (Thịt bò) được lấy thêm mẫu trên lô Đợt 1; đồ khô (Bánh phở khô) giữ từ kho ngay.
  const beefLine = phoBatch.cookingBatchLots.find(
    (l) => l.ingredientLotId === "lot-beef",
  )!;
  const dryLine = phoBatch.cookingBatchLots.find(
    (l) => l.ingredientLotId === "lot-dry",
  )!;
  assert.ok(beefLine.sampleQuantity.gt(0));
  assert.ok(dryLine.sampleQuantity.gt(0));
  assert.equal(dryLine.quantityUsed.toString(), "1.6");

  // 2. deliveryTopUpStatus trước khi kho duyệt báo chờ kho duyệt món Phở bò (không vướng Bò xào bữa trưa).
  harness.setDishPlanStatus("dish-pho", "PENDING_WAREHOUSE");
  const waitingTopUp = await supplyRoundService.deliveryTopUpStatus(
    tx,
    "del-1",
  );
  assert.equal(waitingTopUp.length, 1);
  assert.equal(waitingTopUp[0].ready, true);
  assert.equal(waitingTopUp[0].approved, false);
  assert.deepEqual(waitingTopUp[0].waitingFor, ["Kho trường duyệt món Phở bò"]);

  // 3. Kho duyệt món Phở bò → ROUND1_APPROVED, sau đó Đợt 1 nhận hàng (chưa có Đợt 2).
  await supplyRoundRepository.approveBatches(
    tx,
    harness.round1.id,
    "dish-pho",
    "ROUND1_APPROVED",
  );
  assert.equal(phoBatch.status, "ROUND1_APPROVED");
  harness.setDeliveryReceived();
  await supplyRoundService.finalizeReceivedDay(
    tx,
    SCHOOL_ID,
    DELIVERY_DATE,
    new Date("2026-12-15T05:45:00.000Z"),
  );
  assert.equal(phoBatch.status, "CONFIRMED");

  // 4. Khi lập Đợt 1 chuẩn cho các món còn lại (bữa trưa), Bò xào vẫn dùng CUT trên phần gốc còn lại (1.2 kg = 20 suất).
  await planRoundDish(
    tx,
    harness.round1,
    harness.occurrences.filter(
      (o) => o.dishId === "dish-lunch",
    ) as unknown as Parameters<typeof planRoundDish>[2],
    "system",
    "ROUND1",
  );
  const lunchBatch = harness.batches.find((b) => b.dishId === "dish-lunch")!;
  assert.equal(lunchBatch.sampleStrategy, "CUT");
  assert.equal(lunchBatch.status, "ROUND1_APPROVED");

  // 5. refreshCompensations bỏ qua phần mẫu của Phở bò (bữa Đợt 1), chỉ ghi bù cho Bò xào (CUT).
  await refreshCompensations(tx, harness.round1);
  const comps = harness.getCompensations();
  assert.equal(comps.length, 1);
  assert.equal(comps[0].ingredientEntryId, "beef");
  const lunchCutSample = lunchBatch.cookingBatchLots[0].sampleQuantity;
  assert.equal(comps[0].sampleQuantity.toString(), lunchCutSample.toString());

  // 6. hasRoundDishBatch ngăn Đợt 1 lập lại món bữa Đợt 1 đã có mẻ; finalizeReceivedDay chạy lại không đụng mẻ CONFIRMED.
  assert.equal(
    await roundSampleRepository.hasRoundDishBatch(
      tx,
      harness.round1.id,
      "dish-pho",
    ),
    true,
  );
  await supplyRoundService.finalizeReceivedDay(
    tx,
    SCHOOL_ID,
    DELIVERY_DATE,
    new Date("2026-12-15T07:10:00.000Z"),
  );
  assert.equal(phoBatch.status, "CONFIRMED");
});

void test("T24-1 COMBINE_LOTS & không có bữa Đợt 1: không tạo mẫu TOP_UP; nấu chung cắt mẫu bữa sáng trong mẻ Đợt 1 (specs/batch1-mid-meal)", async () => {
  const noMealHarness = createRoundFlowHarness({
    hasBatch1Meal: false,
    cookingMode: "SEPARATE_BY_LOT",
  });
  noMealHarness.setDeliveryReceived();
  noMealHarness.beefLot.receivedQuantity = D(3.2);
  noMealHarness.beefLot.availableQuantity = D(3.2);
  noMealHarness.beefLot.sampleTopUpQuantity = D(0);
  await planRoundDish(
    noMealHarness.tx,
    noMealHarness.round1,
    noMealHarness.occurrences.filter(
      (o) => o.dishId === "dish-pho",
    ) as unknown as Parameters<typeof planRoundDish>[2],
    "system",
    "ROUND1",
  );
  assert.equal(noMealHarness.batches[0].sampleStrategy, "CUT");

  const combineHarness = createRoundFlowHarness({
    hasBatch1Meal: true,
    cookingMode: "COMBINE_LOTS",
  });
  combineHarness.setDeliveryReceived();
  combineHarness.beefLot.receivedQuantity = D(3.2);
  combineHarness.beefLot.availableQuantity = D(3.2);
  combineHarness.beefLot.sampleTopUpQuantity = D(0);
  await planRoundDish(
    combineHarness.tx,
    combineHarness.round1,
    combineHarness.occurrences.filter(
      (o) => o.dishId === "dish-pho",
    ) as unknown as Parameters<typeof planRoundDish>[2],
    "system",
    "ROUND1",
  );
  // Nấu chung: bữa sáng không có Đợt 2 để đặt mẫu nên cắt ngay trong mẻ Đợt 1, không TOP_UP.
  assert.equal(combineHarness.batches[0].sampleStrategy, "CUT");
});

void test("T24-1 Đợt 2 bù mẫu: bỏ qua nguyên liệu chỉ thuộc bữa Đợt 1, vẫn giữ bù mẫu cho nguyên liệu dùng chung bữa trưa", async () => {
  const demandItems = [
    {
      ingredientEntryId: "breakfast-herb",
      ingredientId: "ing-herb",
      name: "Hành lá",
      supplierId: SUPPLIER_ID,
      supplierName: "NCC",
      quantity: 0,
      carryOverQuantity: 0,
      orderQuantity: 0,
      unit: "kg",
      details: [],
    },
    {
      ingredientEntryId: "beef",
      ingredientId: "ing-beef",
      name: "Thịt bò",
      supplierId: SUPPLIER_ID,
      supplierName: "NCC",
      quantity: 1.5,
      carryOverQuantity: 0,
      orderQuantity: 1.5,
      unit: "kg",
      details: [],
    },
  ];
  const compRows = [
    {
      ingredientEntryId: "breakfast-herb",
      ingredientId: "ing-herb",
      name: "Hành lá",
      supplierId: SUPPLIER_ID,
      supplierName: "NCC",
      quantity: 0.2,
      unit: "kg",
      sourceUnit: "kg",
    },
    {
      ingredientEntryId: "beef",
      ingredientId: "ing-beef",
      name: "Thịt bò",
      supplierId: SUPPLIER_ID,
      supplierName: "NCC",
      quantity: 150,
      unit: "kg",
      sourceUnit: "g",
    },
  ];
  const adjusted = applySampleCompensation(
    demandItems,
    compRows,
    new Set(["breakfast-herb"]),
  );
  assert.equal(
    adjusted.find((i) => i.ingredientEntryId === "breakfast-herb")
      ?.orderQuantity,
    0,
  );
  assert.equal(
    adjusted.find((i) => i.ingredientEntryId === "beef")
      ?.sampleCompensationQuantity,
    0.15,
  );
  assert.equal(
    adjusted.find((i) => i.ingredientEntryId === "beef")?.orderQuantity,
    1.65,
  );

  // Kiểm tra đầy đủ loadFreshDemand Đợt 2 bỏ qua compensation của nguyên liệu chỉ có ở bữa Đợt 1.
  const windows = batch1TimeWindows(true);
  const herbEntry = {
    handlingType: "DIRECT_USE",
    status: "ACTIVE",
    wasteRate: D(0),
    Ingredient: {
      id: "ing-herb",
      name: "Hành lá",
      defaultUnit: "kg",
      supplierId: SUPPLIER_ID,
      Supplier: { name: "NCC" },
    },
  };
  const beefEntry = {
    handlingType: "DIRECT_USE",
    status: "ACTIVE",
    wasteRate: D(0),
    Ingredient: {
      id: "ing-beef",
      name: "Thịt bò",
      defaultUnit: "kg",
      supplierId: SUPPLIER_ID,
      Supplier: { name: "NCC" },
    },
  };
  const mockFreshTx = {
    schoolGrade: {
      findMany: () => ok([{ id: "g1", name: "Khối 1" }]),
    },
    schoolMeal: {
      findMany: () =>
        ok([
          {
            code: "BREAKFAST",
            name: "Bữa sáng",
            sortOrder: 1,
            servingStart: windows.meals[0].servingStart,
          },
          {
            code: "LUNCH",
            name: "Bữa trưa",
            sortOrder: 2,
            servingStart: windows.meals[1].servingStart,
          },
        ]),
    },
    schoolProcessWindow: {
      findMany: () => ok(windows.windows),
    },
    weeklyMenu: {
      findMany: () =>
        ok([
          {
            id: "wm-1",
            title: "Toàn trường",
            isSchoolWide: true,
            grades: [],
            menuDays: [
              {
                menuDayDishes: [
                  {
                    dishId: "dish-pho",
                    mealType: "BREAKFAST",
                    schoolMeal: { code: "BREAKFAST" },
                    Dish: { name: "Phở" },
                  },
                  {
                    dishId: "dish-lunch",
                    mealType: "LUNCH",
                    schoolMeal: { code: "LUNCH" },
                    Dish: { name: "Bò xào" },
                  },
                ],
              },
            ],
          },
        ]),
    },
    dishGradeRecipe: {
      findMany: () =>
        ok([
          {
            dishId: "dish-pho",
            gradeId: "g1",
            portionQuantity: D(100),
            dish: {
              standardQuantity: D(100),
              dishIngredientEntries: [
                {
                  ingredientEntryId: "breakfast-herb",
                  requiredQuantity: D(10),
                  unit: "g",
                  IngredientEntry: herbEntry,
                },
              ],
            },
          },
          {
            dishId: "dish-lunch",
            gradeId: "g1",
            portionQuantity: D(100),
            dish: {
              standardQuantity: D(100),
              dishIngredientEntries: [
                {
                  ingredientEntryId: "beef",
                  requiredQuantity: D(60),
                  unit: "g",
                  IngredientEntry: beefEntry,
                },
              ],
            },
          },
        ]),
    },
    class: {
      findMany: () =>
        ok([
          {
            id: "c1",
            name: "1A",
            gradeId: "g1",
            registeredMealPortions: 20,
            dailyMealPortions: [
              {
                totalPortions: 20,
                mealType: "BREAKFAST",
                schoolMeal: { code: "BREAKFAST" },
              },
              {
                totalPortions: 20,
                mealType: "LUNCH",
                schoolMeal: { code: "LUNCH" },
              },
            ],
          },
        ]),
    },
    supplyBatch1GradePortion: {
      findMany: () => ok([{ gradeId: "g1", portions: 10 }]),
    },
    supplyRequest: {
      count: () => ok(1),
    },
    supplyRequestItem: {
      findMany: () =>
        ok([{ ingredientEntryId: "beef", requestedQuantity: D(0.6) }]),
    },
    supplyRound: {
      findUnique: ({
        where,
      }: {
        where: { schoolId_deliveryDate_batchNo: { batchNo: number } };
      }) =>
        ok(
          where.schoolId_deliveryDate_batchNo.batchNo === 1
            ? { status: "READY" }
            : null,
        ),
    },
    supplyBatch1Carryover: {
      findMany: () => ok([]),
    },
    supplyRoundCompensation: {
      findMany: () =>
        ok([
          {
            ingredientEntryId: "breakfast-herb",
            sampleQuantity: D(0.1),
            unit: "kg",
            ingredientEntry: {
              Ingredient: {
                id: "ing-herb",
                name: "Hành lá",
                defaultUnit: "kg",
                supplierId: SUPPLIER_ID,
                Supplier: { name: "NCC" },
              },
            },
          },
          {
            ingredientEntryId: "beef",
            sampleQuantity: D(150),
            unit: "g",
            ingredientEntry: {
              Ingredient: {
                id: "ing-beef",
                name: "Thịt bò",
                defaultUnit: "kg",
                supplierId: SUPPLIER_ID,
                Supplier: { name: "NCC" },
              },
            },
          },
        ]),
    },
    cookingBatch: {
      findMany: () => ok([]),
    },
  } as unknown as Prisma.TransactionClient;

  const freshDemand = await loadFreshDemand(
    mockFreshTx,
    SCHOOL_ID,
    "2026-12-15",
    2,
  );
  const herbDemand = freshDemand.items.find(
    (i) => i.ingredientEntryId === "breakfast-herb",
  );
  assert.equal(herbDemand?.sampleCompensationQuantity ?? 0, 0);
  assert.equal(herbDemand?.orderQuantity ?? 0, 0);
  const beefDemand = freshDemand.items.find(
    (i) => i.ingredientEntryId === "beef",
  );
  assert.ok(beefDemand);
  assert.equal(beefDemand.sampleCompensationQuantity, 0.15);
  assert.equal(beefDemand.orderQuantity, 0.75);
});

void test("T24-1 roundLots: lô đang giao trừ phần lấy thêm lưu mẫu; lô đã nhận dùng tồn hiện tại (đã trừ phần nấu bữa Đợt 1)", async () => {
  const lot = (
    id: string,
    status: "BLOCKED" | "AVAILABLE",
    received: number,
    available: number,
    topUp: number,
  ) => ({
    id,
    unit: "kg",
    status,
    availableQuantity: D(available),
    receivedQuantity: D(received),
    sampleTopUpQuantity: D(topUp),
    sourceFacilityId: "fac-1",
    DeliveryItem: {
      ingredientEntryId: "beef",
      sourceFacilityId: "fac-1",
      SupplyRequestItem: null,
      Delivery: { status: status === "BLOCKED" ? "PREPARING" : "RECEIVED" },
    },
  });
  const tx = {
    ingredientLot: {
      findMany: () =>
        Promise.resolve([
          // Đang giao: 3.4 kg gồm 0.2 kg NCC lấy thêm để lưu mẫu → dùng được 3.2 kg.
          lot("incoming", "BLOCKED", 3.4, 0, 0.2),
          // Đã nhận 3.4 kg, bữa Đợt 1 đã nấu hết 2.2 kg → còn 1.2 kg.
          lot("received", "AVAILABLE", 3.4, 1.2, 0.2),
        ]),
    },
  } as unknown as Prisma.TransactionClient;
  const lots = await roundSampleRepository.roundLots(
    tx,
    { schoolId: SCHOOL_ID, deliveryDate: DELIVERY_DATE, batchNo: 2 },
    ["beef"],
  );
  const byId = new Map(lots.map((row) => [row.id, row.quantity.toString()]));
  assert.equal(byId.get("incoming"), "3.2");
  assert.equal(byId.get("received"), "1.2");
});

// specs/batch1-min-unit-allergy-plan FR-002: món không có suất Đợt 1 (vd. món riêng cho nhóm dị ứng, dị ứng
// tính ở Đợt 2) thì lập mẻ Đợt 1 bỏ qua, không báo "Chưa có số suất của đợt"; Đợt 2 lập mẻ cho món.
void test("Đợt 1: món 0 suất được bỏ qua, không lập mẻ và không báo lỗi", async () => {
  const harness = createRoundFlowHarness({
    hasBatch1Meal: false,
    cookingMode: "SEPARATE_BY_LOT",
  });
  harness.setDeliveryReceived();
  (
    harness.tx as unknown as {
      supplyBatch1GradePortion: { findMany: () => Promise<unknown[]> };
    }
  ).supplyBatch1GradePortion.findMany = () =>
    Promise.resolve([{ gradeId: "grade-1", portions: 0 }]);
  const version = await planRoundDish(
    harness.tx,
    harness.round1,
    harness.occurrences.filter(
      (o) => o.dishId === "dish-pho",
    ) as unknown as Parameters<typeof planRoundDish>[2],
    "system",
    "ROUND1",
  );
  assert.equal(typeof version, "string");
  assert.equal(harness.batches.length, 0);
});
