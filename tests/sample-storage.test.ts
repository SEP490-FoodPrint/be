import assert from "node:assert/strict";
import { test } from "node:test";
import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import express, { type RequestHandler } from "express";
import { Prisma, type SampleStorageUnit } from "../src/generated/prisma/client";
import { SampleStorageService } from "../src/modules/sample-storage/sample-storage.service";
import { HttpError } from "../src/utils/http-error";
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
