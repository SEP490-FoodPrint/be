import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import express from "express";
import { ORG_TYPES, ROLES } from "../src/constants/roles";
import { Prisma } from "../src/generated/prisma/client";
import { globalErrorHandler } from "../src/middlewares/error.middleware";
import type {
  DemandItem,
  loadForecastDemand,
} from "../src/modules/supply-order/fresh-demand.service";
import {
  loadSupplierSchoolScope,
  type SupplierForecastDb,
} from "../src/modules/supplier-supply-forecast/supplier-supply-forecast.repository";
import { createSupplierSupplyForecastRouter } from "../src/modules/supplier-supply-forecast/supplier-supply-forecast.routes";
import {
  createSupplierSupplyForecastService,
  isDateInContracts,
  isWeekMealPaused,
  supplierSupplyForecastScope,
} from "../src/modules/supplier-supply-forecast/supplier-supply-forecast.service";
import type { AuthPrincipal } from "../src/types/auth";

const date = (value: string) => new Date(value);
const time = (value: string) => date(`1970-01-01T${value}:00Z`);
const monday = date("2026-12-21");
const nextMonday = date("2026-12-28");
const supplierId = "supplier-a";
const principal: AuthPrincipal = {
  id: "actor",
  username: "actor",
  fullName: "Tài khoản NCC",
  roleId: "role",
  role: ROLES.INGREDIENT_SUPPLIER_ADMIN,
  orgType: ORG_TYPES.SUPPLIER,
  supplierId,
  schoolId: null,
  communeFoodSafetyUnitId: null,
  permissions: ["delivery.view"],
};
const contract = { startsOn: monday, endsOn: date("2026-12-25") };
const activeContract = { supplierId, status: "ACTIVE" };

void test("scope truy vấn đúng NCC và hợp đồng ACTIVE, giữ trường SUSPENDED", async () => {
  const tx = {
    school: {
      findMany: (args: object) => {
        assert.deepEqual(args, {
          where: {
            id: "school-a",
            supplierContracts: { some: activeContract },
          },
          select: {
            id: true,
            name: true,
            supplierContracts: {
              where: activeContract,
              select: { startsOn: true, endsOn: true },
            },
            schoolSupplierRelationships: {
              where: { supplierId, status: { in: ["ACTIVE", "SUSPENDED"] } },
              select: { status: true },
            },
            processWindows: {
              where: {
                process: {
                  in: [
                    "SUPPLY_REQUEST_BATCH_1",
                    "DELIVERY_RECEIPT_BATCH_1",
                    "SUPPLY_REQUEST_BATCH_2",
                    "DELIVERY_RECEIPT_BATCH_2",
                  ],
                },
              },
              select: { process: true, timeOfDay: true },
            },
          },
        });
        return [
          {
            id: "school-a",
            name: "Trường A",
            supplierContracts: [contract],
            schoolSupplierRelationships: [{ status: "SUSPENDED" }],
            processWindows: [
              { process: "DELIVERY_RECEIPT_BATCH_1", timeOfDay: time("08:00") },
            ],
          },
        ];
      },
    },
    supplierRestriction: {
      findFirst: (args: object) => {
        assert.deepEqual(args, {
          where: {
            supplierId,
            restrictionType: "PAUSE_INTAKE",
            isActive: true,
            liftedAt: null,
          },
          select: { id: true },
        });
        return { id: "pause" };
      },
    },
  } as unknown as SupplierForecastDb;
  assert.deepEqual(await loadSupplierSchoolScope(tx, supplierId, "school-a"), {
    intakePaused: true,
    schools: [
      {
        schoolId: "school-a",
        schoolName: "Trường A",
        contracts: [contract],
        relationshipStatus: "SUSPENDED",
        windows: new Map([["DELIVERY_RECEIPT_BATCH_1", time("08:00")]]),
      },
    ],
  });
});

