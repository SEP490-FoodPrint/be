import { ROLES } from "../../constants/roles";
import { notifyMenuDecision } from "../menu-notification/menu-notification.service";
import type { AuthPrincipal } from "../../types/auth";
import { withSchoolTransaction } from "../../utils/authorization";
import { HttpError } from "../../utils/http-error";
import { listScopes } from "../../utils/resource-access";
import {
  calculateAcademicWeekNumber,
  getSchoolMonday,
} from "../../utils/date-time";
import { assertCompleteMenuWeek } from "../../utils/menu-week";
import { assertNoUnselectedMealDishes } from "../../utils/menu-meals";
import { mealCodeOf, orderedMealCodes } from "../../utils/school-meal-code";
import type {
  MenuApprovalDecisionRequestDTO,
  MenuApprovalWeekQueryRequestDTO,
} from "./menu-approval.request.dto";
import type {
  MenuApprovalDecisionResponseDTO,
  MenuApprovalDetailResponseDTO,
  MenuApprovalDishResponseDTO,
  MenuApprovalWeekOptionDTO,
  MenuApprovalWeekResponseDTO,
} from "./menu-approval.response.dto";
import {
  menuApprovalRepository,
  type ApprovalDecisionRow,
  type ApprovalDetailRow,
  type MenuApprovalRepository,
  type SubmittedWeekRow,
} from "./menu-approval.repository";

const dayLabels = [
  "Chủ Nhật",
  "Thứ Hai",
  "Thứ Ba",
  "Thứ Tư",
  "Thứ Năm",
  "Thứ Sáu",
  "Thứ Bảy",
] as const;

function formatDate(value: Date): string {
  return new Intl.DateTimeFormat("vi-VN", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    timeZone: "Asia/Ho_Chi_Minh",
  }).format(value);
}

function formatDateTime(value: Date | null): string | null {
  return value
    ? new Intl.DateTimeFormat("vi-VN", {
        dateStyle: "short",
        timeStyle: "short",
        timeZone: "Asia/Ho_Chi_Minh",
      }).format(value)
    : null;
}

function requireBoardSchool(principal: AuthPrincipal): string {
  if (
    principal.role !== ROLES.SCHOOL_MANAGEMENT_BOARD ||
    principal.orgType !== "SCHOOL" ||
    !principal.schoolId
  ) {
    throw new HttpError(403, "Chỉ Ban Giám hiệu được duyệt thực đơn");
  }
  return principal.schoolId;
}

const NUTRITION_ROLE_LABEL = "Nhân viên Dinh dưỡng";

