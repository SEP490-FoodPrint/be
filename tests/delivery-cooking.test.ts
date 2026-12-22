import assert from "node:assert/strict";
import test from "node:test";
import { deliveryCookingStarted } from "../src/utils/delivery-cooking";

// specs/supply-round-qa-fixes phần G: khai báo chuyến giao sửa được tới khi mẻ dùng hàng của chuyến vào nấu.
void test("chuyến giao có lô trong mẻ đã bắt đầu nấu hoặc đã hoàn thành thì coi là đã vào nấu", async () => {
  const calls: unknown[] = [];
  const db = (found: boolean) => ({
    ingredientLot: {
      findFirst: (args: unknown) => {
        calls.push(args);
        return Promise.resolve(found ? { id: "lot" } : null);
      },
    },
  });
  assert.equal(
    await deliveryCookingStarted(db(true) as never, "delivery-1"),
    true,
  );
  assert.equal(
    await deliveryCookingStarted(db(false) as never, "delivery-1"),
    false,
  );
  const where = (calls[0] as { where: Record<string, unknown> }).where;
  assert.deepEqual(where.DeliveryItem, { deliveryId: "delivery-1" });
  const started = {
    OR: [{ cookingStartedAt: { not: null } }, { status: "COMPLETED" }],
  };
  // Xét cả lô trong mẻ và lô Đợt 2 đã gộp vào mẻ.
  assert.deepEqual(where.OR, [
    { cookingBatchLots: { some: { CookingBatch: started } } },
    {
      roundPartLots: {
        some: { roundPart: { cookingBatchDish: { CookingBatch: started } } },
      },
    },
  ]);
});
