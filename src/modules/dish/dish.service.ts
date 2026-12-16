import { resolveMeasurementUnit } from "../measurement-unit/measurement-unit.service";
import type { AuthPrincipal } from "../../types/auth";
import { Prisma as RecipePrisma } from "../../generated/prisma/client";
import { withSchoolTransaction } from "../../utils/authorization";
import { HttpError } from "../../utils/http-error";
import { convertQuantity } from "../kitchen/kitchen.service";
import {
  scaleDishLines,
  standardQuantityIssue,
} from "../../utils/dish-portion";
import {
  formatDateDMY,
  isoDateOnly,
  vietnamToday,
} from "../../utils/date-time";
import {
  DUPLICATE_DISH_NAME,
  createDishListRepository,
  dishRecipeRepository as recipes,
  type DishEditState,
  type DishListReader,
} from "./dish.repository";
import { replaceDishInEditableMenus } from "../menu/menu-dish-replacement";
import type { DishRecipeWrite } from "./dish.request.dto";
import type {
  DishListItemDTO,
  DishRecipeDTO,
  DishSaveResponseDTO,
  DishVersionListDTO,
} from "./dish.response.dto";
import type { DishCategoryOptionDTO } from "./dish.response.dto";
import { listScopes } from "../../utils/resource-access";
import type { PrismaClient } from "../../generated/prisma/client";
import { getPrisma } from "../../utils/database";
import { readListPage, type ListQuery } from "../../utils/list-query";

function schoolMealDTOs(links: RecipeRows[number]["schoolMeals"]) {
  return links.map(({ schoolMeal: { code, name } }) => ({ code, name }));
}

export function createDishService(read?: DishListReader) {
  const repository = createDishListRepository(read);
  return {
    async getAll(query: ListQuery, principal: AuthPrincipal) {
      const where = listScopes["dish"](principal);
      const page = await readListPage(
        () => repository.list(query, where),
        query,
      );
      const items: DishListItemDTO[] = page.items.map((dish) => ({
        id: dish.id,
        schoolId: dish.schoolId,
        name: dish.name,
        category: dish.category,
        schoolMeals: schoolMealDTOs(dish.schoolMeals),
        description: dish.description,
        status: dish.status,
        createdAt: dish.createdAt.toISOString(),
        updatedAt: dish.updatedAt.toISOString(),
      }));
      return { ...page, items };
    },
  };
}

export const dishService = createDishService();
export type DishService = ReturnType<typeof createDishService>;

type RecipeRows = Awaited<ReturnType<typeof recipes.recipes>>;
export const dishCategoryOptions: DishCategoryOptionDTO[] = [
  { key: "RICE_STARCH", label: "Cơm / Tinh bột" },
  { key: "MAIN_DISH", label: "Món mặn chính" },
  { key: "VEGETABLE", label: "Món rau / xào" },
  { key: "SOUP", label: "Món canh" },
  { key: "DESSERT", label: "Món phụ / Tráng miệng" },
];
function recipeDTO(
  row: RecipeRows[number],
  editState?: DishEditState,
): DishRecipeDTO {
  const lines = row.dishIngredientEntries.map((r) => ({
    ingredientEntryId: r.ingredientEntryId,
    ingredientId: r.IngredientEntry.ingredientId,
    name: r.IngredientEntry.Ingredient.name,
    category:
      r.IngredientEntry.Ingredient.ingredientCategory?.categoryName ?? null,
    categoryId: r.IngredientEntry.Ingredient.categoryId ?? null,
    supplierId: r.IngredientEntry.Ingredient.supplierId,
    supplierName: r.IngredientEntry.Ingredient.Supplier.name,
    ingredientRole: r.ingredientRole,
    requiredQuantity: r.requiredQuantity.toString(),
    unit: r.unit,
  }));
  const previousDishId = row.previousDishId ?? null;
  return {
    id: row.id,
    name: row.name,
    schoolMeals: schoolMealDTOs(row.schoolMeals),
    category: row.categoryId,
    categoryLabel: row.schoolCategory?.name ?? null,
    description: row.description,
    editLock: {
      locked: editState?.mode === "LOCKED",
      lockedUntil: editState?.lockedUntil
        ? isoDateOnly(editState.lockedUntil)
        : null,
    },
    editMode: editState?.mode ?? "IN_PLACE",
    previousDishId,
    hasVersions: previousDishId !== null,
    standardQuantity: row.standardQuantity.toString(),
    standardUnit: row.standardUnit,
    gradeRecipes: (row.gradeRecipes ?? []).map((profile) => ({
      gradeId: profile.gradeId,
      gradeName: profile.grade.name,
      portionQuantity: profile.portionQuantity.toString(),
      // Định lượng 1 suất của khối, tính sẵn từ mốc chuẩn và khẩu phần.
      lines: scaleDishLines(
        row.standardQuantity,
        profile.portionQuantity,
        lines,
      ).map((line) => ({
        ...line,
        ingredientRole: line.ingredientRole ?? "MAIN",
        requiredQuantity: line.requiredQuantity.toString(),
      })),
    })),
    lines,
  };
}
/** Gia vị của trường = đồ lưu kho loại Gia vị (TASK-13). */
export const isSeasoningEntry = (row: {
  handlingType: string;
  dryStockKind: string | null;
}) => row.handlingType === "DRY_STOCK" && row.dryStockKind === "SEASONING";

