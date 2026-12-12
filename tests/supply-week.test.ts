import assert from "node:assert/strict";
import test from "node:test";
import { Prisma } from "../src/generated/prisma/client";
import type { AuthPrincipal } from "../src/types/auth";
import {
  arrivalAt,
  createSupplyWeekService,
  mapSupplyWeek,
  pickContract,
  timeValue,
  weekStatus,
} from "../src/modules/supply-week/supply-week.service";
import {
  supplyWeekRepository,
  type SupplyWeekRepository,
  type SupplyWeekRow,
} from "../src/modules/supply-week/supply-week.repository";
import {
  validateSupplyWeekAcceptBody,
  validateSupplyWeekCreateBody,
  validateSupplyWeekDayUpdateBody,
  validateSupplyWeekDeliveryUpdateBody,
} from "../src/modules/supply-week/supply-week.validation";

const D = Prisma.Decimal;
const SCHOOL = "00000000-0000-4000-8000-0000000000a1";
const SUPPLIER = "00000000-0000-4000-8000-0000000000b1";
const FACILITY = "00000000-0000-4000-8000-0000000000f1";
const WEEK_ID = "00000000-0000-4000-8000-0000000000e1";
const ENTRY = "00000000-0000-4000-8000-0000000000c1";
// Thứ Năm 03/12/2026 (giờ VN): tuần sau bắt đầu Thứ Hai 07/12/2026.
const NOW = new Date("2026-12-03T03:00:00.000Z");

const staff: AuthPrincipal = {
  id: "00000000-0000-4000-8000-000000000011",
  username: "bqlnl",
  fullName: "BQL NL",
  roleId: "00000000-0000-4000-8000-000000000021",
  role: "INGREDIENT_MANAGEMENT_DEPARTMENT",
  orgType: "SCHOOL",
  schoolId: SCHOOL,
  supplierId: null,
  communeFoodSafetyUnitId: null,
  permissions: ["supply_request.create", "supply_request.view"],
};
const supplierUser: AuthPrincipal = {
  ...staff,
  id: "00000000-0000-4000-8000-000000000012",
  username: "ncc",
  roleId: "00000000-0000-4000-8000-000000000022",
  role: "INGREDIENT_SUPPLIER_STAFF",
  orgType: "SUPPLIER",
  schoolId: null,
  supplierId: SUPPLIER,
  permissions: [
    "supply_request.view",
    "supply_request.accept",
    "delivery.manage",
  ],
};

/** Giao dịch giả: chỉ đủ cho nạp lại tài khoản, khóa trường và `$transaction`. */
function fakeDb(identities: AuthPrincipal[]) {
  const tx = {
    user: {
      findUnique: ({ where }: { where: { id: string } }) => {
        const p = identities.find((identity) => identity.id === where.id);
        return Promise.resolve(
          p
            ? {
                id: p.id,
                username: p.username,
                fullName: p.fullName,
                status: "ACTIVE",
                roleId: p.roleId,
                schoolId: p.schoolId,
                supplierId: p.supplierId,
                communeFoodSafetyUnitId: null,
                Role: {
                  code: p.role,
                  type: p.orgType,
                  rolePermissions: p.permissions.map((code) => ({
                    permission: { code, isActive: true },
                  })),
                },
                permissionDenials: [],
              }
            : null,
        );
      },
    },
    school: { findUnique: () => Promise.resolve({ status: "ACTIVE" }) },
    $queryRaw: () => Promise.resolve([]),
  };
  return {
    ...tx,
    $transaction: (operation: (client: typeof tx) => Promise<unknown>) =>
      operation(tx),
  };
}

const demandItem = (quantity: number, carry = 0.4) => ({
  ingredientEntryId: ENTRY,
  ingredientId: "ing-chicken",
  name: "Thịt gà",
  unit: "kg",
  supplierId: SUPPLIER,
  supplierName: "NCC Tươi",
  quantity: quantity + carry,
  carryOverQuantity: carry,
  sampleCompensationQuantity: 0,
  orderQuantity: quantity,
  roundedOrderQuantity: quantity,
  details: [],
});
const demand = (quantity: number) => ({
  batchNo: 1 as const,
  batch1Saved: false,
  grades: [
    {
      gradeId: "g1",
      gradeName: "Khối 1",
      plannedPortions: 200,
      batch1Portions: 100,
      actualPortions: null,
      batchPortions: 100,
    },
  ],
  items: [demandItem(quantity)],
  date: "",
  schoolWide: true,
});

const contract = {
  id: "00000000-0000-4000-8000-0000000000d1",
  number: "HD-01",
  signedOn: new Date("2026-01-01T00:00:00.000Z"),
  startsOn: new Date("2026-01-01T00:00:00.000Z"),
  endsOn: new Date("2027-12-31T00:00:00.000Z"),
  items: [{ ingredientId: "ing-chicken", ingredient: { status: "ACTIVE" } }],
  documents: [{ kind: "SIGNED_CONTRACT" }],
  certification: {
    status: "ACTIVE",
    issuedDate: new Date("2026-01-01T00:00:00.000Z"),
    expiryDate: new Date("2027-12-31T00:00:00.000Z"),
  },
  exemptionNote: null,
  snapshot: { number: "HD-01" },
};

type Request = {
  id: string;
  status: string;
  requestedDeliveryDate: Date;
  requestedDeliveryTime: Date;
  note: string | null;
  items: { id: string; quantity: number }[];
  deliveries: { id: string; status: string }[];
};

