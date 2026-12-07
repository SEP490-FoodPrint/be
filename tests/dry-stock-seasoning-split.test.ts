import assert from "node:assert/strict";
import test from "node:test";
import { Prisma } from "../src/generated/prisma/client";
import { createDishRecipeService } from "../src/modules/dish/dish.service";
import { validateDishRecipe } from "../src/modules/dish/dish.validation";
import { schoolFixture } from "./helpers/unit-handler";
import { testStaff } from "./helpers/authorization";

// TASK-13: tách đồ lưu kho thành Gia vị (SEASONING) và Đồ khô (DRY_GOODS) — quy tắc chọn nguyên liệu của món.

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const RICE = id(101);
const SALT = id(102);
const FRESH = id(103);
const DISH = id(110);

const entry = (
  entryId: string,
  name: string,
  handlingType: "DRY_STOCK" | "DIRECT_USE",
  dryStockKind: "SEASONING" | "DRY_GOODS" | null,
) => ({
  id: entryId,
  schoolId: testStaff.schoolId,
  status: "ACTIVE",
  handlingType,
  dryStockKind,
  ingredientId: `${entryId}-ingredient`,
  Ingredient: {
    name,
    status: "ACTIVE",
    defaultUnit: "g",
    supplierId: id(120),
    categoryId: null,
    ingredientCategory: null,
    Supplier: {
      name: "NCC liên kết",
      status: "ACTIVE",
      schoolSupplierRelationships: [{}],
    },
  },
});
const entries = [
  entry(RICE, "Gạo", "DRY_STOCK", "DRY_GOODS"),
  entry(SALT, "Muối", "DRY_STOCK", "SEASONING"),
  entry(FRESH, "Thịt heo", "DIRECT_USE", null),
];
const byId = (entryId: string) => entries.find((e) => e.id === entryId)!;

type Line = {
  ingredientEntryId: string;
  ingredientRole: "MAIN" | "SEASONING";
  requiredQuantity: string;
  unit: string;
};
const main = (entryId: string): Line => ({
  ingredientEntryId: entryId,
  ingredientRole: "MAIN",
  requiredQuantity: "80",
  unit: "g",
});
const seasoning = (entryId: string): Line => ({
  ingredientEntryId: entryId,
  ingredientRole: "SEASONING",
  requiredQuantity: "2",
  unit: "g",
});

const dishRow = (lines: Line[]) => ({
  id: DISH,
  name: "Cơm",
  description: null,
  categoryId: null,
  mealType: null,
  schoolMeals: [],
  schoolCategory: null,
  standardQuantity: new Prisma.Decimal("100"),
  standardUnit: "g",
  gradeRecipes: [],
  dishIngredientEntries: lines.map((line) => ({
    ...line,
    requiredQuantity: new Prisma.Decimal(line.requiredQuantity),
    IngredientEntry: byId(line.ingredientEntryId),
  })),
});

function dishFixture(savedLines: Line[] = [main(RICE)]) {
  const writes: unknown[] = [];
  const db = schoolFixture(["menu.view", "menu.create", "menu.update"], {
    ingredientEntry: {
      findMany: ({ where }: { where: { id?: { in: string[] } } }) =>
        Promise.resolve(
          where.id
            ? entries.filter((e) => where.id!.in.includes(e.id))
            : entries,
        ),
    },
    measurementUnitAlias: {
      findUnique: () => ({
        unit: { id: "grams", symbol: "g", status: "ACTIVE" },
      }),
    },
    menuDayDish: { findMany: () => Promise.resolve([]) },
    cookingBatch: { findMany: () => Promise.resolve([]) },
    cookingBatchDish: { findMany: () => Promise.resolve([]) },
    supplyRoundDishPlan: { findMany: () => Promise.resolve([]) },
    supplyRoundLeftover: { findMany: () => Promise.resolve([]) },
    schoolDishCategory: { findMany: () => Promise.resolve([]) },
    dishIngredientEntry: { deleteMany: () => Promise.resolve({ count: 1 }) },
    dish: {
      findFirst: ({ where }: { where: { name?: unknown } }) =>
        Promise.resolve(where.name ? null : dishRow(savedLines)),
      findMany: () => Promise.resolve([dishRow(savedLines)]),
      create: (args: {
        data: { dishIngredientEntries: { create: Line[] } };
      }) => {
        writes.push(args);
        return Promise.resolve(dishRow(args.data.dishIngredientEntries.create));
      },
      update: (args: {
        data: { dishIngredientEntries: { create: Line[] } };
      }) => {
        writes.push(args);
        return Promise.resolve(dishRow(args.data.dishIngredientEntries.create));
      },
    },
  });
  return {
    service: createDishRecipeService(db.connect),
    principal: db.principal,
    writes,
  };
}

