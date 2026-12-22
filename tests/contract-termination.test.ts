import assert from "node:assert/strict";
import test from "node:test";
import { Prisma } from "../src/generated/prisma/client";
import {
  applyReplacement,
  cancelOrders,
  removeEntries,
  replacementIssues,
  restoreAfterLateMapping,
  returnStock,
  type ReplacementPlan,
} from "../src/modules/contract-termination/contract-termination.apply";
import type { EntryRow } from "../src/modules/contract-termination/contract-termination.repository";
import {
  isTerminationDue,
  normalizeIngredientName,
  rankSuggestions,
  shouldRemindReplacements,
  terminationEffectiveOn,
} from "../src/modules/contract-termination/contract-termination.rules";
import {
  autoTarget,
  createContractTerminationService,
  hiddenAllergyMessage,
  mappingParty,
  noticeParty,
  noticeTarget,
  readParty,
  suggestTarget,
  writeParty,
} from "../src/modules/contract-termination/contract-termination.service";
import type { ContractTerminationRepository } from "../src/modules/contract-termination/contract-termination.repository";
import { opportunitiesQuery } from "../src/modules/contract-termination/contract-termination.validation";
import { testStaff } from "./helpers/authorization";

// specs/supplier-contract-termination
const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
/** Giờ Việt Nam → UTC. */
const vn = (iso: string, hhmm: string) =>
  new Date(new Date(`${iso}T${hhmm}:00.000Z`).getTime() - 7 * 3600 * 1000);
const iso = (date: Date) => date.toISOString().slice(0, 10);

const years = (holidays: unknown[] = []) => [
  {
    startDate: day("2026-09-01"),
    endDate: day("2027-05-31"),
    holidays: holidays as Prisma.JsonValue,
  },
];

void test("FR-015: hiệu lực hết ngày học cuối của tuần hiện tại, tính cả ngày gửi", () => {
  const endsOn = day("2026-12-31");
  const effective = (
    at: Date,
    options: { urgent?: boolean; holidays?: unknown[] } = {},
  ) =>
    iso(
      terminationEffectiveOn(
        at,
        endsOn,
        years(options.holidays),
        options.urgent,
      ),
    );
  // Thứ Tư 09/12 -> Thứ Sáu 11/12; Thứ Sáu 11/12 -> hết luôn trong ngày.
  assert.equal(effective(vn("2026-12-09", "10:00")), "2026-12-11");
  assert.equal(effective(vn("2026-12-11", "16:00")), "2026-12-11");
  // Thứ Bảy, Chủ nhật: tuần không còn ngày học -> hết ngày gửi.
  assert.equal(effective(vn("2026-12-12", "09:00")), "2026-12-12");
  assert.equal(effective(vn("2026-12-13", "06:00")), "2026-12-13");
  // Thứ Sáu là ngày nghỉ -> lùi về Thứ Năm.
  assert.equal(
    effective(vn("2026-12-07", "08:00"), {
      holidays: [
        { startDate: "2026-12-11", endDate: "2026-12-11", reason: "Nghỉ" },
      ],
    }),
    "2026-12-10",
  );
  // Chấm dứt khẩn: hết hôm nay.
  assert.equal(
    effective(vn("2026-12-09", "10:00"), { urgent: true }),
    "2026-12-09",
  );
  // Hợp đồng hết hạn 10/12 thì giữ 10/12.
  assert.equal(
    iso(
      terminationEffectiveOn(
        vn("2026-12-09", "10:00"),
        day("2026-12-10"),
        years(),
      ),
    ),
    "2026-12-10",
  );
});

void test("FR-017: chỉ hoàn tất khi ngày hiệu lực đã phân bổ xong, hoặc đã qua ngày hiệu lực", () => {
  const effectiveOn = day("2026-12-11");
  assert.equal(
    isTerminationDue(effectiveOn, vn("2026-12-10", "20:00"), true),
    false,
  );
  assert.equal(
    isTerminationDue(effectiveOn, vn("2026-12-11", "13:00"), false),
    false,
  );
  assert.equal(
    isTerminationDue(effectiveOn, vn("2026-12-11", "13:00"), true),
    true,
  );
  assert.equal(isTerminationDue(effectiveOn, vn("2026-12-12", "00:00")), true);
});

void test("FR-009: nhắc ghép từ 3 ngày trước ngày hiệu lực", () => {
  const effectiveOn = day("2026-12-20");
  assert.equal(
    shouldRemindReplacements("PENDING", effectiveOn, vn("2026-12-16", "08:00")),
    false,
  );
  assert.equal(
    shouldRemindReplacements("PENDING", effectiveOn, vn("2026-12-17", "08:00")),
    true,
  );
  assert.equal(
    shouldRemindReplacements(
      "COMPLETED",
      effectiveOn,
      vn("2026-12-27", "08:00"),
    ),
    true,
  );
  assert.equal(
    shouldRemindReplacements(
      "COMPLETED",
      effectiveOn,
      vn("2026-12-28", "08:00"),
    ),
    false,
  );
  assert.equal(
    shouldRemindReplacements(
      "WITHDRAWN",
      effectiveOn,
      vn("2026-12-19", "08:00"),
    ),
    false,
  );
});