/** Kho giả trong bộ nhớ cho một trường, một NCC. */
function fakeStore(
  menus: { status: string; dates: string[] }[] = [
    {
      status: "APPROVED",
      dates: ["2026-12-07", "2026-12-08", "2026-12-09"],
    },
  ],
) {
  const state = {
    /** Mốc "Nhận đơn hàng đợt 1" của BGH; null = chưa cấu hình. */
    receiptTime: timeValue("06:15") as Date | null,
    weeks: [] as {
      id: string;
      code: string;
      vehiclePlate: string | null;
      driverName?: string | null;
      driverPhone?: string | null;
    }[],
    requests: [] as Request[],
    sources: [] as { ingredientEntryId: string; sourceFacilityId: string }[],
    savedDays: [] as string[],
    cancelled: [] as string[],
    deliveries: [] as Record<string, unknown>[],
  };
  const row = () => ({
    id: WEEK_ID,
    code: state.weeks[0]?.code ?? "FP-WR-00001",
    schoolId: SCHOOL,
    supplierId: SUPPLIER,
    weekStartDate: new Date("2026-12-07T00:00:00.000Z"),
    note: null,
    vehiclePlate: state.weeks[0]?.vehiclePlate ?? null,
    driverName: state.weeks[0]?.driverName ?? null,
    driverPhone: state.weeks[0]?.driverPhone ?? null,
    acceptedAt: null,
    createdAt: NOW,
    school: { id: SCHOOL, name: "TH A" },
    supplier: { id: SUPPLIER, name: "NCC Tươi" },
    acceptedByUser: null,
    sources: state.sources.map((s) => ({
      ...s,
      sourceFacility: { name: "Trại gà" },
    })),
    requests: state.requests.map((r) => ({
      id: r.id,
      requestNo: `FP-WR-00001-${r.id}`,
      status: r.status,
      note: r.note,
      requestedDeliveryDate: r.requestedDeliveryDate,
      requestedDeliveryTime: r.requestedDeliveryTime,
      supplyRequestItems: r.items.map((item) => ({
        id: item.id,
        ingredientEntryId: ENTRY,
        requestedQuantity: new D(item.quantity),
        unit: "kg",
        note: null,
        IngredientEntry: {
          ingredientId: "ing-chicken",
          Ingredient: { name: "Thịt gà" },
        },
      })),
      deliveries: r.deliveries
        .filter((d) => d.status !== "CANCELLED")
        .map((d) => ({
          ...d,
          deliveryNo: "FP-DE-00001",
          expectedArrivalAt: null,
          arrivedAt: null,
          vehiclePlate: null,
          plannedVehiclePlate: null,
          driverName: null,
          driverPhone: null,
          deliveryItems: [],
        })),
    })),
  });
  const repository = {
    connect: () => Promise.resolve(fakeDb([staff, supplierUser])),
    weekMenus: () =>
      Promise.resolve(
        menus.map((menu, index) => ({
          id: `m${index}`,
          title: `Thực đơn ${index + 1}`,
          status: menu.status,
          menuDays: menu.dates.map((date) => ({
            menuDate: new Date(`${date}T00:00:00.000Z`),
          })),
        })),
      ),
    batch1Dates: () => Promise.resolve(new Set<string>()),
    deliveryReceiptTime: () => Promise.resolve(state.receiptTime),
    countSchoolWeeks: () => Promise.resolve(state.weeks.length),
    activeContracts: () => Promise.resolve([contract]),
    allocateCode: () => Promise.resolve("FP-WR-00001"),
    createWeek: (_tx: unknown, data: { code: string }) => {
      state.weeks.push({ id: WEEK_ID, code: data.code, vehiclePlate: null });
      return Promise.resolve({ id: WEEK_ID });
    },
    createDayRequest: (
      _tx: unknown,
      data: {
        deliveryDate: Date;
        deliveryTime: Date;
        note: string | null;
        items: { quantity: number }[];
      },
    ) => {
      const id = `r${state.requests.length + 1}`;
      state.requests.push({
        id,
        status: "SENT",
        requestedDeliveryDate: data.deliveryDate,
        requestedDeliveryTime: data.deliveryTime,
        note: data.note,
        items: data.items.map((item, i) => ({
          id: `${id}-i${i}`,
          quantity: item.quantity,
        })),
        deliveries: [],
      });
      return Promise.resolve({ id });
    },
    list: () => Promise.resolve(state.weeks.length ? [row()] : []),
    find: () => Promise.resolve(state.weeks.length ? row() : null),
    lockSchool: () => Promise.resolve(),
    lockWeek: () => Promise.resolve(),
    lockSchoolWeek: () => Promise.resolve(),
    findDayRequest: (_tx: unknown, _weekId: string, date: Date) => {
      const r = state.requests.find(
        (request) => request.requestedDeliveryDate.getTime() === date.getTime(),
      );
      return Promise.resolve(
        r
          ? {
              id: r.id,
              status: r.status,
              note: r.note,
              requestedDeliveryTime: r.requestedDeliveryTime,
              deliveries: r.deliveries.filter((d) => d.status !== "CANCELLED"),
            }
          : null,
      );
    },
    updateDayRequest: (
      _tx: unknown,
      id: string,
      data: { note?: string | null; reopen: boolean },
    ) => {
      const r = state.requests.find((request) => request.id === id)!;
      if (data.note !== undefined) r.note = data.note;
      if (data.reopen) r.status = "SENT";
      return Promise.resolve({ id });
    },
    cancelPreparingDeliveries: (_tx: unknown, id: string) => {
      const r = state.requests.find((request) => request.id === id)!;
      for (const d of r.deliveries) {
        d.status = "CANCELLED";
        state.cancelled.push(d.id);
      }
      return Promise.resolve({ count: r.deliveries.length });
    },
    pendingRequests: (_tx: unknown, _weekId: string, from: Date) =>
      Promise.resolve(
        state.requests
          .filter((r) => r.status === "SENT" && r.requestedDeliveryDate >= from)
          .map((r) => ({
            id: r.id,
            schoolId: SCHOOL,
            status: r.status,
            requestedDeliveryDate: r.requestedDeliveryDate,
            supplyRequestItems: row().requests.find((x) => x.id === r.id)!
              .supplyRequestItems,
          })),
      ),
    countPendingItems: (
      _db: unknown,
      _weekId: string,
      _s: string,
      from: Date,
    ) =>
      Promise.resolve(
        state.requests
          .filter((r) => r.status === "SENT" && r.requestedDeliveryDate >= from)
          .reduce((sum, r) => sum + r.items.length, 0),
      ),
    weekEntryIds: () => Promise.resolve([ENTRY]),
    upsertSources: (
      _tx: unknown,
      _weekId: string,
      sources: { ingredientEntryId: string; sourceFacilityId: string }[],
    ) => {
      state.sources = sources;
      return Promise.resolve();
    },
    markWeekAccepted: (
      _tx: unknown,
      _id: string,
      data: { vehiclePlate: string; driverName: string; driverPhone: string },
    ) => {
      state.weeks[0].vehiclePlate = data.vehiclePlate;
      state.weeks[0].driverName = data.driverName;
      state.weeks[0].driverPhone = data.driverPhone;
      return Promise.resolve({ id: WEEK_ID });
    },
    dueDeliveries: () => Promise.resolve([]),
  };
  return { state, repository: repository as unknown as SupplyWeekRepository };
}

