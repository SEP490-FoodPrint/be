import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import express, { type RequestHandler } from "express";
import {
  INITIAL_PERMISSIONS,
  INITIAL_ROLE_PERMISSIONS,
} from "../src/constants/permission-catalog";
import { Prisma, type PrismaClient } from "../src/generated/prisma/client";
import { globalErrorHandler } from "../src/middlewares/error.middleware";
import { createOrganizationRouter } from "../src/modules/organization/organization.routes";
import {
  createOrganizationService,
  type OrganizationService,
} from "../src/modules/organization/organization.service";
import { validateSamplePolicy } from "../src/modules/organization/organization.validation";
import type { AuthPrincipal } from "../src/types/auth";
import { HttpError } from "../src/utils/http-error";

const isHttp = (status: number) => (error: unknown) =>
  error instanceof HttpError && error.statusCode === status;

const board: AuthPrincipal = {
  id: "00000000-0000-4000-8000-0000000000b1",
  username: "school_bgh",
  fullName: "BGH",
  roleId: "role",
  role: "SCHOOL_MANAGEMENT_BOARD",
  orgType: "SCHOOL",
  schoolId: "10000000-0000-4000-8000-000000000001",
  supplierId: null,
  communeFoodSafetyUnitId: null,
  permissions: ["school_sample_policy.manage"],
};

const BOX = "20000000-0000-4000-8000-000000000001";
const PIECE = "20000000-0000-4000-8000-000000000002";
const FRUIT = "20000000-0000-4000-8000-000000000003";
const countUnits = [
  { id: PIECE, symbol: "cái", name: "Cái" },
  { id: BOX, symbol: "hộp", name: "Hộp" },
  { id: FRUIT, symbol: "quả", name: "Quả" },
];

const serviceWithRow = (row: unknown, seen: unknown[] = []) =>
  createOrganizationService(undefined, () =>
    Promise.resolve({
      schoolSamplePolicy: {
        findUnique: (args: { where: unknown }) => {
          seen.push(args.where);
          return Promise.resolve(row);
        },
      },
      measurementUnit: {
        findMany: (args: { where: unknown }) => {
          seen.push(args.where);
          return Promise.resolve(countUnits);
        },
      },
    } as unknown as PrismaClient),
  );

void test("sample policy body: strict, positive, at most 3 decimals; below minimum is allowed", () => {
  assert.deepEqual(
    validateSamplePolicy({ sampleGrams: 80, sampleMilliliters: "150.125" }),
    { sampleGrams: "80", sampleMilliliters: "150.125" },
  );
  assert.deepEqual(
    validateSamplePolicy({
      sampleGrams: 100,
      sampleMilliliters: 150,
      countUnits: [{ unitId: BOX.toUpperCase(), quantity: 0.5 }],
    }),
    {
      sampleGrams: "100",
      sampleMilliliters: "150",
      countUnits: [{ unitId: BOX, quantity: "0.5" }],
    },
  );
  for (const body of [
    {},
    null,
    { sampleGrams: 100 },
    { sampleGrams: 0, sampleMilliliters: 150 },
    { sampleGrams: -1, sampleMilliliters: 150 },
    { sampleGrams: "1.2345", sampleMilliliters: 150 },
    { sampleGrams: "1e3", sampleMilliliters: 150 },
    { sampleGrams: "", sampleMilliliters: 150 },
    { sampleGrams: null, sampleMilliliters: 150 },
    { sampleGrams: 1000000000, sampleMilliliters: 150 },
    { sampleGrams: 100, sampleMilliliters: 150, schoolId: board.schoolId },
    { sampleGrams: 100, sampleMilliliters: 150, sampleCountUnits: 1 },
    { sampleGrams: 100, sampleMilliliters: 150, countUnits: null },
    {
      sampleGrams: 100,
      sampleMilliliters: 150,
      countUnits: [{ unitId: BOX, quantity: 0 }],
    },
    {
      sampleGrams: 100,
      sampleMilliliters: 150,
      countUnits: [{ unitId: BOX, quantity: -1 }],
    },
    {
      sampleGrams: 100,
      sampleMilliliters: 150,
      countUnits: [{ unitId: BOX, quantity: "0.1234" }],
    },
    {
      sampleGrams: 100,
      sampleMilliliters: 150,
      countUnits: [{ unitId: "hộp", quantity: 1 }],
    },
    { sampleGrams: 100, sampleMilliliters: 150, countUnits: [{ unitId: BOX }] },
    {
      sampleGrams: 100,
      sampleMilliliters: 150,
      countUnits: [
        { unitId: BOX, quantity: 1 },
        { unitId: BOX.toUpperCase(), quantity: 2 },
      ],
    },
  ])
    assert.throws(() => validateSamplePolicy(body), isHttp(400));
});

void test("sample policy defaults to 100 g, 150 ml and 1 per active count unit for the session school", async () => {
  const seen: unknown[] = [];
  assert.deepEqual(await serviceWithRow(null, seen).getSamplePolicy(board), {
    sampleGrams: "100",
    sampleMilliliters: "150",
    countUnits: [
      { unitId: PIECE, symbol: "cái", name: "Cái", quantity: "1" },
      { unitId: BOX, symbol: "hộp", name: "Hộp", quantity: "1" },
      { unitId: FRUIT, symbol: "quả", name: "Quả", quantity: "1" },
    ],
    isDefault: true,
    updatedAt: null,
    updatedBy: null,
    warnings: [],
  });
  assert.deepEqual(seen, [
    { schoolId: board.schoolId },
    { group: "COUNT", status: "ACTIVE" },
  ]);
});

