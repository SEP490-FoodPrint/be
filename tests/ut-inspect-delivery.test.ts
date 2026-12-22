import assert from "node:assert/strict";
import { test } from "node:test";
import { ROLES } from "../src/constants/roles";
import { HttpError } from "../src/utils/http-error";
import {
  createInspectionFixture,
  kitchen,
  nutrition,
  parents,
  snapshotOf,
  warehouse,
} from "./helpers/inspection-unit-fixture";

// Unit Test: kiểm tra, tiếp nhận nguyên liệu đầu vào — DeliveryInspectionService.decide
// (POST /deliveries/:id/inspection). Đồ tươi: số bộ phận ký theo snapshot cấu hình lúc xe đến
// (1/2/3 bộ phận + Phụ huynh tùy chọn). Đồ lưu kho: chỉ Ban QL NL, một chữ ký là nhập kho.

const APPROVE = { decision: "APPROVE" as const, reason: null };
const REJECT = { decision: "REJECT" as const, reason: "Rau dập, có mùi lạ" };

const K = ROLES.SCHOOL_KITCHEN_STAFF;
const W = ROLES.INGREDIENT_MANAGEMENT;
const N = ROLES.SCHOOL_NUTRITION_OFFICER;
const P = ROLES.PARENTS_COMMITTEE;
const approved = (...roleCodes: string[]) =>
  roleCodes.map((roleCode) => ({ roleCode, decision: "APPROVE" as const }));

const rejectsWith =
  (status: number, message: string | RegExp) => (error: unknown) => {
    assert(error instanceof HttpError);
    assert.equal(error.statusCode, status);
    if (typeof message === "string") assert.equal(error.message, message);
    else assert.match(error.message, message);
    return true;
  };

/** Cấu hình mặc định: Bếp duyệt chính, Ban QL NL + Dinh dưỡng bắt buộc, Phụ huynh tùy chọn. */
const DEFAULT = snapshotOf("PRIMARY", "REQUIRED", "REQUIRED");

void test("UTCID01 fresh, default config: PRIMARY (kitchen) approves with photo, waits for REQUIRED roles", async () => {
  const f = createInspectionFixture({ status: "ARRIVED", snapshot: DEFAULT });
  const result = await f.service.decide(f.deliveryId, APPROVE, kitchen);
  assert.equal(result.status, "PENDING_APPROVAL");
  assert.equal(result.created, true);
  assert.equal(f.receivedLots(), 0);
});

void test("UTCID02 fresh, default config (3 required + parents optional): last REQUIRED approval receives stock", async () => {
  const f = createInspectionFixture({
    status: "PENDING_APPROVAL",
    snapshot: DEFAULT,
    approvals: approved(K, W),
  });
  const result = await f.service.decide(f.deliveryId, APPROVE, nutrition);
  assert.equal(result.status, "RECEIVED");
  assert.equal(f.receivedLots(), 1);
});

void test("UTCID03 fresh, 1-role config (only PRIMARY): one PRIMARY approval receives stock", async () => {
  const f = createInspectionFixture({
    status: "ARRIVED",
    snapshot: snapshotOf("PRIMARY", "OPTIONAL", "OPTIONAL"),
  });
  const result = await f.service.decide(f.deliveryId, APPROVE, kitchen);
  assert.equal(result.status, "RECEIVED");
  assert.equal(f.receivedLots(), 1);
});

void test("UTCID04 fresh, 2-role config (Ingredient Mgmt PRIMARY + Nutrition REQUIRED): both approvals receive stock", async () => {
  const f = createInspectionFixture({
    status: "PENDING_APPROVAL",
    snapshot: snapshotOf("OPTIONAL", "PRIMARY", "REQUIRED"),
    approvals: approved(W),
  });
  const result = await f.service.decide(f.deliveryId, APPROVE, nutrition);
  assert.equal(result.status, "RECEIVED");
});

void test("UTCID05 fresh, all 4 roles sign: parents (OPTIONAL) approval is recorded, final REQUIRED receives stock", async () => {
  const f = createInspectionFixture({
    status: "PENDING_APPROVAL",
    snapshot: DEFAULT,
    approvals: approved(K, W, P),
  });
  const result = await f.service.decide(f.deliveryId, APPROVE, nutrition);
  assert.equal(result.status, "RECEIVED");
  assert.equal(f.getApprovals().length, 4);
});