function service(
  store: ReturnType<typeof fakeStore>,
  extra: Parameters<typeof createSupplyWeekService>[0] = {},
) {
  return createSupplyWeekService({
    repository: store.repository,
    now: () => NOW,
    guard: { assertAccess: (_tx, actor) => Promise.resolve(actor) },
    loadDemand: (_tx, _schoolId, date) =>
      Promise.resolve(demand(date === "2026-12-08" ? 3 : 5) as never),
    saveBatch1: (_tx, _schoolId, date) => {
      store.state.savedDays.push(date);
      return Promise.resolve();
    },
    intake: {
      findEntries: () =>
        Promise.resolve([
          {
            id: ENTRY,
            ingredientId: "ing-chicken",
            Ingredient: { defaultUnit: "kg", name: "Thịt gà" },
          },
        ] as never),
    },
    acceptRequest: (_tx, id) => {
      const r = store.state.requests.find((request) => request.id === id)!;
      if (r.status !== "SENT") return Promise.resolve(0);
      r.status = "ACCEPTED";
      return Promise.resolve(1);
    },
    deliveries: {
      lockSourceFacilities: () => Promise.resolve(),
      findSourceFacilitiesByIds: () =>
        Promise.resolve([
          {
            id: FACILITY,
            supplierId: SUPPLIER,
            status: "ACTIVE",
            name: "Trại gà",
            facilityCode: "SF-1",
          },
        ] as never),
      allocateDeliveryNo: () => Promise.resolve("FP-DE-00001"),
      createDeliveryWithItems: (_tx, input) => {
        store.state.deliveries.push(input as never);
        const r = store.state.requests.find(
          (request) => request.id === input.supplyRequestId,
        )!;
        r.deliveries.push({ id: `d-${r.id}`, status: "PREPARING" });
        return Promise.resolve({} as never);
      },
      markSupplyRequestInProgress: (_tx, id) => {
        const r = store.state.requests.find((request) => request.id === id)!;
        r.status = "IN_PROGRESS";
        return Promise.resolve(1);
      },
      dispatchDelivery: () => Promise.resolve(1),
    },
    readOrigin: () => "https://trace.example",
    generateToken: () => "a".repeat(64),
    renderQrBatch: () => Promise.resolve([]),
    ...extra,
  });
}

const createBody = {
  weekStart: "2026-12-07",
  note: null,
  days: [
    { date: "2026-12-07" },
    { date: "2026-12-08" },
    { date: "2026-12-09" },
  ],
};

void test("giờ giao giờ Việt Nam đổi sang UTC; trạng thái tuần theo các ngày", () => {
  assert.equal(
    arrivalAt(
      new Date("2026-12-08T00:00:00.000Z"),
      timeValue("06:45"),
    ).toISOString(),
    "2026-12-07T23:45:00.000Z",
  );
  assert.equal(weekStatus(["SENT", "IN_PROGRESS"]), "WAITING_SUPPLIER");
  assert.equal(weekStatus(["IN_PROGRESS", "COMPLETED"]), "ACCEPTED");
  assert.equal(weekStatus(["COMPLETED", "COMPLETED"]), "COMPLETED");
});