void test("FR-006: đề xuất NCC có nhiều nguyên liệu trùng tên trước, rồi trùng danh mục", () => {
  assert.equal(normalizeIngredientName("  Thịt  Lợn nạc "), "thit lon nac");
  assert.equal(normalizeIngredientName("Đậu phụ"), "dau phu");
  const affected = [
    { name: "Cá basa", category: "Thủy sản" },
    { name: "Rau muống", category: "Rau" },
    { name: "Thịt heo", category: "Thịt" },
  ];
  const supplier = (
    supplierId: string,
    ingredients: { name: string; category: string | null }[],
    sameProvince = false,
  ) => ({
    supplierId,
    supplierName: supplierId,
    sameProvince,
    validCertification: true,
    ingredients,
  });
  const ranked = rankSuggestions(affected, [
    supplier("B", [{ name: "ca BASA", category: "Thủy sản" }]),
    supplier("C", [
      { name: "Cá basa", category: "Thủy sản" },
      { name: "Rau muống", category: "Rau" },
    ]),
    supplier("D", [{ name: "Cá thu", category: "Thủy sản" }], true),
    supplier("E", [{ name: "Gạo", category: "Ngũ cốc" }]),
  ]);
  assert.deepEqual(
    ranked.map((row) => row.supplierId),
    ["C", "B", "D"],
  );
  assert.deepEqual(ranked[0].missing, ["Thịt heo"]);
  assert.equal(ranked[2].similarCount, 1);
});

const entry = (
  id: string,
  name: string,
  options: Partial<{
    unit: string;
    category: string | null;
    handlingType: "DIRECT_USE" | "DRY_STOCK";
    supplierId: string;
  }> = {},
) =>
  ({
    id,
    ingredientId: `ing-${id}`,
    handlingType: options.handlingType ?? "DIRECT_USE",
    dryStockKind: null,
    Ingredient: {
      name,
      defaultUnit: options.unit ?? "kg",
      supplierId: options.supplierId ?? "B",
      ingredientCategory: options.category
        ? { categoryName: options.category }
        : null,
      Supplier: { name: options.supplierId ?? "B" },
    },
  }) as unknown as EntryRow;

void test("FR-007: gợi ý nguyên liệu đích trùng tên, rồi cùng danh mục, cùng cách xử lý", () => {
  const from = entry("a1", "Cá basa", {
    category: "Thủy sản",
    supplierId: "A",
  });
  const candidates = [
    entry("b0", "Cá basa", { handlingType: "DRY_STOCK", category: "Thủy sản" }),
    entry("b1", "Cá thu", { category: "Thủy sản" }),
    entry("b2", "Cá Basa", { category: "Thủy sản" }),
  ];
  assert.equal(suggestTarget(from, candidates)?.id, "b2");
  assert.equal(suggestTarget(from, candidates.slice(0, 2))?.id, "b1");
  assert.equal(suggestTarget(from, [candidates[0]]), null);
});

void test("quyền: trường cần quyền quản lý liên kết, NCC cần quyền chấm dứt hợp đồng", () => {
  const board = {
    ...testStaff,
    role: "SCHOOL_MANAGEMENT_BOARD",
    permissions: ["supplier_relationship.manage"],
  };
  assert.deepEqual(writeParty(board), {
    side: "SCHOOL",
    schoolId: testStaff.schoolId,
  });
  assert.throws(
    () =>
      writeParty({ ...testStaff, permissions: ["supplier_relationship.view"] }),
    {
      statusCode: 403,
    },
  );
  assert.equal(
    readParty({ ...testStaff, permissions: ["supplier_relationship.view"] })
      .side,
    "SCHOOL",
  );
  const supplierAdmin = {
    ...testStaff,
    role: "INGREDIENT_SUPPLIER_ADMIN",
    orgType: "SUPPLIER" as const,
    schoolId: null,
    supplierId: "00000000-0000-4000-8000-0000000000ff",
    permissions: ["supplier_relationship.view"],
  };
  assert.equal(readParty(supplierAdmin).side, "SUPPLIER");
  assert.throws(() => writeParty(supplierAdmin), { statusCode: 403 });
  assert.deepEqual(
    writeParty({
      ...supplierAdmin,
      permissions: ["supplier_contract.terminate"],
    }),
    { side: "SUPPLIER", supplierId: supplierAdmin.supplierId },
  );
  assert.throws(
    () =>
      writeParty({
        ...supplierAdmin,
        role: "INGREDIENT_SUPPLIER_STAFF",
        permissions: ["supplier_contract.terminate"],
      }),
    { statusCode: 403 },
  );
});

const plan: ReplacementPlan = {
  schoolId: "school",
  lastDay: day("2026-12-20"),
  from: {
    entryId: "A",
    ingredientId: "ingA",
    name: "Cá basa – A",
    defaultUnit: "kg",
  },
  to: {
    entryId: "B",
    ingredientId: "ingB",
    name: "Cá basa – B",
    defaultUnit: "kg",
  },
};

