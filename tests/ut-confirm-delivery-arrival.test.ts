import assert from "node:assert/strict";
import { test } from "node:test";
import { ROLES } from "../src/constants/roles";
import type { AuthPrincipal } from "../src/types/auth";
import { HttpError } from "../src/utils/http-error";
import {
  createInspectionFixture,
  kitchen,
  nutrition,
  parents,
  snapshotOf,
  uid,
  warehouse,
} from "./helpers/inspection-unit-fixture";

// Unit Test: xác nhận xe đến trường — DeliveryInspectionService.arrive (POST /deliveries/:id/arrival).
// Đồ tươi: chỉ người duyệt chính theo cấu hình trường. Đồ lưu kho: chỉ Ban QL NL.

const rejectsWith =
  (status: number, message: string | RegExp) => (error: unknown) => {
    assert(error instanceof HttpError);
    assert.equal(error.statusCode, status);
    if (typeof message === "string") assert.equal(error.message, message);
    else assert.match(error.message, message);
    return true;
  };

const weekly = (time: string) => ({
  weekId: uid(700),
  requestedDeliveryDate: new Date("2026-11-19T00:00:00.000Z"),
  requestedDeliveryTime: new Date(`1970-01-01T${time}:00.000Z`),
});

void test("UTCID01 fresh delivery: default PRIMARY (kitchen) confirms arrival and snapshots 4 tiers", async () => {
  const f = createInspectionFixture();
  const result = await f.service.arrive(f.deliveryId, {}, {}, kitchen);
  assert.equal(result.status, "ARRIVED");
  assert.equal(f.getStatus(), "ARRIVED");
  assert.deepEqual(
    f.getSnapshot(),
    snapshotOf("PRIMARY", "REQUIRED", "REQUIRED", "OPTIONAL"),
  );
});

void test("UTCID02 fresh delivery: school sets Ingredient Management as PRIMARY, it confirms arrival", async () => {
  const f = createInspectionFixture({
    schoolTiers: [
      { roleCode: ROLES.SCHOOL_KITCHEN_STAFF, tier: "OPTIONAL" },
      { roleCode: ROLES.INGREDIENT_MANAGEMENT, tier: "PRIMARY" },
      { roleCode: ROLES.SCHOOL_NUTRITION_OFFICER, tier: "OPTIONAL" },
    ],
  });
  const result = await f.service.arrive(f.deliveryId, {}, {}, warehouse);
  assert.equal(result.status, "ARRIVED");
  assert.deepEqual(
    f.getSnapshot(),
    snapshotOf("OPTIONAL", "PRIMARY", "OPTIONAL", "OPTIONAL"),
  );
});

void test("UTCID03 dry-stock delivery: Ingredient Management confirms arrival, snapshot is dry-stock tiers", async () => {
  const f = createInspectionFixture({ dry: true });
  const result = await f.service.arrive(f.deliveryId, {}, {}, warehouse);
  assert.equal(result.status, "ARRIVED");
  assert.deepEqual(
    f.getSnapshot(),
    snapshotOf("OPTIONAL", "PRIMARY", "OPTIONAL", "OPTIONAL"),
  );
});

void test("UTCID04 replay on an already ARRIVED delivery returns the detail without a new snapshot", async () => {
  const f = createInspectionFixture({
    status: "ARRIVED",
    snapshot: snapshotOf("PRIMARY", "REQUIRED", "REQUIRED"),
  });
  const result = await f.service.arrive(f.deliveryId, {}, {}, kitchen);
  assert.equal(result.status, "ARRIVED");
  assert.equal(f.getSnapshot().length, 4);
});

void test("UTCID05 fresh delivery: REQUIRED role (Ingredient Management) cannot confirm arrival", async () => {
  const f = createInspectionFixture();
  await assert.rejects(
    f.service.arrive(f.deliveryId, {}, {}, warehouse),
    rejectsWith(
      403,
      "Chỉ người duyệt chính (Nhân viên Bếp / Bếp trưởng) được xác nhận xe đã đến",
    ),
  );
  assert.equal(f.getStatus(), "IN_TRANSIT");
});

void test("UTCID06 fresh delivery: OPTIONAL role (Parents committee) cannot confirm arrival", async () => {
  const f = createInspectionFixture();
  await assert.rejects(
    f.service.arrive(f.deliveryId, {}, {}, parents),
    rejectsWith(403, /^Chỉ người duyệt chính/),
  );
  assert.equal(f.getSnapshot().length, 0);
});