void test("chọn hợp đồng còn hiệu lực mọi ngày giao và phủ đủ nguyên liệu", () => {
  const days = [new Date("2026-12-07T00:00:00.000Z")];
  assert.equal(
    pickContract([contract] as never, days, ["ing-chicken"]).contract?.id,
    contract.id,
  );
  const outside = pickContract([contract] as never, days, ["ing-fish"]);
  assert.equal(outside.contract, null);
  assert.match(outside.issues.join(" "), /ngoài phạm vi/);
  const expired = pickContract(
    [{ ...contract, endsOn: new Date("2026-12-07T00:00:00.000Z") }] as never,
    [...days, new Date("2026-12-08T00:00:00.000Z")],
    ["ing-chicken"],
  );
  assert.equal(expired.contract, null);
});

void test("validation: tuần bắt đầu Thứ Hai, không nhận giờ giao từ form, ngày không trùng", () => {
  assert.throws(
    () =>
      validateSupplyWeekCreateBody({ ...createBody, weekStart: "2026-12-08" }),
    { statusCode: 400 },
  );
  assert.throws(
    () =>
      validateSupplyWeekCreateBody({
        ...createBody,
        days: [{ date: "2026-12-07", deliveryTime: "07:00" }],
      }),
    { statusCode: 400 },
  );
  assert.throws(
    () =>
      validateSupplyWeekCreateBody({
        ...createBody,
        days: [createBody.days[0], createBody.days[0]],
      }),
    { statusCode: 400 },
  );
  // Sửa ngày chỉ đổi ghi chú (giờ giao theo mốc của BGH); gửi chuỗi rỗng là xóa.
  assert.throws(
    () => validateSupplyWeekDayUpdateBody({ deliveryTime: "07:00" }),
    {
      statusCode: 400,
    },
  );
  assert.throws(() => validateSupplyWeekDayUpdateBody({}), { statusCode: 400 });
  assert.equal(validateSupplyWeekDayUpdateBody({ note: "" }).note, null);
});

void test("nhu cầu tuần: chặn khi còn thực đơn chưa duyệt", async () => {
  const store = fakeStore([
    { status: "APPROVED", dates: ["2026-12-07"] },
    { status: "PENDING_APPROVAL", dates: ["2026-12-08"] },
  ]);
  await assert.rejects(
    service(store).demand(staff, { weekStart: "2026-12-07" }),
    {
      statusCode: 409,
      message: /chưa được duyệt/,
    },
  );
  await assert.rejects(service(store).create(staff, createBody), {
    statusCode: 409,
  });
  assert.equal(store.state.requests.length, 0);
});

void test("nhu cầu tuần: bỏ ngày đã qua, tổng theo NCC, giờ giao là mốc của BGH", async () => {
  const store = fakeStore([
    { status: "APPROVED", dates: ["2026-12-02", "2026-12-07", "2026-12-08"] },
  ]);
  const result = await service(store).demand(staff, {
    weekStart: "2026-12-07",
  });
  assert.equal(result.deliveryTime, "06:15");
  store.state.receiptTime = null;
  assert.equal(
    (await service(store).demand(staff, { weekStart: "2026-12-07" }))
      .deliveryTime,
    null,
  );
  assert.deepEqual(
    result.days.map((day) => day.date),
    ["2026-12-07", "2026-12-08"],
  );
  assert.equal(result.days[0].grades[0].batch1Portions, 100);
  assert.deepEqual(result.suppliers[0].items[0].byDate, {
    "2026-12-07": 5,
    "2026-12-08": 3,
  });
  assert.equal(result.suppliers[0].items[0].total, 8);
});

void test("tạo tuần: lưu mốc Đợt 1 từng ngày, mỗi ngày một đơn đã gửi kèm giờ giao; không tạo lại", async () => {
  const store = fakeStore();
  const [week] = await service(store).create(staff, createBody);
  assert.deepEqual(store.state.savedDays, [
    "2026-12-07",
    "2026-12-08",
    "2026-12-09",
  ]);
  assert.equal(week.code, "FP-WR-00001");
  assert.equal(week.status, "WAITING_SUPPLIER");
  assert.deepEqual(
    week.days.map((day) => [day.date, day.deliveryTime, day.items[0].quantity]),
    [
      ["2026-12-07", "06:15", "5"],
      ["2026-12-08", "06:15", "3"],
      ["2026-12-09", "06:15", "5"],
    ],
  );
  assert.equal(week.items[0].total, "13");
  await assert.rejects(service(store).create(staff, createBody), {
    statusCode: 409,
    message: /đã có yêu cầu/,
  });
});

void test("tạo tuần: thiếu hoặc thừa ngày giao thì 400", async () => {
  await assert.rejects(
    service(fakeStore()).create(staff, {
      ...createBody,
      days: createBody.days.slice(0, 2),
    }),
    { statusCode: 400, message: /Thiếu ngày giao/ },
  );
  await assert.rejects(
    service(fakeStore()).create(staff, {
      ...createBody,
      days: [...createBody.days, { date: "2026-12-10" }],
    }),
    { statusCode: 400, message: /không cần tạo đơn/ },
  );
});

void test("tạo tuần: BGH chưa cấu hình mốc Nhận đơn hàng đợt 1 thì không tạo được", async () => {
  const store = fakeStore();
  store.state.receiptTime = null;
  await assert.rejects(service(store).create(staff, createBody), {
    statusCode: 409,
    message:
      'Ban Giám hiệu chưa cấu hình mốc "Nhận đơn hàng đợt 1" ở màn Lịch nhắc việc. Nhờ Ban Giám hiệu cấu hình rồi tạo yêu cầu tuần.',
  });
  assert.equal(store.state.requests.length, 0);
});

