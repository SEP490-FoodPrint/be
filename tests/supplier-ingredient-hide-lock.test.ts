import assert from "node:assert/strict";
import test from "node:test";
import type { Prisma } from "../src/generated/prisma/client";
import {
  assertSupplierIngredientUnlocked,
  schoolList,
} from "../src/modules/supply-round/pipeline-lock";
import { vietnamToday } from "../src/utils/date-time";

type Tx = Prisma.TransactionClient;
const today = vietnamToday();
const day = (offset: number) => new Date(today.getTime() + offset * 86400000);

type Contract = { school: string; status: string; endsOn: Date | null };
type Dish = { school: string; status: string };
type Seasoning = { school: string; menuDate: Date };

/** Mock giả lập đúng các điều kiện lọc mà truy vấn liên kết gửi xuống Prisma. */
function mockTx(
  data: {
    contracts?: Contract[];
    dishes?: Dish[];
    seasonings?: Seasoning[];
    openDelivery?: boolean;
  },
  calls: string[] = [],
) {
  return {
    supplyRequest: { findMany: () => Promise.resolve([]) },
    menuDay: { findFirst: () => Promise.resolve(null) },
    delivery: {
      findMany: () =>
        Promise.resolve(
          data.openDelivery
            ? [
                {
                  deliveryNo: "DL-1",
                  SupplyRequest: { requestedDeliveryDate: day(1) },
                  expectedArrivalAt: null,
                  arrivedAt: null,
                  createdAt: today,
                },
              ]
            : [],
        ),
    },
    supplierContractItem: {
      findMany: (args: {
        where: {
          contract: {
            status: string;
            OR: [{ endsOn: null }, { endsOn: { gte: Date } }];
          };
        };
      }) => {
        calls.push("contract");
        const { status, OR } = args.where.contract;
        const from = OR[1].endsOn.gte;
        return Promise.resolve(
          (data.contracts ?? [])
            .filter(
              (row) =>
                row.status === status &&
                (row.endsOn === null || row.endsOn >= from),
            )
            .map((row) => ({ contract: { school: { name: row.school } } })),
        );
      },
    },
    dishIngredientEntry: {
      findMany: (args: { where: { Dish: { status: string } } }) => {
        calls.push("dish");
        return Promise.resolve(
          (data.dishes ?? [])
            .filter((row) => row.status === args.where.Dish.status)
            .map((row) => ({
              IngredientEntry: { School: { name: row.school } },
            })),
        );
      },
    },
    menuMealSeasoning: {
      findMany: (args: { where: { menuDay: { menuDate: { gte: Date } } } }) => {
        calls.push("seasoning");
        return Promise.resolve(
          (data.seasonings ?? [])
            .filter((row) => row.menuDate >= args.where.menuDay.menuDate.gte)
            .map((row) => ({
              ingredientEntry: { School: { name: row.school } },
            })),
        );
      },
    },
  } as unknown as Tx;
}

const hide = (tx: Tx) =>
  assertSupplierIngredientUnlocked(tx, "ing-1", "status");
const rejects = (tx: Tx, pattern: RegExp) =>
  assert.rejects(hide(tx), (error: Error & { statusCode?: number }) => {
    assert.match(error.message, pattern);
    return true;
  });

void test("1. hợp đồng ACTIVE chưa hết hạn chặn ẩn, nêu tên trường", async () => {
  await rejects(
    mockTx({
      contracts: [{ school: "Trường A", status: "ACTIVE", endsOn: day(30) }],
    }),
    /hợp đồng hiệu lực với trường Trường A\. Hãy chấm dứt hợp đồng trước\./,
  );
});

void test("1b. hợp đồng hết hạn đúng hôm nay vẫn tính hiệu lực", async () => {
  await rejects(
    mockTx({
      contracts: [{ school: "Trường A", status: "ACTIVE", endsOn: today }],
    }),
    /hợp đồng hiệu lực/,
  );
});

void test("2. hợp đồng ACTIVE không có ngày kết thúc chặn ẩn", async () => {
  await rejects(
    mockTx({
      contracts: [{ school: "Trường B", status: "ACTIVE", endsOn: null }],
    }),
    /hợp đồng hiệu lực với trường Trường B/,
  );
});