/**
 * `strictKind`: chỉ bật khi tạo/sửa món — gia vị chỉ lấy từ đồ lưu kho loại Gia vị, nguyên liệu chính
 * không được là gia vị. Món đã lưu trước đây vẫn dùng được (không kiểm tra lại khi đọc/xem trước).
 */
function assertRecipeEntry(
  row: Awaited<ReturnType<typeof recipes.entries>>[number],
  role: string,
  schoolId: string,
  strictKind = false,
) {
  if (
    row.schoolId !== schoolId ||
    row.status !== "ACTIVE" ||
    row.Ingredient.status !== "ACTIVE"
  )
    throw new HttpError(
      422,
      "Nguyên liệu không còn hoạt động hoặc không thuộc trường",
    );
  if (role === "SEASONING" && row.handlingType !== "DRY_STOCK")
    throw new HttpError(422, "Gia vị phải được chọn từ đồ lưu kho của trường");
  if (strictKind && role === "SEASONING" && !isSeasoningEntry(row))
    throw new HttpError(422, "Gia vị phải được chọn từ đồ lưu kho loại Gia vị");
  if (strictKind && role === "MAIN" && isSeasoningEntry(row))
    throw new HttpError(422, "Gia vị không được chọn làm nguyên liệu chính");
  if (
    role === "MAIN" &&
    (row.Ingredient.Supplier.status !== "ACTIVE" ||
      !row.Ingredient.Supplier.schoolSupplierRelationships.length)
  )
    throw new HttpError(
      422,
      "Nguyên liệu chính phải từ nhà cung cấp đang liên kết với trường",
    );
}
export function aggregateDishRecipes(rows: RecipeRows) {
  const seasonings = new Map<
    string,
    {
      ingredientEntryId: string;
      name: string;
      quantityPerPortion: string;
      unit: string;
    }
  >();
  const dishes = rows.map((d) => {
    if (
      !d.dishIngredientEntries.length ||
      d.dishIngredientEntries.some(
        (r) => !["MAIN", "SEASONING"].includes(r.ingredientRole ?? ""),
      )
    )
      throw new HttpError(422, `Món “${d.name}”: công thức chưa đầy đủ.`);
    const ingredients: {
      ingredientId: string;
      quantityPerPortion: string;
      unit: string;
    }[] = [];
    for (const r of d.dishIngredientEntries) {
      const unit = r.IngredientEntry.Ingredient.defaultUnit;
      const q = convertQuantity(r.requiredQuantity, r.unit, unit);
      if (!q.gt(0)) throw new HttpError(422, "Định lượng công thức phải dương");
      if (r.ingredientRole === "MAIN")
        ingredients.push({
          ingredientId: r.IngredientEntry.ingredientId,
          quantityPerPortion: r.requiredQuantity.toString(),
          unit: r.unit,
        });
      else {
        // Cộng gia vị theo đơn vị của dòng công thức (g/ml) thay vì đơn vị kho (kg/lít):
        // định lượng đã nhân tỉ lệ như 1.6 g sẽ thành 0.0016 kg, vượt 3 chữ số lưu trữ.
        // Bếp luôn quy đổi theo `unit` lưu cùng định mức gia vị.
        const old = seasonings.get(r.ingredientEntryId);
        const seasoningUnit = old?.unit ?? r.unit;
        const total = convertQuantity(
          r.requiredQuantity,
          r.unit,
          seasoningUnit,
        ).add(old?.quantityPerPortion ?? 0);
        if (total.decimalPlaces() > 3 || total.gte("100000000000"))
          throw new HttpError(422, "Lượng gia vị quá lẻ. Kiểm tra đơn vị.");
        seasonings.set(r.ingredientEntryId, {
          ingredientEntryId: r.ingredientEntryId,
          name: r.IngredientEntry.Ingredient.name,
          quantityPerPortion: total.toString(),
          unit: seasoningUnit,
        });
      }
    }
    if (!ingredients.length)
      throw new HttpError(422, "Công thức món phải có nguyên liệu chính");
    return { dishId: d.id, ingredients };
  });
  return {
    dishes,
    seasonings: [...seasonings.values()],
    ingredientIds: [
      ...new Set(
        rows.flatMap((d) =>
          d.dishIngredientEntries.map((r) => r.IngredientEntry.ingredientId),
        ),
      ),
    ],
  };
}
export function selectDishGradeRecipes(
  rows: RecipeRows,
  gradeIds: readonly string[],
): RecipeRows {
  return rows.map((dish) => {
    // Thực đơn toàn trường dùng đúng mốc chuẩn (tỉ lệ 1).
    const portions = gradeIds.length
      ? gradeIds.map((gradeId) => {
          const portion = dish.gradeRecipes.find(
            (row) => row.gradeId === gradeId,
          )?.portionQuantity;
          if (portion === undefined)
            throw new HttpError(
              422,
              `Món “${dish.name}” thiếu khẩu phần của khối đã chọn.`,
            );
          return portion;
        })
      : [dish.standardQuantity];
    const scaled = portions.map((portion) =>
      scaleDishLines(
        dish.standardQuantity,
        portion,
        dish.dishIngredientEntries,
      ),
    );
    const canonical = (lines: (typeof scaled)[number]) =>
      JSON.stringify(
        lines
          .map((line) => ({
            id: line.ingredientEntryId,
            role: line.ingredientRole,
            quantity: convertQuantity(
              line.requiredQuantity,
              line.unit,
              line.IngredientEntry.Ingredient.defaultUnit,
            ).toString(),
            unit: line.IngredientEntry.Ingredient.defaultUnit,
          }))
          .sort((a, b) => a.id.localeCompare(b.id)),
      );
    if (scaled.some((lines) => canonical(lines) !== canonical(scaled[0])))
      throw new HttpError(
        422,
        `Món “${dish.name}” khác định lượng giữa các khối. Hãy tách thực đơn.`,
      );
    const tooSmall = scaled[0].find((line) => !line.requiredQuantity.gt(0));
    if (tooSmall)
      throw new HttpError(
        422,
        `Lượng “${tooSmall.IngredientEntry.Ingredient.name}” trong món “${dish.name}” quá nhỏ. Kiểm tra khẩu phần.`,
      );
    return { ...dish, dishIngredientEntries: scaled[0] };
  });
}

