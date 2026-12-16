import assert from "node:assert/strict";
import test from "node:test";
import { dishRecipeController } from "../src/modules/dish/dish.controller";
import {
  createDishRecipeService,
  dishRecipeService,
} from "../src/modules/dish/dish.service";
import { schoolFixture, callHandler } from "./helpers/unit-handler";
import { testStaff } from "./helpers/authorization";

const ingredient = "00000000-0000-4000-8000-000000000011";
const grade = "00000000-0000-4000-8000-000000000012";
const secondGrade = "00000000-0000-4000-8000-000000000013";
const line = {
  ingredientEntryId: ingredient,
  ingredientRole: "MAIN",
  requiredQuantity: "60",
  unit: "g",
};
const profile = { gradeId: grade, portionQuantity: "80" };
const body = {
  name: "Rice",
  standardUnit: "g",
  standardQuantity: "100",
  lines: [line],
  gradeRecipes: [profile],
};
const cases = [
  ["N", "100 g standard, 60 g ingredient, 80 g grade portion", {}, 201],
  ["B", "Standard equals same-unit total", { standardQuantity: "60" }, 201],
  ["B", "Standard below same-unit total", { standardQuantity: "59.999" }, 400],
  ["A", "No gradeRecipes field", { gradeRecipes: undefined }, 422],
  ["A", "Missing one school grade recipe", {}, 422],
  ["A", "Grade outside school", {}, 422],
  ["A", "Active duplicate name", {}, 409],
  ["N", "Inactive duplicate name is allowed", {}, 201],
  ["A", "Duplicate grade", { gradeRecipes: [profile, profile] }, 400],
  ["A", "Duplicate ingredient", { lines: [line, line] }, 400],
  [
    "A",
    "Missing MAIN ingredient",
    { lines: [{ ...line, ingredientRole: "SEASONING" }] },
    400,
  ],
  ["N", "Standard unit kg", { standardUnit: "kg" }, 201],
  [
    "B",
    "Grade portion zero",
    { gradeRecipes: [{ ...profile, portionQuantity: "0" }] },
    400,
  ],
  ["B", "Four fractional digits", { standardQuantity: "100.0001" }, 400],
  [
    "A",
    "Grade line rounds to zero",
    {
      standardQuantity: "1000",
      gradeRecipes: [{ ...profile, portionQuantity: "0.001" }],
    },
    422,
  ],
  ["A", "Unknown ingredient", {}, 422],
  ["A", "Missing menu.create", {}, 403],
  ["A", "Unknown body field", { extra: true }, 400],
  [
    "B",
    "Mixed units, standard equals same-unit total",
    {
      standardQuantity: "60",
      lines: [line, { ...line, ingredientEntryId: grade, unit: "ml" }],
    },
    400,
  ],
  ["A", "Unknown standard unit", { standardUnit: "unknown" }, 422],
  ["A", "Inactive standard unit", { standardUnit: "hộp" }, 422],
  [
    "N",
    "Standard unit alias is stored as its symbol",
    { standardUnit: "gram" },
    201,
  ],
  [
    "B",
    "Count standard compares canonical line units",
    {
      standardUnit: "cái",
      standardQuantity: "2",
      lines: [{ ...line, unit: "piece", requiredQuantity: "1" }],
    },
    400,
  ],
] as const;
for (const [index, [kind, label, change, status]] of cases.entries()) {
  void test(`create UTCID${String(index + 1).padStart(2, "0")} | ${kind} | ${label} | ${status}`, async (t) => {
    const input = { ...body, ...change };
    const writes: {
      data: { standardQuantity: string; standardUnit: string };
    }[] = [];
    const gradeWrites: unknown[] = [];
    const entry = {
      id: ingredient,
      schoolId: testStaff.schoolId,
      status: "ACTIVE",
      ingredientId: "rice",
      Ingredient: {
        id: "rice",
        name: "Rice",
        status: "ACTIVE",
        defaultUnit: "g",
        Supplier: {
          name: "Supplier",
          status: "ACTIVE",
          schoolSupplierRelationships: [{}],
        },
      },
    };
    const dishRow = () => ({
      id: "dish",
      ...input,
      standardUnit: writes[0]?.data.standardUnit ?? input.standardUnit,
      schoolMeals: [],
      dishIngredientEntries: input.lines.map((item) => ({
        ...item,
        IngredientEntry: entry,
      })),
      gradeRecipes: (input.gradeRecipes ?? []).map((item) => ({
        ...item,
        grade: { name: "Grade 1" },
      })),
    });
    const db = schoolFixture(
      label === "Missing menu.create" ? [] : ["menu.create"],
      {
        dish: {
          findFirst: () =>
            label.includes("duplicate name")
              ? {
                  id: "existing",
                  status: label.startsWith("Active") ? "ACTIVE" : "INACTIVE",
                }
              : null,
          create: (args: (typeof writes)[number]) => {
            writes.push(args);
            return dishRow();
          },
          findMany: () => [dishRow()],
        },
        dishGradeRecipe: { upsert: (args: unknown) => gradeWrites.push(args) },
        schoolGrade: {
          findMany: () =>
            label === "Grade outside school"
              ? []
              : label === "Missing one school grade recipe"
                ? [
                    { id: grade, name: "Khối 1-3" },
                    { id: secondGrade, name: "Khối 4-5" },
                  ]
                : [{ id: grade, name: "Khối 1-3" }],
        },
        ingredientEntry: {
          findMany: () => (label === "Unknown ingredient" ? [] : [entry]),
        },
        measurementUnitAlias: {
          findUnique: ({ where: { alias } }: { where: { alias: string } }) => {
            switch (alias) {
              case "g":
              case "gram":
                return {
                  unit: {
                    id: "grams",
                    symbol: "g",
                    group: "MASS",
                    status: "ACTIVE",
                  },
                };
              case "kg":
                return {
                  unit: {
                    id: "kilograms",
                    symbol: "kg",
                    group: "MASS",
                    status: "ACTIVE",
                  },
                };
              case "cái":
              case "piece":
                return {
                  unit: {
                    id: "pieces",
                    symbol: "cái",
                    group: "COUNT",
                    status: "ACTIVE",
                  },
                };
              case "hộp":
                return {
                  unit: {
                    id: "boxes",
                    symbol: "hộp",
                    group: "COUNT",
                    status: "INACTIVE",
                  },
                };
              default:
                return null;
            }
          },
        },
      },
    );
    const service = createDishRecipeService(db.connect);
    t.mock.method(dishRecipeService, "save", service.save.bind(service));
    const run = callHandler(dishRecipeController.create, input, db.principal);
    if (status !== 201) {
      await assert.rejects(run, {
        statusCode: status,
        ...(status === 422 && {
          message:
            label === "Grade outside school"
              ? "Khối không thuộc trường đang đăng nhập"
              : label === "Unknown ingredient"
                ? "Nguyên liệu phải thuộc kho trường và đang hoạt động"
                : label === "No gradeRecipes field"
                  ? "Vui lòng nhập khẩu phần cho đầy đủ các khối của trường (thiếu: Khối 1-3)"
                  : label === "Missing one school grade recipe"
                    ? "Vui lòng nhập khẩu phần cho đầy đủ các khối của trường (thiếu: Khối 4-5)"
                    : label === "Unknown standard unit"
                      ? "Đơn vị “unknown” chưa có trong danh mục"
                      : label === "Inactive standard unit"
                        ? "Đơn vị “hộp” đã ngừng sử dụng"
                        : "Khẩu phần quá nhỏ. Kiểm tra lại.",
        }),
        ...(label === "Count standard compares canonical line units" && {
          message:
            "Mốc chuẩn phải bằng 1 cái (tổng nguyên liệu và gia vị cùng đơn vị)",
        }),
      });
      assert.equal(writes.length, 0);
      assert.equal(gradeWrites.length, 0);
      return;
    }
    const result = await run;
    assert.equal(result.statusCode, 201);
    assert.equal(writes.length, 1);
    assert.equal(writes[0].data.standardQuantity, input.standardQuantity);
    const expectedUnit =
      input.standardUnit === "gram" ? "g" : input.standardUnit;
    assert.equal(writes[0].data.standardUnit, expectedUnit);
    assert.equal(gradeWrites.length, input.gradeRecipes?.length ?? 0);
    const resultDish = result.data as {
      standardUnit: string;
      gradeRecipes: {
        portionQuantity: string;
        lines: { requiredQuantity: string }[];
      }[];
    };
    assert.equal(resultDish.standardUnit, expectedUnit);
    if (input.gradeRecipes) {
      assert.deepEqual((gradeWrites[0] as { create: unknown }).create, {
        schoolId: testStaff.schoolId,
        dishId: "dish",
        gradeId: grade,
        portionQuantity: "80",
      });
      assert.equal(
        resultDish.gradeRecipes[0].lines[0].requiredQuantity,
        index === 1 ? "80" : "48",
      );
    } else assert.deepEqual(resultDish.gradeRecipes, []);
  });
}
