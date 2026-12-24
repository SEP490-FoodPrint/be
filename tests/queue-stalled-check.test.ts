import assert from "node:assert/strict";
import { test } from "node:test";
import { clearQueueStalledChecks } from "../src/utils/queue-stalled-check";

function fakeRedis(keys: string[], batches: (string | string[])[] = keys) {
  const deleted: string[] = [];
  const patterns: string[] = [];
  return {
    deleted,
    patterns,
    async *scanIterator(options: { MATCH: string }) {
      patterns.push(options.MATCH);
      for (const batch of batches) yield await Promise.resolve(batch);
    },
    del(list: string[]) {
      deleted.push(...list);
      return Promise.resolve(list.length);
    },
  };
}

void test("dọn khoá kiểm tra job mồ côi của mọi hàng đợi FoodPrint", async () => {
  const keys = [
    "foodprint:queue:blockchain-anchor:stalled-check",
    "foodprint:queue:registration-review-email:stalled-check",
  ];
  // redis v5 trả từng lô mảng khoá; trùng khoá chỉ xoá một lần.
  const client = fakeRedis(keys, [keys, [keys[0]]]);
  assert.deepEqual(await clearQueueStalledChecks(client), keys);
  assert.deepEqual(client.deleted, keys);
  assert.deepEqual(client.patterns, ["foodprint:queue:*:stalled-check"]);
});

void test("không có khoá thì không gọi xoá", async () => {
  const client = fakeRedis([]);
  assert.deepEqual(await clearQueueStalledChecks(client), []);
  assert.deepEqual(client.deleted, []);
});