void test("NCC tiếp nhận cả tuần: phiếu giao từng ngày đúng lượng đặt, hạn dùng là ngày giao", async () => {
  const store = fakeStore();
  await service(store).create(staff, createBody);
  await assert.rejects(
    service(store).accept(
      supplierUser,
      { id: WEEK_ID },
      {
        vehiclePlate: "51C-123.45",
        driverName: "Nguyễn Văn Tài",
        driverPhone: "0912345678",
        sources: [],
      },
    ),
    { statusCode: 422, message: /Chọn cơ sở cung ứng/ },
  );
  assert.equal(store.state.deliveries.length, 0);
  const week = await service(store).accept(
    supplierUser,
    { id: WEEK_ID },
    {
      vehiclePlate: "51C-123.45",
      driverName: "Nguyễn Văn Tài",
      driverPhone: "0912345678",
      sources: [{ ingredientEntryId: ENTRY, sourceFacilityId: FACILITY }],
    },
  );
  assert.equal(week.status, "ACCEPTED");
  assert.equal(week.vehiclePlate, "51C-123.45");
  assert.equal(week.driverName, "Nguyễn Văn Tài");
  assert.equal(week.driverPhone, "0912345678");
  assert.equal(store.state.deliveries.length, 3);
  const first = store.state.deliveries[0] as {
    status: string;
    expectedArrivalAt: Date | null;
    items: {
      actualQuantity: Prisma.Decimal;
      expiryDate: Date;
      sourceFacilityId: string;
    }[];
  };
  assert.equal(first.status, "PREPARING");
  assert.equal(first.expectedArrivalAt, null);
  assert.equal(first.items[0].actualQuantity.toString(), "5");
  assert.equal(first.items[0].sourceFacilityId, FACILITY);
  assert.equal(
    first.items[0].expiryDate.toISOString(),
    "2026-12-07T00:00:00.000Z",
  );
  assert.ok(week.days.every((day) => day.status === "IN_PROGRESS"));
  // Tiếp nhận lần nữa: không còn ngày chờ, không tạo thêm phiếu giao.
  await service(store).accept(
    supplierUser,
    { id: WEEK_ID },
    {
      vehiclePlate: "51C-123.45",
      driverName: "Nguyễn Văn Tài",
      driverPhone: "0912345678",
      sources: [{ ingredientEntryId: ENTRY, sourceFacilityId: FACILITY }],
    },
  );
  assert.equal(store.state.deliveries.length, 3);
});

void test("NCC tiếp nhận phải chọn cơ sở cung ứng cho mọi nguyên liệu", async () => {
  const store = fakeStore();
  await service(store).create(staff, createBody);
  const other = "00000000-0000-4000-8000-0000000000c9";
  await assert.rejects(
    service(store).accept(
      supplierUser,
      { id: WEEK_ID },
      {
        vehiclePlate: "51C",
        driverName: "Nguyễn Văn Tài",
        driverPhone: "0912345678",
        sources: [{ ingredientEntryId: other, sourceFacilityId: FACILITY }],
      },
    ),
    { statusCode: 400 },
  );
  assert.equal(store.state.deliveries.length, 0);
});

void test("sửa ngày đã tiếp nhận: hủy phiếu giao chưa xuất, ngày quay về chờ NCC tiếp nhận lại", async () => {
  const store = fakeStore();
  await service(store).create(staff, createBody);
  await service(store).accept(
    supplierUser,
    { id: WEEK_ID },
    {
      vehiclePlate: "51C",
      driverName: "Nguyễn Văn Tài",
      driverPhone: "0912345678",
      sources: [{ ingredientEntryId: ENTRY, sourceFacilityId: FACILITY }],
    },
  );
  const week = await service(store).updateDay(
    staff,
    { id: WEEK_ID, date: "2026-12-08" },
    { note: "Giao cổng sau" },
  );
  assert.deepEqual(store.state.cancelled, ["d-r2"]);
  const day = week.days.find((d) => d.date === "2026-12-08")!;
  assert.equal(day.status, "SENT");
  assert.equal(day.note, "Giao cổng sau");
  assert.equal(day.deliveryTime, "06:15");
  assert.equal(week.status, "WAITING_SUPPLIER");
  // Ghi chú giữ nguyên: không hủy gì thêm.
  await service(store).updateDay(
    staff,
    { id: WEEK_ID, date: "2026-12-09" },
    { note: null },
  );
  assert.deepEqual(store.state.cancelled, ["d-r2"]);
  // NCC tiếp nhận lại chỉ tạo phiếu giao cho ngày bị sửa.
  await service(store).accept(
    supplierUser,
    { id: WEEK_ID },
    {
      vehiclePlate: "51C",
      driverName: "Nguyễn Văn Tài",
      driverPhone: "0912345678",
      sources: [{ ingredientEntryId: ENTRY, sourceFacilityId: FACILITY }],
    },
  );
  assert.equal(store.state.deliveries.length, 4);
});

void test("không sửa được ngày giao là hôm nay hoặc đã qua", async () => {
  const store = fakeStore();
  await service(store).create(staff, createBody);
  const late = service(store, {
    now: () => new Date("2026-12-08T01:00:00.000Z"),
  });
  await assert.rejects(
    late.updateDay(
      staff,
      { id: WEEK_ID, date: "2026-12-08" },
      { note: "Giao sớm" },
    ),
    { statusCode: 409, message: /chưa tới/ },
  );
});

