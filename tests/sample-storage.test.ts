import assert from "node:assert/strict";
import { test } from "node:test";
import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import express, { type RequestHandler } from "express";
import { Prisma, type SampleStorageUnit } from "../src/generated/prisma/client";
import { SampleStorageService } from "../src/modules/sample-storage/sample-storage.service";
import { HttpError } from "../src/utils/http-error";
import { RequestValidationError } from "../src/utils/request-validation";
import { createRetainedSampleService } from "../src/modules/retained-sample/retained-sample.service";
import type { SampleRow } from "../src/modules/retained-sample/retained-sample.repository";
import { validateFoodSample } from "../src/modules/retained-sample/retained-sample.validation";
import { createSampleStorageRouter } from "../src/modules/sample-storage/sample-storage.routes";
import { globalErrorHandler } from "../src/middlewares/error.middleware";
import { validateSampleStorageWrite } from "../src/modules/sample-storage/sample-storage.validation";
import { testStaff } from "./helpers/authorization";
import { startHttp } from "./helpers/http";
import type { SampleStorageRepository } from "../src/modules/sample-storage/sample-storage.repository";
import type { SampleStorageWriteInput } from "../src/modules/sample-storage/sample-storage.validation";

void test("importing application routes defers Prisma initialization until database selection", async () => {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [
      "--import",
      "tsx",
      "-e",
      'require("./src/app.ts"); if (require.cache[require.resolve("./src/config/prisma.ts")]) throw new Error("Prisma initialized while importing routes"); process.stdout.write("database-client-deferred");',
    ],
    {
      cwd: path.resolve(__dirname, ".."),
      env: {
        ...process.env,
        DATABASE_URL: "invalid-unselected-test-target",
        NODE_ENV: "test",
        JWT_SECRET: "foodprint-import-test-only-secret",
      },
      timeout: 30_000,
    },
  );
  assert.match(stdout, /database-client-deferred$/);
});