void test("hợp đồng tính cả ngày bắt đầu và ngày hiệu lực chấm dứt", () => {
  const shortened = { startsOn: monday, endsOn: date("2026-12-23") };
  assert.equal(isDateInContracts(date("2026-12-20"), [shortened]), false);
  assert.equal(isDateInContracts(monday, [shortened]), true);
  assert.equal(isDateInContracts(date("2026-12-23"), [shortened]), true);
  assert.equal(isDateInContracts(date("2026-12-24"), [shortened]), false);
  assert.equal(
    isDateInContracts(date("2026-12-24"), [shortened, contract]),
    true,
  );
  assert.equal(isDateInContracts(monday, []), false);
});

void test("hợp đồng thiếu ngày kết thúc có hiệu lực từ ngày bắt đầu", () => {
  const openEnded = { startsOn: monday, endsOn: null };
  assert.equal(isDateInContracts(date("2026-12-20"), [openEnded]), false);
  assert.equal(isDateInContracts(monday, [openEnded]), true);
  assert.equal(isDateInContracts(date("2026-12-22"), [openEnded]), true);
});

void test("hợp đồng thiếu ngày bắt đầu có hiệu lực đến hết ngày kết thúc", () => {
  const openStart = { startsOn: null, endsOn: monday };
  assert.equal(isDateInContracts(date("2026-12-20"), [openStart]), true);
  assert.equal(isDateInContracts(monday, [openStart]), true);
  assert.equal(isDateInContracts(date("2026-12-22"), [openStart]), false);
});

function mockSchool(id: string, name: string, receipt?: string) {
  const processWindows = [
    { process: "SUPPLY_REQUEST_BATCH_1", timeOfDay: time("06:00") },
  ];
  if (receipt)
    processWindows.push({
      process: "DELIVERY_RECEIPT_BATCH_1",
      timeOfDay: time(receipt),
    });
  return {
    id,
    name,
    processWindows,
    supplierContracts: [contract],
    schoolSupplierRelationships: [{ status: "ACTIVE" }],
  };
}

const menu = (gradeIds: string[], dates: string[], isSchoolWide = false) => ({
  isSchoolWide,
  grades: gradeIds.map((gradeId) => ({ gradeId })),
  menuDays: dates.map((value) => ({ menuDate: date(value) })),
});