void test("tới ngày giao: phiếu giao tự chuyển đang giao với giờ đến của ngày và biển số tuần", async () => {
  const store = fakeStore();
  const dispatched: { expectedArrivalAt: Date; vehiclePlate: string }[] = [];
  const proofs: string[] = [];
  store.repository.dueDeliveries = (() =>
    Promise.resolve([
      {
        id: "d-r1",
        supplierId: SUPPLIER,
        SupplyRequest: {
          requestedDeliveryDate: new Date("2026-12-07T00:00:00.000Z"),
          requestedDeliveryTime: timeValue("06:15"),
          week: { vehiclePlate: "51C", acceptedByUserId: supplierUser.id },
        },
      },
    ])) as never;
  const withDispatch = service(store, {
    deliveries: {
      dispatchDelivery: (
        _tx: unknown,
        command: { expectedArrivalAt: Date; vehiclePlate: string },
      ) => {
        dispatched.push(command);
        return Promise.resolve(1);
      },
    } as never,
    proofs: {
      prepareDeliveryDeclared: (_tx, id) => {
        proofs.push(id);
        return Promise.resolve(null);
      },
      prepareDeliveryRedeclared: () => Promise.resolve(null),
      scheduleAnchor: () => undefined,
    },
  });
  assert.equal(await withDispatch.dispatchDue(), 1);
  assert.equal(dispatched[0].vehiclePlate, "51C");
  assert.equal(
    dispatched[0].expectedArrivalAt.toISOString(),
    "2026-12-06T23:15:00.000Z",
  );
  assert.deepEqual(proofs, ["d-r1"]);
});

void test("tiếp nhận tuần: kiểm tra tên và số điện thoại tài xế", () => {
  const sources = [{ ingredientEntryId: ENTRY, sourceFacilityId: FACILITY }];
  const valid = validateSupplyWeekAcceptBody({
    vehiclePlate: "51C-123.45",
    driverName: "  Nguyễn   Văn Tài ",
    driverPhone: "+84 912.345.678",
    sources,
  });
  assert.equal(valid.driverName, "Nguyễn Văn Tài");
  assert.equal(valid.driverPhone, "0912345678");
  assert.equal(
    validateSupplyWeekAcceptBody({
      vehiclePlate: "51C",
      driverName: "Trần Thị Ánh",
      driverPhone: "0387-654-321",
      sources,
    }).driverPhone,
    "0387654321",
  );
  const invalid: [Record<string, unknown>, RegExp][] = [
    [{ driverPhone: "0912345678" }, /Tên tài xế là bắt buộc/],
    [{ driverName: "A", driverPhone: "0912345678" }, /ít nhất 2 ký tự/],
    [{ driverName: "Tài 123", driverPhone: "0912345678" }, /chữ cái/],
    [{ driverName: "Nguyễn Văn Tài" }, /Số điện thoại tài xế là bắt buộc/],
    [
      { driverName: "Nguyễn Văn Tài", driverPhone: "091234567" },
      /không hợp lệ/,
    ],
    [
      { driverName: "Nguyễn Văn Tài", driverPhone: "0212345678" },
      /không hợp lệ/,
    ],
    [
      { driverName: "Nguyễn Văn Tài", driverPhone: "09123abc78" },
      /không hợp lệ/,
    ],
  ];
  for (const [driver, message] of invalid)
    assert.throws(
      () =>
        validateSupplyWeekAcceptBody({
          vehiclePlate: "51C",
          sources,
          ...driver,
        }),
      (error: { fields?: { message: string }[] }) =>
        (error.fields ?? []).some((field) => message.test(field.message)),
    );
});

// specs/weekly-delivery-day-edit: NCC sửa nguồn cung, biển số, tài xế cho một ngày.
const FACILITY_B = "00000000-0000-4000-8000-0000000000f2";
const DELIVERY_ID = "00000000-0000-4000-8000-0000000000d1";

function editFixture(
  delivery: {
    status: string;
    arrivedAt?: Date | null;
    vehiclePlate?: string | null;
  },
  facilityStatus = "ACTIVE",
) {
  const store = fakeStore();
  store.state.weeks.push({
    id: WEEK_ID,
    code: "FP-WR-00001",
    vehiclePlate: "51C-111.11",
    driverName: "Nguyễn Văn A",
    driverPhone: "0912345678",
  });
  const calls = {
    sources: [] as { itemId: string; facilityId: string }[],
    transport: [] as Record<string, string | undefined>[],
    redeclared: [] as string[],
  };
  const repo = store.repository as unknown as Record<string, unknown>;
  repo.find = () => Promise.resolve(fakeRow(store));
  repo.lockWeek = () => Promise.resolve();
  repo.findWeekDelivery = () =>
    Promise.resolve({
      id: DELIVERY_ID,
      status: delivery.status,
      arrivedAt: delivery.arrivedAt ?? null,
      vehiclePlate: delivery.vehiclePlate ?? null,
      plannedVehiclePlate: null,
      driverName: null,
      driverPhone: null,
      supplyRequestId: "r1",
      deliveryItems: [
        {
          id: "item-1",
          ingredientEntryId: ENTRY,
          sourceFacilityId: FACILITY,
          ingredientNameSnapshot: "Thịt gà",
        },
      ],
    });
  repo.updateItemSource = (
    _tx: unknown,
    itemId: string,
    facility: { id: string },
  ) => {
    calls.sources.push({ itemId, facilityId: facility.id });
    return Promise.resolve();
  };
  repo.updateDeliveryTransport = (
    _tx: unknown,
    _id: string,
    data: Record<string, string | undefined>,
  ) => {
    calls.transport.push(data);
    return Promise.resolve({ id: DELIVERY_ID });
  };
  const svc = service(store, {
    deliveries: {
      lockSourceFacilities: () => Promise.resolve(),
      findSourceFacilitiesByIds: () =>
        Promise.resolve([
          {
            id: FACILITY_B,
            supplierId: SUPPLIER,
            status: facilityStatus,
            name: "Trại B",
            facilityCode: "SF-2",
          },
        ] as never),
    } as never,
    proofs: {
      prepareDeliveryDeclared: () => Promise.resolve(null),
      prepareDeliveryRedeclared: (_tx, id) => {
        calls.redeclared.push(id);
        return Promise.resolve(null);
      },
      scheduleAnchor: () => undefined,
    },
  });
  return { svc, calls };
}

