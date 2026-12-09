import assert from "node:assert/strict";
import test from "node:test";
import { requestPayload } from "../src/modules/contract-termination/contract-termination.validation";
import { mergeEffects } from "../src/modules/meal-pause/meal-pause.service";
import {
  describePause,
  parentNotice,
  parentResumeNotice,
  pauseStartError,
  resumeDateError,
  supplierNotice,
  supplierResumeNotice,
  weekdayDate,
} from "../src/modules/meal-pause/meal-pause.rules";
import { resumePayload } from "../src/modules/meal-pause/meal-pause.validation";

// specs/meal-pause-on-urgent-termination
const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
const years = [
  {
    startDate: day("2026-09-01"),
    endDate: day("2027-05-31"),
    holidays: [],
  },
];
const uuid = "11111111-1111-4111-8111-111111111111";

void test("describePause / weekdayDate: ngày kèm thứ", () => {
  assert.equal(describePause(day("2026-12-10")), "từ Thứ Năm, 10/12/2026");
  assert.equal(weekdayDate(day("2026-12-13")), "Chủ nhật, 13/12/2026");
});

void test("pauseStartError: bắt đầu từ ngày mai trở đi", () => {
  const today = day("2026-12-10");
  assert.equal(pauseStartError(day("2026-12-11"), today), null);
  assert.match(pauseStartError(null, today) ?? "", /Vui lòng chọn/);
  assert.match(pauseStartError(day("2026-12-10"), today) ?? "", /ngày mai/);
});

void test("resumeDateError: ngày học, từ ngày mai, sau ngày nghỉ, không quá 90 ngày", () => {
  const today = day("2026-12-10");
  const from = day("2026-12-11");
  assert.equal(resumeDateError(day("2026-12-14"), from, today, years), null);
  assert.match(
    resumeDateError(null, from, today, years) ?? "",
    /Vui lòng chọn/,
  );
  assert.match(
    resumeDateError(day("2026-12-10"), from, today, years) ?? "",
    /từ ngày mai/,
  );
  assert.match(
    resumeDateError(day("2026-12-11"), from, today, years) ?? "",
    /sau ngày bắt đầu/,
  );
  assert.match(
    resumeDateError(day("2026-12-13"), from, today, years) ?? "",
    /ngày học/,
  );
  assert.match(
    resumeDateError(day("2027-04-12"), from, today, years) ?? "",
    /không quá 90/,
  );
});

void test("thông báo tạm dừng: không có ngày trở lại, hẹn thông báo sớm nhất", () => {
  const input = { school: "Trường A", range: "từ Thứ Năm, 10/12/2026" };
  const supplier = supplierNotice(input);
  assert.match(supplier.intro.join(" "), /làm việc về an toàn thực phẩm/);
  assert.match(supplier.intro.join(" "), /không giao hàng/);
  assert.match(supplier.intro.join(" "), /thông báo sớm nhất/);
  const parent = parentNotice(input);
  assert.match(parent.intro.join(" "), /ăn tại nhà/);
  assert.match(parent.intro.join(" "), /đảm bảo an toàn cho học sinh/);
  assert.match(parent.banner, /thông báo sớm nhất/);
});

void test("thông báo ăn bán trú trở lại: có ngày trở lại", () => {
  const input = { school: "Trường A", resume: "Thứ Hai, 14/12/2026" };
  assert.match(supplierResumeNotice(input).subject, /Thứ Hai, 14\/12\/2026/);
  assert.match(supplierResumeNotice(input).intro.join(" "), /như thường lệ/);
  assert.match(
    parentResumeNotice(input).intro.join(" "),
    /bán trú trở lại bình thường/,
  );
  assert.match(parentResumeNotice(input).banner, /Thứ Hai, 14\/12\/2026/);
});

void test("requestPayload: chấm dứt khẩn bắt buộc có ngày bắt đầu nghỉ; hủy liên kết thường thì không", () => {
  const pause = { fromDate: "2026-12-11" };
  const urgent = requestPayload({
    contractId: uuid,
    reason: "Nghi ngờ nguyên liệu",
    urgent: true,
    pause,
  });
  assert.equal(urgent.pause?.fromDate.toISOString().slice(0, 10), "2026-12-11");
  assert.throws(() =>
    requestPayload({ contractId: uuid, reason: "x", urgent: true }),
  );
  assert.throws(() =>
    requestPayload({
      contractId: uuid,
      reason: "x",
      urgent: true,
      pause: { fromDate: "11/12/2026" },
    }),
  );
  assert.throws(() => requestPayload({ contractId: uuid, reason: "x", pause }));
  assert.equal(requestPayload({ contractId: uuid, reason: "x" }).pause, null);
});

void test("resumePayload: ngày trở lại hợp lệ dạng YYYY-MM-DD", () => {
  assert.equal(
    resumePayload({ resumeOn: "2026-12-14" })
      .resumeOn.toISOString()
      .slice(0, 10),
    "2026-12-14",
  );
  assert.throws(() => resumePayload({ resumeOn: "2026-02-30" }));
  assert.throws(() => resumePayload({}));
});

void test("mergeEffects: cộng dồn kết quả hủy các lần chạy, không lặp mã đơn", () => {
  const merged = mergeEffects(
    {
      cancelledOrders: ["A"],
      keptOrders: [],
      cancelledBatches: 1,
      closedRounds: 0,
      cancelledAllocations: 2,
    },
    {
      cancelledOrders: ["A", "B"],
      keptOrders: ["C"],
      cancelledBatches: 2,
      closedRounds: 1,
      cancelledAllocations: 0,
    },
  );
  assert.deepEqual(merged.cancelledOrders, ["A", "B"]);
  assert.deepEqual(merged.keptOrders, ["C"]);
  assert.equal(merged.cancelledBatches, 3);
  assert.equal(merged.closedRounds, 1);
  assert.equal(merged.cancelledAllocations, 2);
});