void test("timeline sắp theo giờ gửi đơn đợt 1, rồi tên; thống kê tuần theo thực đơn đã duyệt", async () => {
  const schoolB = mockSchool("b", "Trường B", "07:00");
  const schoolA = mockSchool("a", "Trường A", "08:00");
  const early = mockSchool("early", "Trường C");
  early.processWindows[0].timeOfDay = time("05:00");
  const missing = mockSchool("missing", "Trường 0");
  missing.processWindows = [];
  const schools = [schoolB, missing, schoolA, early];
  const schoolIds = schools.map(({ id }) => id);
  schoolA.schoolSupplierRelationships[0].status = "SUSPENDED";
  schoolA.supplierContracts.push({
    startsOn: monday,
    endsOn: date("2026-12-23"),
  });
  schoolA.processWindows.push({
    process: "DELIVERY_RECEIPT_BATCH_2",
    timeOfDay: time("11:00"),
  });
  const classes = [{ gradeId: "g1" }, { gradeId: "g2" }];
  const tx = {
    school: {
      findMany: (args: { where: object; select: Record<string, unknown> }) => {
        if (!args.select.weeklyMenus) {
          assert.deepEqual(args.where, {
            id: undefined,
            supplierContracts: { some: activeContract },
          });
          return schools;
        }
        assert.deepEqual(args.where, { id: { in: schoolIds } });
        assert.deepEqual(args.select.weeklyMenus, {
          where: { weekStartDate: monday, status: "APPROVED" },
          select: {
            isSchoolWide: true,
            grades: { select: { gradeId: true } },
            menuDays: {
              where: { menuDate: { gte: monday, lt: nextMonday } },
              select: { menuDate: true },
            },
          },
        });
        assert.deepEqual(args.select.classes, {
          where: {
            status: "ACTIVE",
            registeredMealPortions: { gt: 0 },
            gradeId: { not: null },
          },
          select: { gradeId: true },
        });
        assert.deepEqual(args.select.mealPauses, {
          where: {
            status: "ACTIVE",
            fromDate: { lt: nextMonday },
            OR: [{ toDate: null }, { toDate: { gte: monday } }],
          },
          select: { fromDate: true, toDate: true },
        });
        return [
          {
            id: "a",
            classes,
            mealPauses: [{ fromDate: date("2026-12-23"), toDate: null }],
            weeklyMenus: [
              menu(["g1"], ["2026-12-21", "2026-12-23", "2026-12-26"]),
              menu(["g2"], ["2026-12-21", "2026-12-22"]),
            ],
          },
          {
            id: "b",
            classes,
            mealPauses: [],
            weeklyMenus: [menu(["g1"], ["2026-12-21"])],
          },
          {
            id: "early",
            classes,
            mealPauses: [],
            weeklyMenus: [menu([], ["2026-12-21", "2026-12-26"], true)],
          },
          { id: "missing", classes, mealPauses: [], weeklyMenus: [] },
        ];
      },
    },
    supplierRestriction: { findFirst: () => Promise.resolve({ id: "pause" }) },
    supplyRequest: {
      groupBy: (args: object) => {
        assert.deepEqual(args, {
          by: ["schoolId", "requestedDeliveryDate", "batchNo"],
          where: {
            supplierId,
            schoolId: { in: schoolIds },
            requestedDeliveryDate: { gte: monday, lt: nextMonday },
            batchNo: { in: [1, 2] },
            orderType: "DIRECT_USE",
            status: { notIn: ["DRAFT", "CANCELLED"] },
          },
        });
        return [
          { schoolId: "a", requestedDeliveryDate: monday, batchNo: 1 },
          { schoolId: "a", requestedDeliveryDate: monday, batchNo: 2 },
        ];
      },
    },
  } as unknown as SupplierForecastDb;
  const service = createSupplierSupplyForecastService(() =>
    Promise.resolve(tx),
  );
  const result = await service.listSchools({ weekStart: monday }, principal);
  assert.equal(result.intakePaused, true);
  assert.deepEqual(
    result.schools.map(({ schoolId }) => schoolId),
    ["early", "a", "b", "missing"],
  );
  assert.deepEqual(result.schools[1], {
    schoolId: "a",
    schoolName: "Trường A",
    relationshipStatus: "SUSPENDED",
    contractEndsOn: "2026-12-23",
    batch1: { start: "06:00", end: "08:00" },
    batch2: { start: null, end: "11:00" },
    week: { menuStatus: "OK", orderedCells: 2, totalCells: 4 },
  });
  assert.deepEqual(
    result.schools.map(({ week }) => week.menuStatus),
    ["OK", "OK", "PARTIAL_MENU", "NO_MENU"],
  );
  assert.equal(result.schools[0].week.totalCells, 2);
  assert.deepEqual(result.schools[0].batch1, { start: "05:00", end: null });
  assert.equal(result.schools[3].batch1, null);
});

void test("scope dùng quyền giao hàng hiện có cho ba mã vai trò NCC", () => {
  for (const [role, permission] of [
    [ROLES.INGREDIENT_SUPPLIER_ADMIN, "delivery.view"],
    [ROLES.INGREDIENT_SUPPLIER_STAFF, "delivery.manage"],
    ["INGREDIENT_SUPPLIER", "delivery.receive"],
  ]) {
    assert.deepEqual(
      supplierSupplyForecastScope({
        ...principal,
        role,
        permissions: [permission],
      }),
      { supplierId },
    );
  }
  assert.throws(
    () => supplierSupplyForecastScope({ ...principal, permissions: [] }),
    { statusCode: 403 },
  );
});