function fakeTx(rows: {
  dishLines?: unknown[];
  menuLines?: unknown[];
  seasonings?: unknown[];
}) {
  const calls: string[] = [];
  const record = (name: string) => (args: unknown) => {
    calls.push(`${name} ${JSON.stringify(args)}`);
    return Promise.resolve({});
  };
  const tx = {
    dishIngredientEntry: {
      findMany: () => Promise.resolve(rows.dishLines ?? []),
      update: record("dish.update"),
      delete: record("dish.delete"),
    },
    menuDayDishIngredient: {
      findMany: () => Promise.resolve(rows.menuLines ?? []),
      update: record("menu.update"),
      delete: record("menu.delete"),
    },
    menuMealSeasoning: {
      findMany: () => Promise.resolve(rows.seasonings ?? []),
      update: record("seasoning.update"),
      delete: record("seasoning.delete"),
    },
    menuMealSeasoningLot: { deleteMany: record("lot.deleteMany") },
    $executeRaw: () => {
      calls.push("sql");
      return Promise.resolve(0);
    },
  } as unknown as Prisma.TransactionClient;
  return { tx, calls };
}

const dishLine = (
  entryId: string,
  quantity: string,
  unit = "kg",
  role = "MAIN",
) => ({
  dishId: "dish-1",
  ingredientEntryId: entryId,
  ingredientRole: role,
  requiredQuantity: new Prisma.Decimal(quantity),
  unit,
  Dish: { name: "Lẩu cá" },
});

void test("FR-008: món chỉ có nguyên liệu cũ thì đổi sang nguyên liệu mới, định lượng giữ nguyên", async () => {
  const { tx, calls } = fakeTx({ dishLines: [dishLine("A", "2")] });
  assert.deepEqual(await replacementIssues(tx, plan), []);
  await applyReplacement(tx, plan);
  assert.ok(
    calls.some(
      (call) =>
        call.startsWith("dish.update") &&
        call.includes('"ingredientEntryId":"B"') &&
        call.includes('"dishId":"dish-1","ingredientEntryId":"A"'),
    ),
  );
  assert.ok(!calls.some((call) => call.startsWith("dish.delete")));
  // Dị ứng lớp, tránh dị ứng, suất dị ứng: 8 câu SQL.
  assert.equal(calls.filter((call) => call === "sql").length, 8);
});

void test("FR-008: món đã có nguyên liệu đích thì gộp một dòng, cộng định lượng sau quy đổi", async () => {
  const { tx, calls } = fakeTx({
    dishLines: [dishLine("A", "2"), dishLine("B", "500", "g")],
  });
  assert.deepEqual(await replacementIssues(tx, plan), []);
  await applyReplacement(tx, plan);
  // 2 kg + 500 g = 2500 g trên dòng đích, xóa dòng cũ.
  assert.ok(
    calls.some(
      (call) =>
        call.startsWith("dish.update") &&
        call.includes('"requiredQuantity":"2500"'),
    ),
  );
  assert.ok(calls.some((call) => call.startsWith("dish.delete")));
});

void test("FR-007: khác vai trò, khác loại đơn vị hoặc gia vị đã xuất kho thì không ghép được", async () => {
  const roles = fakeTx({
    dishLines: [dishLine("A", "2"), dishLine("B", "1", "kg", "SEASONING")],
  });
  assert.match(
    (await replacementIssues(roles.tx, plan)).join(" "),
    /Món “Lẩu cá” đã có sẵn “Cá basa – B” nhưng dùng khác cách/,
  );
  const units = fakeTx({});
  assert.match(
    (
      await replacementIssues(units.tx, {
        ...plan,
        to: { ...plan.to, defaultUnit: "con" },
      })
    ).join(" "),
    /không quy đổi được nên không thay thế cho nhau được/,
  );
  const used = fakeTx({
    seasonings: [
      {
        menuDayId: "d1",
        schoolMealId: "m1",
        ingredientEntryId: "A",
        quantityPerPortion: new Prisma.Decimal(1),
        unit: "g",
        menuDay: { menuDate: day("2026-12-21") },
        lots: [{ id: "lot", usedAt: new Date() }],
      },
    ],
  });
  assert.match(
    (await replacementIssues(used.tx, plan)).join(" "),
    /Gia vị bữa ăn ngày 21\/12\/2026 đã xuất kho/,
  );
});

void test("FR-018: tự ghép chỉ nguyên liệu trùng tên, cùng cách xử lý", () => {
  const from = entry("a1", "Cá basa", {
    category: "Thủy sản",
    supplierId: "A",
  });
  assert.equal(
    autoTarget(from, [
      entry("b1", "Cá thu", { category: "Thủy sản" }),
      entry("b2", "CÁ  BASA", { category: "Thủy sản", supplierId: "C" }),
    ])?.id,
    "b2",
  );
  // Cùng danh mục nhưng khác tên, hoặc khác cách xử lý: không tự ghép.
  assert.equal(
    autoTarget(from, [entry("b1", "Cá thu", { category: "Thủy sản" })]),
    null,
  );
  assert.equal(
    autoTarget(from, [entry("b0", "Cá basa", { handlingType: "DRY_STOCK" })]),
    null,
  );
});

