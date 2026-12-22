import assert from "node:assert/strict";
import test from "node:test";
import { renderSchoolAlertEmail } from "../src/modules/food-safety-incident/food-safety-incident.service";
import { renderIncidentResultEmail } from "../src/modules/incident-sample-assessment/incident-sample-assessment.service";
import { renderSourceEnforcementEmail } from "../src/modules/supplier-enforcement/supplier-enforcement.service";

// BUG-17: nút trong email phải trỏ tới route FE có thật (fe/src/router/ROUTER.js), đúng vai trò người nhận.
const ORIGIN = "https://app.foodprint.test";

function withClientUrl<T>(run: () => T): T {
  const previous = process.env.CLIENT_URL;
  process.env.CLIENT_URL = ORIGIN;
  try {
    return run();
  } finally {
    if (previous === undefined) delete process.env.CLIENT_URL;
    else process.env.CLIENT_URL = previous;
  }
}

void test("BUG-17: email đình chỉ nguồn cung gửi NCC trỏ /supplier/source-facilities", () => {
  const { html, text } = withClientUrl(() =>
    renderSourceEnforcementEmail({
      actionType: "SUSPEND_SOURCE",
      recipientName: "NCC A",
      sourceFacilityName: "Trại rau B",
      sourceFacilityCode: null,
      reason: "Kiểm tra",
      effectiveAt: new Date("2026-12-20T03:00:00.000Z"),
    }),
  );
  assert.ok(text.includes(`${ORIGIN}/supplier/source-facilities`));
  assert.ok(html.includes(`${ORIGIN}/supplier/source-facilities`));
  assert.ok(!text.includes(`${ORIGIN}/source-facilities`));
});

void test("BUG-17: email kết quả kiểm tra sự cố gửi trường trỏ /school/incidents/:id", () => {
  const incidentId = "00000000-0000-4000-8000-000000000001";
  const { html, text } = withClientUrl(() =>
    renderIncidentResultEmail({
      recipientName: "BGH",
      incidentId,
      incidentCode: "FP-IC-12345",
      incidentTitle: "Đau bụng sau bữa trưa",
      schoolName: "Trường A",
      resultSummary: null,
      meals: [],
      adjusted: false,
    }),
  );
  assert.ok(text.includes(`${ORIGIN}/school/incidents/${incidentId}`));
  assert.ok(html.includes(`${ORIGIN}/school/incidents/${incidentId}`));
  assert.ok(!text.includes("/food-safety-incidents/"));
});

void test("BUG-17: email cảnh báo ATTP gửi BGH mở tab cảnh báo của /school/incidents", () => {
  const { text } = withClientUrl(() =>
    renderSchoolAlertEmail({
      recipientName: "BGH",
      alertCode: "FP-AL-12345",
      matchLevel: "SAME_LOT",
      matchedIngredients: [],
      matchedLots: [],
      matchedSuppliers: [],
      matchedSourceFacilities: [],
      message: "Tạm ngưng sử dụng lô liên quan.",
    }),
  );
  assert.ok(text.includes(`${ORIGIN}/school/incidents?tab=alerts`));
  assert.ok(!text.includes("/incident-school-alerts"));
});