void test("3. hợp đồng quá hạn, DRAFT hoặc CLOSED không chặn", async () => {
  await hide(
    mockTx({
      contracts: [
        { school: "Trường A", status: "ACTIVE", endsOn: day(-1) },
        { school: "Trường B", status: "DRAFT", endsOn: null },
        { school: "Trường C", status: "CLOSED", endsOn: day(30) },
      ],
    }),
  );
});

void test("4. món ACTIVE dùng nguyên liệu chặn ẩn; món INACTIVE không chặn", async () => {
  await rejects(
    mockTx({ dishes: [{ school: "Trường A", status: "ACTIVE" }] }),
    /trường Trường A đang dùng trong món/,
  );
  await hide(mockTx({ dishes: [{ school: "Trường A", status: "INACTIVE" }] }));
});

void test("4b. gia vị của món dùng chung quy tắc với nguyên liệu chính", async () => {
  // Dòng gia vị của món nằm cùng bảng dish_ingredient_entries, truy vấn không lọc theo vai trò.
  const calls: string[] = [];
  await rejects(
    mockTx({ dishes: [{ school: "Trường A", status: "ACTIVE" }] }, calls),
    /đang dùng trong món/,
  );
  assert.ok(calls.includes("dish"));
});

void test("5. gia vị chung của bữa từ hôm nay chặn ẩn; ngày đã qua không chặn", async () => {
  await rejects(
    mockTx({ seasonings: [{ school: "Trường A", menuDate: today }] }),
    /trường Trường A đang dùng làm gia vị chung trong thực đơn sắp tới/,
  );
  await hide(
    mockTx({ seasonings: [{ school: "Trường A", menuDate: day(-1) }] }),
  );
});

void test("6. hơn 3 trường thì rút gọn, bỏ trùng và sắp theo tên", async () => {
  await rejects(
    mockTx({
      contracts: ["E", "B", "A", "D", "C", "A"].map((name) => ({
        school: `Trường ${name}`,
        status: "ACTIVE",
        endsOn: null,
      })),
    }),
    /trường Trường A, Trường B, Trường C và 2 trường khác\./,
  );
  assert.equal(schoolList(["X", "Y"]), "X, Y");
  assert.equal(schoolList(["W", "X", "Y"]), "W, X, Y");
});

void test("6b. nhiều loại liên kết thì báo theo thứ tự L1 → L2 → L3", async () => {
  await rejects(
    mockTx({
      contracts: [{ school: "Trường A", status: "ACTIVE", endsOn: null }],
      dishes: [{ school: "Trường B", status: "ACTIVE" }],
      seasonings: [{ school: "Trường C", menuDate: today }],
    }),
    /hợp đồng hiệu lực với trường Trường A/,
  );
  await rejects(
    mockTx({
      dishes: [{ school: "Trường B", status: "ACTIVE" }],
      seasonings: [{ school: "Trường C", menuDate: today }],
    }),
    /Trường B đang dùng trong món/,
  );
});

void test("7. không còn liên kết nào thì cho ẩn", async () => {
  await hide(mockTx({}));
});

void test("8. đổi đơn vị chuẩn không chạy truy vấn liên kết", async () => {
  const calls: string[] = [];
  await assertSupplierIngredientUnlocked(
    mockTx(
      { contracts: [{ school: "Trường A", status: "ACTIVE", endsOn: null }] },
      calls,
    ),
    "ing-1",
    "defaultUnit",
  );
  assert.deepEqual(calls, []);
});

void test("9. khóa cũ theo chuyến giao vẫn ưu tiên, giữ thông báo cũ", async () => {
  const calls: string[] = [];
  await rejects(
    mockTx(
      {
        openDelivery: true,
        contracts: [{ school: "Trường A", status: "ACTIVE", endsOn: null }],
      },
      calls,
    ),
    /Không thể ngừng hoạt động vì nguyên liệu đang được dùng trong thực đơn, đơn hàng hoặc chuyến giao ngày/,
  );
  assert.deepEqual(calls, []);
});