void test("FR-016, FR-019, FR-020: quyền ghép nguyên liệu (chỉ BGH) và xem cảnh báo", () => {
  const nutrition = {
    ...testStaff,
    role: "SCHOOL_NUTRITION_OFFICER",
    permissions: ["menu.view", "menu.update"],
  };
  // Nhân viên dinh dưỡng: xem cảnh báo, danh sách, chi tiết; không chọn nguyên liệu thay thế.
  assert.throws(() => mappingParty(nutrition), { statusCode: 403 });
  assert.equal(noticeParty(nutrition), testStaff.schoolId);
  assert.equal(readParty(nutrition).side, "SCHOOL");
  const board = {
    ...testStaff,
    role: "SCHOOL_MANAGEMENT_BOARD",
    permissions: ["supplier_relationship.manage", "menu.view"],
  };
  assert.equal(mappingParty(board).side, "SCHOOL");
  assert.equal(noticeParty(board), testStaff.schoolId);
  // Ban quản lý nguyên liệu: xem cảnh báo, danh sách, chi tiết; không ghép, không gửi/rút/xác nhận.
  const ingredient = {
    ...testStaff,
    role: "INGREDIENT_MANAGEMENT_DEPARTMENT",
    permissions: ["menu.view", "supplier_relationship.view"],
  };
  assert.equal(noticeParty(ingredient), testStaff.schoolId);
  assert.deepEqual(readParty(ingredient), {
    side: "SCHOOL",
    schoolId: testStaff.schoolId,
  });
  assert.throws(() => mappingParty(ingredient), { statusCode: 403 });
  assert.throws(() => writeParty(ingredient), { statusCode: 403 });
  assert.throws(
    () =>
      noticeParty({
        ...testStaff,
        role: "SCHOOL_KITCHEN_STAFF",
        permissions: ["menu.view"],
      }),
    { statusCode: 403 },
  );
  assert.throws(
    () =>
      mappingParty({
        ...testStaff,
        role: "INGREDIENT_SUPPLIER_ADMIN",
        orgType: "SUPPLIER" as const,
        schoolId: null,
        supplierId: "00000000-0000-4000-8000-0000000000ff",
        permissions: ["supplier_contract.terminate"],
      }),
    { statusCode: 403 },
  );
});

function recorder(reads: Record<string, unknown[]>) {
  const calls: string[] = [];
  const model = (name: string) =>
    new Proxy(
      {},
      {
        get: (_target, method: string) => (args: unknown) => {
          if (method === "findMany") return Promise.resolve(reads[name] ?? []);
          calls.push(`${name}.${method} ${JSON.stringify(args)}`);
          return Promise.resolve({});
        },
      },
    );
  const tx = new Proxy(
    {},
    {
      get: (_target, name: string) =>
        name === "$executeRaw"
          ? () => {
              calls.push("sql");
              return Promise.resolve(0);
            }
          : model(name),
    },
  ) as unknown as Prisma.TransactionClient;
  return { tx, calls };
}

void test("FR-018: nguyên liệu không ghép được thì ngừng món, bỏ khỏi thực đơn sau, mở lại thực đơn, ẩn dị ứng", async () => {
  const { tx, calls } = recorder({
    dish: [{ id: "dish-1", name: "Cá kho" }],
    menuDayDish: [
      {
        menuDayId: "md-1",
        dishId: "dish-1",
        schoolMealId: "meal-1",
        MenuDay: {
          menuDate: day("2026-12-14"),
          weeklyMenuId: "wm-1",
          WeeklyMenu: { status: "APPROVED" },
        },
      },
    ],
    classAllergy: [
      {
        classId: "class-1",
        groupNo: 1,
        ingredientEntryId: "A",
        affectedCount: 2,
        Class: { name: "1A" },
        IngredientEntry: { Ingredient: { name: "Cá basa" } },
      },
    ],
  });
  const result = await removeEntries(tx, {
    schoolId: "school",
    terminationId: "term",
    lastDay: day("2026-12-11"),
    entryIds: ["A"],
    ingredientIds: ["ingA"],
  });
  assert.deepEqual(result, {
    removedDishes: ["Cá kho"],
    removedDishIds: ["dish-1"],
    reopenedMenuDays: ["2026-12-14"],
    hiddenAllergies: [
      { className: "1A", groupNo: 1, ingredient: "Cá basa", affectedCount: 2 },
    ],
  });
  const has = (prefix: string, text = "") =>
    calls.some((call) => call.startsWith(prefix) && call.includes(text));
  assert.ok(has("dish.updateMany", '"status":"INACTIVE"'));
  assert.ok(has("menuDayDish.delete", '"menuDayId":"md-1"'));
  assert.ok(has("menuDay.updateMany", '"approvalStatus":"REVISION_REQUIRED"'));
  assert.ok(has("weeklyMenu.updateMany", '"status":"REVISION_REQUIRED"'));
  assert.ok(has("classAllergyArchive.createMany", '"terminationId":"term"'));
  assert.ok(has("classAllergy.deleteMany"));
  // Tránh dị ứng và suất dị ứng các ngày sau.
  assert.equal(calls.filter((call) => call === "sql").length, 2);
});