function mapDetail(
  menu: ApprovalDetailRow,
  registeredPortions: number,
): MenuApprovalDetailResponseDTO {
  const boardReview =
    menu.status === "PENDING_APPROVAL"
      ? undefined
      : menu.menuReviewRecords.find(
          (review) => review.User.Role.code === ROLES.SCHOOL_MANAGEMENT_BOARD,
        );
  const schoolMeals = menu.School.schoolMeals;
  const mealNames = new Map(schoolMeals.map(({ code, name }) => [code, name]));
  const days = menu.menuDays.map((day) => {
    const dishesByMeal = new Map<string, MenuApprovalDishResponseDTO[]>();
    const supplierOf = (placement: (typeof day.menuDayDishes)[number]) =>
      [
        ...new Set(
          placement.ingredients.map((link) => link.ingredient.Supplier.name),
        ),
      ].join(", ") || null;
    // Món thay thế (nhóm suất riêng dị ứng) hiện bên dưới món bị thay, không thành dòng riêng.
    const pairs = new Map<string, ReturnType<typeof pairSubstituteDishes>>();
    for (const mealType of new Set(day.menuDayDishes.map(mealCodeOf)))
      pairs.set(
        mealType,
        pairSubstituteDishes(
          day.menuDayDishes
            .filter((row) => mealCodeOf(row) === mealType)
            .map((row) => row.dishId),
          (day.portionGroups ?? [])
            .filter((group) => group.schoolMeal.code === mealType)
            .map((group) => ({
              isDefault: group.isDefault,
              dishIds: group.dishes.map(({ dishId }) => dishId),
            })),
        ),
      );
    for (const placement of day.menuDayDishes) {
      const mealType = mealCodeOf(placement);
      const paired = pairs.get(mealType)!;
      if (paired.nested.has(placement.dishId)) continue;
      const dishes = dishesByMeal.get(mealType) ?? [];
      const mealGroups = (day.portionGroups ?? []).filter(
        (group) => group.schoolMeal.code === mealType,
      );
      const inGroup = (group: (typeof mealGroups)[number]) =>
        group.dishes.some(({ dishId }) => dishId === placement.dishId);
      const specialPortionGroups = mealGroups.some(
        (group) => group.isDefault && inGroup(group),
      )
        ? []
        : mealGroups
            .filter((group) => !group.isDefault && inGroup(group))
            .map((group) => group.name);
      const substituteDishes = (
        paired.substitutesOf.get(placement.dishId) ?? []
      )
        .map((dishId) => day.menuDayDishes.find((row) => row.dishId === dishId))
        .filter((row): row is NonNullable<typeof row> => Boolean(row))
        .map((row) => ({
          name: row.Dish.name,
          description: row.Dish.description,
          supplier: supplierOf(row),
        }));
      dishes.push({
        ...(specialPortionGroups.length ? { specialPortionGroups } : {}),
        ...(substituteDishes.length ? { substituteDishes } : {}),
        name: placement.Dish.name,
        description: placement.Dish.description,
        supplier: supplierOf(placement),
      });
      dishesByMeal.set(mealType, dishes);
    }
    return {
      id: day.id,
      shortLabel: dayLabels[day.menuDate.getUTCDay()] ?? "",
      date: formatDate(day.menuDate),
      // Số suất lớp đăng ký ăn bán trú (không phải số GVCN điểm danh trong ngày).
      portions: registeredPortions,
      lunch: dishesByMeal.get("LUNCH") ?? [],
      snack: dishesByMeal.get("AFTERNOON") ?? [],
      meals: orderedMealCodes(
        day.menuDayDishes.map(mealCodeOf),
        schoolMeals,
      ).map((mealType) => ({
        mealType,
        mealName: mealNames.get(mealType) ?? null,
        dishes: dishesByMeal.get(mealType) ?? [],
      })),
    };
  });
  const supplierIds = new Set(
    menu.menuDays.flatMap((day) =>
      day.menuDayDishes.flatMap((placement) =>
        placement.ingredients.map((link) => link.ingredient.Supplier.id),
      ),
    ),
  );
  const firstDate = menu.menuDays[0]?.menuDate ?? menu.weekStartDate;
  const lastDate = menu.menuDays.at(-1)?.menuDate ?? menu.weekStartDate;

  return {
    id: menu.id,
    optionalMealIds: menu.optionalMeals.map((meal) => meal.schoolMealId),
    title: menu.title,
    isSchoolWide: menu.isSchoolWide,
    grades: (menu.grades ?? []).map((grade) => ({
      id: grade.gradeId,
      name: grade.grade.name,
    })),
    status: menu.status,
    canDecide: menu.status === "PENDING_APPROVAL",
    submittedAt: formatDateTime(menu.submittedAt),
    submissionVersion: menu.submittedAt?.toISOString() ?? null,
    summary: {
      audience:
        menu.grades?.map((grade) => grade.grade.name).join(", ") ||
        "Toàn trường",
      audienceDetail: "Số suất là tổng suất các lớp đăng ký ăn bán trú",
      servingPeriod: `${formatDate(firstDate)} - ${formatDate(lastDate)}`,
      proposer: menu.User?.fullName ?? NUTRITION_ROLE_LABEL,
      proposerDetail: `${NUTRITION_ROLE_LABEL} · ${menu.School.name}`,
      supplier: `${supplierIds.size} nhà cung cấp`,
    },
    days,
    approval: {
      approver: boardReview?.User.fullName ?? null,
      role: "Ban Giám hiệu",
      note: boardReview?.feedback ?? "",
      reviewedAt: formatDateTime(boardReview?.reviewedAt ?? null),
    },
  };
}

const DAY_MS = 86400000;
const isoDate = (value: Date) => value.toISOString().slice(0, 10);
const fridayOf = (monday: Date) => new Date(monday.getTime() + 4 * DAY_MS);

/** Số tuần theo năm học chứa tuần bắt đầu từ `monday`; null nếu ngoài mọi năm học. */
function academicWeekNumber(
  monday: Date,
  years: { startDate: Date; endDate: Date }[],
): number | null {
  const year = years.find(
    (item) =>
      getSchoolMonday(item.startDate) <= monday &&
      monday.getTime() < getSchoolMonday(item.endDate).getTime() + 7 * DAY_MS,
  );
  return year ? calculateAcademicWeekNumber(monday, year.startDate) : null;
}

