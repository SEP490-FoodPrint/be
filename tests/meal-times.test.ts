import assert from "node:assert/strict";
import { test } from "node:test";
import type { AuthPrincipal } from "../src/types/auth";
import { HttpError } from "../src/utils/http-error";
import { readSchoolContext } from "../src/modules/kitchen/kitchen.service";

const board: AuthPrincipal = {
  id: "10000000-0000-4000-8000-000000000001",
  username: "board",
  fullName: "BGH",
  roleId: "role",
  role: "SCHOOL_MANAGEMENT_BOARD",
  orgType: "SCHOOL",
  schoolId: "10000000-0000-4000-8000-000000000002",
  supplierId: null,
  communeFoodSafetyUnitId: null,
  permissions: ["menu.view"],
};

void test("TC8-2 | kitchen context exposes both seeded meals with unset times", async () => {
  const meals = ["LUNCH", "AFTERNOON"].map((code, index) => ({
    id: `10000000-0000-4000-8000-00000000000${index + 3}`,
    code,
    name: index === 0 ? "Bữa trưa" : "Bữa xế",
    sortOrder: index + 1,
    isRequired: true,
    servingStart: null,
    servingEnd: null,
    cookCutoff: null,
  }));
  const db = {
    school: {
      findFirst: ({ where }: { where: { id: string } }) => {
        assert.equal(where.id, board.schoolId);
        return Promise.resolve({
          id: board.schoolId,
          name: "Trường A",
          cookingMode: null,
          grades: [],
          academicYears: [],
          schoolMeals: meals,
        });
      },
    },
  } as never;
  const context = await readSchoolContext(db, board, "menu.view");
  assert.deepEqual(context.meals, meals);
  await assert.rejects(readSchoolContext(db, board, "cooking_batch.view"), {
    name: HttpError.name,
    statusCode: 403,
  });
});