void test("UTCID06 dry-stock delivery: one Ingredient Management approval receives stock", async () => {
  const f = createInspectionFixture({
    status: "ARRIVED",
    dry: true,
    snapshot: snapshotOf("OPTIONAL", "PRIMARY", "OPTIONAL"),
  });
  const result = await f.service.decide(f.deliveryId, APPROVE, warehouse);
  assert.equal(result.status, "RECEIVED");
  assert.equal(f.receivedLots(), 1);
});

void test("UTCID07 fresh: OPTIONAL parents approve without photo, delivery stays pending", async () => {
  const f = createInspectionFixture({ status: "ARRIVED", snapshot: DEFAULT });
  const result = await f.service.decide(f.deliveryId, APPROVE, parents, null);
  assert.equal(result.status, "PENDING_APPROVAL");
});

void test("UTCID08 fresh: OPTIONAL parents reject acts like REQUIRED, rejecting delivery and blocking lots", async () => {
  const f = createInspectionFixture({ status: "ARRIVED", snapshot: DEFAULT });
  const result = await f.service.decide(f.deliveryId, REJECT, parents);
  assert.equal(result.status, "REJECTED");
  assert.equal(f.lotsBlocked(), true);
  assert.equal(result.canInspect, false);
  await assert.rejects(
    f.service.decide(f.deliveryId, APPROVE, kitchen),
    rejectsWith(409, "Dữ liệu đã niêm phong, không thể sửa."),
  );
});

void test("UTCID09 fresh: REQUIRED Ingredient Management rejects, delivery becomes REJECTED and lots blocked", async () => {
  const f = createInspectionFixture({
    status: "PENDING_APPROVAL",
    snapshot: DEFAULT,
    approvals: approved(K),
  });
  const result = await f.service.decide(f.deliveryId, REJECT, warehouse);
  assert.equal(result.status, "REJECTED");
  assert.equal(f.lotsBlocked(), true);
});

void test("UTCID10 PRIMARY approval without photo is refused", async () => {
  const f = createInspectionFixture({ status: "ARRIVED", snapshot: DEFAULT });
  await assert.rejects(
    f.service.decide(f.deliveryId, APPROVE, kitchen, null),
    rejectsWith(400, "Người duyệt chính phải kèm ảnh nguyên liệu."),
  );
  assert.equal(f.getApprovals().length, 0);
});

void test("UTCID11 rejection without photo is refused", async () => {
  const f = createInspectionFixture({ status: "ARRIVED", snapshot: DEFAULT });
  await assert.rejects(
    f.service.decide(f.deliveryId, REJECT, warehouse, null),
    rejectsWith(400, "Chọn Không đạt phải kèm ảnh nguyên liệu."),
  );
});

void test("UTCID12 dry-stock delivery: kitchen cannot inspect", async () => {
  const f = createInspectionFixture({
    status: "ARRIVED",
    dry: true,
    snapshot: snapshotOf("OPTIONAL", "PRIMARY", "OPTIONAL"),
  });
  await assert.rejects(
    f.service.decide(f.deliveryId, APPROVE, kitchen),
    rejectsWith(403, "Đồ lưu kho do Ban quản lý nguyên liệu kiểm tra."),
  );
});

void test("UTCID13 delivery not arrived yet (IN_TRANSIT) cannot be inspected", async () => {
  const f = createInspectionFixture({ status: "IN_TRANSIT" });
  await assert.rejects(
    f.service.decide(f.deliveryId, APPROVE, warehouse),
    rejectsWith(409, "Đợt giao không còn được kiểm tra, tiếp nhận."),
  );
});

void test("UTCID14 parents sign after the delivery is RECEIVED: record is sealed", async () => {
  const f = createInspectionFixture({
    status: "RECEIVED",
    snapshot: DEFAULT,
    approvals: approved(K, W, N),
  });
  await assert.rejects(
    f.service.decide(f.deliveryId, APPROVE, parents),
    rejectsWith(409, "Dữ liệu đã niêm phong, không thể sửa."),
  );
});