/** Gom số thực đơn đã gửi theo tuần, mới nhất trước, kèm số tuần năm học. */
function weekOptions(
  rows: SubmittedWeekRow[],
  years: { startDate: Date; endDate: Date }[],
): MenuApprovalWeekOptionDTO[] {
  const byWeek = new Map<string, MenuApprovalWeekOptionDTO>();
  for (const row of rows) {
    const key = isoDate(row.weekStartDate);
    const option = byWeek.get(key) ?? {
      weekStartDate: key,
      weekEndDate: isoDate(fridayOf(row.weekStartDate)),
      weekNumber: academicWeekNumber(new Date(key + "T00:00:00.000Z"), years),
      total: 0,
      pending: 0,
    };
    option.total += row.count;
    if (row.status === "PENDING_APPROVAL") option.pending += row.count;
    byWeek.set(key, option);
  }
  return [...byWeek.values()].sort((a, b) =>
    b.weekStartDate.localeCompare(a.weekStartDate),
  );
}

/** Mặc định: tuần còn chờ duyệt mới nhất, nếu không có thì tuần mới nhất. */
function defaultWeek(weeks: MenuApprovalWeekOptionDTO[]): string | null {
  return (
    weeks.find((week) => week.pending > 0)?.weekStartDate ??
    weeks[0]?.weekStartDate ??
    null
  );
}

const gradeCollator = new Intl.Collator("vi", { numeric: true });
// Thực đơn toàn trường đứng đầu, sau đó theo tên khối (Khối 1, Khối 2, ...)
const menuSortKey = (menu: MenuApprovalDetailResponseDTO) =>
  menu.isSchoolWide ? "" : menu.grades.map((grade) => grade.name).join(", ");

function assertReady(menu: ApprovalDecisionRow): void {
  if (!menu.menuDays.length) {
    throw new HttpError(422, "Thực đơn chưa có ngày ăn");
  }
  if (
    menu.menuDays.some(
      (day) =>
        !day.menuDayDishes.length ||
        day.menuDayDishes.some(
          (dish) => dish.Dish.status !== "ACTIVE" || !dish.ingredients.length,
        ),
    )
  ) {
    throw new HttpError(422, "Còn món chưa có định lượng.");
  }
}

export type MenuDecisionNotifier = typeof notifyMenuDecision;

/**
 * Ghép món thay thế với món bị thay trong một bữa: mỗi nhóm suất riêng có món mà nhóm thường không có (món thay thế)
 * và thiếu món của nhóm thường (món bị thay). Ghép theo thứ tự món trong bữa; món thay thừa gắn vào món bị thay cuối.
 * Nhóm chỉ thêm món (không bỏ món nào) thì không ghép, món đó vẫn hiện thành dòng riêng.
 */
export function pairSubstituteDishes(
  order: readonly string[],
  groups: readonly { isDefault: boolean; dishIds: readonly string[] }[],
) {
  const substitutesOf = new Map<string, string[]>();
  const nested = new Set<string>();
  const defaults = groups.find((group) => group.isDefault);
  if (!defaults) return { substitutesOf, nested };
  const defaultIds = new Set(defaults.dishIds);
  for (const group of groups) {
    if (group.isDefault) continue;
    const ids = new Set(group.dishIds);
    const removed = order.filter((id) => defaultIds.has(id) && !ids.has(id));
    const added = order.filter((id) => ids.has(id) && !defaultIds.has(id));
    if (!removed.length || !added.length) continue;
    added.forEach((id, index) => {
      const target = removed[Math.min(index, removed.length - 1)];
      const list = substitutesOf.get(target) ?? [];
      if (!list.includes(id)) list.push(id);
      substitutesOf.set(target, list);
      nested.add(id);
    });
  }
  return { substitutesOf, nested };
}