void test("FR-018: món đã lập mẻ nấu sau ngày hiệu lực được giữ nguyên, món chưa nấu vẫn bị bỏ (BUG-13)", async () => {
  const { tx: base, calls } = recorder({
    dish: [{ id: "dish-1", name: "Thịt kho trứng" }],
  });
  const menuRow = (menuDayId: string, iso: string, cooked: boolean) => ({
    menuDayId,
    dishId: "dish-1",
    schoolMealId: "meal-1",
    cooked,
    MenuDay: {
      menuDate: day(iso),
      weeklyMenuId: "wm-1",
      WeeklyMenu: { status: "APPROVED" },
    },
  });
  // Ngày 21/12 đã có mẻ nấu (cooking_batch_dishes tham chiếu, FK Restrict); ngày 22/12 chưa nấu.
  const rows = [
    menuRow("md-21", "2026-12-21", true),
    menuRow("md-22", "2026-12-22", false),
  ];
  let menuWhere: Record<string, unknown> = {};
  const menuDayDish = {
    findMany: (args: { where: Record<string, unknown> }) => {
      menuWhere = args.where;
      const excludesCooked = [
        "cookingBatchDishes",
        "cookingBatchMenuDishes",
        "cookingBatches",
      ].every(
        (relation) => JSON.stringify(args.where[relation]) === '{"none":{}}',
      );
      return Promise.resolve(
        rows.filter((row) => !excludesCooked || !row.cooked),
      );
    },
    delete: (args: {
      where: { menuDayId_dishId_schoolMealId: { menuDayId: string } };
    }) => {
      const id = args.where.menuDayId_dishId_schoolMealId.menuDayId;
      // Mô phỏng Postgres: xóa món đã có mẻ nấu sẽ vi phạm khóa ngoại (P2003).
      if (rows.find((row) => row.menuDayId === id)?.cooked)
        return Promise.reject(
          new Error(
            "P2003 cooking_batch_dishes_menu_day_id_dish_id_school_meal_id_fkey",
          ),
        );
      calls.push(`menuDayDish.delete ${JSON.stringify(args)}`);
      return Promise.resolve({});
    },
  };
  const tx = new Proxy(base, {
    get: (target, name: string) =>
      name === "menuDayDish"
        ? menuDayDish
        : (Reflect.get(target, name) as unknown),
  });

  const result = await removeEntries(tx, {
    schoolId: "school",
    terminationId: "term",
    lastDay: day("2026-12-20"),
    entryIds: ["A"],
    ingredientIds: ["ingA"],
  });

  assert.ok("cookingBatchDishes" in menuWhere);
  assert.deepEqual(result.reopenedMenuDays, ["2026-12-22"]);
  const deletes = calls.filter((call) => call.startsWith("menuDayDish.delete"));
  assert.equal(deletes.length, 1);
  assert.ok(deletes[0].includes('"menuDayId":"md-22"'));
  assert.ok(
    !calls.some(
      (call) =>
        call.startsWith("menuMealPortionGroupDish.deleteMany") &&
        call.includes('"menuDayId":"md-21"'),
    ),
  );
});

void test("BUG-13: completeDue ghi log kèm nguyên nhân khi chưa hoàn tất được", async () => {
  const errors: string[] = [];
  const service = createContractTerminationService({
    connect: () => Promise.resolve({} as never),
    now: () => vn("2026-12-21", "08:00"),
    logError: (message: string) => errors.push(message),
    repository: {
      dueTerminations: () => Promise.resolve([{ id: "term-1" }]),
      find: () => Promise.reject(new Error("P2003 foreign key")),
    } as unknown as ContractTerminationRepository,
  });
  assert.equal(await service.completeDue(), 0);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /term-1: P2003 foreign key/);
});

void test("FR-018: tồn kho NCC cũ ghi trả lại và về 0", async () => {
  const { tx, calls } = recorder({
    ingredientLot: [
      {
        id: "lot-1",
        lotCode: "L01",
        availableQuantity: new Prisma.Decimal("3.5"),
        unit: "kg",
        DeliveryItem: { IngredientEntry: { Ingredient: { name: "Gạo" } } },
      },
    ],
  });
  assert.deepEqual(
    await returnStock(tx, {
      terminationId: "term",
      supplierName: "NCC A",
      entryIds: ["A"],
    }),
    [{ ingredient: "Gạo", lotCode: "L01", quantity: "3.5", unit: "kg" }],
  );
  assert.ok(
    calls.some(
      (call) =>
        call.startsWith("inventoryTransaction.create") &&
        call.includes('"movementType":"ADJUSTMENT_OUT"') &&
        call.includes("Trả lại NCC A"),
    ),
  );
  assert.ok(
    calls.some(
      (call) =>
        call.startsWith("ingredientLot.update") &&
        call.includes('"status":"DEPLETED"'),
    ),
  );
});