void test("sample policy maps saved values and warns below the minimum", async () => {
  assert.deepEqual(
    await serviceWithRow({
      sampleGrams: new Prisma.Decimal("80.500"),
      sampleMilliliters: new Prisma.Decimal("180"),
      countUnits: [
        {
          measurementUnitId: BOX,
          sampleQuantity: new Prisma.Decimal("0.500"),
          measurementUnit: { symbol: "hộp" },
        },
        {
          measurementUnitId: FRUIT,
          sampleQuantity: new Prisma.Decimal("2"),
          measurementUnit: { symbol: "quả" },
        },
      ],
      updatedAt: new Date("2026-11-24T01:00:00.000Z"),
      updatedByUser: { fullName: "Người cập nhật" },
    }).getSamplePolicy(board),
    {
      sampleGrams: "80.5",
      sampleMilliliters: "180",
      countUnits: [
        { unitId: PIECE, symbol: "cái", name: "Cái", quantity: "1" },
        { unitId: BOX, symbol: "hộp", name: "Hộp", quantity: "0.5" },
        { unitId: FRUIT, symbol: "quả", name: "Quả", quantity: "2" },
      ],
      isDefault: false,
      updatedAt: "2026-11-24T01:00:00.000Z",
      updatedBy: "Người cập nhật",
      warnings: [
        "Thấp hơn mức tối thiểu 100 g theo QĐ 1246/QĐ-BYT",
        "Thấp hơn 1 đơn vị (nguyên một quả/hộp/cái): hộp",
      ],
    },
  );
});

void test("sample policy rejects actors without the permission, role or school", async () => {
  const service = serviceWithRow(null);
  const input = { sampleGrams: "100", sampleMilliliters: "150" };
  const actors: AuthPrincipal[] = [
    { ...board, permissions: [] },
    { ...board, orgType: "SYSTEM", schoolId: null },
    { ...board, role: "SCHOOL_ADMINISTRATION" },
  ];
  for (const actor of actors) {
    await assert.rejects(service.getSamplePolicy(actor), isHttp(403));
    await assert.rejects(service.updateSamplePolicy(input, actor), isHttp(403));
  }
});

void test("sample policy routes require the permission and validate the body", async (context) => {
  const calls: unknown[] = [];
  const service = {
    getSamplePolicy: () => Promise.resolve({ isDefault: true }),
    updateSamplePolicy: (input: unknown) => {
      calls.push(input);
      return Promise.resolve(input);
    },
  } as unknown as OrganizationService;
  let current = board;
  const auth: RequestHandler = (req, _res, next) => {
    req.auth = current;
    next();
  };
  const app = express();
  app.use(express.json());
  app.use("/schools", createOrganizationRouter(service, auth));
  app.use(globalErrorHandler);
  const server = app.listen(0);
  context.after(() => server.close());
  await once(server, "listening");
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/schools/me/sample-policy`;
  const patch = (body: unknown) =>
    fetch(url, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  assert.equal((await fetch(url)).status, 200);
  assert.equal(
    (await patch({ sampleGrams: 80, sampleMilliliters: 150 })).status,
    200,
  );
  assert.deepEqual(calls, [{ sampleGrams: "80", sampleMilliliters: "150" }]);
  assert.equal((await patch({ sampleGrams: 80 })).status, 400);
  const zeroCount = await patch({
    sampleGrams: 100,
    sampleMilliliters: 150,
    countUnits: [{ unitId: BOX, quantity: 0 }],
  });
  assert.equal(zeroCount.status, 400);
  const errorBody = (await zeroCount.json()) as { error: { fields: unknown } };
  assert.deepEqual(errorBody.error.fields, [
    {
      field: "countUnits.0.quantity",
      message:
        "Lượng mẫu theo đơn vị đếm phải lớn hơn 0 và có tối đa 3 chữ số thập phân",
    },
  ]);

  current = { ...board, permissions: ["school_meal_times.manage"] };
  assert.equal((await fetch(url)).status, 403);
  assert.equal(
    (await patch({ sampleGrams: 80, sampleMilliliters: 150 })).status,
    403,
  );
  assert.equal(calls.length, 1);
});

void test("permission catalog grants sample policy to BGH and plan approval to the warehouse only", () => {
  const grants: readonly (readonly [string, string])[] =
    INITIAL_ROLE_PERMISSIONS;
  const granted = (code: string) => {
    assert(
      INITIAL_PERMISSIONS.some((row) => row.code === code),
      code,
    );
    return grants
      .filter((row) => row[1] === code)
      .map((row) => row[0])
      .sort();
  };
  assert.deepEqual(granted("school_sample_policy.manage"), [
    "SCHOOL_MANAGEMENT_BOARD",
  ]);
  assert.deepEqual(granted("cooking_plan.approve"), [
    "INGREDIENT_MANAGEMENT_DEPARTMENT",
  ]);
  assert.deepEqual(granted("cooking_plan.view"), [
    "INGREDIENT_MANAGEMENT_DEPARTMENT",
    "SCHOOL_KITCHEN_STAFF",
    "SCHOOL_MANAGEMENT_BOARD",
  ]);
});