function fakeRow(store: ReturnType<typeof fakeStore>) {
  const week = store.state.weeks[0];
  return {
    id: WEEK_ID,
    code: week.code,
    schoolId: SCHOOL,
    supplierId: SUPPLIER,
    weekStartDate: new Date("2026-12-07T00:00:00.000Z"),
    note: null,
    vehiclePlate: week.vehiclePlate,
    driverName: week.driverName ?? null,
    driverPhone: week.driverPhone ?? null,
    acceptedAt: null,
    createdAt: NOW,
    school: { id: SCHOOL, name: "TH A" },
    supplier: { id: SUPPLIER, name: "NCC Tươi" },
    acceptedByUser: null,
    sources: [],
    requests: [],
  };
}

const params = { id: WEEK_ID, deliveryId: DELIVERY_ID };

void test("sửa chuyến tuần chưa xuất: biển số lưu riêng cho ngày, đổi nguồn cập nhật dòng giao, không khai báo lại", async () => {
  const { svc, calls } = editFixture({ status: "PREPARING" });
  await svc.updateDelivery(supplierUser, params, {
    vehiclePlate: "51C-222.22",
    driverName: "Trần Văn B",
    sources: [{ ingredientEntryId: ENTRY, sourceFacilityId: FACILITY_B }],
  });
  assert.deepEqual(calls.sources, [
    { itemId: "item-1", facilityId: FACILITY_B },
  ]);
  assert.deepEqual(calls.transport, [
    { plannedVehiclePlate: "51C-222.22", driverName: "Trần Văn B" },
  ]);
  assert.deepEqual(calls.redeclared, []);
});

void test("sửa chuyến tuần đang giao bị chặn trực tiếp, phải đi qua yêu cầu điều chỉnh", async () => {
  const transit = editFixture({
    status: "IN_TRANSIT",
    vehiclePlate: "51C-111.11",
  });
  await assert.rejects(
    transit.svc.updateDelivery(supplierUser, params, {
      vehiclePlate: "51C-333.33",
    }),
    { statusCode: 409, message: /niêm phong khai báo/ },
  );
  assert.deepEqual(transit.calls.transport, []);
  assert.deepEqual(transit.calls.redeclared, []);
});

void test("sửa chuyến tuần: khóa khi trường đã xác nhận xe đến, không đổi gì, nguyên liệu lạ hoặc cơ sở ngừng", async () => {
  const arrived = editFixture({
    status: "ARRIVED",
    arrivedAt: new Date("2026-12-07T23:00:00.000Z"),
  });
  await assert.rejects(
    arrived.svc.updateDelivery(supplierUser, params, {
      driverName: "Lê Văn C",
    }),
    { statusCode: 409, message: /xác nhận xe đến/ },
  );
  const same = editFixture({ status: "PREPARING" });
  await assert.rejects(
    same.svc.updateDelivery(supplierUser, params, {
      vehiclePlate: "51C-111.11",
      sources: [{ ingredientEntryId: ENTRY, sourceFacilityId: FACILITY }],
    }),
    { statusCode: 400, message: /Không có thông tin nào thay đổi/ },
  );
  await assert.rejects(
    same.svc.updateDelivery(supplierUser, params, {
      sources: [{ ingredientEntryId: FACILITY_B, sourceFacilityId: FACILITY }],
    }),
    { statusCode: 400, message: /không thuộc chuyến/ },
  );
  const stopped = editFixture({ status: "PREPARING" }, "INACTIVE");
  await assert.rejects(
    stopped.svc.updateDelivery(supplierUser, params, {
      sources: [{ ingredientEntryId: ENTRY, sourceFacilityId: FACILITY_B }],
    }),
    { statusCode: 409, message: /ngừng hoạt động/ },
  );
  assert.deepEqual(stopped.calls.sources, []);
});

void test("sửa chuyến tuần: phải gửi ít nhất một thông tin, tài xế/SĐT kiểm tra như lúc tiếp nhận", () => {
  assert.throws(() => validateSupplyWeekDeliveryUpdateBody({}), {
    statusCode: 400,
  });
  assert.equal(
    validateSupplyWeekDeliveryUpdateBody({ driverPhone: "+84 987 654 321" })
      .driverPhone,
    "0987654321",
  );
  assert.throws(() =>
    validateSupplyWeekDeliveryUpdateBody({ driverPhone: "12345" }),
  );
});

