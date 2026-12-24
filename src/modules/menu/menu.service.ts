import { shortList } from "../../utils/short-list";
import { resolveMeasurementUnit } from "../measurement-unit/measurement-unit.service";
import { allergenMatches, avoidanceCovers } from "../../utils/allergy-match";
import { kitchenRepository } from "../kitchen/kitchen.repository";
import { Prisma, type PrismaClient } from "../../generated/prisma/client";
import { readDatabaseMealRecipe } from "../dish/dish.service";
import { dishRecipeRepository } from "../dish/dish.repository";
import {
  EDITABLE_MENU_STATUSES,
  canEditMenuDay,
} from "./menu-dish-replacement";

import {
  menuRepository as repository,
  createMenuSummaryRepository,
  type MenuListReader,
  type MenuDetailRow,
  type MenuListRow,
  type MenuSummaryRow,
} from "./menu.repository";
import type {
  MenuSummaryPageResponseDTO,
  MenuSummaryDTO,
  MenuAcademicCalendarDTO,
  MenuAcademicYearDTO,
  AcademicWeekDTO,
  MenuWeekScheduleDTO,
  MenuCreationAllergyReportDTO,
  MenuGradeBatchResponseDTO,
  MenuMealDTO,
} from "./menu.response.dto";
import type { AuthPrincipal } from "../../types/auth";

import {
  assertPermission,
  withSchoolTransaction as schoolTransaction,
} from "../../utils/authorization";

import { getPrisma } from "../../utils/database";
import { queueMenuSubmissions } from "../menu-notification/menu-notification.service";

import { HttpError } from "../../utils/http-error";
import {
  mealCodeOf,
  schoolMealForWrite,
  type MealCodeSource,
} from "../../utils/school-meal-code";
import { directUseWasteRate, grossFromNet } from "../../utils/waste-rate";
import {
  applicableMeals,
  assertNoUnselectedMealDishes,
  MenuMealSelectionError,
} from "../../utils/menu-meals";
import {
  assertCompleteMenuWeek,
  assertMenuDaysEditable,
  assertMenuWeekOpen,
  assertNoHolidayMenuDays,
  menuWeekLock,
  expandMenuHolidays,
} from "../../utils/menu-week";

import { listScopes } from "../../utils/resource-access";

import { readListPage } from "../../utils/list-query";

import { mealPauseRepository } from "../meal-pause/meal-pause.repository";
import { keepGradePortionGroups } from "./grade-portion-groups";
import { MENU_PAUSE_REASON } from "../meal-pause/meal-pause.rules";
import {
  assertPortionGroupSafety,
  convertQuantity,
  readMealPortionDemand,
  readPlanningStock,
  readSchoolContext,
} from "../kitchen/kitchen.service";

import type {
  MenuMeal,
  MenuStandardsInput,
  MenuWrite,
  MenuGradeBatchInput,
  MenuSubmitGroupInput,
  MenuReviewInput,
  MenuFilters,
  MenuPortionGroupsInput,
  MenuListQuery,
  MenuAllergyCheckInput,
  MenuIngredientKind,
  MenuAcademicCalendarQuery,
  MenuWeekScheduleQuery,
} from "./menu.request.dto";

type Tx = Prisma.TransactionClient;

export { avoidanceCovers };

/** Cặp (dị ứng của lớp, nguyên liệu của bữa) khớp nhau theo tên (không cần trùng 100%). */
export function matchClassAllergies<
  T extends { IngredientEntry: { Ingredient: { name: string } } },
>(rows: T[], ingredients: { id: string; name: string }[]) {
  return rows.flatMap((row) =>
    ingredients
      .filter((ingredient) =>
        allergenMatches(row.IngredientEntry.Ingredient.name, ingredient.name),
      )
      .map((ingredient) => ({ row, ingredient })),
  );
}

/**
 * Số học sinh bị ảnh hưởng theo lớp: mỗi nhóm dị ứng (classId + groupNo) tính một lần, dù nhóm
 * khớp nhiều nguyên liệu. Ví dụ nhóm A: 1, nhóm (A, B): 1 cùng gặp A -> 2 học sinh.
 */
export function affectedStudentsByClass<
  T extends {
    classId: string;
    groupNo: number;
    affectedCount: number;
    Class: { name: string };
  },
>(rows: T[]) {
  const groups = new Map<string, T>();
  for (const row of rows) groups.set(`${row.classId}|${row.groupNo}`, row);
  const byClass = new Map<
    string,
    { classId: string; className: string; count: number }
  >();
  for (const row of groups.values()) {
    const item = byClass.get(row.classId) ?? {
      classId: row.classId,
      className: row.Class.name,
      count: 0,
    };
    item.count += row.affectedCount;
    byClass.set(row.classId, item);
  }
  return [...byClass.values()];
}

export async function reviewMenuAllergies(
  tx: Tx,
  days: ReturnType<typeof menuCategoryDto>["menuDays"],
  schoolId: string,
  allergiesByMenu = new Map<
    string,
    Awaited<ReturnType<typeof repository.classAllergies>>
  >(),
  menuId?: string,
): Promise<MenuCreationAllergyReportDTO> {
  const allergyChecks: MenuCreationAllergyReportDTO["allergyChecks"] = [];
  for (const day of days) {
    const mealTypes = [
      ...new Set(day.menuDayDishes.map((row) => row.mealType)),
    ];
    if (!mealTypes.length) continue;
    const scopeKey = menuId || day.weeklyMenuId || day.id;
    let classAllergies = allergiesByMenu.get(scopeKey);
    if (!classAllergies) {
      classAllergies = await repository.classAllergies(tx, schoolId, day.id);
      allergiesByMenu.set(scopeKey, classAllergies);
    }
    for (const mealType of mealTypes) {
      const names = new Map<string, string>();
      for (const dish of day.menuDayDishes.filter(
        (d) => d.mealType === mealType,
      ))
        for (const line of dish.ingredients)
          names.set(line.ingredientId, line.ingredient.name);
      for (const line of day.mealSeasonings.filter(
        (s) => s.mealType === mealType,
      ))
        names.set(
          line.ingredientEntry.ingredientId,
          line.ingredientEntry.Ingredient.name,
        );
      const pairs = matchClassAllergies(
        classAllergies,
        [...names].map(([id, name]) => ({ id, name })),
      );
      // Một xung đột = một dị ứng (theo nguyên liệu khai báo) gặp một nguyên liệu của bữa.
      const conflicts = [
        ...new Set(
          pairs.map((p) => `${p.row.ingredientEntryId}|${p.ingredient.id}`),
        ),
      ].map((key) => {
        const matched = pairs.filter(
          (p) => `${p.row.ingredientEntryId}|${p.ingredient.id}` === key,
        );
        const matches = matched.map((p) => p.row);
        const entryId = matches[0].ingredientEntryId;
        const ingredient = matched[0].ingredient;
        return {
          ingredientId: ingredient.id,
          ingredientEntryId: entryId,
          ingredientName: ingredient.name,
          // Nhóm suất riêng chỉ "che" được xung đột khi chính các món của nhóm không còn chứa nguyên liệu đó
          // (kể cả món thay thế có nguyên liệu trùng tên với dị ứng).
          coveredBySeparateGroup: day.portionGroups.some(
            (group) =>
              group.mealType === mealType &&
              !group.isDefault &&
              avoidanceCovers(
                group.avoidances,
                {
                  ingredientEntryId: entryId,
                  allergenName: matches[0].IngredientEntry.Ingredient.name,
                },
                ingredient.name,
              ) &&
              !group.dishes.some(({ dishId }) =>
                day.menuDayDishes.some(
                  (dish) =>
                    dish.dishId === dishId &&
                    dish.mealType === mealType &&
                    dish.ingredients.some(
                      (line) =>
                        line.ingredientId === ingredient.id ||
                        allergenMatches(
                          matches[0].IngredientEntry.Ingredient.name,
                          line.ingredient.name,
                        ),
                    ),
                ),
              ),
          ),
          affectedClasses: affectedStudentsByClass(matches),
        };
      });
      allergyChecks.push({
        menuDayId: day.id,
        menuDate: day.menuDate.toISOString().slice(0, 10),
        mealType,
        hasConflict: conflicts.length > 0,
        hasUnresolvedConflicts: conflicts.some(
          (c) => !c.coveredBySeparateGroup,
        ),
        conflicts,
      });
    }
  }
  return {
    hasUnresolvedAllergies: allergyChecks.some(
      (check) => check.hasUnresolvedConflicts,
    ),
    allergyChecks,
  };
}

function schoolScope(principal: AuthPrincipal) {
  assertPermission(principal, "menu.view");

  if (principal.orgType !== "SCHOOL" || !principal.schoolId)
    throw new HttpError(403, "Chức năng chỉ dành cho tài khoản trường.");

  return principal.schoolId;
}

async function mealDay(tx: Tx, meal: MenuMeal, schoolId: string) {
  const day = await repository.mealDay(tx, meal, schoolId);

  if (!day || !day.menuDayDishes.length)
    throw new HttpError(404, "Không có bữa này trong thực đơn của trường");

  if (day.menuDayDishes.some((row) => row.Dish.schoolId !== schoolId))
    throw new HttpError(409, "Món không thuộc trường của thực đơn");

  return day;
}

async function schoolMealIds(tx: Tx, schoolId: string) {
  const rows = await repository.schoolMealIds(tx, schoolId);
  return new Map(rows.map(({ code, id }) => [code, id]));
}

function mealForWrite(code: string, ids: ReadonlyMap<string, string>) {
  return schoolMealForWrite(ids.get(code));
}

function menuIngredientValidationCache() {
  return {
    schoolMealIds: undefined as Map<string, string> | undefined,
    units: new Set<string>(),
    ingredients: new Map<
      string,
      Awaited<ReturnType<typeof repository.linkedIngredients>>
    >(),
    seasonings: new Map<
      string,
      Awaited<ReturnType<typeof repository.activeSeasoningEntries>>
    >(),
    classAllergies: new Map<
      string,
      Awaited<ReturnType<typeof repository.classAllergies>>
    >(),
    academicYears: null as Awaited<
      ReturnType<typeof repository.academicYears>
    > | null,
    schoolMeals: undefined as
      Awaited<ReturnType<typeof repository.schoolMealsForMenu>> | undefined,
    schoolGrades: new Map<
      string,
      Awaited<ReturnType<typeof repository.schoolGrades>>
    >(),
    revisionCounts: new Map<string, number>(),
  };
}

async function validateIngredientSources(
  tx: Tx,

  input: Pick<MenuStandardsInput, "dishes" | "seasonings">,

  schoolId: string,
  menuDayId?: string,
  mealType?: string,
  cache = menuIngredientValidationCache(),
  existingNorms?: Awaited<ReturnType<typeof repository.existingUnitNorms>>,
) {
  const previous =
    existingNorms ??
    (menuDayId
      ? await repository.existingUnitNorms(tx, schoolId, menuDayId, mealType)
      : { ingredients: [], seasonings: [] });
  const resolveUnit = async (unit: string, allowInactive: boolean) => {
    const key = JSON.stringify([unit, allowInactive]);
    if (cache.units.has(key)) return;
    await resolveMeasurementUnit(tx, unit, allowInactive);
    cache.units.add(key);
    if (!allowInactive) cache.units.add(JSON.stringify([unit, true]));
  };
  for (const dish of input.dishes)
    for (const row of dish.ingredients)
      await resolveUnit(
        row.unit,
        previous.ingredients.some(
          (old) =>
            old.dishId === dish.dishId &&
            old.ingredientId === row.ingredientId &&
            old.unit === row.unit,
        ),
      );
  for (const row of input.seasonings)
    await resolveUnit(
      row.unit,
      previous.seasonings.some(
        (old) =>
          old.ingredientEntryId === row.ingredientEntryId &&
          old.unit === row.unit,
      ),
    );
  const ingredientIds = [
    ...new Set(
      input.dishes.flatMap((dish) =>
        dish.ingredients.map((row) => row.ingredientId),
      ),
    ),
  ];

  const ingredientKey = [...ingredientIds].sort().join(",");
  let catalog = cache.ingredients.get(ingredientKey);
  if (!catalog) {
    catalog = await repository.linkedIngredients(tx, ingredientIds, schoolId);
    cache.ingredients.set(ingredientKey, catalog);
  }

  if (catalog.length !== ingredientIds.length)
    throw new HttpError(
      422,

      "Chọn nguyên liệu của nhà cung cấp đang hợp tác.",
    );

  const seasoningIds = input.seasonings.map((row) => row.ingredientEntryId);
  const seasoningKey = [...new Set(seasoningIds)].sort().join(",");
  let entries = cache.seasonings.get(seasoningKey);
  if (!entries) {
    entries = await repository.activeSeasoningEntries(
      tx,
      seasoningIds,
      schoolId,
    );
    cache.seasonings.set(seasoningKey, entries);
  }

  const validIds = new Set(entries.map((entry) => entry.id));
  const invalid = [
    ...new Set(
      input.seasonings
        .map((row) => row.ingredientEntryId)
        .filter((entryId) => !validIds.has(entryId)),
    ),
  ];
  if (invalid.length) {
    // Ghi rõ tên để biết sửa công thức món nào (vd. hàng tươi bị khai là gia vị).
    const names = await repository.ingredientEntryNames(tx, invalid, schoolId);
    throw new HttpError(
      422,
      `Gia vị không thuộc đồ lưu kho loại Gia vị${names.length ? `: ${shortList(names)}` : ""}`,
    );
  }

  for (const dish of input.dishes)
    for (const row of dish.ingredients)
      convertQuantity(
        new Prisma.Decimal(row.quantityPerPortion),

        row.unit,

        catalog.find((i) => i.id === row.ingredientId)!.defaultUnit,
      );

  for (const row of input.seasonings)
    convertQuantity(
      new Prisma.Decimal(row.quantityPerPortion),

      row.unit,

      entries.find((e) => e.id === row.ingredientEntryId)!.Ingredient
        .defaultUnit,
    );
}