void test("FR-018: hủy đơn NCC cũ sau ngày hiệu lực; đơn đang giao hoặc có nguyên liệu khác thì giữ", async () => {
  const { tx, calls } = recorder({
    supplyRequest: [
      {
        id: "r1",
        requestNo: "R1",
        supplyRequestItems: [{ ingredientEntryId: "A" }],
        deliveries: [{ status: "PREPARING" }],
      },
      {
        id: "r2",
        requestNo: "R2",
        supplyRequestItems: [
          { ingredientEntryId: "A" },
          { ingredientEntryId: "X" },
        ],
        deliveries: [],
      },
      {
        id: "r3",
        requestNo: "R3",
        supplyRequestItems: [{ ingredientEntryId: "A" }],
        deliveries: [{ status: "IN_TRANSIT" }],
      },
    ],
  });
  assert.deepEqual(
    await cancelOrders(tx, {
      schoolId: "school",
      supplierId: "A",
      lastDay: day("2026-12-11"),
      entryIds: ["A"],
    }),
    { cancelledOrders: ["R1"], keptOrders: ["R2", "R3"] },
  );
  assert.ok(
    calls.some(
      (call) => call.startsWith("delivery.updateMany") && call.includes('"r1"'),
    ),
  );
  assert.ok(
    calls.some(
      (call) =>
        call.startsWith("supplyRequest.update") && call.includes('"CANCELLED"'),
    ),
  );
  assert.equal(
    calls.filter((call) => call.startsWith("supplyRequest.update")).length,
    1,
  );
});

void test("FR-020: “Tôm” gợi ý “Tôm xú” để nhân viên dinh dưỡng xác nhận, không tự ghép", () => {
  const from = entry("a1", "Tôm", { category: "Thủy sản", supplierId: "A" });
  const candidates = [
    entry("b1", "Cá thu", { category: "Thủy sản" }),
    entry("b2", "Tôm xú", { category: "Thủy sản" }),
  ];
  assert.equal(suggestTarget(from, candidates)?.id, "b2");
  assert.equal(autoTarget(from, candidates), null);
});

void test("FR-018: câu cảnh báo dị ứng bị ẩn nêu lý do chấm dứt NCC và việc cần làm", () => {
  const message = hiddenAllergyMessage(
    { className: "1A", ingredient: "Mực", affectedCount: 1 },
    "NCC A",
  );
  assert.match(
    message,
    /^Lớp 1A: thông tin dị ứng “Mực” \(1 học sinh\) đã được tạm ẩn/,
  );
  assert.match(message, /hợp đồng với NCC A đã chấm dứt/);
  assert.match(message, /vui lòng khai báo lại dị ứng cho lớp 1A\.$/);
});

void test("FR-021: ghép muộn sau khi chấm dứt thì dị ứng hiện lại theo nguyên liệu mới, món dùng lại khi đủ nguồn", async () => {
  const { tx, calls } = recorder({
    classAllergyArchive: [
      { id: "arc-1", classId: "class-1", groupNo: 1, affectedCount: 2 },
    ],
    dish: [
      { id: "dish-1", dishIngredientEntries: [{ ingredientEntryId: "B" }] },
      {
        id: "dish-2",
        dishIngredientEntries: [
          { ingredientEntryId: "B" },
          { ingredientEntryId: "A2" },
        ],
      },
    ],
  });
  const result = await restoreAfterLateMapping(tx, {
    terminationId: "term",
    schoolId: "school",
    fromEntryId: "A",
    toEntryId: "B",
    removedDishIds: ["dish-1", "dish-2"],
    orphanEntryIds: ["A2"],
  });
  // Món 2 còn “A2” chưa ghép nên vẫn ngừng.
  assert.deepEqual(result, {
    restoredDishIds: ["dish-1"],
    restoredAllergies: 1,
  });
  const has = (prefix: string, text = "") =>
    calls.some((call) => call.startsWith(prefix) && call.includes(text));
  assert.ok(has("classAllergy.findUnique", '"ingredientEntryId":"B"'));
  assert.ok(has("classAllergyArchive.deleteMany", '"arc-1"'));
  assert.ok(has("dish.updateMany", '"status":"ACTIVE"'));
});