const input = (lines: Line[]) =>
  validateDishRecipe({
    name: "Cơm",
    standardQuantity: "100",
    standardUnit: "g",
    lines,
  });

for (const dishId of [undefined, DISH]) {
  const action = dishId ? "Sửa món" : "Tạo món";

  void test(`TC5 | ${action}: dòng gia vị là gạo (Đồ khô) bị từ chối 422`, async () => {
    const f = dishFixture();
    await assert.rejects(
      f.service.save(
        dishId,
        input([main(FRESH), seasoning(RICE)]),
        f.principal,
      ),
      {
        statusCode: 422,
        message: "Gia vị phải được chọn từ đồ lưu kho loại Gia vị",
      },
    );
    assert.equal(f.writes.length, 0);
  });

  void test(`TC6 | ${action}: nguyên liệu chính là muối (Gia vị) bị từ chối 422`, async () => {
    const f = dishFixture();
    await assert.rejects(
      f.service.save(dishId, input([main(SALT)]), f.principal),
      {
        statusCode: 422,
        message: "Gia vị không được chọn làm nguyên liệu chính",
      },
    );
    assert.equal(f.writes.length, 0);
  });

  void test(`TC7 | ${action}: chính là gạo, gia vị là muối thì lưu được`, async () => {
    const f = dishFixture();
    const saved = await f.service.save(
      dishId,
      input([main(RICE), seasoning(SALT)]),
      f.principal,
    );
    assert.equal(f.writes.length, 1);
    assert.deepEqual(
      saved.lines.map((line) => [line.ingredientEntryId, line.ingredientRole]),
      [
        [RICE, "MAIN"],
        [SALT, "SEASONING"],
      ],
    );
  });
}

void test("TC5 | Gia vị là đồ tươi vẫn bị từ chối bằng thông báo đồ lưu kho", async () => {
  const f = dishFixture();
  await assert.rejects(
    f.service.save(
      undefined,
      input([main(RICE), seasoning(FRESH)]),
      f.principal,
    ),
    {
      statusCode: 422,
      message: "Gia vị phải được chọn từ đồ lưu kho của trường",
    },
  );
  assert.equal(f.writes.length, 0);
});

void test("TC8 | Danh sách chọn nguyên liệu của món phân biệt Gia vị và Đồ khô", async () => {
  const f = dishFixture();
  const { items } = await f.service.options(f.principal);
  const pick = (entryId: string) => {
    const item = items.find((row) => row.id === entryId);
    assert.ok(item, `thiếu nguyên liệu ${entryId}`);
    return {
      dryStockKind: item.dryStockKind,
      mainAllowed: item.mainAllowed,
      seasoningAllowed: item.seasoningAllowed,
    };
  };
  assert.deepEqual(pick(RICE), {
    dryStockKind: "DRY_GOODS",
    mainAllowed: true,
    seasoningAllowed: false,
  });
  assert.deepEqual(pick(SALT), {
    dryStockKind: "SEASONING",
    mainAllowed: false,
    seasoningAllowed: true,
  });
  assert.deepEqual(pick(FRESH), {
    dryStockKind: null,
    mainAllowed: true,
    seasoningAllowed: false,
  });
  for (const item of items) assert.ok("dryStockKind" in item);
});

void test("TC10 | Món cũ có nguyên liệu chính là gia vị vẫn xem trước công thức được", async () => {
  const f = dishFixture([main(SALT), main(RICE)]);
  const recipe = await f.service.preview([DISH], f.principal);
  assert.deepEqual(
    recipe.dishes[0].ingredients.map((row) => row.ingredientId),
    [`${SALT}-ingredient`, `${RICE}-ingredient`],
  );
  assert.equal(f.writes.length, 0);
});

void test("TC10 | Món cũ đọc được trong danh mục món", async () => {
  const f = dishFixture([main(SALT), main(RICE)]);
  const catalog = await f.service.catalog({ page: 1, limit: 10 }, f.principal);
  assert.deepEqual(
    catalog.items[0].lines.map((line) => line.ingredientEntryId),
    [SALT, RICE],
  );
});