function createIngredientOperations(
  connect: () => Promise<PrismaClient> = getPrisma,
) {
  return {
    async getPortionGroups(meal: MenuMeal, principal: AuthPrincipal) {
      const schoolId = schoolScope(principal),
        db = await connect();

      await mealDay(db, meal, schoolId);

      return {
        ...meal,

        groups: (await repository.portionGroups(db, meal)).map(withMealCode),
      };
    },

    async savePortionGroups(
      meal: MenuMeal,

      input: MenuPortionGroupsInput,

      principal: AuthPrincipal,
    ) {
      return schoolTransaction(
        await connect(),

        principal,

        "menu.update",

        async (tx, _actor, schoolId) => {
          const write = {
            menuDayId: meal.menuDayId,
            ...mealForWrite(meal.mealType, await schoolMealIds(tx, schoolId)),
          };
          const day = await mealDay(tx, meal, schoolId);

          const editable = canEditMenuDay(
            day.approvalStatus,
            day.WeeklyMenu.status,
          );

          if (
            !editable ||
            (await repository.mealBatchCount(tx, meal)) ||
            (await repository.mealSeasoningLotCount(tx, meal)) ||
            (await repository.dailyGroupCount(tx, meal))
          )
            throw new HttpError(
              409,

              "Thực đơn đã gửi duyệt hoặc đã dùng, không sửa được.",
            );

          const old = await repository.portionGroupIds(tx, meal);

          if (input.groups.some((g) => g.id && !old.some((o) => o.id === g.id)))
            throw new HttpError(404, "Nhóm suất không thuộc bữa của trường");

          const expected = new Set(day.menuDayDishes.map((d) => d.dishId));

          if (
            input.groups.length &&
            (input.groups.some((g) =>
              g.dishIds.some((id) => !expected.has(id)),
            ) ||
              [...expected].some(
                (id) => !input.groups.some((g) => g.dishIds.includes(id)),
              ))
          )
            throw new HttpError(
              422,

              "Chọn đủ món cho từng nhóm suất.",
            );

          const avoided = [
            ...new Set(
              input.groups.flatMap((g) => g.avoidedIngredientEntryIds),
            ),
          ];

          if (
            (await repository.activeAvoidanceCount(tx, avoided, schoolId)) !==
            avoided.length
          )
            throw new HttpError(
              422,

              "Nguyên liệu cần tránh phải thuộc danh mục trường",
            );

          await repository.clearDefaultGroups(tx, meal);

          await repository.removeObsoleteGroups(tx, meal, input.groups);

          for (const group of input.groups) {
            const data = {
              ...write,

              name: group.name,

              isDefault: group.isDefault,
            };

            const saved = group.id
              ? await repository.updateGroup(tx, group.id, data)
              : await repository.createGroup(tx, data);

            await repository.clearGroupDishes(tx, saved.id);

            await repository.clearGroupAvoidances(tx, saved.id);

            await repository.insertGroupDishes(
              tx,
              write,
              saved.id,
              group.dishIds,
            );

            if (group.avoidedIngredientEntryIds.length)
              await repository.insertGroupAvoidances(
                tx,
                saved.id,
                group.avoidedIngredientEntryIds,
              );
          }

          await assertPortionGroupSafety(tx, meal, schoolId);
          await repository.resetForEditing(tx, day.weeklyMenuId);

          return {
            ...meal,

            groups: (await repository.savedPortionGroups(tx, meal)).map(
              withMealCode,
            ),
          };
        },
      );
    },

    async allergyCheck(input: MenuAllergyCheckInput, principal: AuthPrincipal) {
      const { ingredientIds, gradeIds = [] } = input;
      const schoolId = schoolScope(principal);

      assertPermission(principal, "class_allergy.view");

      const db = await connect();

      return db.$transaction(
        async (tx) => {
          if (
            gradeIds.length &&
            (await repository.schoolGrades(tx, schoolId, gradeIds)).length !==
              gradeIds.length
          )
            throw new HttpError(422, "Khối phải thuộc trường đang làm việc");
          const ingredients = await repository.allergyIngredients(
            tx,
            ingredientIds,
            schoolId,
          );

          if (ingredients.length !== ingredientIds.length)
            throw new HttpError(
              422,

              "Chọn nguyên liệu của nhà cung cấp đang hợp tác.",
            );

          // Chỉ giữ dị ứng khớp TÊN với ít nhất một nguyên liệu đang kiểm tra.
          const allergies = (
            await repository.classAllergies(tx, schoolId, undefined, gradeIds)
          ).filter((a) =>
            ingredients.some((i) =>
              allergenMatches(a.IngredientEntry.Ingredient.name, i.name),
            ),
          );

          const conflicts = ingredients

            .map((i) => {
              const rows = allergies.filter((a) =>
                allergenMatches(a.IngredientEntry.Ingredient.name, i.name),
              );

              const affectedClasses = affectedStudentsByClass(rows);
              return {
                ingredientId: i.id,

                ingredientName: i.name,

                allergen: null,

                allergenDataAvailable: false,

                affectedStudentsCount: affectedClasses.reduce(
                  (n, c) => n + c.count,
                  0,
                ),

                affectedClasses,
              };
            })

            .filter((i) => i.affectedStudentsCount > 0);

          // Nhóm dị ứng đã gộp học sinh dị ứng nhiều nguyên liệu: tổng theo nhóm là con số chính xác.
          const minimum = affectedStudentsByClass(allergies).reduce(
              (n, c) => n + c.count,
              0,
            ),
            maximum = minimum;

          return {
            hasConflict: conflicts.length > 0,

            totalAffectedStudents: minimum === maximum ? minimum : null,

            totalAffectedStudentsBounds: { minimum, maximum },

            countingMethod: "CLASS_INGREDIENT_AGGREGATE",

            requiresIndividualDeduplication: minimum !== maximum,

            conflicts,

            requiresMenuAdjustment: conflicts.length > 0,
          };
        },

        { isolationLevel: "RepeatableRead" },
      );
    },

    async getIngredients(meal: MenuMeal, principal: AuthPrincipal) {
      const schoolId = schoolScope(principal),
        db = await connect();

      return db.$transaction(
        async (tx) => {
          const day = await mealDay(tx, meal, schoolId);

          const ingredients = await repository.mealIngredients(tx, meal);

          const seasonings = await repository.mealSeasonings(tx, meal);

          const allocations = await repository.mealSeasoningLots(tx, meal);

          return {
            ...meal,

            approvalStatus: day.approvalStatus,

            missingDishIds: day.menuDayDishes

              .filter(
                (dish) =>
                  !ingredients.some((row) => row.dishId === dish.dishId),
              )

              .map((dish) => dish.dishId),

            ingredients: ingredients.map((row) => ({
              ...withMealCode(row),

              quantityPerPortion: row.quantityPerPortion.toString(),
            })),

            seasonings: seasonings.map((row) => ({
              ...withMealCode(row),

              quantityPerPortion: row.quantityPerPortion.toString(),
            })),

            seasoningLots: allocations.map((row) => ({
              ...withMealCode(row),

              quantityUsed: row.quantityUsed.toString(),
            })),
          };
        },

        { isolationLevel: "RepeatableRead" },
      );
    },

    async saveIngredients(
      meal: MenuMeal,

      input: MenuStandardsInput,

      principal: AuthPrincipal,
    ) {
      const db = await connect();

      return schoolTransaction(
        db,

        principal,

        "menu.update",

        async (tx, _actor, schoolId) => {
          const write = {
            menuDayId: meal.menuDayId,
            ...mealForWrite(meal.mealType, await schoolMealIds(tx, schoolId)),
          };
          const day = await mealDay(tx, meal, schoolId);

          const editable = canEditMenuDay(
            day.approvalStatus,
            day.WeeklyMenu.status,
          );

          if (
            !editable ||
            (await repository.mealBatchCount(tx, meal)) ||
            (await repository.mealSeasoningLotCount(tx, meal))
          )
            throw new HttpError(
              409,

              "Thực đơn đã gửi duyệt hoặc đã dùng, không sửa được.",
            );

          const expected = new Set(
            day.menuDayDishes.map((dish) => dish.dishId),
          );

          if (
            expected.size !== input.dishes.length ||
            input.dishes.some((dish) => !expected.has(dish.dishId)) ||
            day.menuDayDishes.some((dish) => dish.Dish.status !== "ACTIVE")
          )
            throw new HttpError(
              400,

              "Phải khai báo đúng các món đang hoạt động trong bữa",
            );

          await validateIngredientSources(
            tx,
            input,
            schoolId,
            meal.menuDayId,
            meal.mealType,
          );

          await repository.deleteMealIngredients(tx, meal);

          await repository.deleteMealSeasonings(tx, meal);

          await repository.insertMealIngredients(tx, write, input);

          if (input.seasonings.length)
            await repository.insertMealSeasonings(tx, write, input.seasonings);

          await assertPortionGroupSafety(tx, meal, schoolId);

          const updated = await repository.touchMenuDay(tx, meal.menuDayId);
          await repository.resetForEditing(tx, day.weeklyMenuId);

          return {
            ...meal,

            message:
              "Đã lưu định mức nguyên liệu món và gia vị bữa ăn thành công",

            updatedAt: updated.updatedAt,

            dishes: input.dishes,

            seasonings: input.seasonings,
          };
        },
      );
    },

    async getIngredientOptions(
      kind: MenuIngredientKind,

      query: MenuListQuery,

      principal: AuthPrincipal,
    ) {
      const schoolId = schoolScope(principal),
        db = await connect();

      return db.$transaction(
        async (tx) => {
          if (kind === "main") {
            const rows = await repository.mainIngredientOptions(
              tx,
              schoolId,
              query,
            );

            return {
              items: rows.map(({ Supplier, ingredientCategory, ...i }) => ({
                category: ingredientCategory?.categoryName ?? null,

                ...i,

                supplierName: Supplier.name,

                allergen: null,

                allergenDataAvailable: false,
              })),

              pagination: {
                ...query,

                totalItems: await repository.mainIngredientCount(tx, schoolId),
              },
            };
          }

          const rows = await repository.seasoningOptions(tx, schoolId, query);

          return {
            items: rows.map(
              ({
                Ingredient: { ingredientCategory, ...ingredient },

                ...i
              }) => ({
                ...i,

                ...ingredient,

                category: ingredientCategory?.categoryName ?? null,
              }),
            ),

            pagination: {
              ...query,

              totalItems: await repository.seasoningOptionCount(tx, schoolId),
            },
          };
        },

        { isolationLevel: "RepeatableRead" },
      );
    },

    async getRequirements(meal: MenuMeal, principal: AuthPrincipal) {
      const schoolId = schoolScope(principal),
        db = await connect();

      return db.$transaction(
        async (tx) => {
          const day = await mealDay(tx, meal, schoolId);
          const kitchenMeal = {
            ...meal,
            mealType: meal.mealType,
          };

          const demand = await readMealPortionDemand(
            tx,

            kitchenMeal,

            schoolId,

            day.menuDate,
          );

          const portions = demand.totalPortions;
          const missingClasses = await kitchenRepository.unfinalizedClasses(
            tx,
            kitchenMeal,
            schoolId,
            day.menuDate,
          );

          const main = await repository.recipeRequirements(tx, meal);

          const spices = await repository.seasoningRequirements(tx, meal);

          if (spices.some((s) => s.ingredientEntry.schoolId !== schoolId))
            throw new HttpError(409, "Gia vị nằm ngoài phạm vi trường");

          // Gia vị của bữa là gia vị dùng chung: không tính thêm phần gia vị trong công thức từng món
          const sharedSeasoningIngredientIds = new Set(
            spices.map((row) => row.ingredientEntry.Ingredient.id),
          );

          const groups = new Map<
            string,
            {
              ingredientId: string;

              name: string;

              unit: string;

              required: Prisma.Decimal;
            }
          >();

          const entries = await repository.ingredientStockEntries(
            tx,
            schoolId,
            [
              ...new Set([
                ...main.map((row) => row.ingredient.id),
                ...spices.map((row) => row.ingredientEntry.Ingredient.id),
              ]),
            ],
          );

          const wasteRates = new Map(
            entries.map((e) => [e.ingredientId, directUseWasteRate(e)]),
          );

          const lines = [
            ...main
              .filter(
                (row) => !sharedSeasoningIngredientIds.has(row.ingredient.id),
              )
              .map((row) => ({
                ingredient: row.ingredient,

                // Định lượng món là thành phẩm; nhu cầu kho là lượng sống. Gia vị chung giữ 1-1.
                quantity: grossFromNet(
                  row.quantityPerPortion,
                  wasteRates.get(row.ingredient.id) ?? 0,
                ),

                portions: demand.dishPortions.get(row.dishId) ?? 0,

                unit: row.unit,
              })),

            ...spices.map((row) => ({
              ingredient: row.ingredientEntry.Ingredient,

              quantity: row.quantityPerPortion,

              portions,

              unit: row.unit,
            })),
          ];

          for (const line of lines) {
            const i = line.ingredient;

            const group = groups.get(i.id) ?? {
              ingredientId: i.id,

              name: i.name,

              unit: i.defaultUnit,

              required: new Prisma.Decimal(0),
            };

            group.required = group.required.add(
              convertQuantity(
                line.quantity.mul(line.portions),

                line.unit,

                group.unit,
              ),
            );

            groups.set(i.id, group);
          }

          const stock = await readPlanningStock(
            tx,

            schoolId,

            day.menuDate,

            entries.map((e) => e.id),
          );

          const ownDish = await repository.batchAssignments(tx, meal);

          const ownSpice = await repository.seasoningAssignments(tx, meal);

          const items = [...groups.values()].map((group) => {
            const ids = new Set(
              entries

                .filter((e) => e.ingredientId === group.ingredientId)

                .map((e) => e.id),
            );

            const lots = stock.filter((lot) => ids.has(lot.ingredientEntryId));

            const onHand = lots.reduce(
              (sum, lot) =>
                sum.add(
                  convertQuantity(
                    new Prisma.Decimal(lot.availableQuantity),

                    lot.unit,

                    group.unit,
                  ),
                ),

              new Prisma.Decimal(0),
            );

            const reserved = lots.reduce(
              (sum, lot) =>
                sum.add(
                  convertQuantity(
                    new Prisma.Decimal(lot.reservedQuantity),

                    lot.unit,

                    group.unit,
                  ),
                ),

              new Prisma.Decimal(0),
            );

            const eligible = new Set(lots.map((lot) => lot.id));

            let held = new Prisma.Decimal(0),
              used = new Prisma.Decimal(0);

            for (const row of ownDish) {
              const entryId =
                row.IngredientLot.DeliveryItem.ingredientEntryId ??
                row.IngredientLot.DeliveryItem.SupplyRequestItem
                  ?.ingredientEntryId;
              if (entryId && ids.has(entryId)) {
                // Lô nấu chung nhiều thực đơn: chỉ tính phần của thực đơn này theo suất dòng nối.
                const links = row.CookingBatchDish?.menuDishes ?? [];
                const own = links.find(
                  (link) => link.menuDayId === meal.menuDayId,
                );
                const total = links.reduce(
                  (sum, link) => sum.add(link.plannedPortions),
                  new Prisma.Decimal(0),
                );
                const amount = convertQuantity(
                  links.length > 1 && own && total.gt(0)
                    ? row.quantityUsed.mul(own.plannedPortions).div(total)
                    : row.quantityUsed,

                  row.unit,

                  group.unit,
                );

                if (row.CookingBatch.status === "COMPLETED")
                  used = used.add(amount);
                else if (eligible.has(row.ingredientLotId))
                  held = held.add(amount);
              }
            }

            for (const row of ownSpice)
              if (ids.has(row.ingredientEntryId)) {
                const amount = convertQuantity(
                  row.quantityUsed,

                  row.unit,

                  group.unit,
                );

                if (row.usedAt) used = used.add(amount);
                else if (eligible.has(row.ingredientLotId))
                  held = held.add(amount);
              }

            const free = Prisma.Decimal.max(0, onHand.sub(reserved));

            const remaining = Prisma.Decimal.max(
              0,

              group.required.sub(held).sub(used),
            );

            return {
              ingredientId: group.ingredientId,

              name: group.name,

              unit: group.unit,

              requiredQuantity: group.required.toString(),

              onHandQuantity: onHand.toString(),

              reservedQuantity: reserved.toString(),

              availableQuantity: free.toString(),

              assignedToMealQuantity: held.toString(),

              consumedForMealQuantity: used.toString(),

              shortageQuantity: Prisma.Decimal.max(
                0,

                remaining.sub(free),
              ).toString(),

              stockInconsistent: reserved.gt(onHand),
            };
          });

          return {
            ...meal,

            portions,

            portionsFinalized: portions > 0 && missingClasses.length === 0,

            unfinalizedClasses: missingClasses,

            dishPortions: Object.fromEntries(demand.dishPortions),

            missingDishIds: day.menuDayDishes

              .filter((d) => !main.some((i) => i.dishId === d.dishId))

              .map((d) => d.dishId),

            items,
          };
        },

        { isolationLevel: "RepeatableRead", timeout: 20000 },
      );
    },
  };
}

