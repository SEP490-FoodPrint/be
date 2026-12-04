import assert from "node:assert/strict";
import test from "node:test";
import { createMealAllocationController } from "../src/modules/meal-allocation/meal-allocation.controller";
import {
  createMealAllocationService,
  projectAllocationDay,
} from "../src/modules/meal-allocation/meal-allocation.service";
import {
  allocationHash,
  createMaterialAllocationService,
} from "../src/modules/meal-allocation/material-allocation.service";
import { schoolFixture, callHandler } from "./helpers/unit-handler";
import { Prisma } from "../src/generated/prisma/client";

const date = "2026-11-12";
const now = () => new Date(date + "T03:00:00Z");
const id = (n: number) =>
  "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const [batch, dish, demand] = [id(1), id(2), id(3)];
const cases = [
  ["N", "Batches allocate five portions", 200],
  ["A", "Batches stale revision", 409],
  ["A", "Batches missing update permission", 403],
  ["A", "Batches missing create permission", 403],
  ["A", "Unknown batch", 400],
  ["A", "Dish outside batch", 400],
  ["A", "Duplicate class in batch", 400],
  ["B", "Batches exceed capacity by 0.01", 409],
  ["B", "Batches zero portions", 400],
  ["B", "Batches three decimal places", 400],
  ["A", "Batch sample missing", 409],
  ["A", "Revision has 63 characters", 400],
  ["A", "Unexpected top-level field", 400],
  ["N", "Rows allocate complete demand", 200],
  ["A", "Rows stale revision", 409],
  ["A", "Rows locked meal", 409],
  ["A", "Rows missing create permission", 403],
  ["B", "Rows short of demand by 0.01", 409],
  ["A", "Rows duplicate assignment", 409],
  ["A", "Rows numeric quantity", 400],
  ["A", "Rows invalid meal type", 400],
  ["A", "Rows malformed demand ID", 400],
  ["B", "Rows three decimal places", 400],
  ["A", "Rows insufficient ingredient stock", 409],
  ["A", "Rows missing update permission", 403],
] as const;
for (const [index, [kind, label, status]] of cases.entries()) {
  void test(`apply UTCID${String(index + 1).padStart(2, "0")} | ${kind} | ${label} | ${status}`, async () => {
    const sampled = label !== "Batch sample missing";
    const material = label.startsWith("Rows");
    const day = {
      menus: [
        {
          id: "menu",
          WeeklyMenu: { isSchoolWide: true, grades: [] },
          menuDayDishes: [
            {
              dishId: dish,
              mealType: "LUNCH" as const,
              schoolMeal: { code: "LUNCH" },
              Dish: { name: "Rice" },
            },
          ],
          portionGroups: [],
        },
      ],
      batches: [
        {
          id: batch,
          batchCode: "B1",
          batchNumber: 1,
          menuDayId: "menu",
          mealType: "LUNCH" as const,
          schoolMeal: { code: "LUNCH" },
          status: "COMPLETED" as const,
          completedAt: now(),
          note: null,
          plannedPortions: 5,
          dishes: [
            {
              dishId: dish,
              plannedPortions: 5,
              retainedFoodSamples: sampled ? [{ id: "sample" }] : [],
              mealAllocationBatches: [],
            },
          ],
        },
      ],
      demands: [
        {
          id: demand,
          mealType: "LUNCH" as const,
          schoolMeal: { code: "LUNCH" },
          totalPortions: 5,
          status: "FINALIZED" as const,
          Class: {
            id: "class",
            name: "4A",
            gradeId: "grade",
            grade: { name: "4" },
          },
          portionGroups: [],
          dailyAllergyPortions: [],
          MealAllocation: null,
        },
      ],
    };
    const rawBatches = [
      {
        id: batch,
        menuDayId: "menu",
        batchNumber: 1,
        status: "COMPLETED",
        dishes: [
          {
            dishId: dish,
            retainedFoodSamples: [{ id: "sample" }],
            allocationRecipeSnapshot: {
              version: 1,
              profiles: [],
              fallback: [
                { ingredientId: "rice", quantityPerPortion: "10", unit: "g" },
              ],
            },
          },
        ],
        cookingBatchLots: [
          {
            dishId: dish,
            ingredientLotId: "lot",
            quantityUsed: new Prisma.Decimal(
              label === "Rows insufficient ingredient stock" ? 49 : 50,
            ),
            unit: "g",
            IngredientLot: {
              DeliveryItem: {
                IngredientEntry: { ingredientId: "rice" },
                SupplyRequestItem: null,
              },
            },
          },
        ],
      },
    ];
    const allocations =
      label === "Rows locked meal"
        ? [
            {
              id: "old",
              status: "DISTRIBUTED",
              dailyMealPortionId: demand,
              mealAllocationBatches: [],
            },
          ]
        : [];
    const writes: { kind: string; args: unknown }[] = [];
    const record = (kind: string) => (args: unknown) => {
      writes.push({ kind, args });
      return { id: "allocation" };
    };
    const permissions = [
      "meal_allocation.update",
      "meal_allocation.create",
    ].filter(
      (p) =>
        !(label.includes("missing update") && p.endsWith("update")) &&
        !(label.includes("missing create") && p.endsWith("create")),
    );
    const db = schoolFixture(permissions, {
      schoolMeal: { findMany: () => [] },
      menuDay: { findMany: () => day.menus },
      dailyMealPortion: { findMany: () => day.demands },
      cookingBatch: {
        findMany: ({
          select,
        }: {
          select: { supplyBatchNo?: boolean; MenuDay?: unknown };
        }) => (select.MenuDay ? rawBatches : day.batches),
      },
      menuDayDish: { findMany: () => [{ dishId: dish }] },
      menuMealPortionGroup: { findMany: () => [] },
      mealAllocationDraft: {
        findFirst: () => null,
        deleteMany: record("remove draft"),
      },
      mealAllocation: {
        findMany: () => allocations,
        create: record("create allocation"),
      },
      mealAllocationBatch: {
        deleteMany: record("clear entries"),
        create: record("write entry"),
      },
    });
    const handler = createMealAllocationController(
      createMealAllocationService(db.connect, now),
      createMaterialAllocationService(db.connect, now),
    ).apply;
    const revision = material
      ? allocationHash({
          date,
          input: { mealType: "LUNCH", priorityClassIds: [] },
          data: { day, batches: rawBatches, allocations },
        })
      : projectAllocationDay(day, date, "LUNCH").revision;
    const token = label.includes("stale")
      ? "0".repeat(64)
      : label.includes("63 characters")
        ? "a".repeat(63)
        : revision;
    const qty = label.includes("exceed")
      ? "5.01"
      : label.includes("zero")
        ? "0"
        : label.includes("three decimal")
          ? "5.001"
          : label.includes("short")
            ? "4.99"
            : "5";
    const row = {
      demandId: label.includes("malformed") ? "bad" : demand,
      dishId: dish,
      batchId: batch,
      allocatedPortions: label.includes("numeric") ? 5 : qty,
    };
    const entry = { dailyMealPortionId: demand, allocatedPortions: qty };
    const body = material
      ? {
          mealType: label.includes("invalid meal") ? "meal_3" : "LUNCH",
          revision: token,
          rows: label.includes("duplicate") ? [row, row] : [row],
        }
      : {
          mealType: "LUNCH",
          revision: token,
          batches: [
            {
              cookingBatchId: label === "Unknown batch" ? id(9) : batch,
              dishId: label === "Dish outside batch" ? id(9) : dish,
              entries: label.includes("Duplicate") ? [entry, entry] : [entry],
            },
          ],
          ...(label.includes("Unexpected") && { extra: true }),
        };
    const run = callHandler(handler, body, db.principal);
    if (status !== 200) {
      await assert.rejects(run, {
        statusCode: status,
        ...(label.includes("stale") && { code: "ALLOCATION_STALE" }),
        ...(label === "Rows locked meal" && {
          message: "Bữa đã xác nhận giao hoặc đã khóa",
        }),
        ...(label.includes("insufficient") && {
          message: "Lô không đủ nguyên liệu cho số suất đã chỉnh",
        }),
      });
      assert.equal(writes.length, 0);
      return;
    }
    const result = await run;
    assert.equal(result.statusCode, 200);
    assert.equal(
      writes.filter((w) => w.kind === "create allocation").length,
      1,
    );
    if (material) {
      assert.deepEqual(result.data, { date, mealType: "LUNCH", applied: true });
      assert.deepEqual(
        writes.map((w) => w.kind),
        ["clear entries", "create allocation", "write entry", "remove draft"],
      );
    } else {
      assert.equal(result.message, "Đã áp dụng phân bổ suất ăn");
      assert.match(JSON.stringify(writes[0].args), new RegExp(demand));
    }
  });
}