void test("GET schools mặc định theo giờ Việt Nam, trả 400 sai Thứ Hai và 403 ngoài NCC", async (t) => {
  const tx = {
    school: { findMany: () => [] },
    supplierRestriction: { findFirst: () => Promise.resolve(null) },
  } as unknown as SupplierForecastDb;
  // 00:30 thứ Hai ở Việt Nam, vẫn là Chủ Nhật theo UTC.
  const service = createSupplierSupplyForecastService(
    () => Promise.resolve(tx),
    () => date("2026-12-20T17:30:00Z"),
  );
  const app = express();
  const endpoint = "/api/supplier-supply-forecast";
  app.use(
    endpoint,
    createSupplierSupplyForecastRouter(service, (req, _res, next) => {
      req.auth =
        req.headers["x-test-org"] === "school"
          ? {
              ...principal,
              orgType: ORG_TYPES.SCHOOL,
              role: ROLES.SCHOOL_MANAGEMENT_BOARD,
              schoolId: "school-a",
              supplierId: null,
            }
          : principal;
      next();
    }),
  );
  app.use(globalErrorHandler);
  const server = app.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  const baseUrl = `http://127.0.0.1:${address.port}${endpoint}/schools`;
  async function get(path: string, org?: string) {
    const response = await fetch(baseUrl + path, {
      headers: org ? { "x-test-org": org } : undefined,
    });
    return {
      status: response.status,
      body: (await response.json()) as unknown,
    };
  }
  for (const path of ["", "?weekStart="]) {
    const result = await get(path);
    assert.equal(result.status, 200);
    assert.deepEqual((result.body as { data: unknown }).data, {
      weekStart: "2026-12-28",
      intakePaused: false,
      schools: [],
    });
  }
  const invalid = await get("?weekStart=2026-12-22");
  assert.equal(invalid.status, 400);
  assert.equal(
    (invalid.body as { error: { fields: { field: string }[] } }).error.fields[0]
      .field,
    "weekStart",
  );
  assert.equal((await get("?weekStart=2026-02-30")).status, 400);
  assert.equal((await get("?weekStart=2026-12-21", "school")).status, 403);
  const detailPath = `/${detailSchoolId}/week`;
  assert.equal((await get(detailPath)).status, 404);
  assert.equal((await get(detailPath, "school")).status, 403);
  assert.equal((await get("/invalid/week")).status, 400);
  for (const value of ["", "2026-12-22", "2026-02-30"]) {
    assert.equal((await get(`${detailPath}?weekStart=${value}`)).status, 400);
  }
});

const detailSchoolId = "93784702-840c-4597-8be5-cb572d098fad";
const weekdays = Array.from(
  { length: 5 },
  (_, index) => `2026-12-${21 + index}`,
);
const detailQuery = { schoolId: detailSchoolId, weekStart: monday };

function requestedOrder(
  day: string,
  id: string,
  quantity: number,
  status = "SENT",
) {
  return {
    id,
    requestNo: `REQ-${id}`,
    status,
    schoolId: detailSchoolId,
    supplierId,
    weekId: "supply-week",
    orderType: "DIRECT_USE",
    requestedDeliveryDate: date(day),
    batchNo: 1,
    supplyRequestItems: [
      {
        ingredientEntryId: "entry-a",
        unit: "kg",
        requestedQuantity: new Prisma.Decimal(quantity),
        IngredientEntry: { Ingredient: { name: "Cà rốt" } },
      },
    ],
  };
}

function demandItem(changes: Partial<DemandItem> = {}): DemandItem {
  return {
    ingredientEntryId: "entry-a",
    ingredientId: "ingredient-a",
    name: "Cà rốt",
    unit: "kg",
    supplierId,
    supplierName: "NCC A",
    quantity: 9,
    carryOverQuantity: 0,
    orderQuantity: 2.2226,
    roundedOrderQuantity: 1.2346,
    details: [],
    ...changes,
  };
}