/* ========================================================

   CÁC HÀM TIỆN ÍCH XỬ LÝ TUẦN & THỨ BÁN TRÚ (T2 - T6)
   Được chuẩn hóa tại src/utils/date-time.ts và re-export tại đây

   ======================================================== */

export {
  getSchoolMonday,
  getSchoolWeekSchedule,
  calculateAcademicWeekNumber,
  SCHOOL_DAY_LABELS,
} from "../../utils/date-time";
import {
  getSchoolMonday,
  getSchoolWeekSchedule,
  calculateAcademicWeekNumber,
  SCHOOL_DAY_LABELS,
} from "../../utils/date-time";

// School weeks are elapsed Monday-based weeks from the configured start date.
// Holidays do not renumber weeks, and the number is never persisted.
function mapAcademicYear(
  row: Awaited<ReturnType<typeof repository.academicYears>>[number],
  today: string,
): MenuAcademicYearDTO {
  const startDate = row.startDate.toISOString().slice(0, 10);
  const endDate = row.endDate.toISOString().slice(0, 10);
  const monday = getSchoolMonday(row.startDate);
  const todayMonday = getSchoolMonday(new Date(today))
    .toISOString()
    .slice(0, 10);
  const weeks: AcademicWeekDTO[] = [];
  const dayLabel = (date: string) =>
    `${date.slice(8, 10)}/${date.slice(5, 7)}/${date.slice(0, 4)}`;
  while (monday <= row.endDate) {
    const schedule = getSchoolWeekSchedule(monday);
    const weekNumber = weeks.length + 1;
    const weekLabel = `Tuần ${weekNumber}`;
    weeks.push({
      weekNumber,
      weekLabel,
      label: `${weekLabel} (${dayLabel(schedule.weekStartDate)} – ${dayLabel(schedule.weekEndDate)})`,
      weekStartDate: schedule.weekStartDate,
      weekEndDate: schedule.weekEndDate,
      isCurrentWeek: schedule.weekStartDate === todayMonday,
    });
    monday.setUTCDate(monday.getUTCDate() + 7);
  }
  const holidays = expandMenuHolidays(row.holidays, startDate, endDate);
  return {
    id: row.id,
    academicYear: row.academicYear,
    label: `Năm học ${row.academicYear}`,
    startDate,
    endDate,
    isCurrent: startDate <= today && today <= endDate,
    holidays,
    weeks,
  };
}