export function createMenuApprovalService(
  repository: MenuApprovalRepository = menuApprovalRepository,
  // Chỉ gửi email khi chạy với repository thật (test dùng repository giả sẽ không gửi mail).
  notifier: MenuDecisionNotifier | null = repository === menuApprovalRepository
    ? notifyMenuDecision
    : null,
) {
  return {
    /** Chi tiết mọi thực đơn đã gửi của một tuần trong một lần gọi. */
    async getWeek(
      query: MenuApprovalWeekQueryRequestDTO,
      principal: AuthPrincipal,
    ): Promise<MenuApprovalWeekResponseDTO> {
      const schoolId = requireBoardSchool(principal);
      // Phạm vi danh sách theo ma trận phân quyền: menu.view + lọc theo trường
      const scope = listScopes.menu(principal);
      const submitted = await repository.listSubmittedWeeks(scope);
      // Chỉ tải năm học khi có tuần đã gửi để đánh số tuần
      const years = submitted.length
        ? await repository.academicYears(await repository.connect(), schoolId)
        : [];
      const weeks = weekOptions(submitted, years);
      const selected = query.date
        ? isoDate(getSchoolMonday(query.date))
        : defaultWeek(weeks);
      if (!selected) {
        return {
          weekStartDate: null,
          weekEndDate: null,
          weekNumber: null,
          weeks,
          menus: [],
        };
      }
      const monday = new Date(selected + "T00:00:00.000Z");
      const rows = await repository.findWeekDetails(scope, monday);
      const menus = await Promise.all(
        rows.map(async (row) =>
          mapDetail(
            row,
            await repository.findRegisteredPortions(
              schoolId,
              row.isSchoolWide
                ? []
                : (row.grades?.map((grade) => grade.gradeId) ?? []),
            ),
          ),
        ),
      );
      menus.sort((a, b) =>
        gradeCollator.compare(menuSortKey(a), menuSortKey(b)),
      );
      return {
        weekStartDate: selected,
        weekEndDate: isoDate(fridayOf(monday)),
        weekNumber: academicWeekNumber(monday, years),
        weeks,
        menus,
      };
    },

    async decide(
      id: string,
      input: MenuApprovalDecisionRequestDTO,
      principal: AuthPrincipal,
    ): Promise<MenuApprovalDecisionResponseDTO> {
      const permission =
        input.decision === "APPROVED" ? "menu.approve" : "menu.review";
      const database = await repository.connect();
      const result: MenuApprovalDecisionResponseDTO =
        await withSchoolTransaction(
          database,
          principal,
          permission,
          async (tx, actor, schoolId) => {
            requireBoardSchool(actor);
            const menu = await repository.findForDecision(tx, id, schoolId);
            if (!menu) {
              throw new HttpError(404, "Không tìm thấy thực đơn của trường");
            }
            if (menu.status !== "PENDING_APPROVAL") {
              throw new HttpError(409, "Thực đơn chưa chờ duyệt");
            }
            if (
              input.submissionVersion &&
              input.submissionVersion !== menu.submittedAt?.toISOString()
            ) {
              throw new HttpError(
                409,
                "Thực đơn đã được chỉnh sửa và gửi lại. Vui lòng tải lại trước khi duyệt.",
              );
            }
            if (input.decision === "APPROVED") {
              const optionalMealIds = menu.optionalMeals.map(
                (meal) => meal.schoolMealId,
              );
              assertNoUnselectedMealDishes(
                menu.menuDays.map((day) => ({
                  meals: [
                    ...day.menuDayDishes.map((dish) => ({
                      mealType: mealCodeOf(dish),
                      dishes: [dish],
                      seasonings: [],
                    })),
                    ...day.mealSeasonings.map((line) => ({
                      mealType: mealCodeOf(line),
                      dishes: [],
                      seasonings: [line],
                    })),
                  ],
                })),
                menu.School.schoolMeals,
                optionalMealIds,
              );
              assertCompleteMenuWeek(
                {
                  ...menu,
                  menuDays: menu.menuDays.map((day) => ({
                    ...day,
                    menuDayDishes: day.menuDayDishes.map((dish) => ({
                      mealType: mealCodeOf(dish),
                    })),
                  })),
                },
                await repository.academicYears(tx, schoolId),
                menu.School.schoolMeals,
                optionalMealIds,
              );
              assertReady(menu);
            }

            const status =
              input.decision === "APPROVED" ? "APPROVED" : "REVISION_REQUIRED";
            const review = await repository.createReview(tx, {
              weeklyMenuId: id,
              reviewerUserId: actor.id,
              decision: input.decision,
              feedback: input.feedback,
            });
            await repository.updateAllDays(tx, id, status);
            await repository.updateWeek(
              tx,
              id,
              status,
              status === "APPROVED" ? review.reviewedAt : null,
            );
            if (notifier)
              await notifier(
                id,
                {
                  status,
                  feedback: input.feedback,
                  reviewerName: review.User.fullName,
                  reviewedAt: review.reviewedAt,
                },
                { db: tx },
              );
            return {
              weeklyMenuId: id,
              weeklyStatus: status,
              reviewedAt: review.reviewedAt.toISOString(),
              reviewer: {
                id: review.User.id,
                fullName: review.User.fullName,
              },
            };
          },
        );
      return result;
    },
  };
}

export const menuApprovalService = createMenuApprovalService();
export type MenuApprovalService = ReturnType<typeof createMenuApprovalService>;