void test("UTCID15 role already signed by another user cannot be signed again", async () => {
  const f = createInspectionFixture({
    status: "PENDING_APPROVAL",
    snapshot: DEFAULT,
    approvals: approved(W),
  });
  await assert.rejects(
    f.service.decide(f.deliveryId, APPROVE, warehouse),
    rejectsWith(409, "Bộ phận đã ký, không sửa được."),
  );
});

void test("UTCID16 after a REQUIRED rejection, other roles can no longer inspect", async () => {
  const f = createInspectionFixture({
    status: "PENDING_APPROVAL",
    snapshot: DEFAULT,
    approvals: [{ roleCode: W, decision: "REJECT" }],
  });
  await assert.rejects(
    f.service.decide(f.deliveryId, APPROVE, nutrition, null),
    rejectsWith(409, "Đợt giao không còn được kiểm tra, tiếp nhận."),
  );
});

void test("UTCID17 boundary: same user resubmits the same decision, returns created=false without a new signature", async () => {
  const f = createInspectionFixture({
    status: "PENDING_APPROVAL",
    snapshot: DEFAULT,
    approvals: [{ roleCode: P, decision: "APPROVE", userId: parents.id }],
  });
  const result = await f.service.decide(f.deliveryId, APPROVE, parents, null);
  assert.equal(result.created, false);
  assert.equal(f.getApprovals().length, 1);
});

void test("UTCID18 boundary: dry stock with exactly 7 shelf days left is received", async () => {
  const f = createInspectionFixture({
    status: "ARRIVED",
    dry: true,
    snapshot: snapshotOf("OPTIONAL", "PRIMARY", "OPTIONAL"),
    expiryDate: new Date("2026-11-26T00:00:00.000Z"),
  });
  const result = await f.service.decide(f.deliveryId, APPROVE, warehouse);
  assert.equal(result.status, "RECEIVED");
});

void test("UTCID19 boundary: dry stock with only 6 shelf days left is refused", async () => {
  const f = createInspectionFixture({
    status: "ARRIVED",
    dry: true,
    snapshot: snapshotOf("OPTIONAL", "PRIMARY", "OPTIONAL"),
    expiryDate: new Date("2026-11-25T00:00:00.000Z"),
  });
  await assert.rejects(
    f.service.decide(f.deliveryId, APPROVE, warehouse),
    rejectsWith(409, /hạn dùng còn dưới 7 ngày/),
  );
  assert.equal(f.getStatus(), "ARRIVED");
});

void test("UTCID20 boundary: legacy delivery without snapshot needs all 4 roles, parents' approval completes it", async () => {
  const f = createInspectionFixture({
    status: "PENDING_APPROVAL",
    approvals: approved(K, W, N),
  });
  const result = await f.service.decide(f.deliveryId, APPROVE, parents, null);
  assert.equal(result.status, "RECEIVED");
});

void test("UTCID21 OPTIONAL signs APPROVE before PRIMARY -> waits in PENDING_APPROVAL, then PRIMARY completes RECEIVED", async () => {
  const snapshot = snapshotOf("OPTIONAL", "PRIMARY", "OPTIONAL", "OPTIONAL");
  const f = createInspectionFixture({ status: "ARRIVED", snapshot });
  const r1 = await f.service.decide(f.deliveryId, APPROVE, parents, null);
  assert.equal(r1.status, "PENDING_APPROVAL");
  assert.equal(f.receivedLots(), 0);

  const r2 = await f.service.decide(f.deliveryId, APPROVE, warehouse);
  assert.equal(r2.status, "RECEIVED");
  assert.equal(f.receivedLots(), 1);
});

void test("UTCID22 OPTIONAL (Kitchen/Parents) REJECT before PRIMARY (Warehouse) immediately rejects and blocks PRIMARY", async () => {
  const snapshot = snapshotOf("OPTIONAL", "PRIMARY", "OPTIONAL", "OPTIONAL");
  const f = createInspectionFixture({ status: "ARRIVED", snapshot });
  const r1 = await f.service.decide(f.deliveryId, REJECT, kitchen);
  assert.equal(r1.status, "REJECTED");
  assert.equal(f.lotsBlocked(), true);
  assert.equal(r1.canInspect, false);

  await assert.rejects(
    f.service.decide(f.deliveryId, APPROVE, warehouse),
    rejectsWith(409, "Dữ liệu đã niêm phong, không thể sửa."),
  );
});