const forecastWith: (items: DemandItem[]) => typeof loadForecastDemand =
  (items) => (_db, _schoolId, day, batchNo) =>
    Promise.resolve({
      status: "OK",
      date: day,
      batchNo,
      batch1Saved: false,
      schoolWide: true,
      grades: [],
      items,
    });

function mockWeek({
  orders = [],
  menus = [{ ...menu([], weekdays, true), status: "APPROVED" }],
  approvedWeeks = [],
  pauses = [],
  suspended = false,
  intakePaused = false,
  endsOn = contract.endsOn,
  loadDemand = forecastWith([]),
}: {
  orders?: ReturnType<typeof requestedOrder>[];
  menus?: (ReturnType<typeof menu> & { status: string })[];
  approvedWeeks?: Date[];
  pauses?: { fromDate: Date; toDate: Date | null }[];
  suspended?: boolean;
  intakePaused?: boolean;
  endsOn?: Date;
  loadDemand?: typeof loadForecastDemand;
} = {}) {
  const calls: [string, number][] = [];
  let defaultWeekLookups = 0;
  const school = mockSchool(detailSchoolId, "Trường A", "08:00");
  school.supplierContracts = [{ startsOn: monday, endsOn }];
  if (suspended) school.schoolSupplierRelationships[0].status = "SUSPENDED";
  const db = {
    school: {
      findMany(args: { where: object }) {
        assert.deepEqual(args.where, {
          id: detailSchoolId,
          supplierContracts: { some: activeContract },
        });
        return [school];
      },
      findUnique: () => ({
        classes: [{ gradeId: "g1" }, { gradeId: "g2" }],
        weeklyMenus: menus,
        mealPauses: pauses,
      }),
    },
    weeklyMenu: {
      findFirst(args: object) {
        defaultWeekLookups++;
        assert.deepEqual(args, {
          where: {
            schoolId: detailSchoolId,
            status: "APPROVED",
            OR: [
              { weekStartDate: nextMonday },
              { weekStartDate: { lte: monday } },
            ],
          },
          orderBy: { weekStartDate: "desc" },
          select: { weekStartDate: true },
        });
        const preferred = approvedWeeks
          .filter((week) => week <= monday || +week === +nextMonday)
          .sort((a, b) => +b - +a)[0];
        return preferred ? { weekStartDate: preferred } : null;
      },
    },
    supplierRestriction: {
      findFirst: () => (intakePaused ? { id: "pause" } : null),
    },
    supplyRequest: {
      findMany(args: {
        where: {
          requestedDeliveryDate: { gte: Date; lt: Date };
          status: { notIn: string[] };
        };
        select: { supplyRequestItems: { where: object } };
      }) {
        const { requestedDeliveryDate, status } = args.where;
        assert.deepEqual(args.where, {
          supplierId,
          schoolId: detailSchoolId,
          requestedDeliveryDate,
          batchNo: { in: [1, 2] },
          orderType: "DIRECT_USE",
          status: { notIn: ["DRAFT", "CANCELLED"] },
        });
        assert.deepEqual(args.select.supplyRequestItems.where, {
          IngredientEntry: {
            schoolId: detailSchoolId,
            Ingredient: { supplierId },
          },
        });
        return orders.filter(
          (order) =>
            order.requestedDeliveryDate >= requestedDeliveryDate.gte &&
            order.requestedDeliveryDate < requestedDeliveryDate.lt &&
            order.schoolId === detailSchoolId &&
            order.supplierId === supplierId &&
            order.orderType === "DIRECT_USE" &&
            !status.notIn.includes(order.status),
        );
      },
    },
  } as unknown as SupplierForecastDb;
  const service = createSupplierSupplyForecastService(
    () => Promise.resolve(db),
    () => date("2026-12-20T17:30:00Z"),
    (tx, schoolId, day, batchNo) => {
      assert.equal(tx, db);
      assert.equal(schoolId, detailSchoolId);
      calls.push([day, batchNo]);
      return loadDemand(tx, schoolId, day, batchNo);
    },
  );
  return { service, calls, defaultWeekLookups: () => defaultWeekLookups };
}