void test("tới ngày giao: dùng biển số NCC đã sửa riêng cho ngày thay biển số tuần", async () => {
  const store = fakeStore();
  const plates: string[] = [];
  store.repository.dueDeliveries = (() =>
    Promise.resolve([
      {
        id: "d-r1",
        supplierId: SUPPLIER,
        plannedVehiclePlate: "51C-999.99",
        SupplyRequest: {
          requestedDeliveryDate: new Date("2026-12-07T00:00:00.000Z"),
          requestedDeliveryTime: timeValue("06:15"),
          week: { vehiclePlate: "51C", acceptedByUserId: supplierUser.id },
        },
      },
    ])) as never;
  const svc = service(store, {
    deliveries: {
      dispatchDelivery: (_tx: unknown, command: { vehiclePlate: string }) => {
        plates.push(command.vehiclePlate);
        return Promise.resolve(1);
      },
    } as never,
    proofs: {
      prepareDeliveryDeclared: () => Promise.resolve(null),
      prepareDeliveryRedeclared: () => Promise.resolve(null),
      scheduleAnchor: () => undefined,
    },
  });
  assert.equal(await svc.dispatchDue(), 1);
  assert.deepEqual(plates, ["51C-999.99"]);
});

void test("dueDeliveries bỏ qua chuyến giao lại và chuyến đang chờ lưu mẫu; mapSupplyWeek hiện REJECTED + canRedeliver", async () => {
  const capturedWhere: unknown[] = [];
  const fakeDb = {
    delivery: {
      findMany: (args: { where: unknown }) => {
        capturedWhere.push(args.where);
        return Promise.resolve([]);
      },
    },
  } as never;
  await supplyWeekRepository.dueDeliveries(
    fakeDb,
    new Date("2026-12-07T00:00:00.000Z"),
  );
  assert.equal(
    (capturedWhere[0] as { replacesDeliveryId?: unknown }).replacesDeliveryId,
    null,
  );
  assert.deepEqual((capturedWhere[0] as { OR?: unknown }).OR, [
    { preparationStage: null },
    { preparationStage: "READY_TO_DISPATCH" },
  ]);

  const baseRow: SupplyWeekRow = {
    id: WEEK_ID,
    code: "FP-WR-00001",
    schoolId: SCHOOL,
    supplierId: SUPPLIER,
    weekStartDate: new Date("2026-12-07T00:00:00.000Z"),
    note: null,
    vehiclePlate: "51C-12345",
    driverName: "Tài xế A",
    driverPhone: "0912345678",
    acceptedAt: new Date("2026-12-04T01:00:00.000Z"),
    createdAt: NOW,
    school: { id: SCHOOL, name: "Trường A" },
    supplier: { id: SUPPLIER, name: "NCC A" },
    acceptedByUser: { fullName: "NCC A" },
    sources: [],
    requests: [
      {
        id: "req-1",
        requestNo: "PN-1",
        status: "IN_PROGRESS",
        requestedDeliveryDate: new Date("2026-12-07T00:00:00.000Z"),
        requestedDeliveryTime: timeValue("06:30"),
        note: null,
        supplyRequestItems: [],
        deliveries: [
          {
            id: "del-rej-1",
            deliveryNo: "FP-DE-001",
            status: "REJECTED",
            replacesDeliveryId: null,
            expectedArrivalAt: new Date("2026-12-07T00:00:00.000Z"),
            arrivedAt: new Date("2026-12-07T00:00:00.000Z"),
            vehiclePlate: "51C-12345",
            plannedVehiclePlate: null,
            driverName: null,
            driverPhone: null,
            deliveryItems: [],
          },
        ],
      },
    ],
  };

  const mapped = mapSupplyWeek(baseRow, new Date("2026-12-06T00:00:00.000Z"));
  assert.equal(mapped.days[0].statusLabel, "Yêu cầu giao hàng lại");
  assert.equal(mapped.days[0].delivery?.supplierEditable, false);
  assert.equal(mapped.days[0].delivery?.canRedeliver, true);

  // Vượt quá 2 lần từ chối (3 lần REJECTED): không cho giao lại.
  baseRow.requests[0].deliveries.push(
    { ...baseRow.requests[0].deliveries[0], id: "del-rej-2" },
    { ...baseRow.requests[0].deliveries[0], id: "del-rej-3" },
  );
  const capped = mapSupplyWeek(baseRow, new Date("2026-12-06T00:00:00.000Z"));
  assert.equal(capped.days[0].delivery?.canRedeliver, false);

  // Chuyến giao lại (replacesDeliveryId trỏ về chuyến bị từ chối) luôn được ưu tiên hiển thị thay cho chuyến REJECTED.
  baseRow.requests[0].deliveries.push({
    ...baseRow.requests[0].deliveries[0],
    id: "del-rep-1",
    deliveryNo: "FP-DE-002",
    status: "PREPARING",
    replacesDeliveryId: "del-rej-1",
    expectedArrivalAt: null,
    arrivedAt: null,
  });
  const replaced = mapSupplyWeek(baseRow, new Date("2026-12-06T00:00:00.000Z"));
  assert.equal(replaced.days[0].delivery?.id, "del-rep-1");
  assert.equal(replaced.days[0].delivery?.canRedeliver, undefined);
});
