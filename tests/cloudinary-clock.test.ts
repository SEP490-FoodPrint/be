import assert from "node:assert/strict";
import test from "node:test";
import { v2 as cloudinary } from "cloudinary";
import {
  cloudinaryNowSeconds,
  resetCloudinaryClock,
  syncCloudinaryClock,
} from "../src/utils/cloudinary-clock";

const DAY = 24 * 60 * 60 * 1000;
const response = (date: string) =>
  Promise.resolve(new Response(null, { headers: { date } }));

void test("giờ máy lùi hơn 1 ngày: ký Cloudinary theo giờ Cloudinary", async () => {
  resetCloudinaryClock();
  const real = Date.parse("2026-12-22T10:00:00Z");
  const machine = real - 1.5 * DAY;
  const logs: string[] = [];
  let calls = 0;
  await syncCloudinaryClock({
    now: () => machine,
    fetchImpl: () => {
      calls += 1;
      return response(new Date(real).toUTCString());
    },
    log: (message) => logs.push(message),
  });
  assert.equal(
    cloudinaryNowSeconds(() => machine),
    real / 1000,
  );
  // SDK ký tải lên và link tải bằng giờ đã chỉnh.
  assert.equal(
    (cloudinary.utils as unknown as { timestamp: () => number }).timestamp(),
    Math.floor((Date.now() + 1.5 * DAY) / 1000),
  );
  assert.equal(logs.length, 1);
  // Trong 10 phút không đo lại.
  await syncCloudinaryClock({
    now: () => machine + 60_000,
    fetchImpl: () => {
      calls += 1;
      return response(new Date(real).toUTCString());
    },
  });
  assert.equal(calls, 1);
  resetCloudinaryClock();
});

void test("lệch dưới 1 phút hoặc không đo được thì giữ giờ máy", async () => {
  resetCloudinaryClock();
  const now = Date.parse("2026-12-22T10:00:00Z");
  await syncCloudinaryClock({
    now: () => now,
    fetchImpl: () => response(new Date(now + 30_000).toUTCString()),
    log: () => {},
  });
  assert.equal(
    cloudinaryNowSeconds(() => now),
    now / 1000,
  );
  resetCloudinaryClock();
  await syncCloudinaryClock({
    now: () => now,
    fetchImpl: () => Promise.reject(new Error("offline")),
  });
  assert.equal(
    cloudinaryNowSeconds(() => now),
    now / 1000,
  );
  resetCloudinaryClock();
});