void test("dự trù dùng lượng ghi đơn thật, lọc dòng NCC khác và lượng không dương", async () => {
  const { service, defaultWeekLookups } = mockWeek({
    loadDemand: forecastWith([
      demandItem(),
      demandItem({
        ingredientEntryId: "fallback",
        roundedOrderQuantity: undefined,
      }),
      demandItem({ ingredientEntryId: "other", supplierId: "supplier-b" }),
      demandItem({ ingredientEntryId: "zero", roundedOrderQuantity: 0 }),
      demandItem({ ingredientEntryId: "negative", roundedOrderQuantity: -1 }),
    ]),
  });
  const result = await service.getSchoolWeek(detailQuery, principal);
  assert.equal(defaultWeekLookups(), 0);
  assert.equal(result.defaultWeekReason, null);
  assert.deepEqual(
    result.days.map(({ date }) => date),
    weekdays,
  );
  assert.deepEqual(result.days[0].batches[0], {
    batchNo: 1,
    status: "FORECAST",
    deliveryTime: "08:00",
    items: [
      {
        ingredientEntryId: "entry-a",
        name: "Cà rốt",
        unit: "kg",
        quantity: 1.235,
      },
      {
        ingredientEntryId: "fallback",
        name: "Cà rốt",
        unit: "kg",
        quantity: 2.223,
      },
    ],
    orders: [],
  });
  assert.equal(result.days[0].batches[1].deliveryTime, null);
});

void test("đơn tuần tô xanh từng ngày Đợt 1, liệt kê đơn và cộng lượng theo nguyên liệu", async () => {
  const { service, calls } = mockWeek({
    orders: [
      ...weekdays.map((day, index) =>
        requestedOrder(day, `week-${index}`, 1.1),
      ),
      requestedOrder(weekdays[0], "replacement", 0.2),
      requestedOrder(weekdays[0], "cancelled", 100, "CANCELLED"),
      { ...requestedOrder(weekdays[0], "dry", 100), orderType: "DRY_STOCK" },
      {
        ...requestedOrder(weekdays[0], "other", 100),
        supplierId: "supplier-b",
      },
    ],
    loadDemand: forecastWith([demandItem()]),
  });
  const { days } = await service.getSchoolWeek(detailQuery, principal);
  assert(days.every(({ batches }) => batches[0].status === "ORDERED"));
  assert(days.every(({ batches }) => batches[1].status === "FORECAST"));
  assert.deepEqual(
    calls,
    weekdays.map((day) => [day, 2]),
  );
  assert.deepEqual(days[0].batches[0].orders, [
    { requestId: "week-0", requestNo: "REQ-week-0" },
    { requestId: "replacement", requestNo: "REQ-replacement" },
  ]);
  assert.equal(days[0].batches[0].items[0].quantity, 1.3);
});

void test("hủy đơn cuối cùng, hoặc chỉ có bản nháp, vẫn tính dự trù", async () => {
  const { service } = mockWeek({
    orders: [
      requestedOrder(weekdays[0], "cancelled", 100, "CANCELLED"),
      requestedOrder(weekdays[0], "draft", 100, "DRAFT"),
    ],
    loadDemand: forecastWith([demandItem()]),
  });
  const result = await service.getSchoolWeek(detailQuery, principal);
  assert.equal(result.days[0].batches[0].status, "FORECAST");
  assert.deepEqual(result.days[0].batches[0].orders, []);
});

