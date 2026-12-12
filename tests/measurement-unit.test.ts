import assert from "node:assert/strict";
import test from "node:test";
import {
  validateUnitCreate,
  validateUnitQuery,
  validateUnitUpdate,
} from "../src/modules/measurement-unit/measurement-unit.validation";
import type { Prisma } from "../src/generated/prisma/client";
import {
  createMeasurementUnitService,
  measurementUnitGroups,
  slugifyUnitCode,
} from "../src/modules/measurement-unit/measurement-unit.service";
import { testAdmin } from "./helpers/authorization";

void test("unit groups use one query for distinct normalized aliases and include inactive units", async () => {
  const lookups: Prisma.Sql[] = [];
  const tx = {
    $queryRaw: (sql: TemplateStringsArray, aliases: Prisma.Sql) => {
      const query = sql.join("?");
      assert.match(query, /FROM foodprint\.measurement_unit_aliases/);
      assert.doesNotMatch(query, /status/i);
      lookups.push(aliases);
      return Promise.resolve([
        { alias: "hộp", group: "COUNT" },
        { alias: "g", group: "MASS" },
      ]);
    },
  } as unknown as Prisma.TransactionClient;
  const groups = await measurementUnitGroups(tx, [
    " HỘP ",
    "hộp".normalize("NFD"),
    "G",
    "lạ",
  ]);
  assert.deepEqual(
    lookups.map(({ values }) => values),
    [["hộp", "g", "lạ"]],
  );
  assert.deepEqual(
    groups,
    new Map([
      ["hộp", "COUNT"],
      ["g", "MASS"],
    ]),
  );
  assert.deepEqual(await measurementUnitGroups(tx, []), new Map());
  assert.equal(lookups.length, 1);
});

void test("unit catalogue validates precision, normalization and immutable fields", () => {
  const input = {
    code: "KG",
    name: "Kilôgam",
    symbol: " kg ",
    group: "MASS",
    aliases: [" Kilogram "],
  };
  assert.deepEqual(validateUnitCreate(input), {
    ...input,
    code: "kg",
    symbol: "kg",
    aliases: ["kilogram"],
  });
  // Không còn bước khuyến nghị: gửi trường này bị từ chối như mọi trường lạ
  assert.throws(
    () => validateUnitCreate({ ...input, recommendedStep: "0.1" }),
    {
      statusCode: 400,
    },
  );
  for (const field of ["code", "symbol", "group"])
    assert.throws(() => validateUnitUpdate({ [field]: "kg" }), {
      statusCode: 400,
    });
  assert.throws(() => validateUnitUpdate({}), { statusCode: 400 });
  assert.equal(validateUnitQuery({}).status, "ACTIVE");
  assert.throws(() => validateUnitQuery({ limit: 101 }), { statusCode: 400 });

  assert.deepEqual(validateUnitCreate({ name: "Hũ" }), {
    name: "Hũ",
    group: "COUNT",
    aliases: [],
  });
  assert.equal(slugifyUnitCode("Đĩa lớn (500g)"), "dia-lon-500g");
  assert.equal(slugifyUnitCode("Hũ"), "hu");
  assert.equal(slugifyUnitCode("---"), "dv");
});
void test("unit mutations reject non-system roles and missing permission before connecting", async () => {
  let connected = false;
  const service = createMeasurementUnitService(() => {
    connected = true;
    throw new Error("unexpected connect");
  });
  const input = validateUnitCreate({
    code: "box",
    name: "Hộp",
    symbol: "hộp",
    group: "COUNT",
  });
  await assert.rejects(
    service.create(input, {
      ...testAdmin,
      role: "INGREDIENT_SUPPLIER_ADMIN",
      orgType: "SUPPLIER",
      permissions: ["measurement_unit.manage"],
    }),
    { statusCode: 403 },
  );
  await assert.rejects(
    service.create(input, { ...testAdmin, permissions: [] }),
    { statusCode: 403 },
  );
  assert.equal(connected, false);
});