export async function readDatabaseMealRecipe(
  tx: RecipePrisma.TransactionClient,
  schoolId: string,
  ids: string[],
  gradeIds: readonly string[] = [],
) {
  let rows = await recipes.recipes(tx, schoolId, ids);
  if (rows.length !== ids.length || new Set(ids).size !== ids.length)
    throw new HttpError(422, "Món bị trùng hoặc không còn dùng.");
  rows = selectDishGradeRecipes(rows, gradeIds);
  const entries = await recipes.entries(tx, schoolId, [
    ...new Set(
      rows.flatMap((d) =>
        d.dishIngredientEntries.map((r) => r.ingredientEntryId),
      ),
    ),
  ]);
  for (const dish of rows)
    for (const line of dish.dishIngredientEntries) {
      const entry = entries.find((e) => e.id === line.ingredientEntryId);
      if (!entry)
        throw new HttpError(
          422,
          "Công thức chứa nguyên liệu không còn hoạt động trong trường",
        );
      assertRecipeEntry(entry, line.ingredientRole ?? "", schoolId);
    }
  return aggregateDishRecipes(ids.map((id) => rows.find((d) => d.id === id)!));
}
/**
 * Món nằm trong thực đơn đã gửi duyệt/đã duyệt chưa qua ngày ăn thì không sửa được gì;
 * `lockedUntil` là ngày ăn cuối cùng còn khóa.
 */
