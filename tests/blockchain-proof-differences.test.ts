import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DIFFERENCE_LIMIT,
  describeDifferences,
  materialLotIds,
  payloadDifferences,
  publicDifferences,
} from "../src/modules/blockchain-proof/blockchain-proof.differences";
import { emptyNames } from "../src/modules/blockchain-proof/blockchain-proof.lookup";
import {
  classifyData,
  publicVerification,
} from "../src/modules/blockchain-proof/blockchain-proof.verification";

// specs/verification-differences

const RICE = "11111111-1111-4111-8111-111111111111";
const SALT = "22222222-2222-4222-8222-222222222222";
const USER_A = "33333333-3333-4333-8333-333333333333";
const USER_B = "44444444-4444-4444-8444-444444444444";

const inspection = () => ({
  v: 3,
  type: "DELIVERY_INSPECTED",
  deliveryId: "d-1",
  vehiclePlate: "29A-12345",
  receivedAt: "2026-11-27T00:15:00.000Z",
  receivedByUserId: USER_A,
  declarationHash: "0xaaa",
  approvals: [
    { roleCode: "SCHOOL_KITCHEN_STAFF", decision: "ACCEPTED", reason: null },
  ],
  items: [
    {
      deliveryItemId: "item-rice",
      ingredientId: RICE,
      actualQuantity: "15.000",
      unit: "kg",
      lots: [
        {
          id: "lot-rice",
          lotCode: "LO-GAOTE-01",
          expiryDate: "2026-12-30",
          receivedQuantity: "15.000",
          unit: "kg",
        },
      ],
    },
    {
      deliveryItemId: "item-salt",
      ingredientId: SALT,
      actualQuantity: "1.000",
      unit: "kg",
      lots: [],
    },
  ],
});

const names = () => {
  const map = emptyNames();
  map.ingredients.set(RICE, "Gạo tẻ");
  map.ingredients.set(SALT, "Muối i-ốt");
  map.users.set(USER_A, "Hoàng Văn Nam");
  map.users.set(USER_B, "Trần Thị Hương");
  return map;
};

const describe = (
  anchored: ReturnType<typeof inspection>,
  current: ReturnType<typeof inspection>,
) =>
  describeDifferences(payloadDifferences(anchored, current).items, names(), {
    anchored,
    current,
  });

void test("dữ liệu không đổi thì không có thay đổi nào", () => {
  const { items, truncated } = payloadDifferences(inspection(), inspection());
  assert.deepEqual(items, []);
  assert.equal(truncated, false);
});

void test("số lượng một mặt hàng đổi: nêu đúng mặt hàng, tên trường và giá trị trước/sau kèm đơn vị", () => {
  const current = inspection();
  current.items[0].actualQuantity = "16.000";
  assert.deepEqual(describe(inspection(), current), [
    {
      subject: "Gạo tẻ",
      field: "actualQuantity",
      label: "Số lượng giao",
      change: "CHANGED",
      before: "15 kg",
      after: "16 kg",
    },
  ]);
});

void test("thay đổi trong lô ghi kèm mã lô; ngày theo dd/mm/yyyy; số lẻ dùng dấu phẩy", () => {
  const current = inspection();
  current.items[0].lots[0].receivedQuantity = "14.500";
  current.items[0].lots[0].expiryDate = "2027-01-30";
  const result = describe(inspection(), current);
  assert.deepEqual(
    result.map((item) => [item.subject, item.label, item.before, item.after]),
    [
      ["Gạo tẻ · lô LO-GAOTE-01", "Hạn sử dụng", "30/12/2026", "30/01/2027"],
      ["Gạo tẻ · lô LO-GAOTE-01", "Số lượng nhận", "15 kg", "14,5 kg"],
    ],
  );
});

void test("mục được thêm hoặc bị xoá sau niêm phong được nêu là thêm/xoá, không phải danh sách bị lệch", () => {
  const current = inspection();
  current.items[0].lots.push({
    id: "lot-rice-2",
    lotCode: "LO-GAOTE-02",
    expiryDate: "2026-12-31",
    receivedQuantity: "2.000",
    unit: "kg",
  });
  current.items.splice(1, 1);
  const result = describe(inspection(), current);
  assert.deepEqual(
    result.map((item) => [item.subject, item.change, item.label]),
    [
      ["Gạo tẻ · lô LO-GAOTE-02", "ADDED", "Được thêm sau khi niêm phong"],
      ["Muối i-ốt", "REMOVED", "Bị xoá sau khi niêm phong"],
    ],
  );
});

