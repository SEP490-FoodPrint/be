import assert from "node:assert/strict";
import { test } from "node:test";
import {
  validateDeliveryInspectionQuery,
  validateDeliveryInspectionLookup,
  validateDeliveryInspectionDecision,
  validateDeliveryId,
  validateDeliveryArrivalBody,
} from "../src/modules/delivery/delivery.validation";
import { scannedDeliveryCode } from "../src/modules/delivery/delivery.service";
import { RequestValidationError } from "../src/utils/request-validation";

const DELIVERY_ID = "00000000-0000-4000-8000-000000000701";

void test("UTCID01 accepts valid inspection query with orderType=DRY_STOCK", () => {
  const q = validateDeliveryInspectionQuery({ orderType: "DRY_STOCK" });
  assert.equal(q.orderType, "DRY_STOCK");
  assert.equal(q.period, "ALL");
});

void test("UTCID02 accepts valid inspection query with orderType=DIRECT_USE and batchNo=1", () => {
  const q = validateDeliveryInspectionQuery({
    period: "today",
    orderType: "DIRECT_USE",
    batchNo: "1",
  });
  assert.equal(q.orderType, "DIRECT_USE");
  assert.equal(q.batchNo, 1);
});

void test("UTCID03 accepts APPROVE decision without rejection reason", () => {
  const d = validateDeliveryInspectionDecision({ decision: "APPROVE" });
  assert.deepEqual(d, { decision: "APPROVE", reason: null });
});

void test("UTCID04 accepts REJECT decision with non-empty reason", () => {
  const d = validateDeliveryInspectionDecision({
    decision: "REJECT",
    reason: "Rau bị dập nát",
  });
  assert.deepEqual(d, { decision: "REJECT", reason: "Rau bị dập nát" });
});

void test("UTCID05 extracts delivery code from scanned QR URL", () => {
  assert.equal(
    scannedDeliveryCode(
      "https://foodprint.vn/public/delivery-items/DEL-20261128-001",
    ),
    "DEL-20261128-001",
  );
});

void test("UTCID06 accepts boundary 1-char trimmed lookup code", () => {
  assert.deepEqual(validateDeliveryInspectionLookup({ code: "  A  " }), {
    code: "A",
  });
});

void test("UTCID07 accepts boundary 2048-char QR lookup code", () => {
  const code = "X".repeat(2048);
  assert.equal(validateDeliveryInspectionLookup({ code }).code.length, 2048);
});

void test("UTCID08 accepts boundary 2000-char rejection reason", () => {
  const reason = "R".repeat(2000);
  const d = validateDeliveryInspectionDecision({ decision: "REJECT", reason });
  assert.equal(d.reason?.length, 2000);
});

void test("UTCID09 rejects REJECT decision when reason is empty", () => {
  assert.throws(
    () =>
      validateDeliveryInspectionDecision({ decision: "REJECT", reason: "" }),
    RequestValidationError,
  );
});

void test("UTCID10 rejects invalid decision value HOLD", () => {
  assert.throws(
    () => validateDeliveryInspectionDecision({ decision: "HOLD" }),
    RequestValidationError,
  );
});

void test("UTCID11 rejects rejection reason exceeding 2000 characters", () => {
  assert.throws(
    () =>
      validateDeliveryInspectionDecision({
        decision: "REJECT",
        reason: "R".repeat(2001),
      }),
    RequestValidationError,
  );
});

void test("UTCID12 rejects empty QR lookup code", () => {
  assert.throws(
    () => validateDeliveryInspectionLookup({ code: "   " }),
    RequestValidationError,
  );
});

void test("UTCID13 rejects QR lookup code exceeding 2048 characters", () => {
  assert.throws(
    () => validateDeliveryInspectionLookup({ code: "X".repeat(2049) }),
    RequestValidationError,
  );
});

void test("UTCID14 rejects invalid batchNo = 3 on inspection query", () => {
  assert.throws(
    () => validateDeliveryInspectionQuery({ batchNo: "3" }),
    RequestValidationError,
  );
});

void test("UTCID15 rejects non-UUID delivery id and unexpected arrival body fields", () => {
  assert.equal(validateDeliveryId({ id: DELIVERY_ID }).id, DELIVERY_ID);
  assert.throws(
    () => validateDeliveryId({ id: "bad-id" }),
    RequestValidationError,
  );
  assert.throws(
    () => validateDeliveryArrivalBody({ extra: true }),
    RequestValidationError,
  );
});