function storedUnit(
  overrides: Partial<SampleStorageUnit> = {},
): SampleStorageUnit {
  return {
    id: "unit-1",
    schoolId: testStaff.schoolId!,
    code: "TU-LM-99",
    name: "Storage unit",
    location: "Kitchen",
    temperatureRange: "2–8°C",
    currentTemperature: new Prisma.Decimal(4),
    capacity: 40,
    currentUsage: 0,
    compartmentCount: 3,
    status: "ACTIVE",
    description: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

function writeUnit(
  schoolId: string,
  data: SampleStorageWriteInput,
): SampleStorageUnit {
  return storedUnit({
    ...data,
    schoolId,
    code: data.code ?? "TU-LM-99",
    currentTemperature:
      data.currentTemperature == null
        ? null
        : new Prisma.Decimal(data.currentTemperature),
    description: data.description ?? null,
  });
}

const kitchenStaff = {
  ...testStaff,
  permissions: [
    "retained_sample.view",
    "retained_sample.create",
    "retained_sample.update",
  ],
};

void test("validateSampleStorageWrite enforces required fields, code uppercase, and valid capacity", () => {
  const valid = validateSampleStorageWrite({
    code: "tu-lm-01",
    name: "Tủ lưu mẫu Bếp chính",
    location: "Khu kiểm thực 3 bước",
    capacity: 48,
    compartmentCount: 4,
    status: "ACTIVE",
    currentTemperature: 4.2,
  });

  assert.equal(valid.code, "TU-LM-01");
  assert.equal(valid.name, "Tủ lưu mẫu Bếp chính");
  assert.equal(valid.capacity, 48);
  assert.equal(valid.compartmentCount, 4);
  assert.equal(valid.currentTemperature, 4.2);
  assert.equal(valid.temperatureRange, "2°C - 8°C");

  // Mỗi mẫu một ngăn: số ngăn bằng sức chứa thì hợp lệ, vượt sức chứa thì bị từ chối
  const base = { code: "TU-02", name: "Tủ nhỏ", location: "Bếp" };
  assert.equal(
    validateSampleStorageWrite({ ...base, capacity: 5, compartmentCount: 5 })
      .compartmentCount,
    5,
  );
  assert.throws(
    () =>
      validateSampleStorageWrite({ ...base, capacity: 2, compartmentCount: 3 }),
    (error: unknown) =>
      JSON.stringify((error as { fields?: unknown }).fields).includes(
        "Số ngăn phải nhỏ hơn hoặc bằng sức chứa",
      ),
  );

  // Invalid: missing name
  assert.throws(() => {
    validateSampleStorageWrite({
      name: "",
      location: "Bếp",
    });
  });

  // Invalid: capacity 0 or negative
  assert.throws(() => {
    validateSampleStorageWrite({
      code: "TU-01",
      name: "Tủ test",
      location: "Bếp",
      capacity: 0,
    });
  });

  // Invalid: temperature out of range
  assert.throws(() => {
    validateSampleStorageWrite({
      code: "TU-01",
      name: "Tủ test",
      location: "Bếp",
      currentTemperature: 100,
    });
  });
});

void test("SampleStorageService.list calculates accurate stats and occupancy rates", async () => {
  const mockUnits = [
    {
      id: "unit-1",
      schoolId: kitchenStaff.schoolId!,
      code: "TU-01",
      name: "Tủ A1",
      location: "Khu 1",
      temperatureRange: "2°C - 8°C",
      currentTemperature: new Prisma.Decimal(4),
      capacity: 40,
      currentUsage: 8,
      compartmentCount: 4,
      status: "ACTIVE",
      description: "Tủ 1",
      createdAt: new Date(),
      updatedAt: new Date(),
      _count: { retainedSamples: 8 },
    },
    {
      id: "unit-2",
      schoolId: kitchenStaff.schoolId!,
      code: "TU-02",
      name: "Tủ B1",
      location: "Khu 2",
      temperatureRange: "2°C - 8°C",
      currentTemperature: new Prisma.Decimal(5),
      capacity: 30,
      currentUsage: 0,
      compartmentCount: 3,
      status: "MAINTENANCE",
      description: "Tủ 2",
      createdAt: new Date(),
      updatedAt: new Date(),
      _count: { retainedSamples: 0 },
    },
  ];

  const mockRepo: Partial<SampleStorageRepository> = {
    list: (schoolId) => {
      assert.equal(schoolId, kitchenStaff.schoolId);
      return Promise.resolve(mockUnits);
    },
  };

  const service = new SampleStorageService(mockRepo as SampleStorageRepository);
  const result = await service.list(kitchenStaff, {});

  assert.equal(result.stats.totalUnits, 2);
  assert.equal(result.stats.activeUnits, 1);
  assert.equal(result.stats.maintenanceUnits, 1);
  assert.equal(result.stats.totalCapacity, 70);
  assert.equal(result.stats.totalStoredSamples, 8);
  assert.equal(result.items[0].occupancyRate, 20); // 8 / 40 = 20%
});

void test("SampleStorageService.create prevents duplicate codes within school", async () => {
  const mockRepo: Partial<SampleStorageRepository> = {
    findByCode: (schoolId, code) => {
      if (code === "TU-EXISTS") {
        return Promise.resolve(
          storedUnit({ id: "existing-id", schoolId, code }),
        );
      }
      return Promise.resolve(null);
    },
    findByName: (schoolId, name) =>
      Promise.resolve(
        name === "Tủ trùng tên"
          ? storedUnit({ id: "same-name", schoolId, code: "TU-OTHER" })
          : null,
      ),
    create: (schoolId, data) => {
      return Promise.resolve(writeUnit(schoolId, data));
    },
  };

  const service = new SampleStorageService(mockRepo as SampleStorageRepository);

  // Duplicate code should throw 409
  await assert.rejects(
    () =>
      service.create(kitchenStaff, {
        code: "TU-EXISTS",
        name: "Trùng mã",
        location: "Bếp",
        temperatureRange: "2°C - 8°C",
        capacity: 40,
        compartmentCount: 3,
        status: "ACTIVE",
      }),
    { statusCode: 409 },
  );

  // Duplicate name (cùng trường) should throw 409
  await assert.rejects(
    () =>
      service.create(kitchenStaff, {
        code: "TU-NEW-2",
        name: "Tủ trùng tên",
        location: "Bếp",
        temperatureRange: "2°C - 8°C",
        capacity: 40,
        compartmentCount: 3,
        status: "ACTIVE",
      }),
    { statusCode: 409 },
  );

  // New code succeeds
  const created = await service.create(kitchenStaff, {
    code: "TU-NEW",
    name: "Tủ mới",
    location: "Bếp",
    temperatureRange: "2°C - 8°C",
    capacity: 40,
    compartmentCount: 3,
    status: "ACTIVE",
  });
  assert.equal(created.code, "TU-NEW");
});

void test("SampleStorageService.create cấp mã FP-SU khi không nhập mã", async () => {
  let generatedFor: string | undefined;
  const mockRepo: Partial<SampleStorageRepository> = {
    findByName: () => Promise.resolve(null),
    createWithGeneratedCode: (schoolId, data) => {
      generatedFor = schoolId;
      return Promise.resolve(
        writeUnit(schoolId, { ...data, code: "FP-SU-00007" }),
      );
    },
    create: () => {
      throw new Error("must not create with a client code");
    },
  };
  const service = new SampleStorageService(mockRepo as SampleStorageRepository);
  const created = await service.create(kitchenStaff, {
    code: undefined,
    name: "Tủ mới",
    location: "Bếp",
    temperatureRange: "2°C - 8°C",
    capacity: 40,
    compartmentCount: 3,
    status: "ACTIVE",
  });
  assert.equal(generatedFor, kitchenStaff.schoolId);
  assert.equal(created.code, "FP-SU-00007");
});

void test("SampleStorageService.delete guards against deleting storage unit containing active samples", async () => {
  const mockRepo: Partial<SampleStorageRepository> = {
    findById: (id, schoolId) =>
      Promise.resolve({
        ...storedUnit({ id, schoolId, code: "TU-BUSY" }),
        retainedSamples: [],
      }),
    countActiveStoredSamples: () => Promise.resolve(3),
    delete: (id) => Promise.resolve(storedUnit({ id })),
  };

  const service = new SampleStorageService(mockRepo as SampleStorageRepository);

  // Should reject deletion with 400
  await assert.rejects(() => service.delete(kitchenStaff, "unit-busy-id"), {
    statusCode: 400,
    message: /Tủ còn 3 mẫu/,
  });
});

void test("SampleStorageService.update is blocked until every sample in the unit is disposed", async () => {
  let stored = 2;
  let updated = 0;
  const mockRepo: Partial<SampleStorageRepository> = {
    findById: (id, schoolId) =>
      Promise.resolve({
        ...storedUnit({ id, schoolId, code: "TU-BUSY" }),
        retainedSamples: [],
      }),
    findByCode: () => Promise.resolve(null),
    findByName: () => Promise.resolve(null),
    countActiveStoredSamples: () => Promise.resolve(stored),
    update: (id, data) => {
      updated++;
      return Promise.resolve(writeUnit(kitchenStaff.schoolId!, { ...data }));
    },
  };
  const service = new SampleStorageService(mockRepo as SampleStorageRepository);
  const input = {
    code: undefined,
    name: "Tủ đã sửa",
    location: "Bếp",
    temperatureRange: "2°C - 8°C",
    capacity: 40,
    compartmentCount: 3,
    status: "ACTIVE" as const,
  };

  await assert.rejects(
    () => service.update(kitchenStaff, "unit-busy-id", input),
    {
      statusCode: 409,
      message: "Tủ còn 2 mẫu chưa hủy. Hủy hết mẫu rồi mới sửa tủ.",
    },
  );
  assert.equal(updated, 0);

  stored = 0;
  await service.update(kitchenStaff, "unit-busy-id", input);
  assert.equal(updated, 1);
});

void test("SampleStorage router handles HTTP CRUD endpoints with authentications", async () => {
  const dummyUnit = {
    id: "00000000-0000-4000-8000-000000000010",
    schoolId: kitchenStaff.schoolId!,
    code: "TU-LM-99",
    name: "Tủ kiểm thử",
    location: "Khu vực test",
    temperatureRange: "2°C - 8°C",
    currentTemperature: new Prisma.Decimal(4.1),
    capacity: 40,
    currentUsage: 0,
    compartmentCount: 3,
    status: "ACTIVE",
    description: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    _count: { retainedSamples: 0 },
    retainedSamples: [],
  };

  const mockRepo: Partial<SampleStorageRepository> = {
    list: () => Promise.resolve([dummyUnit]),
    findById: () => Promise.resolve(dummyUnit),
    findByCode: () => Promise.resolve(null),
    findByName: () => Promise.resolve(null),
    create: (schoolId, data) => Promise.resolve(writeUnit(schoolId, data)),
    update: (_id, data) => Promise.resolve(writeUnit(dummyUnit.schoolId, data)),
    countActiveStoredSamples: () => Promise.resolve(0),
    delete: (id) => Promise.resolve(storedUnit({ id })),
  };

  const service = new SampleStorageService(mockRepo as SampleStorageRepository);
  const authMiddleware: RequestHandler = (req, _res, next) => {
    req.auth = kitchenStaff;
    next();
  };

  const app = express();
  app.use(express.json());
  app.use(
    "/v1/sample-storage-units",
    createSampleStorageRouter(service, authMiddleware),
  );

  const http = await startHttp(app);
  try {
    // 1. GET /
    const listRes = await http.request("/v1/sample-storage-units");
    assert.equal(listRes.status, 200);
    const listBody = listRes.body as {
      success: boolean;
      data: Awaited<ReturnType<SampleStorageService["list"]>>;
    };
    assert.equal(listBody.success, true);
    assert.equal(listBody.data.items.length, 1);
    assert.equal(listBody.data.items[0].code, "TU-LM-99");

    // 2. GET /:id
    const detailRes = await http.request(
      `/v1/sample-storage-units/${dummyUnit.id}`,
    );
    assert.equal(detailRes.status, 200);
    const detailBody = detailRes.body as {
      data: Awaited<ReturnType<SampleStorageService["getById"]>>;
    };
    assert.equal(detailBody.data.code, "TU-LM-99");

    // 3. POST /
    const createRes = await http.request("/v1/sample-storage-units", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: "tu-lm-88",
        name: "Tủ tạo mới",
        location: "Bếp phụ",
        capacity: 30,
        compartmentCount: 2,
        status: "ACTIVE",
      }),
    });
    assert.equal(createRes.status, 201);
    const createBody = createRes.body as { data: SampleStorageUnit };
    assert.equal(createBody.data.code, "TU-LM-88");

    // 4. PUT /:id
    const updateRes = await http.request(
      `/v1/sample-storage-units/${dummyUnit.id}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code: "TU-LM-99",
          name: "Tủ đã sửa",
          location: "Bếp mới",
          capacity: 50,
          compartmentCount: 4,
          status: "MAINTENANCE",
        }),
      },
    );
    assert.equal(updateRes.status, 200);
    const updateBody = updateRes.body as { data: SampleStorageUnit };
    assert.equal(updateBody.data.name, "Tủ đã sửa");

    // 5. DELETE /:id
    const deleteRes = await http.request(
      `/v1/sample-storage-units/${dummyUnit.id}`,
      {
        method: "DELETE",
      },
    );
    assert.equal(deleteRes.status, 200);
    const deleteBody = deleteRes.body as { success: boolean };
    assert.equal(deleteBody.success, true);
  } finally {
    await http.close();
  }

  // Tài khoản trường không có quyền mẫu lưu (vd. GVCN, Y tế) bị chặn 403 với mọi thao tác tủ
  const otherApp = express();
  otherApp.use(express.json());
  otherApp.use(
    "/v1/sample-storage-units",
    createSampleStorageRouter(service, (req, _res, next) => {
      req.auth = { ...testStaff, permissions: ["menu.view"] };
      next();
    }),
  );
  otherApp.use(globalErrorHandler);
  const other = await startHttp(otherApp);
  try {
    for (const [method, path] of [
      ["GET", "/v1/sample-storage-units"],
      ["GET", `/v1/sample-storage-units/${dummyUnit.id}`],
      ["POST", "/v1/sample-storage-units"],
      ["PUT", `/v1/sample-storage-units/${dummyUnit.id}`],
      ["DELETE", `/v1/sample-storage-units/${dummyUnit.id}`],
    ]) {
      const res = await other.request(path, {
        method,
        headers: { "Content-Type": "application/json" },
        ...(method === "POST" || method === "PUT" ? { body: "{}" } : {}),
      });
      assert.equal(res.status, 403, `${method} ${path}`);
    }
  } finally {
    await other.close();
  }

  // Chỉ có quyền xem: xem được, không được thêm tủ
  const viewerApp = express();
  viewerApp.use(express.json());
  viewerApp.use(
    "/v1/sample-storage-units",
    createSampleStorageRouter(service, (req, _res, next) => {
      req.auth = { ...testStaff, permissions: ["retained_sample.view"] };
      next();
    }),
  );
  viewerApp.use(globalErrorHandler);
  const viewer = await startHttp(viewerApp);
  try {
    assert.equal(
      (await viewer.request("/v1/sample-storage-units")).status,
      200,
    );
    const denied = await viewer.request("/v1/sample-storage-units", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(denied.status, 403);
  } finally {
    await viewer.close();
  }
});

void test("PR5 T049: validateFoodSample supports both planned-sample (omitted quantity/unit) and legacy (minimum 100g/150ml)", () => {
  const base = {
    storageUnitId: "11111111-1111-4111-8111-111111111111",
    storageLocation: "Ngăn 1",
    sampledAt: "2026-11-25T04:00:00+07:00",
  };
  const planned = validateFoodSample(base);
  assert.equal(planned.quantity, undefined);
  assert.equal(planned.unit, undefined);

  const legacy = validateFoodSample({ ...base, quantity: "120", unit: "g" });
  assert.equal(legacy.quantity, "120");
  assert.equal(legacy.unit, "g");

  assert.throws(
    () => validateFoodSample({ ...base, quantity: "80", unit: "g" }),
    (err: unknown) => err instanceof HttpError && err.statusCode === 400,
  );
  assert.throws(
    () => validateFoodSample({ ...base, quantity: "120" }),
    (err: unknown) => err instanceof HttpError && err.statusCode === 400,
  );
  assert.throws(
    () => validateFoodSample({ ...base, unit: "g" }),
    (err: unknown) => err instanceof HttpError && err.statusCode === 400,
  );
});

function retainedSampleFixture(
  countMinimum: string | null,
  plan?: { quantity: string; unit: string },
  schoolMeal = { code: "LUNCH", name: "Bữa trưa" },
) {
  const batchId = "11111111-1111-4111-8111-111111111110";
  const dishId = "11111111-1111-4111-8111-111111111111";
  const storage = storedUnit({ id: "11111111-1111-4111-8111-111111111112" });
  const sampledAt = new Date("2026-11-25T04:00:00Z");
  const principal = { ...kitchenStaff, role: "SCHOOL_KITCHEN_STAFF" } as const;
  const aliases = new Map([
    ["hop", { symbol: "hộp", group: "COUNT" }],
    ["hộp", { symbol: "hộp", group: "COUNT" }],
    ["quả", { symbol: "quả", group: "COUNT" }],
    ["gam", { symbol: "g", group: "MASS" }],
    ["kg", { symbol: "kg", group: "MASS" }],
    ["ml", { symbol: "ml", group: "VOLUME" }],
  ]);
  let saved: SampleRow | null = null;
  const tx = {
    $queryRaw: () => Promise.resolve([]),
    user: {
      findUnique: () =>
        Promise.resolve({
          ...principal,
          status: "ACTIVE",
          Role: {
            code: principal.role,
            type: "SCHOOL",
            rolePermissions: principal.permissions.map((code) => ({
              permission: { code, isActive: true },
            })),
          },
          permissionDenials: [],
        }),
    },
    school: { findUnique: () => Promise.resolve({ status: "ACTIVE" }) },
    cookingBatch: {
      findFirst: () =>
        Promise.resolve({
          status: "COMPLETED",
          completedAt: new Date("2026-11-25T03:00:00Z"),
          dishes: [
            {
              dishId,
              sampleQuantity: plan ? new Prisma.Decimal(plan.quantity) : null,
              sampleUnit: plan?.unit ?? null,
            },
          ],
        }),
    },
    measurementUnitAlias: {
      findUnique: ({ where }: { where: { alias: string } }) => {
        assert.equal(plan, undefined);
        const unit = aliases.get(where.alias);
        return Promise.resolve(
          unit
            ? { unit: { ...unit, id: unit.symbol, status: "ACTIVE" } }
            : null,
        );
      },
    },
    schoolSamplePolicy: {
      findUnique: ({ where }: { where: { schoolId: string } }) => {
        assert.equal(plan, undefined);
        assert.equal(where.schoolId, principal.schoolId);
        return Promise.resolve(
          countMinimum === null
            ? null
            : {
                // TASK-35: fixture chỉ cấu hình riêng mức của "hộp".
                countUnits: [
                  {
                    sampleQuantity: new Prisma.Decimal(countMinimum),
                    measurementUnit: { symbol: "hộp" },
                  },
                ],
              },
        );
      },
    },
    sampleStorageUnit: { findFirst: () => Promise.resolve(storage) },
    retainedFoodSample: {
      findUnique: () => Promise.resolve(saved),
      findFirst: () => Promise.resolve(null),
      count: () => Promise.resolve(0),
      create: ({
        data,
      }: {
        data: Omit<SampleRow, "quantity" | "unit" | "id" | "status"> & {
          quantity: string;
          unit: string;
        };
      }) => {
        saved = {
          ...data,
          id: "sample-1",
          quantity: new Prisma.Decimal(data.quantity),
          status: "STORED",
          storageUnit: { name: storage.name },
          photoPublicId: null,
          photoHash: null,
          disposedAt: null,
          disposalNote: null,
          createdAt: sampledAt,
          updatedAt: sampledAt,
          CookingBatch: {
            batchCode: "B-1",
            schoolMeal,
            plannedPortions: null,
            BatchGroup: { id: "group-1", batchCode: "G-1" },
          },
          CookingBatchDish: { plannedPortions: null, Dish: { name: "Sữa" } },
        };
        return Promise.resolve(saved);
      },
    },
  };
  const db = {
    $transaction: <T>(operation: (client: typeof tx) => Promise<T>) =>
      operation(tx),
  };
  // The proof service is injected, not the real one: `prepareSampleStored`
  // decides what to do from `process.env.BLOCKCHAIN_ENABLED`, so leaving it out
  // makes this unit test pass or fail by whichever `.env` the developer has.
  // It reads `db.blockchainProof`, which this fake has no reason to carry.
  const service = createRetainedSampleService(
    undefined,
    () => Promise.resolve(db as never),
    {
      prepareSampleStored: () => Promise.resolve(null),
      prepareSampleDisposed: () => Promise.resolve(null),
      scheduleAnchor: () => undefined,
    },
  );
  return {
    create: async (quantity?: string, unit?: string) =>
      service.create(
        batchId,
        validateFoodSample({
          quantity,
          unit,
          storageUnitId: storage.id,
          storageLocation: "Ngăn 1",
          sampledAt: sampledAt.toISOString(),
        }),
        principal,
      ),
    saved: () => saved,
  };
}

void test("TC7 lưu 1 hộp với mức 1 và nhận diện gửi lại theo ký hiệu đã chuẩn hóa", async () => {
  const fixture = retainedSampleFixture("1");
  assert.equal((await fixture.create("1", " HOP ")).created, true);
  assert.equal(fixture.saved()?.unit, "hộp");
  assert.equal(fixture.saved()?.quantity?.toString(), "1");
  assert.equal((await fixture.create("1.000", "hộp")).created, false);
});

void test("TC19-28 mẫu lưu trả mã bữa từ mẻ nấu", async () => {
  const fixture = retainedSampleFixture("1", undefined, {
    code: "MEAL_3",
    name: "Bữa sáng",
  });
  const sample = await fixture.create("1", "hộp");
  assert.equal(sample.CookingBatch.mealType, "MEAL_3");
  assert.equal(sample.CookingBatch.mealName, "Bữa sáng");
});

for (const [quantity, minimum] of [
  ["0.5", "1"],
  ["1.5", "2"],
  ["0.5", null],
] as const) {
  void test(`TC7 từ chối ${quantity} hộp với mức ${minimum ?? "mặc định 1"}`, async () => {
    const fixture = retainedSampleFixture(minimum);
    await assert.rejects(fixture.create(quantity, "hộp"), {
      statusCode: 400,
      message: `Mẫu theo đơn vị đếm tối thiểu ${minimum ?? "1"} hộp theo cấu hình lưu mẫu của trường`,
    });
    assert.equal(fixture.saved(), null);
  });
}

void test("TASK-35: tối thiểu theo đúng đơn vị đếm; đơn vị chưa cấu hình dùng 1", async () => {
  const fixture = retainedSampleFixture("2");
  const fruit = await fixture.create("1", "quả");
  assert.equal(fruit.unit, "quả");
  await assert.rejects(retainedSampleFixture("2").create("1", "hộp"), {
    statusCode: 400,
    message:
      "Mẫu theo đơn vị đếm tối thiểu 2 hộp theo cấu hình lưu mẫu của trường",
  });
});

void test("TC7 lưu 1.5 hộp với mức 1", async () => {
  const fixture = retainedSampleFixture("1");
  const sample = await fixture.create("1.5", "hộp");
  assert.equal(sample.quantity, "1.5");
  assert.equal(sample.unit, "hộp");
});

void test("TC7 validation từ chối 90 g theo QĐ 1246", async () => {
  await assert.rejects(retainedSampleFixture(null).create("90", "g"), {
    statusCode: 400,
    fields: [
      {
        field: "quantity",
        message: "Mẫu thức ăn đặc tối thiểu 100 g (QĐ 1246/QĐ-BYT)",
      },
    ],
  } satisfies Partial<RequestValidationError>);
});

void test("Bí danh gam cũng phải đạt tối thiểu 100 g", async () => {
  await assert.rejects(retainedSampleFixture(null).create("90", "gam"), {
    statusCode: 400,
    message: "Mẫu thức ăn đặc tối thiểu 100 g (QĐ 1246/QĐ-BYT)",
  });
});

void test("TC7 lưu 150 ml", async () => {
  const sample = await retainedSampleFixture(null).create("150", "ml");
  assert.equal(sample.quantity, "150");
  assert.equal(sample.unit, "ml");
});

void test("TC7 từ chối đơn vị chưa có trong danh mục với mã 422", async () => {
  await assert.rejects(retainedSampleFixture(null).create("1", "không rõ"), {
    statusCode: 422,
    message: "Đơn vị “không rõ” chưa có trong danh mục",
  });
});

void test("TC7 từ chối kg dù có trong danh mục", async () => {
  await assert.rejects(retainedSampleFixture(null).create("1", "kg"), {
    statusCode: 400,
    message: "Đơn vị mẫu lưu phải là g, ml hoặc đơn vị đếm (quả, hộp, cái…)",
  });
});

void test("TC7 lưu 0.5 cái từ kế hoạch mẫu với mức trường là 2", async () => {
  const fixture = retainedSampleFixture("2", { quantity: "0.5", unit: "cái" });
  const sample = await fixture.create();
  assert.equal(sample.quantity, "0.5");
  assert.equal(sample.unit, "cái");
});

void test("SampleStorage router rejects limit > 100 and non-UUID :id params with HTTP 400", async () => {
  const mockRepo: Partial<SampleStorageRepository> = {
    list: () => Promise.resolve([]),
    findById: () => Promise.resolve(null),
  };
  const service = new SampleStorageService(mockRepo as SampleStorageRepository);
  const app = express();
  app.use(express.json());
  app.use(
    "/v1/sample-storage-units",
    createSampleStorageRouter(service, (req, _res, next) => {
      req.auth = kitchenStaff;
      next();
    }),
  );
  app.use(globalErrorHandler);

  const http = await startHttp(app);
  try {
    const overLimit = await http.request(
      "/v1/sample-storage-units?page=1&limit=101",
    );
    assert.equal(overLimit.status, 400);

    const validQuery = await http.request(
      "/v1/sample-storage-units?page=1&limit=20",
    );
    assert.equal(validQuery.status, 200);

    const invalidGet = await http.request(
      "/v1/sample-storage-units/not-a-uuid",
    );
    assert.equal(invalidGet.status, 400);

    const invalidPut = await http.request(
      "/v1/sample-storage-units/not-a-uuid",
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Tủ test",
          location: "Bếp",
        }),
      },
    );
    assert.equal(invalidPut.status, 400);

    const invalidDelete = await http.request(
      "/v1/sample-storage-units/not-a-uuid",
      {
        method: "DELETE",
      },
    );
    assert.equal(invalidDelete.status, 400);
  } finally {
    await http.close();
  }
});