void test("giờ hiển thị theo giờ Việt Nam; người hiển thị bằng tên; liên kết bằng chứng không hiện giá trị", () => {
  const current = inspection();
  current.receivedAt = "2026-11-27T01:30:00.000Z";
  current.receivedByUserId = USER_B;
  current.declarationHash = "0xbbb";
  const result = describe(inspection(), current);
  assert.deepEqual(
    result.map((item) => [item.label, item.before, item.after]),
    [
      ["Liên kết bằng chứng nguồn", null, null],
      ["Thời điểm kiểm nhận", "07:15 27/11/2026", "08:30 27/11/2026"],
      ["Người kiểm nhận", "Hoàng Văn Nam", "Trần Thị Hương"],
    ],
  );
});

void test("ý kiến duyệt nêu theo vai trò; trường định dạng (v, type) không bao giờ là thay đổi", () => {
  const anchored = inspection();
  const current = { ...inspection(), v: 2 };
  current.approvals[0].decision = "REJECTED";
  const result = describe(anchored, current);
  assert.deepEqual(
    result.map((item) => [item.subject, item.label, item.before, item.after]),
    [["Bếp", "Quyết định", "Chấp thuận", "Từ chối"]],
  );
});

void test("cùng khoá nhưng loại bằng chứng khác thì đọc khác: khai báo NCC là Số lượng xuất", () => {
  const anchored = {
    type: "DELIVERY_DECLARED",
    items: [
      {
        deliveryItemId: "i",
        ingredientId: RICE,
        quantity: "15.000",
        unit: "kg",
      },
    ],
  };
  const current = structuredClone(anchored);
  current.items[0].quantity = "16.000";
  const [only] = describeDifferences(
    payloadDifferences(anchored, current).items,
    names(),
    { anchored, current },
  );
  assert.equal(only.label, "Số lượng xuất");
  assert.equal(only.before, "15 kg");
});

void test("quá nhiều thay đổi thì cắt ở giới hạn và báo truncated", () => {
  const anchored = {
    items: Array.from({ length: DIFFERENCE_LIMIT + 5 }, (_, index) => ({
      deliveryItemId: `i-${index}`,
      actualQuantity: "1.000",
    })),
  };
  const current = {
    items: anchored.items.map((item) => ({ ...item, actualQuantity: "2.000" })),
  };
  const { items, truncated } = payloadDifferences(anchored, current);
  assert.equal(items.length, DIFFERENCE_LIMIT);
  assert.equal(truncated, true);
});

void test("trang công khai chỉ thấy phần nào bị sửa: không giá trị, không tên cột, không lặp dòng", () => {
  const current = inspection();
  current.items[0].actualQuantity = "16.000";
  current.items[0].lots[0].receivedQuantity = "16.000";
  current.items[0].lots[0].unit = "g";
  const shown = publicDifferences(describe(inspection(), current));
  assert.deepEqual(shown, [
    {
      subject: "Gạo tẻ",
      field: null,
      label: "Số lượng giao",
      change: "CHANGED",
      before: null,
      after: null,
    },
    {
      subject: "Gạo tẻ · lô LO-GAOTE-01",
      field: null,
      label: "Số lượng nhận",
      change: "CHANGED",
      before: null,
      after: null,
    },
    {
      subject: "Gạo tẻ · lô LO-GAOTE-01",
      field: null,
      label: "Đơn vị",
      change: "CHANGED",
      before: null,
      after: null,
    },
  ]);
});

void test("publicVerification bỏ giá trị thay đổi, giữ null (không xác định) và không thêm khoá khi không có", () => {
  const base = classifyData({
    recomputedHash: "0x1",
    onChainHash: "0x2",
    storedHash: "0x2",
    basis: "LIVE_DATA",
    changedFields: ["items"],
  });
  const known = publicVerification({
    ...base,
    differences: [
      {
        subject: "Gạo tẻ",
        field: "actualQuantity",
        label: "Số lượng giao",
        change: "CHANGED",
        before: "15 kg",
        after: "16 kg",
      },
    ],
  });
  assert.deepEqual(known.differences, [
    {
      subject: "Gạo tẻ",
      field: null,
      label: "Số lượng giao",
      change: "CHANGED",
      before: null,
      after: null,
    },
  ]);
  assert.deepEqual(known.changedFields, []);
  assert.equal(
    publicVerification({ ...base, differences: null }).differences,
    null,
  );
  assert.equal("differences" in publicVerification(base), false);
});

void test("materialLotIds lấy lô trong vật liệu của phiếu phát suất để tra tên", () => {
  assert.deepEqual(
    materialLotIds({
      batches: [
        {
          materials: [
            { ingredientLotId: "lot-1" },
            { ingredientLotId: "lot-2" },
          ],
        },
        { cookingBatchId: "b" },
      ],
    }),
    ["lot-1", "lot-2"],
  );
});