function schoolToday() {
  return new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export { expandMenuHolidays } from "../../utils/menu-week";
export { canEditMenuDay };

export function assertMenuWeekEditable(
  status: string,
  approvedMessage: string,
) {
  if (status === "PENDING_APPROVAL")
    throw new HttpError(409, "Thực đơn đang chờ duyệt, không sửa được.");
  if (!(EDITABLE_MENU_STATUSES as readonly string[]).includes(status))
    throw new HttpError(409, approvedMessage);
}

function withMealCode<T extends MealCodeSource>(row: T) {
  const { schoolMeal, ...fields } = row;
  return {
    ...fields,
    mealType: mealCodeOf({ schoolMeal }),
  };
}

function menuDayMeals<
  Dish extends MealCodeSource,
  Seasoning extends MealCodeSource,
  PortionGroup extends MealCodeSource,
>(
  day: {
    menuDayDishes: Dish[];
    mealSeasonings: Seasoning[];
    portionGroups: PortionGroup[];
  },
  names: ReadonlyMap<string, string>,
) {
  const menuDayDishes = day.menuDayDishes.map(withMealCode);
  const mealSeasonings = day.mealSeasonings.map(withMealCode);
  const portionGroups = day.portionGroups.map(withMealCode);
  const meals: MenuMealDTO<
    (typeof menuDayDishes)[number],
    (typeof mealSeasonings)[number],
    (typeof portionGroups)[number]
  >[] = [
    ...new Set(
      [...menuDayDishes, ...mealSeasonings].map((row) => row.mealType),
    ),
  ]
    .sort((a, b) => a.localeCompare(b))
    .map((mealType) => ({
      mealType,
      mealName: names.get(mealType) ?? null,
      dishes: menuDayDishes.filter((row) => row.mealType === mealType),
      seasonings: mealSeasonings.filter((row) => row.mealType === mealType),
      portionGroups: portionGroups.filter((row) => row.mealType === mealType),
    }));
  return { menuDayDishes, mealSeasonings, portionGroups, meals };
}

function menuMealNames(school: MenuDetailRow["School"] | undefined) {
  return new Map(school?.schoolMeals.map(({ code, name }) => [code, name]));
}

function menuListDto({ School, optionalMeals, ...menu }: MenuListRow) {
  const names = menuMealNames(School);
  return {
    ...menu,
    optionalMealIds: optionalMeals.map((meal) => meal.schoolMealId),
    menuDays: menu.menuDays.map((day) => ({
      ...day,
      ...menuDayMeals(
        {
          ...day,
          menuDayDishes: day.menuDayDishes.map((dish) => ({
            ...dish,
            ingredients: dish.ingredients.map(withMealCode),
          })),
        },
        names,
      ),
    })),
  };
}

function menuCategoryDto({ School, optionalMeals, ...menu }: MenuDetailRow) {
  const names = menuMealNames(School);
  return {
    ...menu,
    optionalMealIds: optionalMeals.map((meal) => meal.schoolMealId),

    menuDays: menu.menuDays.map((day) => ({
      ...day,
      canEdit: canEditMenuDay(day.approvalStatus, menu.status),

      ...menuDayMeals(
        {
          ...day,
          menuDayDishes: day.menuDayDishes.map((dish) => ({
            ...dish,

            Dish: {
              ...dish.Dish,
              category: dish.Dish.categoryId,
              categoryLabel: dish.Dish.schoolCategory?.name ?? null,
            },

            ingredients: dish.ingredients.map((row) => {
              const { ingredientCategory, ...ingredient } = row.ingredient;

              return {
                ...withMealCode(row),

                ingredient: {
                  ...ingredient,

                  category: ingredientCategory?.categoryName ?? null,
                },
              };
            }),
          })),
        },
        names,
      ),
    })),
  };
}

function gradeBatchWrite(
  input: MenuWrite,
  existing: MenuDetailRow | null,
): MenuWrite {
  const result = structuredClone(input);
  for (const day of result.days) {
    const stored = existing?.menuDays.find(
      (row) => +row.menuDate === +day.menuDate,
    );
    for (const meal of day.meals) {
      const dishes =
        stored?.menuDayDishes.filter(
          (row) => mealCodeOf(row) === meal.mealType,
        ) ?? [];
      const sameDishes =
        JSON.stringify(meal.dishes.map((row) => row.dishId).sort()) ===
        JSON.stringify(dishes.map((row) => row.dishId).sort());
      if (!meal.useDishRecipes && stored && sameDishes) {
        meal.dishes = dishes.map((row) => ({
          dishId: row.dishId,
          name: undefined,
          ingredients: row.ingredients.map((line) => ({
            ingredientId: line.ingredientId,
            quantityPerPortion: line.quantityPerPortion.toString(),
            unit: line.unit,
          })),
        }));
        meal.seasonings = stored.mealSeasonings
          .filter((row) => mealCodeOf(row) === meal.mealType)
          .map((line) => ({
            ingredientEntryId: line.ingredientEntryId,
            quantityPerPortion: line.quantityPerPortion.toString(),
            unit: line.unit,
          }));
      } else {
        meal.useDishRecipes = true;
        meal.dishes = meal.dishes.map((row) => ({ ...row, ingredients: [] }));
        meal.seasonings = [];
      }
      for (const group of meal.portionGroups ?? []) {
        const shape = (dishIds: string[], avoidedIds: string[]) =>
          JSON.stringify([[...dishIds].sort(), [...avoidedIds].sort()]);
        const match = stored?.portionGroups.find(
          (row) =>
            mealCodeOf(row) === meal.mealType &&
            row.name === group.name &&
            row.isDefault === group.isDefault &&
            shape(
              row.dishes.map((dish) => dish.dishId),
              row.avoidances.map((line) => line.ingredientEntryId),
            ) === shape(group.dishIds, group.avoidedIngredientEntryIds),
        );
        group.id = match?.id;
      }
    }
  }
  return result;
}

function retainedMenuMeals(
  day:
    | MenuDetailRow["menuDays"][number]
    | ReturnType<typeof menuCategoryDto>["menuDays"][number],
  replacedCodes: ReadonlySet<string>,
): MenuWrite["days"][number]["meals"] {
  const codeOf = (row: MealCodeSource | { mealType: string }) =>
    "mealType" in row ? row.mealType : mealCodeOf(row);
  const codes = new Set([
    ...day.menuDayDishes.map(codeOf),
    ...day.mealSeasonings.map(codeOf),
  ]);
  return [...codes]
    .filter((code) => !replacedCodes.has(code))
    .map((mealType) => ({
      mealType,
      dishes: day.menuDayDishes
        .filter((row) => codeOf(row) === mealType)
        .map((row) => ({
          dishId: row.dishId,
          name: undefined,
          ingredients: row.ingredients.map((line) => ({
            ingredientId: line.ingredientId,
            quantityPerPortion: line.quantityPerPortion.toString(),
            unit: line.unit,
          })),
        })),
      seasonings: day.mealSeasonings
        .filter((row) => codeOf(row) === mealType)
        .map((line) => ({
          ingredientEntryId: line.ingredientEntryId,
          quantityPerPortion: line.quantityPerPortion.toString(),
          unit: line.unit,
        })),
    }));
}

function retainedMenuDays(
  stored:
    MenuDetailRow["menuDays"] | ReturnType<typeof menuCategoryDto>["menuDays"],
  incoming: MenuWrite["days"],
  removedCodes: ReadonlySet<string>,
): MenuWrite["days"] {
  const incomingDates = new Set(incoming.map((day) => +day.menuDate));
  return stored
    .filter((day) => !incomingDates.has(+day.menuDate))
    .map((day) => ({
      menuDate: day.menuDate,
      note: day.note,
      meals: retainedMenuMeals(day, removedCodes),
    }));
}

function withoutRemovedMeals(
  days: MenuWrite["days"],
  removedCodes: ReadonlySet<string>,
): MenuWrite["days"] {
  if (!removedCodes.size) return days;
  return days.map((day) => ({
    ...day,
    meals: day.meals.filter((meal) => !removedCodes.has(meal.mealType)),
  }));
}

class MenuScopeConflictError extends HttpError {
  constructor(message: string) {
    super(409, message);
  }
}

function createMenuOperations(
  connect: () => Promise<PrismaClient>,
  today: () => string = schoolToday,
  notifier: typeof queueMenuSubmissions | null = null,
) {
  async function owned(tx: Tx, id: string, schoolId: string) {
    const menu = await repository.ownedMenu(tx, id, schoolId);

    if (!menu) throw new HttpError(404, "Không tìm thấy thực đơn của trường");

    return menuCategoryDto(menu);
  }

  async function cachedSchoolMeals(
    tx: Tx,
    schoolId: string,
    validationCache: ReturnType<typeof menuIngredientValidationCache>,
  ) {
    return (validationCache.schoolMeals ??= await repository.schoolMealsForMenu(
      tx,
      schoolId,
    ));
  }

  async function cachedSchoolMealIds(
    tx: Tx,
    schoolId: string,
    validationCache: ReturnType<typeof menuIngredientValidationCache>,
  ) {
    return (validationCache.schoolMealIds ??= new Map(
      (await cachedSchoolMeals(tx, schoolId, validationCache)).map(
        ({ code, id }) => [code, id],
      ),
    ));
  }

  async function prepareOptionalMeals(
    tx: Tx,
    schoolId: string,
    requestedIds: MenuWrite["optionalMealIds"],
    menu?: ReturnType<typeof menuCategoryDto>,
    validationCache = menuIngredientValidationCache(),
  ) {
    const schoolMeals = await cachedSchoolMeals(tx, schoolId, validationCache);
    const previousIds = menu?.optionalMealIds ?? [];
    const defaultIds = schoolMeals
      .filter((meal) => meal.isActive && meal.deletedAt === null)
      .map((meal) => meal.id);
    const selectedIds = requestedIds ?? (menu ? previousIds : defaultIds);
    const removedCodes = new Set<string>();
    const affectedDays = new Map<number, string[]>();
    if (requestedIds !== undefined) {
      if (!requestedIds.length)
        throw new MenuMealSelectionError("Thực đơn cần chọn ít nhất một bữa.");
      const byId = new Map(schoolMeals.map((meal) => [meal.id, meal]));
      const invalid = requestedIds.filter((id) => {
        const meal = byId.get(id);
        return !meal || !meal.isActive || meal.deletedAt !== null;
      });
      if (invalid.length)
        throw new MenuMealSelectionError(
          `Bữa không hợp lệ: ${invalid.map((id) => byId.get(id)?.name ?? id).join(", ")}`,
        );

      const selected = new Set(selectedIds);
      const removed = previousIds.filter((id) => !selected.has(id));
      const date = today();
      const removedMeals = new Map(
        removed.flatMap((id) => {
          const meal = byId.get(id);
          return meal ? [[meal.code, meal.name] as const] : [];
        }),
      );
      for (const code of removedMeals.keys()) removedCodes.add(code);
      for (const day of menu?.menuDays ?? []) {
        const groupCodes = [
          ...new Set(
            day.portionGroups
              .map((group) => group.mealType)
              .filter((code) => removedCodes.has(code)),
          ),
        ];
        const mealCode =
          day.meals.find((row) => removedCodes.has(row.mealType))?.mealType ??
          groupCodes[0];
        if (!mealCode) continue;
        const cannotRemoveMeal = (code: string) =>
          new MenuMealSelectionError(
            `Không bỏ được bữa ${removedMeals.get(code)}: ngày đã qua còn món ở bữa này.`,
          );
        if (
          !day.canEdit ||
          day.menuDate.toISOString().slice(0, 10) < date ||
          (await dayInUse(tx, day.id))
        )
          throw cannotRemoveMeal(mealCode);
        for (const code of groupCodes)
          if (
            await repository.dailyGroupCount(tx, {
              menuDayId: day.id,
              mealType: code,
            })
          )
            throw cannotRemoveMeal(code);
        affectedDays.set(+day.menuDate, groupCodes);
      }
    }
    return {
      schoolMeals,
      previousIds,
      selectedIds,
      removedCodes,
      affectedDays,
    };
  }

  async function assertSchoolWideScope(tx: Tx, schoolId: string, week: Date) {
    const grades = await repository.gradesWithMenusForWeek(tx, schoolId, week);
    if (grades.length)
      throw new HttpError(
        409,
        `Khối ${grades.map(({ grade }) => grade.name).join(", ")} đã có thực đơn tuần này, không tạo được thực đơn Toàn trường.`,
      );
  }

  async function dayInUse(tx: Tx, menuDayId: string) {
    return (
      (await repository.dayBatchCount(tx, menuDayId)) > 0 ||
      (await repository.daySeasoningLotCount(tx, menuDayId)) > 0
    );
  }

  async function assertUnused(tx: Tx, menuDayId: string) {
    if (await dayInUse(tx, menuDayId))
      throw new HttpError(
        409,

        "Thực đơn đã gửi duyệt hoặc đã dùng, không sửa được.",
      );
  }

  async function writeDays(
    tx: Tx,

    id: string,

    input: MenuWrite,

    schoolId: string,
    validationCache = menuIngredientValidationCache(),
    removal?: {
      retainedDates: ReadonlySet<number>;
      affectedDays: ReadonlyMap<number, readonly string[]>;
    },
  ) {
    const parent = await repository.menuEditHeader(tx, id);
    const gradeIds = parent.grades?.map((grade) => grade.gradeId) ?? [];

    const editable = (day: { approvalStatus: string }) =>
      canEditMenuDay(day.approvalStatus, parent.status);

    const current = await repository.menuDayHeaders(tx, id);
    const snapshot =
      gradeIds.length && current.length ? await owned(tx, id, schoolId) : null;
    const recipes = new Map<
      string,
      Awaited<ReturnType<typeof readDatabaseMealRecipe>>
    >();
    const canonicalNorms = (
      dishes: MenuStandardsInput["dishes"],
      seasonings: MenuStandardsInput["seasonings"],
    ) =>
      JSON.stringify({
        dishes: dishes
          .map((dish) => ({
            dishId: dish.dishId,
            ingredients: dish.ingredients
              .map((line) => ({
                ingredientId: line.ingredientId,
                quantity: new Prisma.Decimal(
                  line.quantityPerPortion,
                ).toString(),
                unit: line.unit,
              }))
              .sort((a, b) => a.ingredientId.localeCompare(b.ingredientId)),
          }))
          .sort((a, b) => a.dishId.localeCompare(b.dishId)),
        seasonings: seasonings
          .map((line) => ({
            ingredientEntryId: line.ingredientEntryId,
            quantity: new Prisma.Decimal(line.quantityPerPortion).toString(),
            unit: line.unit,
          }))
          .sort((a, b) =>
            a.ingredientEntryId.localeCompare(b.ingredientEntryId),
          ),
      });

    for (const old of current.filter(
      (d) => !input.days.some((v) => +v.menuDate === +d.menuDate),
    )) {
      if (!editable(old) || (await repository.dayReviewCount(tx, old.id)))
        throw new HttpError(
          409,

          "Thực đơn đã gửi duyệt, không xóa được.",
        );

      await assertUnused(tx, old.id);

      await repository.deleteDayPortionGroups(tx, old.id);
      await repository.deleteDay(tx, old.id);
    }

    for (const day of input.days) {
      const removedGroupCodes = removal?.affectedDays.get(+day.menuDate);
      if (removal?.retainedDates.has(+day.menuDate) && !removedGroupCodes)
        continue;
      const old = current.find((d) => +d.menuDate === +day.menuDate);

      if (old && !editable(old)) {
        // Full updates may retain an approved day, but cannot change any of its fields.

        const stored = (await owned(tx, id, schoolId)).menuDays.find(
          (d) => d.id === old.id,
        )!;

        const canonical = (value: unknown) => JSON.stringify(value);

        for (const meal of day.meals) {
          if (meal.useDishRecipes)
            throw new HttpError(
              409,
              "Không tính lại công thức của ngày đã duyệt",
            );
          if (meal.portionGroups !== undefined) {
            const suppliedGroups = meal.portionGroups
              .map((group) => ({
                id: group.id,
                name: group.name,
                isDefault: group.isDefault,
                dishIds: [...group.dishIds].sort(),
                avoidedIngredientEntryIds: [
                  ...group.avoidedIngredientEntryIds,
                ].sort(),
              }))
              .sort((a, b) => String(a.id).localeCompare(String(b.id)));
            const storedGroups = stored.portionGroups
              .filter((group) => group.mealType === meal.mealType)
              .map((group) => ({
                id: group.id,
                name: group.name,
                isDefault: group.isDefault,
                dishIds: group.dishes.map((dish) => dish.dishId).sort(),
                avoidedIngredientEntryIds: group.avoidances
                  .map((line) => line.ingredientEntryId)
                  .sort(),
              }))
              .sort((a, b) => a.id.localeCompare(b.id));
            if (canonical(suppliedGroups) !== canonical(storedGroups))
              throw new HttpError(409, "Không sửa nhóm suất của ngày đã duyệt");
          }
        }

        const supplied = {
          note: day.note,

          meals: day.meals

            .map((m) => ({
              mealType: m.mealType,

              dishes: m.dishes

                .map((d) => ({
                  dishId: d.dishId,

                  ingredients: [...d.ingredients]

                    .sort((a, b) =>
                      a.ingredientId.localeCompare(b.ingredientId),
                    )

                    .map((i) => ({
                      ...i,

                      quantityPerPortion: new Prisma.Decimal(
                        i.quantityPerPortion,
                      ).toString(),
                    })),
                }))

                .sort((a, b) =>
                  String(a.dishId).localeCompare(String(b.dishId)),
                ),

              seasonings: [...m.seasonings]

                .sort((a, b) =>
                  a.ingredientEntryId.localeCompare(b.ingredientEntryId),
                )

                .map((i) => ({
                  ...i,

                  quantityPerPortion: new Prisma.Decimal(
                    i.quantityPerPortion,
                  ).toString(),
                })),
            }))

            .sort((a, b) => a.mealType.localeCompare(b.mealType)),
        };

        const expected = {
          note: stored.note,

          meals: [...new Set(stored.menuDayDishes.map((row) => row.mealType))]

            .map((mealType) => ({
              mealType,

              dishes: stored.menuDayDishes

                .filter((d) => d.mealType === mealType)

                .map((d) => ({
                  dishId: d.dishId,

                  ingredients: d.ingredients.map((i) => ({
                    ingredientId: i.ingredientId,

                    quantityPerPortion: i.quantityPerPortion.toString(),

                    unit: i.unit,
                  })),
                }))

                .sort((a, b) => a.dishId.localeCompare(b.dishId)),

              seasonings: stored.mealSeasonings

                .filter((s) => s.mealType === mealType)

                .map((s) => ({
                  ingredientEntryId: s.ingredientEntryId,

                  quantityPerPortion: s.quantityPerPortion.toString(),

                  unit: s.unit,
                })),
            }))

            .sort((a, b) => a.mealType.localeCompare(b.mealType)),
        };

        if (canonical(supplied) !== canonical(expected))
          throw new HttpError(
            409,
            "Thực đơn đã gửi duyệt hoặc đã dùng, không sửa được.",
          );

        continue;
      }

      if (old) await assertUnused(tx, old.id);

      const saved = old
        ? await repository.updateDayNote(tx, old.id, day.note)
        : await repository.createDay(tx, id, day.menuDate, day.note);

      if (old) {
        for (const mealType of removedGroupCodes ?? [])
          await repository.removeObsoleteGroups(
            tx,
            { menuDayId: saved.id, mealType },
            [],
          );
        await repository.deleteDayIngredients(tx, saved.id);
        await repository.deleteDaySeasonings(tx, saved.id);
      }

      const desired: { dishId: string; mealType: string }[] = [];

      const rawDayDishIds = [
        ...new Set(
          day.meals.flatMap((meal) =>
            meal.dishes.flatMap((dish) => (dish.dishId ? [dish.dishId] : [])),
          ),
        ),
      ];
      const replacedDishes = rawDayDishIds.length
        ? await dishRecipeRepository.latestActive(tx, schoolId, rawDayDishIds)
        : new Map<string, string>();

      for (const meal of day.meals) {
        if (replacedDishes.size) {
          meal.dishes = meal.dishes.map((dish) =>
            dish.dishId && replacedDishes.has(dish.dishId)
              ? { ...dish, dishId: replacedDishes.get(dish.dishId)! }
              : dish,
          );
          if (meal.portionGroups !== undefined) {
            meal.portionGroups = meal.portionGroups.map((group) => ({
              ...group,
              dishIds: [
                ...new Set(
                  group.dishIds.map(
                    (dishId) => replacedDishes.get(dishId) ?? dishId,
                  ),
                ),
              ],
            }));
          }
        }
        const write = {
          menuDayId: saved.id,
          ...mealForWrite(
            meal.mealType,
            await cachedSchoolMealIds(tx, schoolId, validationCache),
          ),
        };
        const storedDay = snapshot?.menuDays.find(
          (stored) => stored.id === old?.id,
        );
        const storedDishes =
          storedDay?.menuDayDishes.filter(
            (dish) => dish.mealType === meal.mealType,
          ) ?? [];
        const unchanged =
          storedDay &&
          meal.dishes.every((dish) => dish.dishId) &&
          canonicalNorms(
            meal.dishes.map((dish) => ({
              dishId: dish.dishId!,
              ingredients: dish.ingredients,
            })),
            meal.seasonings,
          ) ===
            canonicalNorms(
              storedDishes.map((dish) => ({
                dishId: dish.dishId,
                ingredients: dish.ingredients.map((line) => ({
                  ingredientId: line.ingredientId,
                  quantityPerPortion: line.quantityPerPortion.toString(),
                  unit: line.unit,
                })),
              })),
              storedDay.mealSeasonings
                .filter((line) => line.mealType === meal.mealType)
                .map((line) => ({
                  ingredientEntryId: line.ingredientEntryId,
                  quantityPerPortion: line.quantityPerPortion.toString(),
                  unit: line.unit,
                })),
            );
        const useDatabaseRecipe =
          meal.useDishRecipes || (gradeIds.length > 0 && !unchanged);
        if (useDatabaseRecipe) {
          if (meal.dishes.some((d) => !d.dishId))
            throw new HttpError(
              422,
              "Chọn món đã lưu trong danh mục của trường",
            );
          const dishIds = meal.dishes.map((d) => d.dishId!);
          const key = dishIds.join(",");
          let recipe = recipes.get(key);
          if (!recipe) {
            recipe = await readDatabaseMealRecipe(
              tx,
              schoolId,
              dishIds,
              gradeIds,
            );
            recipes.set(key, recipe);
          }
          meal.dishes = recipe.dishes.map((d) => ({ ...d, name: undefined }));
          meal.seasonings = recipe.seasonings.map(
            ({ ingredientEntryId, quantityPerPortion, unit }) => ({
              ingredientEntryId,
              quantityPerPortion,
              unit,
            }),
          );
        }
        const dishes: MenuStandardsInput["dishes"] = [];

        for (const [displayOrder, item] of meal.dishes.entries()) {
          const dish =
            useDatabaseRecipe && item.dishId
              ? { id: item.dishId, status: "ACTIVE" }
              : item.dishId
                ? await repository.activeSchoolDish(tx, schoolId, item.dishId)
                : await repository.namedSchoolDish(tx, schoolId, item.name!);

          // Món phải có mốc chuẩn nên không tự tạo món chỉ từ tên trong thực đơn.
          if (!dish && item.name)
            throw new HttpError(
              422,
              `Món “${item.name}” chưa có. Hãy tạo món trước.`,
            );

          if (!dish || dish.status !== "ACTIVE")
            throw new HttpError(
              422,

              "Món ăn phải đang hoạt động và thuộc trường",
            );

          if (dishes.some((d) => d.dishId === dish.id))
            throw new HttpError(400, "Trùng món trong cùng bữa");

          dishes.push({ dishId: dish.id, ingredients: item.ingredients });

          desired.push({ dishId: dish.id, mealType: meal.mealType });

          if (old)
            await repository.saveMealDish(
              tx,
              saved.id,
              dish.id,
              displayOrder + 1,
              write.schoolMealId,
            );
        }
        if (!old)
          await repository.createMealDishes(
            tx,
            write,
            dishes.map(({ dishId }) => dishId),
          );

        const norms = { dishes, seasonings: meal.seasonings };

        await validateIngredientSources(
          tx,
          norms,
          schoolId,
          old ? saved.id : undefined,
          meal.mealType,
          validationCache,
        );

        const ingredients = dishes.flatMap((d) =>
          d.ingredients.map((i) => ({
            ...write,

            dishId: d.dishId,

            ...i,
          })),
        );

        if (ingredients.length)
          await repository.insertDayIngredients(tx, ingredients);

        if (meal.seasonings.length)
          await repository.insertDaySeasonings(
            tx,
            saved.id,
            meal.seasonings,
            write.schoolMealId,
          );
        if (meal.portionGroups !== undefined) {
          const key = { menuDayId: saved.id, mealType: meal.mealType };
          if (await repository.dailyGroupCount(tx, key))
            throw new HttpError(
              409,
              "Giáo viên đã chốt suất ăn, không sửa được.",
            );
          const expected = new Set(dishes.map((d) => d.dishId));
          if (
            meal.portionGroups.length &&
            (meal.portionGroups.some((g) =>
              g.dishIds.some((id) => !expected.has(id)),
            ) ||
              [...expected].some(
                (id) =>
                  !meal.portionGroups!.some((g) => g.dishIds.includes(id)),
              ))
          )
            throw new HttpError(422, "Chọn đủ món cho từng nhóm suất.");
          const oldGroups = await repository.portionGroupIds(tx, key);
          if (
            meal.portionGroups.some(
              (g) => g.id && !oldGroups.some((old) => old.id === g.id),
            )
          )
            throw new HttpError(404, "Nhóm suất không thuộc bữa của trường");
          const avoided = [
            ...new Set(
              meal.portionGroups.flatMap((g) => g.avoidedIngredientEntryIds),
            ),
          ];
          if (
            (await repository.activeAvoidanceCount(tx, avoided, schoolId)) !==
            avoided.length
          )
            throw new HttpError(
              422,
              "Nguyên liệu cần tránh phải thuộc danh mục trường",
            );
          await repository.clearDefaultGroups(tx, key);
          await repository.removeObsoleteGroups(tx, key, meal.portionGroups);
          for (const group of meal.portionGroups) {
            const data = {
              ...write,
              name: group.name,
              isDefault: group.isDefault,
            };
            const row = group.id
              ? await repository.updateGroup(tx, group.id, data)
              : await repository.createGroup(tx, data);
            await repository.clearGroupDishes(tx, row.id);
            await repository.clearGroupAvoidances(tx, row.id);
            await repository.insertGroupDishes(
              tx,
              write,
              row.id,
              group.dishIds,
            );
            if (group.avoidedIngredientEntryIds.length)
              await repository.insertGroupAvoidances(
                tx,
                row.id,
                group.avoidedIngredientEntryIds,
              );
          }
        }
      }

      const oldDishes = old
        ? await repository.removedMealDishes(tx, saved.id, desired)
        : [];

      if (
        oldDishes.length &&
        (await repository.referencedMealDishCount(
          tx,
          saved.id,
          oldDishes.map((row) => ({
            dishId: row.dishId,
            mealType: mealCodeOf(row),
          })),
        ))
      )
        throw new HttpError(
          409,

          "Món đang dùng cho suất riêng. Sửa nhóm suất trước.",
        );

      if (oldDishes.length)
        await repository.deleteRemovedMealDishes(tx, saved.id, desired);

      for (const meal of day.meals)
        if (old || meal.portionGroups?.length)
          await assertPortionGroupSafety(
            tx,

            { menuDayId: saved.id, mealType: meal.mealType },

            schoolId,
          );
    }
  }

  async function ready(
    tx: Tx,

    menu: Awaited<ReturnType<typeof owned>>,

    schoolId: string,
    validationCache = menuIngredientValidationCache(),
  ) {
    if (!menu.menuDays.length)
      throw new HttpError(422, "Thực đơn chưa có ngày ăn");

    for (const day of menu.menuDays) {
      if (day.approvalStatus === "APPROVED") continue;

      if (
        !day.menuDayDishes.length ||
        day.menuDayDishes.some(
          (d) => !d.ingredients.length || d.Dish.status !== "ACTIVE",
        )
      )
        throw new HttpError(
          422,

          "Còn món chưa có định lượng.",
        );

      for (const mealType of new Set(
        day.menuDayDishes.map((row) => row.mealType),
      ))
        await validateIngredientSources(
          tx,

          {
            dishes: day.menuDayDishes

              .filter((d) => d.mealType === mealType)

              .map((d) => ({
                dishId: d.dishId,

                ingredients: d.ingredients.map((i) => ({
                  ingredientId: i.ingredientId,

                  quantityPerPortion: i.quantityPerPortion.toString(),

                  unit: i.unit,
                })),
              })),

            seasonings: day.mealSeasonings

              .filter((s) => s.mealType === mealType)

              .map((s) => ({
                ingredientEntryId: s.ingredientEntryId,

                quantityPerPortion: s.quantityPerPortion.toString(),

                unit: s.unit,
              })),
          },

          schoolId,
          day.id,
          mealType,
          validationCache,
          {
            ingredients: day.menuDayDishes
              .filter((d) => d.mealType === mealType)
              .flatMap((d) =>
                d.ingredients.map((i) => ({
                  dishId: d.dishId,
                  ingredientId: i.ingredientId,
                  unit: i.unit,
                })),
              ),
            seasonings: day.mealSeasonings
              .filter((s) => s.mealType === mealType)
              .map((s) => ({
                ingredientEntryId: s.ingredientEntryId,
                unit: s.unit,
              })),
          },
        );

      for (const mealType of new Set(
        day.menuDayDishes.map((row) => row.mealType),
      )) {
        const groups = day.portionGroups.some((g) => g.mealType === mealType)
          ? await assertPortionGroupSafety(
              tx,

              { menuDayId: day.id, mealType },

              schoolId,
            )
          : [];
        const mealIngredients = [
          ...day.menuDayDishes
            .filter((d) => d.mealType === mealType)
            .flatMap((d) =>
              d.ingredients.map((i) => ({
                id: i.ingredientId,
                name: i.ingredient.name,
              })),
            ),
          ...day.mealSeasonings
            .filter((s) => s.mealType === mealType)
            .map((s) => ({
              id: s.ingredientEntry.ingredientId,
              name: s.ingredientEntry.Ingredient.name,
            })),
        ];
        const scopeKey = menu.id || day.weeklyMenuId || day.id;
        let classAllergies = validationCache.classAllergies.get(scopeKey);
        if (!classAllergies) {
          classAllergies = await repository.classAllergies(
            tx,
            schoolId,
            day.id,
          );
          validationCache.classAllergies.set(scopeKey, classAllergies);
        }
        const conflicts = matchClassAllergies(classAllergies, mealIngredients);
        if (
          conflicts.some(
            ({ row, ingredient }) =>
              !groups.some(
                (g) =>
                  !g.isDefault &&
                  avoidanceCovers(
                    g.avoidances,
                    {
                      ingredientEntryId: row.ingredientEntryId,
                      allergenName: row.IngredientEntry.Ingredient.name,
                    },
                    ingredient.name,
                  ),
              ),
          )
        )
          throw new HttpError(422, "Có món gây dị ứng. Hãy thêm suất riêng.");
      }
    }
  }

  async function saveRevision(
    tx: Tx,
    id: string,
    input: MenuWrite,
    schoolId: string,
  ) {
    await repository.lockSchoolWeek(tx, schoolId, input.weekStartDate);
    const menu = await owned(tx, id, schoolId);
    if (
      input.gradeIds &&
      JSON.stringify([...input.gradeIds].sort()) !==
        JSON.stringify((menu.grades ?? []).map((row) => row.gradeId).sort())
    )
      throw new HttpError(409, "Không đổi phạm vi khối của thực đơn đã tạo");
    if (+input.weekStartDate !== +menu.weekStartDate)
      throw new HttpError(409, "Không đổi tuần của thực đơn đã tạo");
    if (input.title !== null && input.title !== menu.title)
      throw new HttpError(409, "Không thể đổi tên thực đơn tuần");
    const validationCache = menuIngredientValidationCache();
    const {
      schoolMeals,
      previousIds,
      selectedIds,
      removedCodes,
      affectedDays,
    } = await prepareOptionalMeals(
      tx,
      schoolId,
      input.optionalMealIds,
      menu,
      validationCache,
    );
    assertMenuWeekEditable(
      menu.status,
      "Thực đơn đã duyệt chỉ được xem, không được chỉnh sửa",
    );
    await assertWeekOpen(tx, menu.weekStartDate, menu.id);
    const years = await repository.academicYears(tx, schoolId);
    const incomingDays = withoutRemovedMeals(input.days, removedCodes);
    assertNoHolidayMenuDays(incomingDays, years);
    assertMenuDaysEditable(incomingDays, menu.menuDays, years, today());
    const retainedDays = removedCodes.size
      ? retainedMenuDays(menu.menuDays, incomingDays, removedCodes)
      : [];
    const days = [...retainedDays, ...incomingDays];
    assertNoUnselectedMealDishes(
      [...days, ...menu.menuDays.filter((day) => !day.canEdit)],
      schoolMeals,
      selectedIds,
    );
    await writeDays(tx, id, { ...input, days }, schoolId, validationCache, {
      retainedDates: new Set(retainedDays.map((day) => +day.menuDate)),
      affectedDays,
    });
    if (input.optionalMealIds !== undefined)
      await repository.replaceOptionalMeals(tx, menu, previousIds, selectedIds);
    await repository.resetForEditing(tx, id);
    return {
      saved: await owned(tx, id, schoolId),
      previousSubmittedAt: menu.submittedAt,
    };
  }

  /** Hạn chót hết Chủ nhật trước tuần; sau đó chỉ sửa/gửi lại khi BGH đã yêu cầu sửa. */
  async function assertWeekOpen(
    tx: Tx,
    weekStartDate: Date,
    menuId: string | null,
    validationCache?: ReturnType<typeof menuIngredientValidationCache>,
  ) {
    let revisionRequested = false;
    if (menuId !== null) {
      let count = validationCache?.revisionCounts.get(menuId);
      if (count === undefined) {
        count = await repository.revisionRequestCount(tx, menuId);
        validationCache?.revisionCounts.set(menuId, count);
      }
      revisionRequested = count > 0;
    }
    assertMenuWeekOpen(weekStartDate, today(), revisionRequested);
  }

  async function cachedAcademicYears(
    tx: Tx,
    schoolId: string,
    validationCache: ReturnType<typeof menuIngredientValidationCache>,
  ) {
    if (!validationCache.academicYears) {
      validationCache.academicYears = await repository.academicYears(
        tx,
        schoolId,
      );
    }
    return validationCache.academicYears;
  }

  async function cachedSchoolGrades(
    tx: Tx,
    schoolId: string,
    gradeIds: string[],
    validationCache: ReturnType<typeof menuIngredientValidationCache>,
  ) {
    const key = [...gradeIds].sort().join(",");
    let grades = validationCache.schoolGrades.get(key);
    if (!grades) {
      grades = await repository.schoolGrades(tx, schoolId, gradeIds);
      validationCache.schoolGrades.set(key, grades);
    }
    return grades;
  }

  async function submitReady(
    tx: Tx,
    menu: Awaited<ReturnType<typeof owned>>,
    schoolId: string,
    previousSubmittedAt: Date | null = null,
    validationCache = menuIngredientValidationCache(),
  ) {
    await assertWeekOpen(tx, menu.weekStartDate, menu.id, validationCache);
    const schoolMeals = await cachedSchoolMeals(tx, schoolId, validationCache);
    assertNoUnselectedMealDishes(
      menu.menuDays,
      schoolMeals,
      menu.optionalMealIds,
    );
    await ready(tx, menu, schoolId, validationCache);
    assertCompleteMenuWeek(
      menu,
      await cachedAcademicYears(tx, schoolId, validationCache),
      schoolMeals,
      menu.optionalMealIds,
    );
    await repository.submitDraftDays(tx, menu.id);
    await repository.submitWeeklyMenu(
      tx,
      menu.id,
      new Date(
        Math.max(
          Date.now(),
          ((previousSubmittedAt ?? menu.submittedAt)?.getTime() ?? 0) + 1,
        ),
      ),
    );
    return owned(tx, menu.id, schoolId);
  }

  async function saveDraft(
    tx: Tx,
    actor: AuthPrincipal,
    schoolId: string,
    input: MenuWrite,
    gradeBatch = false,
    validationCache = menuIngredientValidationCache(),
    previousSubmittedByMenuId?: Map<string, Date>,
  ) {
    assertPermission(actor, "class_allergy.view");
    const calendarYears = await cachedAcademicYears(
      tx,
      schoolId,
      validationCache,
    );
    assertNoHolidayMenuDays(input.days, calendarYears);
    const gradeIds = input.gradeIds ?? [];
    if (
      gradeIds.length &&
      (await cachedSchoolGrades(tx, schoolId, gradeIds, validationCache))
        .length !== gradeIds.length
    )
      throw new HttpError(
        422,
        "Khối đã chọn không thuộc trường đang đăng nhập",
      );
    if (!gradeBatch) {
      await repository.lockSchoolWeek(tx, schoolId, input.weekStartDate);
      if (!gradeIds.length)
        await assertSchoolWideScope(tx, schoolId, input.weekStartDate);
    }
    const existingWeekly = await repository.menuForWeek(
      tx,
      schoolId,
      input.weekStartDate,
      gradeIds,
    );
    if (gradeIds.length && existingWeekly?.isSchoolWide)
      throw new MenuScopeConflictError("Tuần này đã có thực đơn Toàn trường.");
    if (existingWeekly) {
      const existingGrades = existingWeekly.grades
        .map((row) => row.gradeId)
        .sort();
      if (
        JSON.stringify(existingGrades) !== JSON.stringify([...gradeIds].sort())
      )
        throw new MenuScopeConflictError("Khối đã có thực đơn tuần này.");
      assertPermission(actor, "menu.update");
    }
    const {
      schoolMeals,
      previousIds,
      selectedIds,
      removedCodes,
      affectedDays,
    } = await prepareOptionalMeals(
      tx,
      schoolId,
      input.optionalMealIds,
      existingWeekly ? menuCategoryDto(existingWeekly) : undefined,
      validationCache,
    );
    await assertWeekOpen(
      tx,
      input.weekStartDate,
      existingWeekly?.id ?? null,
      validationCache,
    );
    input = { ...input, days: withoutRemovedMeals(input.days, removedCodes) };
    assertNoUnselectedMealDishes(input.days, schoolMeals, selectedIds);
    assertMenuDaysEditable(
      input.days,
      existingWeekly?.menuDays.map((day) => ({
        ...day,
        menuDayDishes: day.menuDayDishes.map(withMealCode),
      })) ?? [],
      calendarYears,
      today(),
    );
    if (gradeBatch) input = gradeBatchWrite(input, existingWeekly);

    if (existingWeekly) {
      if (
        existingWeekly.menuDays.some(
          (day) => day.approvalStatus === "APPROVED",
        ) &&
        input.title &&
        input.title !== existingWeekly.title
      )
        throw new HttpError(
          409,
          "Không đổi tên tuần có ngày thực đơn đã duyệt",
        );
      assertMenuWeekEditable(
        existingWeekly.status,
        "Thực đơn tuần này đã duyệt, không thể thêm ngày.",
      );

      const retainedDays = retainedMenuDays(
        existingWeekly.menuDays,
        input.days,
        removedCodes,
      );

      // Trình sửa ngày chỉ gửi các bữa vừa thay đổi. Nếu bỏ chọn một bữa,
      // việc bỏ bữa khỏi ngày được gửi là yêu cầu xóa món và gia vị của bữa đó.
      const mergedIncomingDays = input.days.map((incomingDay) => {
        const oldDay = existingWeekly.menuDays.find(
          (day) => +day.menuDate === +incomingDay.menuDate,
        );
        if (!oldDay) return incomingDay;
        const replacedCodes = new Set([
          ...removedCodes,
          ...incomingDay.meals.map((meal) => meal.mealType),
        ]);
        return {
          ...incomingDay,
          note: incomingDay.note ?? oldDay.note,
          meals: [
            ...retainedMenuMeals(oldDay, replacedCodes),
            ...incomingDay.meals,
          ],
        };
      });

      const mergedInput: MenuWrite = {
        weekStartDate: input.weekStartDate,
        title: existingWeekly.title,
        days: [...retainedDays, ...mergedIncomingDays],
      };
      assertNoUnselectedMealDishes(mergedInput.days, schoolMeals, selectedIds);

      await writeDays(
        tx,
        existingWeekly.id,
        mergedInput,
        schoolId,
        validationCache,
        removedCodes.size
          ? {
              retainedDates: new Set(retainedDays.map((day) => +day.menuDate)),
              affectedDays,
            }
          : undefined,
      );
      if (input.optionalMealIds !== undefined)
        await repository.replaceOptionalMeals(
          tx,
          existingWeekly,
          previousIds,
          selectedIds,
        );

      if (existingWeekly.submittedAt)
        previousSubmittedByMenuId?.set(
          existingWeekly.id,
          existingWeekly.submittedAt,
        );
      await repository.resetForEditing(tx, existingWeekly.id);
      const saved = await owned(tx, existingWeekly.id, schoolId);
      return {
        ...saved,
        ...(await reviewMenuAllergies(
          tx,
          saved.menuDays,
          schoolId,
          validationCache.classAllergies,
          saved.id,
        )),
      };
    }

    const year = calendarYears.find(
      (row) =>
        getSchoolMonday(row.startDate) <= input.weekStartDate &&
        input.weekStartDate.getTime() <
          getSchoolMonday(row.endDate).getTime() + 7 * 86400000,
    );
    if (!year)
      throw new HttpError(422, "Tuần đã chọn chưa thuộc năm học của trường");
    const weekNumber = calculateAcademicWeekNumber(
      input.weekStartDate,
      year.startDate,
    );
    const menu = await repository.createWeeklyMenu(
      tx,
      schoolId,
      actor.id,
      input.weekStartDate,
      `Thực đơn dinh dưỡng tuần ${weekNumber}`,
      gradeIds,
    );

    await writeDays(tx, menu.id, input, schoolId, validationCache);
    if (selectedIds.length)
      await repository.replaceOptionalMeals(tx, menu, previousIds, selectedIds);

    const saved = await owned(tx, menu.id, schoolId);
    return {
      ...saved,
      ...(await reviewMenuAllergies(
        tx,
        saved.menuDays,
        schoolId,
        validationCache.classAllergies,
        saved.id,
      )),
    };
  }

  return {
    async saveGradeBatch(
      input: MenuGradeBatchInput,
      principal: AuthPrincipal,
    ): Promise<MenuGradeBatchResponseDTO> {
      return schoolTransaction(
        await connect(),
        principal,
        "menu.create",
        async (tx, actor, schoolId) => {
          assertPermission(actor, "class_allergy.view");
          if (input.submit) assertPermission(actor, "menu.update");
          const validationCache = menuIngredientValidationCache();
          const grades = await cachedSchoolGrades(
            tx,
            schoolId,
            input.gradeIds,
            validationCache,
          );
          if (grades.length !== input.gradeIds.length)
            throw new HttpError(
              422,
              "Khối đã chọn không thuộc trường đang đăng nhập",
            );
          for (const grade of grades) {
            validationCache.schoolGrades.set(grade.id, [grade]);
          }
          await repository.lockSchoolWeek(tx, schoolId, input.weekStartDate);

          type GradeBatchTarget = {
            saveGradeIds: string[];
            menuGradeIds: string[];
            gradeNames: string[];
            checkGradeId: string;
            checkGradeName: string;
            errorLabel: string;
          };
          const sortedGrades = [...grades].sort((a, b) =>
            a.id.localeCompare(b.id),
          );
          let targets: GradeBatchTarget[] | null = null;
          const existingShared = await repository.menuForWeek(
            tx,
            schoolId,
            input.weekStartDate,
            input.gradeIds,
          );
          if (existingShared?.isSchoolWide) {
            const totalSchoolGrades = await repository.countSchoolGrades(
              tx,
              schoolId,
            );
            if (grades.length < totalSchoolGrades)
              throw new MenuScopeConflictError(
                "Tuần này đã có thực đơn Toàn trường.",
              );
            targets = [
              {
                saveGradeIds: [],
                menuGradeIds: [],
                gradeNames: ["Toàn trường"],
                checkGradeId: sortedGrades[0].id,
                checkGradeName: "Toàn trường",
                errorLabel: "Toàn trường",
              },
            ];
          } else if (existingShared) {
            const existingGradeIds =
              existingShared.grades?.map((row) => row.gradeId).sort() ?? [];
            const requestedSorted = sortedGrades.map((grade) => grade.id);
            if (
              existingGradeIds.length > 1 &&
              JSON.stringify(existingGradeIds) ===
                JSON.stringify(requestedSorted)
            ) {
              const scopeNames = sortedGrades.map((grade) => grade.name);
              targets = [
                {
                  saveGradeIds: existingGradeIds,
                  menuGradeIds: existingGradeIds,
                  gradeNames: scopeNames,
                  checkGradeId: sortedGrades[0].id,
                  checkGradeName: scopeNames.join(", "),
                  errorLabel: scopeNames.join(", "),
                },
              ];
            }
          }
          targets ??= sortedGrades.map((grade) => ({
            saveGradeIds: [grade.id],
            menuGradeIds: [grade.id],
            gradeNames: [grade.name],
            checkGradeId: grade.id,
            checkGradeName: grade.name,
            errorLabel: grade.name,
          }));

          const savedMenus = [];
          const previousSubmittedByMenuId = new Map<string, Date>();
          const allergyChecks: MenuGradeBatchResponseDTO["allergyChecks"] = [];
          const mealIds = await cachedSchoolMealIds(
            tx,
            schoolId,
            validationCache,
          );
          for (const code of new Set(
            input.days.flatMap((day) => day.meals.map((meal) => meal.mealType)),
          ))
            mealForWrite(code, mealIds);
          // Soạn chung nhiều khối, lưu riêng từng khối: khối không có dị ứng khớp thì bỏ nhóm suất riêng và món thay.
          const avoidedIds = [
            ...new Set(
              input.days.flatMap((day) =>
                day.meals.flatMap((meal) =>
                  (meal.portionGroups ?? []).flatMap(
                    (group) => group.avoidedIngredientEntryIds,
                  ),
                ),
              ),
            ),
          ];
          const avoidanceNames = new Map(
            avoidedIds.length && input.gradeIds.length > 1
              ? (await repository.avoidanceNames(tx, avoidedIds, schoolId)).map(
                  (row) => [row.id, row.Ingredient.name] as const,
                )
              : [],
          );
          for (const target of targets) {
            let days = structuredClone(input.days);
            if (
              avoidedIds.length &&
              input.gradeIds.length > 1 &&
              target.saveGradeIds.length === 1
            ) {
              const allergies = await repository.classAllergies(
                tx,
                schoolId,
                undefined,
                target.saveGradeIds,
              );
              days = keepGradePortionGroups(
                days,
                allergies.map((row) => ({
                  ingredientEntryId: row.ingredientEntryId,
                  name: row.IngredientEntry.Ingredient.name,
                })),
                avoidanceNames,
              );
            }
            try {
              const saved = await saveDraft(
                tx,
                actor,
                schoolId,
                {
                  weekStartDate: input.weekStartDate,
                  title: input.title,
                  gradeIds: target.saveGradeIds,
                  optionalMealIds: input.optionalMealIds,
                  days,
                },
                true,
                validationCache,
                previousSubmittedByMenuId,
              );
              savedMenus.push({ saved, target });
              allergyChecks.push(
                ...saved.allergyChecks.map((check) => ({
                  ...check,
                  gradeId: target.checkGradeId,
                  gradeName: target.checkGradeName,
                })),
              );
            } catch (error) {
              if (
                error instanceof MenuMealSelectionError ||
                error instanceof MenuScopeConflictError
              )
                throw error;
              if (error instanceof HttpError)
                throw new HttpError(
                  error.statusCode,
                  `${target.errorLabel}: ${error.message}`,
                );
              throw error;
            }
          }
          const hasUnresolvedAllergies = savedMenus.some(
            (row) => row.saved.hasUnresolvedAllergies,
          );
          const submitted = input.submit && !hasUnresolvedAllergies;
          const menus: MenuGradeBatchResponseDTO["menus"] = [];
          for (const { saved, target } of savedMenus) {
            const menu = submitted
              ? await submitReady(
                  tx,
                  saved,
                  schoolId,
                  previousSubmittedByMenuId.get(saved.id) ?? null,
                  validationCache,
                )
              : saved;
            menus.push({
              id: menu.id,
              gradeIds: target.menuGradeIds,
              gradeNames: target.gradeNames,
              status: menu.status,
              optionalMealIds: menu.optionalMealIds,
            });
          }
          if (submitted && notifier)
            await notifier(tx, {
              menuIds: menus.map((menu) => menu.id),
              ...(previousSubmittedByMenuId.size ? { resubmitted: true } : {}),
            });
          return { menus, submitted, hasUnresolvedAllergies, allergyChecks };
        },
      );
    },
    async submitGroup(input: MenuSubmitGroupInput, principal: AuthPrincipal) {
      return schoolTransaction(
        await connect(),
        principal,
        "menu.update",
        async (tx, actor, schoolId) => {
          assertPermission(actor, "class_allergy.view");
          const menus = [];
          for (const id of [...input.menuIds].sort()) {
            const menu = await owned(tx, id, schoolId);
            if (
              !["DRAFT", "REVISION_REQUIRED", "PENDING_APPROVAL"].includes(
                menu.status,
              )
            )
              throw new HttpError(
                409,
                "Có thực đơn không thể gửi duyệt ở trạng thái này",
              );
            menus.push(menu);
          }
          const result = [];
          const changedIds: string[] = [];
          for (const menu of menus) {
            const saved =
              menu.status === "PENDING_APPROVAL"
                ? menu
                : await submitReady(tx, menu, schoolId);
            if (menu.status !== "PENDING_APPROVAL") changedIds.push(saved.id);
            result.push({
              id: saved.id,
              gradeIds: saved.grades.map((row) => row.gradeId),
              status: saved.status,
              optionalMealIds: saved.optionalMealIds,
            });
          }
          if (notifier) await notifier(tx, { menuIds: changedIds });
          return { menus: result };
        },
      );
    },
    async list(query: MenuFilters, principal: AuthPrincipal) {
      const scope = listScopes.menu(principal),
        db = await connect();

      const [items, totalItems] = await Promise.all([
        repository.listMenus(db, scope, query),

        repository.countMenus(db, scope, query),
      ]);

      return {
        items: items.map(menuListDto),

        pagination: {
          ...query,

          totalItems,
        },
      };
    },

    async getOne(id: string, principal: AuthPrincipal) {
      const db = await connect(),
        scope = listScopes.menu(principal);

      const menu = await repository.scopedMenu(db, id, scope);

      if (!menu) throw new HttpError(404, "Không tìm thấy thực đơn");

      return menuCategoryDto(menu);
    },

    async create(input: MenuWrite, principal: AuthPrincipal) {
      return schoolTransaction(
        await connect(),
        principal,
        "menu.create",
        (tx, actor, schoolId) => saveDraft(tx, actor, schoolId, input),
      );
    },

    async update(id: string, input: MenuWrite, principal: AuthPrincipal) {
      return schoolTransaction(
        await connect(),

        principal,

        "menu.update",

        async (tx, actor, schoolId) => {
          assertPermission(actor, "class_allergy.view");
          const { saved } = await saveRevision(tx, id, input, schoolId);
          return {
            ...saved,
            ...(await reviewMenuAllergies(tx, saved.menuDays, schoolId)),
          };
        },
      );
    },

    async reviseAndSubmit(
      id: string,
      input: MenuWrite,
      principal: AuthPrincipal,
    ) {
      return schoolTransaction(
        await connect(),
        principal,
        "menu.update",
        async (tx, actor, schoolId) => {
          assertPermission(actor, "class_allergy.view");
          const { saved, previousSubmittedAt } = await saveRevision(
            tx,
            id,
            input,
            schoolId,
          );
          const submitted = await submitReady(
            tx,
            saved,
            schoolId,
            previousSubmittedAt,
          );
          if (notifier)
            await notifier(tx, { menuIds: [id], resubmitted: true });
          return {
            ...submitted,
            ...(await reviewMenuAllergies(tx, submitted.menuDays, schoolId)),
          };
        },
      );
    },

    async remove(id: string, principal: AuthPrincipal) {
      return schoolTransaction(
        await connect(),

        principal,

        "menu.update",

        async (tx, _actor, schoolId) => {
          const menu = await owned(tx, id, schoolId);

          if (
            menu.status !== "DRAFT" ||
            menu.submittedAt ||
            (await repository.weeklyReviewCount(tx, id))
          )
            throw new HttpError(409, "Chỉ xóa bản nháp chưa gửi duyệt");

          for (const day of menu.menuDays) await assertUnused(tx, day.id);

          await repository.deleteMenuPortionGroups(tx, id);
          await repository.deleteWeeklyMenu(tx, id);

          return { id, deleted: true };
        },
      );
    },

    async submit(id: string, principal: AuthPrincipal) {
      return schoolTransaction(
        await connect(),

        principal,

        "menu.update",

        async (tx, _actor, schoolId) => {
          const menu = await owned(tx, id, schoolId);

          if (menu.status === "PENDING_APPROVAL") return menu;

          if (!["DRAFT", "REVISION_REQUIRED"].includes(menu.status))
            throw new HttpError(
              409,

              "Thực đơn không thể gửi duyệt ở trạng thái này",
            );

          const submitted = await submitReady(tx, menu, schoolId);
          if (notifier) await notifier(tx, { menuIds: [id] });
          return submitted;
        },
      );
    },

    async review(id: string, input: MenuReviewInput, principal: AuthPrincipal) {
      const permission =
        input.decision === "APPROVED" ? "menu.approve" : "menu.review";

      return schoolTransaction(
        await connect(),

        principal,

        permission,

        async (tx, actor, schoolId) => {
          const menu = await owned(tx, id, schoolId);

          if (!["PENDING_APPROVAL", "REVISION_REQUIRED"].includes(menu.status))
            throw new HttpError(409, "Thực đơn chưa chờ duyệt");

          const days = input.menuDayId
            ? menu.menuDays.filter((d) => d.id === input.menuDayId)
            : menu.menuDays.filter(
                (d) => d.approvalStatus === "PENDING_APPROVAL",
              );

          if (!days.length)
            throw new HttpError(
              404,

              "Không có ngày cần duyệt trong thực đơn này",
            );

          if (days.some((d) => d.approvalStatus !== "PENDING_APPROVAL"))
            throw new HttpError(409, "Ngày không chờ duyệt");

          if (input.decision === "APPROVED") {
            const schoolMeals = await repository.activeSchoolMeals(
              tx,
              schoolId,
            );
            assertNoUnselectedMealDishes(
              menu.menuDays,
              schoolMeals,
              menu.optionalMealIds,
            );
            assertCompleteMenuWeek(
              menu,
              await repository.academicYears(tx, schoolId),
              schoolMeals,
              menu.optionalMealIds,
            );
            await ready(tx, { ...menu, menuDays: days }, schoolId);
          }

          const status =
            input.decision === "APPROVED" ? "APPROVED" : "REVISION_REQUIRED";

          const record = await repository.insertReview(tx, id, input, actor.id);

          await repository.setDayApproval(
            tx,
            days.map((day) => day.id),
            status,
          );

          const states = await repository.dayApprovalStates(tx, id);

          const weeklyStatus = states.every(
            (d) => d.approvalStatus === "APPROVED",
          )
            ? "APPROVED"
            : states.some((d) => d.approvalStatus === "REVISION_REQUIRED")
              ? "REVISION_REQUIRED"
              : "PENDING_APPROVAL";

          await repository.setWeeklyApproval(
            tx,
            id,
            weeklyStatus,
            record.reviewedAt,
          );

          return {
            weeklyMenuId: id,

            menuDayId: input.menuDayId,

            approvalStatus: status,

            weeklyStatus,

            reviewedAt: record.reviewedAt,

            reviewer: record.User,
          };
        },
      );
    },

    async getContext(principal: AuthPrincipal) {
      return readSchoolContext(await connect(), principal, "menu.view");
    },

    async getAcademicCalendar(
      _query: MenuAcademicCalendarQuery,
      principal: AuthPrincipal,
    ): Promise<MenuAcademicCalendarDTO> {
      const schoolId = schoolScope(principal);
      const rows = await repository.academicYears(await connect(), schoolId);
      const today = schoolToday();
      return { academicYears: rows.map((row) => mapAcademicYear(row, today)) };
    },

    async getWeekSchedule(
      inputDate: string | Date,
      principal: AuthPrincipal,
      selection: Pick<MenuWeekScheduleQuery, "menuId" | "gradeIds"> = {},
    ): Promise<MenuWeekScheduleDTO> {
      const schoolId = schoolScope(principal);
      const scope = listScopes.menu(principal);

      const db = await connect();

      const date =
        typeof inputDate === "string"
          ? new Date(
              inputDate.includes("T")
                ? inputDate
                : inputDate + "T00:00:00.000Z",
            )
          : inputDate;

      const weekInfo = getSchoolWeekSchedule(date);

      const [academicYears, weeklyMenus, schoolMeals] = await Promise.all([
        repository.academicYears(db, schoolId),
        repository.weekScheduleMenu(
          db,
          scope,
          new Date(weekInfo.weekStartDate + "T00:00:00.000Z"),
        ),
        repository.activeSchoolMeals(db, schoolId),
      ]);

      const weeklyMenu = selection.menuId
        ? weeklyMenus.find((menu) => menu.id === selection.menuId)
        : selection.gradeIds
          ? weeklyMenus.find(
              (menu) =>
                JSON.stringify(menu.grades.map((g) => g.gradeId).sort()) ===
                JSON.stringify([...selection.gradeIds!].sort()),
            )
          : weeklyMenus.length === 1
            ? weeklyMenus[0]
            : undefined;
      if (selection.menuId && !weeklyMenu)
        throw new HttpError(
          404,
          "Không tìm thấy thực đơn của tuần và trường đã chọn",
        );
      const optionalMealIds =
        weeklyMenu?.optionalMeals.map((meal) => meal.schoolMealId) ?? [];
      const selectedCodes = applicableMeals(schoolMeals, optionalMealIds).map(
        ({ code }) => code,
      );
      const availableMenus = weeklyMenus.map((menu) => ({
        id: menu.id,
        title: menu.title,
        status: menu.status,
        isSchoolWide: menu.isSchoolWide,
        gradeIds: menu.grades.map((g) => g.gradeId),
        gradeNames: menu.grades.map((g) => g.grade.name),
        optionalMealIds: menu.optionalMeals.map((meal) => meal.schoolMealId),
      }));

      const academicYear = academicYears.find(
        (year) =>
          getSchoolMonday(year.startDate) <= date &&
          date.getTime() <
            getSchoolMonday(year.endDate).getTime() + 7 * 86400000,
      );
      const weekNumber = academicYear
        ? calculateAcademicWeekNumber(date, academicYear.startDate)
        : null;

      const existingDays = weeklyMenu?.menuDays ?? [];
      const calendarHolidays = academicYear
        ? expandMenuHolidays(
            academicYear.holidays,
            weekInfo.weekStartDate,
            weekInfo.weekEndDate,
          )
        : [];
      // Ngày trường tạm dừng bán trú (BGH chấm dứt khẩn hợp đồng) hiện như ngày nghỉ.
      const pauses = await mealPauseRepository.activeInRange(
        db,
        schoolId,
        new Date(weekInfo.weekStartDate + "T00:00:00.000Z"),
        new Date(weekInfo.weekEndDate + "T00:00:00.000Z"),
      );
      const holidays = [
        ...calendarHolidays,
        ...weekInfo.schoolDays
          .filter(
            (sd) =>
              !calendarHolidays.some((h) => h.date === sd.date) &&
              pauses.some(
                (pause) =>
                  pause.fromDate.toISOString().slice(0, 10) <= sd.date &&
                  (!pause.toDate ||
                    sd.date <= pause.toDate.toISOString().slice(0, 10)),
              ),
          )
          .map((sd) => ({ date: sd.date, reason: MENU_PAUSE_REASON })),
      ];

      const days = weekInfo.schoolDays.map((sd) => {
        const found = existingDays.find(
          (ed) => ed.menuDate.toISOString().slice(0, 10) === sd.date,
        );

        return {
          ...sd,
          isHoliday: holidays.some((h) => h.date === sd.date),
          holidayReason:
            holidays.find((h) => h.date === sd.date)?.reason ?? null,
          isSchoolDay: !holidays.some((h) => h.date === sd.date),

          hasMenu: !!found,

          menuDayId: found?.id ?? null,

          status: found?.approvalStatus ?? "MISSING",

          dishCount: found?.menuDayDishes?.length ?? 0,
          isComplete:
            !!found &&
            selectedCodes.length > 0 &&
            selectedCodes.every((mealType) =>
              found.menuDayDishes.some((dish) => mealCodeOf(dish) === mealType),
            ),
        };
      });

      const completedDays = days.filter(
        (d) => d.isSchoolDay && d.isComplete,
      ).length;
      const totalSchoolDays = days.filter((d) => d.isSchoolDay).length;

      const missingDays = days
        .filter((d) => d.isSchoolDay && !d.isComplete)
        .map((d) => d.date);

      const targetDayNum = date.getUTCDay();
      const lock = menuWeekLock(
        new Date(weekInfo.weekStartDate + "T00:00:00.000Z"),
        today(),
        weeklyMenu
          ? (await repository.revisionRequestCount(db, weeklyMenu.id)) > 0
          : false,
      );

      return {
        targetDate: date.toISOString().slice(0, 10),

        targetDayOfWeek: targetDayNum === 0 ? 7 : targetDayNum,

        targetDayLabel: SCHOOL_DAY_LABELS[targetDayNum],

        isTargetSchoolDay:
          targetDayNum >= 1 &&
          targetDayNum <= 5 &&
          !holidays.some((h) => h.date === date.toISOString().slice(0, 10)),

        weekNumber,

        weekLabel: weekNumber === null ? null : `Tuần ${weekNumber}`,

        academicYear: academicYear?.academicYear ?? null,

        weekStartDate: weekInfo.weekStartDate,

        weekEndDate: weekInfo.weekEndDate,

        availableMenus,
        optionalMealIds,
        isSchoolWide: weeklyMenu?.isSchoolWide ?? false,
        gradeIds: weeklyMenu?.grades.map((g) => g.gradeId) ?? [],
        targetScope: weeklyMenu
          ? weeklyMenu.grades.map((g) => g.grade.name).join(", ") ||
            (weeklyMenu.isSchoolWide ? "Toàn trường" : "Chưa gán khối")
          : "",
        weeklyMenuId: weeklyMenu?.id ?? null,

        weeklyMenuStatus: weeklyMenu?.status ?? null,

        weeklyMenuTitle: weeklyMenu?.title ?? null,

        days,

        totalSchoolDays,

        completedDays,

        missingDays,

        isWeekComplete:
          totalSchoolDays > 0 && completedDays === totalSchoolDays,

        deadline: lock.deadline,

        editLocked: lock.locked,

        editLockReason: lock.reason,
      };
    },

    async getReviews(
      id: string,
      principal: AuthPrincipal,
      query: MenuListQuery,
    ) {
      const scope = listScopes.menu(principal),
        db = await connect();

      if (!(await repository.menuExists(db, id, scope)))
        throw new HttpError(404, "Không tìm thấy thực đơn");

      const page = await readListPage(
        () => repository.reviews(db, id, query),

        query,
      );

      return {
        ...page,

        items: page.items.map(({ User, ...r }) => ({ ...r, reviewer: User })),
      };
    },
  };
}

function mapMenuSummary(row: MenuSummaryRow): MenuSummaryDTO {
  return {
    gradeIds: row.grades.map((grade) => grade.gradeId),
    gradeNames: row.grades.map((grade) => grade.grade.name),
    isSchoolWide: row.isSchoolWide,
    id: row.id,
    optionalMealIds: row.optionalMeals.map((meal) => meal.schoolMealId),
    schoolId: row.schoolId,
    weekStartDate: row.weekStartDate.toISOString().slice(0, 10),
    title: row.title,
    status: row.status,
    submittedAt: row.submittedAt?.toISOString() ?? null,
    approvedAt: row.approvedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function createMenuService(
  read?: MenuListReader,
  connect: () => Promise<PrismaClient> = getPrisma,
  /** Ngày hôm nay (YYYY-MM-DD, giờ Việt Nam); tiêm vào để test cố định ngày. */
  today: () => string = schoolToday,
  notifier: typeof queueMenuSubmissions | null = connect === getPrisma
    ? queueMenuSubmissions
    : null,
) {
  const summaryRepository = createMenuSummaryRepository(read);
  return {
    ...createIngredientOperations(connect),

    ...createMenuOperations(connect, today, notifier),

    async getAll(
      query: MenuListQuery,
      principal: AuthPrincipal,
    ): Promise<MenuSummaryPageResponseDTO> {
      const scope = listScopes["menu"](principal);
      const page = await readListPage(
        () => summaryRepository.list(query, scope),
        query,
      );
      return {
        items: page.items.map(mapMenuSummary),
        pagination: page.pagination,
      };
    },
  };
}

export const menuService = createMenuService();

export type MenuService = ReturnType<typeof createMenuService>;