void test("Chấm dứt hợp đồng PENDING: cảnh báo không đòi chọn nguyên liệu trước khi hợp đồng kết thúc", async () => {
  const board = {
    ...testStaff,
    role: "SCHOOL_MANAGEMENT_BOARD",
    permissions: ["supplier_relationship.manage", "menu.view"],
  };
  const service = createContractTerminationService({
    connect: () =>
      Promise.resolve({
        schoolMealPause: { findMany: () => Promise.resolve([]) },
      } as never),
    now: () => day("2026-12-11"),
    repository: {
      notices: () =>
        Promise.resolve([
          {
            id: "term-1",
            contractId: "c-1",
            schoolId: testStaff.schoolId!,
            supplierId: "sup-old",
            status: "PENDING",
            urgent: false,
            effectiveOn: day("2026-12-12"),
            completedAt: null,
            outcome: null,
            contract: {
              number: "HD-OLD",
              supplier: { name: "NCC Ba Vì" },
            },
            noticeDismissals: [],
          },
        ] as never),
    } as Partial<ContractTerminationRepository> as ContractTerminationRepository,
  });

  const notices = await service.notices(board);
  assert.equal(notices.length, 1);
  assert.equal(notices[0].stage, "PENDING");
  assert.deepEqual(notices[0].items, []);
  assert.match(notices[0].message, /Ban Giám hiệu/);
  assert.match(notices[0].message, /liên kết nhà cung cấp mới/);
  assert.doesNotMatch(notices[0].message, /nếu không chọn trước/i);
});

void test("Liên kết NCC mới: chỉ gợi ý nguyên liệu từ hợp đồng COMPLETED tương thích đơn vị & cách xử lý", async () => {
  const board = {
    ...testStaff,
    role: "SCHOOL_MANAGEMENT_BOARD",
    permissions: ["supplier_relationship.manage", "menu.view"],
  };
  const oldSupId = "00000000-0000-4000-8000-000000000101";
  const newSupId = "00000000-0000-4000-8000-000000000202";
  const oldEntries: EntryRow[] = [
    entry("old-fish", "Cá basa", {
      supplierId: oldSupId,
      category: "Thủy sản",
    }),
    entry("old-egg", "Trứng gà", {
      supplierId: oldSupId,
      category: "Trứng",
      unit: "quả",
    }),
    entry("old-rice", "Gạo tẻ", {
      supplierId: oldSupId,
      handlingType: "DRY_STOCK",
    }),
  ];
  const newCandidates: EntryRow[] = [
    entry("new-fish", "Cá basa", {
      supplierId: newSupId,
      category: "Thủy sản",
      unit: "g",
    }),
    entry("new-egg-bad-unit", "Trứng gà", {
      supplierId: newSupId,
      category: "Trứng",
      unit: "kg",
    }),
  ];
  const service = createContractTerminationService({
    connect: () => Promise.resolve({} as never),
    now: () => day("2026-12-12"),
    repository: {
      supplier: () =>
        Promise.resolve({
          id: newSupId,
          name: "NCC Mới",
          status: "ACTIVE",
        }) as never,
      candidateEntriesForSupplier: () => Promise.resolve(newCandidates),
      completedOfSchool: () =>
        Promise.resolve([
          {
            id: "term-done",
            schoolId: testStaff.schoolId!,
            supplierId: oldSupId,
            effectiveOn: day("2026-12-11"),
            contract: {
              number: "HD-CU",
              supplier: { name: "NCC Cũ" },
            },
          },
        ] as never),
      affectedEntries: () => Promise.resolve(oldEntries),
      replacements: () => Promise.resolve([]),
      usage: () =>
        Promise.resolve({
          dishes: new Map([["old-fish", 2]]),
          allergies: new Map([["old-fish", 1]]),
          stock: new Map(),
        }),
    } as unknown as ContractTerminationRepository,
  });

  assert.equal(opportunitiesQuery({ supplierId: newSupId }), newSupId);
  assert.throws(() => opportunitiesQuery({}), { statusCode: 400 });

  const result = await service.opportunitiesForSupplier(board, newSupId);
  assert.equal(result.supplier.name, "NCC Mới");
  assert.equal(result.terminations.length, 1);
  // Chỉ "Cá basa" tương thích (kg <-> g), "Trứng gà" (quả vs kg) và "Gạo tẻ" (không có mặt hàng) được loại.
  assert.equal(result.terminations[0].unmappedTotal, 3);
  assert.equal(result.terminations[0].items.length, 1);
  assert.equal(result.terminations[0].items[0].entryId, "old-fish");
  assert.equal(result.terminations[0].items[0].autoToEntryId, "new-fish");
  assert.equal(result.terminations[0].items[0].dishCount, 2);
  assert.equal(result.terminations[0].items[0].allergyCount, 1);
});