void test("trạng thái thực đơn thiếu bỏ số dự trù và giữ đơn đã đặt", async () => {
  const { service } = mockWeek({
    orders: [{ ...requestedOrder(weekdays[2], "ordered", 1), batchNo: 2 }],
    loadDemand: async (db, schoolId, day, batchNo) => {
      if (day === weekdays[0]) return { status: "NO_MENU" };
      if (day === weekdays[1])
        return { status: "PARTIAL_MENU", approvedGrades: 1, totalGrades: 2 };
      if (day === weekdays[2] || batchNo === 2)
        return { status: "DATA_INCOMPLETE" };
      return forecastWith([demandItem()])(db, schoolId, day, batchNo);
    },
  });
  const { days } = await service.getSchoolWeek(detailQuery, principal);
  assert.deepEqual(
    days
      .slice(0, 3)
      .map(({ menuStatus, approvedGrades, totalGrades }) => [
        menuStatus,
        approvedGrades,
        totalGrades,
      ]),
    [
      ["NO_MENU", null, null],
      ["PARTIAL_MENU", 1, 2],
      ["DATA_INCOMPLETE", null, null],
    ],
  );
  assert.deepEqual(
    days[2].batches.map(({ status }) => status),
    ["NONE", "ORDERED"],
  );
  assert(
    days[3].batches.every(
      ({ status, items }) => status === "NONE" && !items.length,
    ),
  );
});

void test("giữ đơn ngày nghỉ và ngoài hợp đồng, cuối tuần có thực đơn hoặc đơn mới xuất hiện", async () => {
  const saturday = "2026-12-26";
  const sunday = "2026-12-27";
  const { service, calls } = mockWeek({
    endsOn: date(weekdays[2]),
    menus: [{ ...menu([], [sunday]), status: "PENDING_APPROVAL" }],
    orders: [
      requestedOrder(weekdays[1], "paused", 1),
      requestedOrder(weekdays[3], "past-end", 1),
      requestedOrder(saturday, "saturday", 1),
    ],
    pauses: [{ fromDate: date(weekdays[1]), toDate: date(weekdays[1]) }],
    loadDemand: forecastWith([demandItem()]),
  });
  const { days } = await service.getSchoolWeek(detailQuery, principal);
  assert.deepEqual(
    days.map(({ date }) => date),
    [...weekdays, saturday, sunday],
  );
  assert.equal(days[1].menuStatus, "MEAL_PAUSED");
  assert.equal(days[2].batches[0].status, "FORECAST");
  assert.equal(days[3].menuStatus, "OUT_OF_CONTRACT");
  for (const index of [1, 3, 5])
    assert.deepEqual(
      days[index].batches.map(({ status }) => status),
      ["ORDERED", "NONE"],
    );
  assert.deepEqual(calls.map(([day]) => day).sort(), [
    weekdays[0],
    weekdays[0],
    weekdays[2],
    weekdays[2],
  ]);
});

void test("tạm dừng liên kết hoặc nhận đơn: NONE khi chưa đặt, vẫn giữ đơn", async () => {
  for (const pause of [{ suspended: true }, { intakePaused: true }]) {
    const { service, calls } = mockWeek({
      ...pause,
      orders: [requestedOrder(weekdays[0], "ordered", 2)],
      menus: [{ ...menu(["g1"], [weekdays[0]]), status: "APPROVED" }],
    });
    const result = await service.getSchoolWeek(detailQuery, principal);
    assert.equal(result.intakePaused, pause.intakePaused ?? false);
    assert.equal(
      result.school.relationshipStatus,
      pause.suspended ? "SUSPENDED" : "ACTIVE",
    );
    assert.deepEqual(
      result.days[0].batches.map(({ status }) => status),
      ["ORDERED", "NONE"],
    );
    assert.equal(result.days[0].menuStatus, "PARTIAL_MENU");
    assert.equal(result.days[0].approvedGrades, 1);
    assert.equal(result.days[0].totalGrades, 2);
    assert.equal(result.days[1].menuStatus, "NO_MENU");
    assert.deepEqual(calls, []);
  }
});