void test("UTCID07 dry-stock delivery is hidden from kitchen (fresh PRIMARY): confirm returns 404", async () => {
  const f = createInspectionFixture({ dry: true });
  await assert.rejects(
    f.service.arrive(f.deliveryId, {}, {}, kitchen),
    rejectsWith(404, "Không tìm thấy đợt giao trong trường"),
  );
  assert.equal(f.getStatus(), "IN_TRANSIT");
});

void test("UTCID08 cancelled delivery cannot be confirmed", async () => {
  const f = createInspectionFixture({ status: "CANCELLED" });
  await assert.rejects(
    f.service.arrive(f.deliveryId, {}, {}, kitchen),
    rejectsWith(409, "Đợt giao hoặc đơn đặt đã bị hủy."),
  );
});

void test("UTCID09 delivery of a cancelled supply request cannot be confirmed", async () => {
  const f = createInspectionFixture({
    supplyRequest: { status: "CANCELLED" },
  });
  await assert.rejects(
    f.service.arrive(f.deliveryId, {}, {}, kitchen),
    rejectsWith(409, "Đợt giao hoặc đơn đặt đã bị hủy."),
  );
});

void test("UTCID10 delivery still PREPARING (not dispatched) cannot be confirmed", async () => {
  const f = createInspectionFixture({ status: "PREPARING" });
  await assert.rejects(
    f.service.arrive(f.deliveryId, {}, {}, kitchen),
    rejectsWith(409, "Đợt giao này không thể xác nhận xe đến."),
  );
});

void test("UTCID11 weekly batch-1 delivery arriving after the 06:15 deadline is refused", async () => {
  const f = createInspectionFixture({ supplyRequest: weekly("06:15") });
  await assert.rejects(
    f.service.arrive(f.deliveryId, {}, {}, kitchen),
    rejectsWith(409, /quá hạn giao 06:15 ngày 19\/11\/2026/),
  );
  assert.equal(f.getStatus(), "IN_TRANSIT");
});

void test("UTCID12 legacy delivery (traceabilityVersion 0) cannot be confirmed", async () => {
  const f = createInspectionFixture({ traceabilityVersion: 0 });
  await assert.rejects(
    f.service.arrive(f.deliveryId, {}, {}, kitchen),
    rejectsWith(409, "Đợt giao cũ không hỗ trợ xác nhận."),
  );
});

void test("UTCID13 delivery not in the actor's school returns 404", async () => {
  const f = createInspectionFixture({ missing: true });
  await assert.rejects(
    f.service.arrive(f.deliveryId, {}, {}, kitchen),
    rejectsWith(404, "Không tìm thấy đợt giao trong trường"),
  );
});

void test("UTCID14 supplier account cannot use school arrival confirmation", async () => {
  const f = createInspectionFixture();
  const supplier = {
    ...kitchen,
    role: ROLES.INGREDIENT_SUPPLIER_ADMIN,
    orgType: "SUPPLIER",
    schoolId: null,
    supplierId: uid(90),
  } as AuthPrincipal;
  await assert.rejects(
    f.service.arrive(f.deliveryId, {}, {}, supplier),
    rejectsWith(
      403,
      "Chỉ các bộ phận kiểm tra đầu vào của trường được truy cập",
    ),
  );
});

void test("UTCID15 boundary: arrival exactly at the 13:00 delivery deadline is accepted", async () => {
  const f = createInspectionFixture({ supplyRequest: weekly("13:00") });
  const result = await f.service.arrive(f.deliveryId, {}, {}, kitchen);
  assert.equal(result.status, "ARRIVED");
});

void test("UTCID16 boundary: school sets Nutrition as PRIMARY, nutrition confirms and kitchen is refused", async () => {
  const schoolTiers = [
    { roleCode: ROLES.SCHOOL_KITCHEN_STAFF, tier: "REQUIRED" as const },
    { roleCode: ROLES.INGREDIENT_MANAGEMENT, tier: "REQUIRED" as const },
    { roleCode: ROLES.SCHOOL_NUTRITION_OFFICER, tier: "PRIMARY" as const },
  ];
  const refused = createInspectionFixture({ schoolTiers });
  await assert.rejects(
    refused.service.arrive(refused.deliveryId, {}, {}, kitchen),
    rejectsWith(403, /^Chỉ người duyệt chính/),
  );
  const f = createInspectionFixture({ schoolTiers });
  const result = await f.service.arrive(f.deliveryId, {}, {}, nutrition);
  assert.equal(result.status, "ARRIVED");
});