void test("L13 fixes: suggestTarget lọc khác đơn vị tính; BQL và NCC xem được notices hủy liên kết", async () => {
  const fromKg = entry("from-egg", "Trứng gà", { unit: "kg" });
  const badUnit = entry("to-egg-qua", "Trứng gà", {
    supplierId: "sup-2",
    unit: "quả",
  });
  const goodUnit = entry("to-egg-g", "Trứng gà ta", {
    supplierId: "sup-2",
    unit: "g",
  });
  assert.equal(suggestTarget(fromKg, [badUnit]), null);
  assert.equal(autoTarget(fromKg, [badUnit]), null);
  assert.equal(suggestTarget(fromKg, [badUnit, goodUnit])?.id, "to-egg-g");

  const supplierPrincipal = {
    id: "u-sup",
    orgType: "SUPPLIER" as const,
    role: "INGREDIENT_SUPPLIER_ADMIN",
    schoolId: null,
    supplierId: "sup-1",
    permissions: ["supplier_relationship.view"],
  } as never;
  assert.deepEqual(noticeTarget(supplierPrincipal), {
    side: "SUPPLIER",
    supplierId: "sup-1",
  });

  const service = createContractTerminationService({
    connect: () => Promise.resolve({} as never),
    now: () => day("2026-12-10"),
    repository: {
      noticesForSupplier: () =>
        Promise.resolve([
          {
            id: "t1",
            contractId: "c1",
            schoolId: "s1",
            supplierId: "sup-1",
            status: "PENDING",
            initiatedBy: "SCHOOL",
            urgent: false,
            effectiveOn: day("2026-12-11"),
            acknowledgedAt: null,
            completedAt: null,
            outcome: null,
            contract: {
              number: "HD-01",
              school: { name: "Trường TH A" },
              supplier: { name: "NCC A" },
            },
            noticeDismissals: [],
          },
        ] as never),
    } as unknown as ContractTerminationRepository,
  });
  const supNotices = await service.notices(supplierPrincipal);
  assert.equal(supNotices.length, 1);
  assert.equal(supNotices[0].stage, "PENDING");
  assert.match(supNotices[0].title, /Trường TH A đề nghị hủy liên kết/);
});

void test("notices COMPLETED cho trường và NCC chỉ báo tóm tắt số lượng + Xem chi tiết, không list danh sách món/đơn", async () => {
  const outcome = {
    replaced: [
      {
        from: "Thịt lợn nạc",
        to: "Thịt lợn nạc",
        supplierName: "NCC B",
        auto: true,
      },
    ],
    removedDishes: ["Canh cua mồng tơi", "Thịt kho tàu"],
    removedDishIds: ["d1", "d2"],
    reopenedMenuDays: ["2026-12-14"],
    hiddenAllergies: [
      { className: "1A", ingredient: "Cua đồng", affectedCount: 2 },
    ],
    returnedLots: [
      {
        lotCode: "LOT-01",
        ingredient: "Thịt lợn nạc",
        quantity: 5,
        unit: "kg",
      },
    ],
    cancelledOrders: ["SR-2026-001"],
    keptOrders: ["SR-2026-002"],
    skipped: [],
  };

  const completedRow = {
    id: "t-done",
    contractId: "c1",
    schoolId: testStaff.schoolId!,
    supplierId: "sup-1",
    status: "COMPLETED",
    initiatedBy: "SCHOOL",
    urgent: false,
    effectiveOn: day("2026-12-11"),
    acknowledgedAt: day("2026-12-10"),
    completedAt: day("2026-12-11"),
    outcome,
    contract: {
      number: "HD-01",
      school: { name: "Trường TH A" },
      supplier: { name: "NCC A" },
    },
    noticeDismissals: [],
  };

  const fakeDb = {
    schoolMealPause: { findMany: () => Promise.resolve([]) },
  };
  const service = createContractTerminationService({
    connect: () => Promise.resolve(fakeDb as never),
    now: () => day("2026-12-12"),
    repository: {
      notices: () => Promise.resolve([completedRow] as never),
      noticesForSupplier: () => Promise.resolve([completedRow] as never),
    } as unknown as ContractTerminationRepository,
  });

  const board = {
    ...testStaff,
    role: "SCHOOL_MANAGEMENT_BOARD",
    permissions: ["supplier_relationship.manage", "menu.view"],
  };
  const schoolNotices = await service.notices(board);
  assert.equal(schoolNotices.length, 1);
  assert.equal(schoolNotices[0].stage, "COMPLETED");
  assert.deepEqual(schoolNotices[0].items, []);
  assert.match(schoolNotices[0].message, /1 thực đơn ngày cần chọn lại món/);
  assert.match(schoolNotices[0].message, /2 món tạm ngừng/);
  assert.match(schoolNotices[0].message, /1 thông tin dị ứng tạm ẩn/);
  assert.match(schoolNotices[0].message, /1 nguyên liệu đã tự động thay thế/);
  assert.match(schoolNotices[0].message, /Xem chi tiết/);
  assert.doesNotMatch(
    schoolNotices[0].message,
    /Canh cua mồng tơi|Thịt kho tàu/,
  );

  const supplierPrincipal = {
    id: "u-sup",
    orgType: "SUPPLIER" as const,
    role: "INGREDIENT_SUPPLIER_ADMIN",
    schoolId: null,
    supplierId: "sup-1",
    permissions: ["supplier_relationship.view"],
  } as never;
  const supNotices = await service.notices(supplierPrincipal);
  assert.equal(supNotices.length, 1);
  assert.equal(supNotices[0].stage, "COMPLETED");
  assert.deepEqual(supNotices[0].items, []);
  assert.match(supNotices[0].message, /1 đơn hàng đã hủy/);
  assert.match(supNotices[0].message, /1 đơn hàng cần xử lý tiếp/);
  assert.match(supNotices[0].message, /Xem chi tiết/);
  assert.doesNotMatch(supNotices[0].message, /SR-2026-001|SR-2026-002/);
});