void test("tuần mặc định chọn NEXT, CURRENT, LATEST hoặc NONE theo thứ tự", async () => {
  const previous = date("2026-12-14");
  const older = date("2026-11-30");
  const future = date("2027-01-04");
  for (const [reason, expected, approvedWeeks] of [
    ["NEXT", nextMonday, [older, monday, nextMonday, future]],
    ["CURRENT", monday, [previous, monday]],
    ["LATEST", previous, [older, previous, future]],
    ["NONE", nextMonday, [future]],
  ] as const) {
    const { service } = mockWeek({ approvedWeeks: [...approvedWeeks] });
    const result = await service.getSchoolWeek(
      { schoolId: detailSchoolId },
      principal,
    );
    assert.equal(result.defaultWeekReason, reason);
    assert.equal(result.weekStart, expected.toISOString().slice(0, 10));
  }
});

void test("tóm tắt tuần MEAL_PAUSED khi mọi ngày học trong hạn hợp đồng đều tạm dừng bán trú", () => {
  const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
  const monday = d("2026-12-21");
  const open = [{ startsOn: d("2026-09-01"), endsOn: d("2027-05-31") }];
  // Tạm dừng khẩn từ Thứ Hai, chưa có ngày quay lại: cả tuần nghỉ bán trú.
  assert.equal(
    isWeekMealPaused([{ fromDate: monday, toDate: null }], open, monday),
    true,
  );
  // Tạm dừng từ Thứ Tư: Thứ Hai, Thứ Ba vẫn bán trú.
  assert.equal(
    isWeekMealPaused(
      [{ fromDate: d("2026-12-23"), toDate: null }],
      open,
      monday,
    ),
    false,
  );
  // Hợp đồng bắt đầu Thứ Tư: chỉ xét ngày trong hạn hợp đồng.
  assert.equal(
    isWeekMealPaused(
      [{ fromDate: d("2026-12-23"), toDate: d("2026-12-31") }],
      [{ startsOn: d("2026-12-23"), endsOn: null }],
      monday,
    ),
    true,
  );
  // Không có đợt tạm dừng, hoặc tuần không có ngày nào trong hạn hợp đồng.
  assert.equal(isWeekMealPaused([], open, monday), false);
  assert.equal(
    isWeekMealPaused(
      [{ fromDate: monday, toDate: null }],
      [{ startsOn: d("2027-01-04"), endsOn: null }],
      monday,
    ),
    false,
  );
});

void test("đợt có mọi đơn đã được trường kiểm tra nhận thì là Đã giao", async () => {
  const withDeliveries = (day: string, id: string, statuses: string[]) => ({
    ...requestedOrder(day, id, 1),
    deliveries: statuses.map((status) => ({ status })),
  });
  const { service } = mockWeek({
    orders: [
      withDeliveries(weekdays[0], "received", ["RECEIVED"]),
      withDeliveries(weekdays[1], "checking", ["RECEIVED"]),
      withDeliveries(weekdays[1], "pending", ["PENDING_APPROVAL"]),
      withDeliveries(weekdays[2], "rejected", ["REJECTED"]),
      withDeliveries(weekdays[3], "redelivered", ["REJECTED", "RECEIVED"]),
      withDeliveries(weekdays[4], "not-yet", []),
    ],
    loadDemand: forecastWith([demandItem()]),
  });
  const { days } = await service.getSchoolWeek(detailQuery, principal);
  assert.deepEqual(
    days.slice(0, 5).map(({ batches }) => batches[0].status),
    ["DELIVERED", "ORDERED", "ORDERED", "DELIVERED", "ORDERED"],
  );
  // Đã giao vẫn liệt kê đơn để NCC xem lại.
  assert.deepEqual(days[0].batches[0].orders, [
    { requestId: "received", requestNo: "REQ-received" },
  ]);
});