export function assertDishEditable(lockedUntil: Date | undefined) {
  if (!lockedUntil) return;
  const next = new Date(lockedUntil.getTime() + 24 * 60 * 60 * 1000);
  throw new HttpError(
    409,
    `Món đang có trong thực đơn đã gửi duyệt hoặc đã duyệt. Có thể sửa từ ngày ${formatDateDMY(next)}.`,
  );
}

/** Tên món không phân biệt hoa thường phải chưa có trong các món ACTIVE của trường (trừ id đang sửa/thay thế). */
export function assertDishNameFree(
  found: { id: string; status: string } | null,
  id?: string,
) {
  if (!found || found.status !== "ACTIVE" || found.id === id) return;
  throw new HttpError(409, DUPLICATE_DISH_NAME);
}

export function createDishRecipeService(
  connect: () => Promise<PrismaClient> = getPrisma,
) {
  return {
    async listCategories(principal: AuthPrincipal) {
      return withSchoolTransaction(
        await connect(),
        principal,
        "menu.view",
        async (tx, _actor, schoolId) =>
          (await recipes.categories(tx, schoolId)).map((item) => ({
            key: item.id,
            label: item.name,
          })),
      );
    },
    async writeCategory(
      id: string | undefined,
      name: string,
      principal: AuthPrincipal,
    ) {
      return withSchoolTransaction(
        await connect(),
        principal,
        id ? "menu.update" : "menu.create",
        async (tx, _actor, schoolId) => {
          if (id && !(await recipes.category(tx, schoolId, id)))
            throw new HttpError(404, "Không tìm thấy nhóm món của trường");
          const duplicate = await recipes.categoryByName(tx, schoolId, name);
          if (duplicate && duplicate.id !== id)
            throw new HttpError(409, "Tên nhóm món đã tồn tại");
          const item = id
            ? await recipes.updateCategory(tx, id, name)
            : await recipes.createCategory(tx, schoolId, name);
          return { key: item.id, label: item.name };
        },
      );
    },
    async removeCategory(id: string, principal: AuthPrincipal) {
      return withSchoolTransaction(
        await connect(),
        principal,
        "menu.update",
        async (tx, _actor, schoolId) => {
          const item = await recipes.category(tx, schoolId, id);
          if (!item)
            throw new HttpError(404, "Không tìm thấy nhóm món của trường");
          if (item._count.dishes)
            throw new HttpError(
              409,
              "Nhóm còn món. Hãy chuyển món trước khi xóa.",
            );
          await recipes.deleteCategory(tx, id);
          return { id };
        },
      );
    },
    async remove(id: string, principal: AuthPrincipal) {
      return withSchoolTransaction(
        await connect(),
        principal,
        "menu.update",
        async (tx, _actor, schoolId) => {
          const dish = await recipes.removable(tx, schoolId, id);
          if (!dish) throw new HttpError(404, "Không tìm thấy món của trường");
          if (Object.values(dish._count).some((count) => count > 0))
            throw new HttpError(409, "Món đã được dùng, không xóa được.");
          return recipes.remove(tx, id);
        },
      );
    },
    async catalog(query: ListQuery, principal: AuthPrincipal) {
      const db = await connect();
      return withSchoolTransaction(
        db,
        principal,
        "menu.view",
        async (tx, _actor, schoolId) => {
          const rows = await recipes.catalog(
            tx,
            schoolId,
            (query.page - 1) * query.limit,
            query.limit,
          );
          const modes = await recipes.editModes(
            tx,
            schoolId,
            rows.map((row) => row.id),
            vietnamToday(),
          );
          return {
            categories: (await recipes.categories(tx, schoolId)).map(
              (item) => ({
                key: item.id,
                label: item.name,
              }),
            ),
            items: rows.map((row) => recipeDTO(row, modes.get(row.id))),
          };
        },
      );
    },
    async versions(
      id: string,
      principal: AuthPrincipal,
    ): Promise<DishVersionListDTO> {
      const db = await connect();
      return withSchoolTransaction(
        db,
        principal,
        "menu.view",
        async (tx, _actor, schoolId) => {
          const rows = await recipes.versionChain(tx, schoolId, id);
          if (!rows.length)
            throw new HttpError(404, "Không tìm thấy món của trường");
          return {
            items: rows.map((row) => ({
              id: row.id,
              name: row.name,
              status: row.status,
              createdAt:
                row.createdAt instanceof Date
                  ? row.createdAt.toISOString()
                  : new Date(row.createdAt).toISOString(),
              isCurrent: row.status === "ACTIVE",
            })),
          };
        },
      );
    },
    async options(principal: AuthPrincipal) {
      const db = await connect();
      return withSchoolTransaction(
        db,
        principal,
        "menu.view",
        async (tx, _actor, schoolId) => {
          const entries = await recipes.entries(tx, schoolId);
          return {
            items: entries.map((e) => ({
              id: e.id,
              ingredientId: e.ingredientId,
              name: e.Ingredient.name,
              category: e.Ingredient.ingredientCategory?.categoryName ?? null,
              categoryId: e.Ingredient.categoryId ?? null,
              defaultUnit: e.Ingredient.defaultUnit,
              supplierId: e.Ingredient.supplierId,
              supplierName: e.Ingredient.Supplier.name,
              handlingType: e.handlingType,
              dryStockKind: e.dryStockKind,
              mainAllowed:
                !isSeasoningEntry(e) &&
                e.Ingredient.Supplier.status === "ACTIVE" &&
                e.Ingredient.Supplier.schoolSupplierRelationships.length > 0,
              seasoningAllowed: isSeasoningEntry(e),
            })),
          };
        },
      );
    },
    async preview(
      ids: string[],
      principal: AuthPrincipal,
      gradeIds: readonly string[] = [],
    ) {
      const db = await connect();
      return withSchoolTransaction(
        db,
        principal,
        "menu.view",
        (tx, _actor, schoolId) =>
          readDatabaseMealRecipe(tx, schoolId, ids, gradeIds),
      );
    },
    async save(
      id: string | undefined,
      input: DishRecipeWrite,
      principal: AuthPrincipal,
    ): Promise<DishSaveResponseDTO> {
      const db = await connect();
      return withSchoolTransaction(
        db,
        principal,
        id ? "menu.update" : "menu.create",
        async (tx, _actor, schoolId) => {
          const previous = id
            ? (await recipes.recipes(tx, schoolId, [id]))[0]
            : undefined;
          if (id && !previous)
            throw new HttpError(404, "Không tìm thấy món của trường");
          const editState = id
            ? (await recipes.editModes(tx, schoolId, [id], vietnamToday())).get(
                id,
              )
            : undefined;
          if (editState?.mode === "LOCKED")
            assertDishEditable(editState.lockedUntil ?? undefined);
          assertDishNameFree(
            await recipes.dishByName(tx, schoolId, input.name),
            id,
          );
          let categoryId: string | null | undefined = input.category;
          if (categoryId) {
            const legacy = dishCategoryOptions.find(
              (item) => item.key === categoryId,
            );
            const category = legacy
              ? await recipes.categoryByName(tx, schoolId, legacy.label)
              : await recipes.category(tx, schoolId, categoryId);
            if (!category)
              throw new HttpError(422, "Nhóm món không thuộc trường");
            categoryId = category.id;
          }
          const allLines = input.lines;
          // Mỗi khối phải ra định lượng > 0 cho mọi dòng sau khi nhân tỉ lệ và làm tròn.
          for (const profile of input.gradeRecipes ?? []) {
            const scaled = scaleDishLines(
              input.standardQuantity,
              profile.portionQuantity,
              input.lines,
            );
            if (scaled.some((line) => !line.requiredQuantity.gt(0)))
              throw new HttpError(422, "Khẩu phần quá nhỏ. Kiểm tra lại.");
          }
          const schoolGrades = await recipes.schoolGrades(tx, schoolId);
          if (schoolGrades !== null) {
            const schoolGradeIds = new Set(schoolGrades.map((g) => g.id));
            if (
              input.gradeRecipes?.some((p) => !schoolGradeIds.has(p.gradeId))
            ) {
              throw new HttpError(
                422,
                "Khối không thuộc trường đang đăng nhập",
              );
            }
            const effectiveProfiles =
              input.gradeRecipes ?? (id ? (previous?.gradeRecipes ?? []) : []);
            const coveredGradeIds = new Set(
              effectiveProfiles.map((p) => p.gradeId),
            );
            const missingGrades = schoolGrades.filter(
              (g) => !coveredGradeIds.has(g.id),
            );
            if (missingGrades.length > 0) {
              const missingNames = missingGrades
                .map((g) => g.name)
                .filter(Boolean);
              throw new HttpError(
                422,
                missingNames.length
                  ? `Vui lòng nhập khẩu phần cho đầy đủ các khối của trường (thiếu: ${missingNames.join(", ")})`
                  : "Vui lòng nhập khẩu phần cho đầy đủ các khối của trường",
              );
            }
          } else if (input.gradeRecipes?.length) {
            const grades = await recipes.grades(
              tx,
              schoolId,
              input.gradeRecipes.map((profile) => profile.gradeId),
            );
            if (grades.length !== input.gradeRecipes.length)
              throw new HttpError(
                422,
                "Khối không thuộc trường đang đăng nhập",
              );
          }
          const entryIds = [
            ...new Set(allLines.map((line) => line.ingredientEntryId)),
          ];
          const entries = await recipes.entries(tx, schoolId, entryIds);
          if (entries.length !== entryIds.length)
            throw new HttpError(
              422,
              "Nguyên liệu phải thuộc kho trường và đang hoạt động",
            );
          const standardUnit = await resolveMeasurementUnit(
            tx,
            input.standardUnit,
            previous?.standardUnit,
          );
          const comparisonLines: { requiredQuantity: string; unit: string }[] =
            [];
          let lineUnitError: HttpError | undefined;
          for (const line of allLines) {
            let unit = line.unit;
            try {
              const resolved = await resolveMeasurementUnit(
                tx,
                line.unit,
                (previous?.dishIngredientEntries ?? []).some(
                  (old) =>
                    old.ingredientEntryId === line.ingredientEntryId &&
                    old.unit === line.unit,
                ),
              );
              unit = resolved.symbol;
            } catch (error) {
              if (!(error instanceof HttpError) || error.statusCode !== 422)
                throw error;
              // Dùng chuỗi gốc để so mốc, rồi báo lỗi danh mục của dòng.
              lineUnitError ??= error;
            }
            comparisonLines.push({
              requiredQuantity: line.requiredQuantity,
              unit,
            });
          }
          const standardIssue = standardQuantityIssue(
            comparisonLines,
            input.standardQuantity,
            standardUnit.symbol,
            standardUnit.group,
          );
          if (standardIssue) throw new HttpError(400, standardIssue);
          if (lineUnitError) throw lineUnitError;
          for (const line of allLines) {
            const entry = entries.find((e) => e.id === line.ingredientEntryId)!;
            assertRecipeEntry(entry, line.ingredientRole, schoolId, true);
            convertQuantity(
              new RecipePrisma.Decimal(line.requiredQuantity),
              line.unit,
              entry.Ingredient.defaultUnit,
            );
          }
          let schoolMealIds: string[] | undefined;
          if (input.mealCodes !== undefined) {
            const meals = input.mealCodes.length
              ? await recipes.schoolMealsByCode(tx, schoolId, input.mealCodes)
              : [];
            if (meals.length !== input.mealCodes.length)
              throw new HttpError(
                400,
                "Mã bữa ăn không thuộc trường hoặc bữa ăn không còn hoạt động.",
              );
            schoolMealIds = meals.map((meal) => meal.id);
          }
          if (editState?.mode === "NEW_VERSION" && id) {
            const nextCategoryId =
              categoryId !== undefined
                ? categoryId
                : (previous?.categoryId ?? null);
            const row = await recipes.forkDish(
              tx,
              schoolId,
              id,
              input.name,
              input.description ?? null,
              { quantity: input.standardQuantity, unit: standardUnit.symbol },
              nextCategoryId,
              input.lines,
            );
            if (!row) throw new HttpError(404, "Không tìm thấy món của trường");
            let forkMealIds = schoolMealIds;
            if (forkMealIds === undefined && previous?.schoolMeals?.length) {
              if (
                previous.schoolMeals.every(
                  (link) =>
                    "schoolMealId" in link &&
                    typeof link.schoolMealId === "string",
                )
              ) {
                forkMealIds = previous.schoolMeals.map(
                  (link) => link.schoolMealId,
                );
              } else {
                forkMealIds = (
                  await recipes.schoolMealsByCode(
                    tx,
                    schoolId,
                    previous.schoolMeals.map((link) => link.schoolMeal.code),
                  )
                ).map((meal) => meal.id);
              }
            }
            if (forkMealIds?.length) {
              await recipes.replaceSchoolMeals(
                tx,
                schoolId,
                row.id,
                forkMealIds,
                false,
              );
            }
            const nextGradeRecipes =
              input.gradeRecipes ??
              previous?.gradeRecipes?.map((profile) => ({
                gradeId: profile.gradeId,
                portionQuantity: profile.portionQuantity.toString(),
              }));
            if (nextGradeRecipes?.length) {
              await recipes.saveGradeRecipes(
                tx,
                schoolId,
                row.id,
                nextGradeRecipes,
              );
            }
            const updatedMenuIds = await replaceDishInEditableMenus(
              tx,
              schoolId,
              id,
              row.id,
              readDatabaseMealRecipe,
            );
            const finalRow =
              forkMealIds?.length || nextGradeRecipes?.length
                ? ((await recipes.recipes(tx, schoolId, [row.id]))[0] ?? row)
                : row;
            const finalEditState = (
              await recipes.editModes(tx, schoolId, [row.id], vietnamToday())
            ).get(row.id);
            return {
              ...recipeDTO(finalRow, finalEditState),
              replacedDishId: id,
              updatedMenuIds,
            };
          }
          const row = await recipes.save(
            tx,
            schoolId,
            id,
            input.name,
            input.description ?? null,
            { quantity: input.standardQuantity, unit: standardUnit.symbol },
            categoryId,
            input.lines,
          );
          if (!row) throw new HttpError(404, "Không tìm thấy món của trường");
          if (schoolMealIds)
            await recipes.replaceSchoolMeals(
              tx,
              schoolId,
              row.id,
              schoolMealIds,
              id !== undefined,
            );
          if (input.gradeRecipes) {
            await recipes.saveGradeRecipes(
              tx,
              schoolId,
              row.id,
              input.gradeRecipes,
            );
          }
          const finalRow =
            schoolMealIds || input.gradeRecipes
              ? ((await recipes.recipes(tx, schoolId, [row.id]))[0] ?? row)
              : row;
          return {
            ...recipeDTO(finalRow, editState),
            replacedDishId: null,
            updatedMenuIds: [],
          };
        },
      );
    },
  };
}
export const dishRecipeService = createDishRecipeService();
