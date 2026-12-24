import { ORG_TYPES, ROLES } from "../../constants/roles";
import type { AuthPrincipal } from "../../types/auth";
import { getPrisma } from "../../utils/database";
import {
  getSchoolMonday,
  isoDateOnly,
  vietnamToday,
} from "../../utils/date-time";
import { HttpError } from "../../utils/http-error";
import { listScopes } from "../../utils/resource-access";
import { formatMealTime } from "../../utils/school-meal-code";
import { loadForecastDemand } from "../supply-order/fresh-demand.service";
import {
  findPreferredApprovedWeek,
  loadSupplierSchoolScope,
  loadSupplierSchoolWeek,
  loadSupplierSchoolWeekSummaries,
  type SupplierContractDates,
  type SupplierForecastDb,
} from "./supplier-supply-forecast.repository";
import type {
  SupplierForecastSchoolsQuery,
  SupplierForecastSchoolWeekRequest,
} from "./supplier-supply-forecast.request.dto";
import type {
  SupplierForecastBatchWindow,
  SupplierForecastDayMenu,
  SupplierForecastSchool,
  SupplierForecastSchoolsResponse,
  SupplierForecastSchoolWeekResponse,
  SupplierForecastWeekBatch,
  SupplierForecastWeekDay,
  SupplierForecastWeekItem,
} from "./supplier-supply-forecast.response.dto";

const supplierForecastRoles: readonly string[] = [
  ROLES.INGREDIENT_SUPPLIER_ADMIN,
  ROLES.INGREDIENT_SUPPLIER_STAFF,
  "INGREDIENT_SUPPLIER",
];
const schoolNameOrder = new Intl.Collator("vi");

export function supplierSupplyForecastScope(principal: AuthPrincipal) {
  if (
    !supplierForecastRoles.includes(principal.role) ||
    principal.orgType !== ORG_TYPES.SUPPLIER ||
    !principal.supplierId ||
    principal.schoolId ||
    principal.communeFoodSafetyUnitId
  ) {
    throw new HttpError(403, "Chức năng chỉ dành cho nhà cung cấp.");
  }
  listScopes.delivery(principal);
  return { supplierId: principal.supplierId };
}

/** Ngày và mốc hợp đồng đều dùng giá trị @db.Date (00:00 UTC). */
export function isDateInContracts(
  date: Date,
  contracts: readonly SupplierContractDates[],
): boolean {
  return contracts.some(
    ({ startsOn, endsOn }) =>
      (startsOn === null || startsOn <= date) &&
      (endsOn === null || date <= endsOn),
  );
}

function addDays(date: Date, days: number): Date {
  const result = new Date(date);
  result.setUTCDate(result.getUTCDate() + days);
  return result;
}

type WeekDetail = Awaited<ReturnType<typeof loadSupplierSchoolWeek>>;
type DetailSchool = NonNullable<WeekDetail["school"]>;
const roundQuantity = (value: number) => Number(value.toFixed(3));

function dayMenuStatus(
  menuStatus: Exclude<SupplierForecastDayMenu["menuStatus"], "PARTIAL_MENU">,
): SupplierForecastDayMenu {
  return { menuStatus, approvedGrades: null, totalGrades: null };
}

function summarizeDayMenus(
  menus: DetailSchool["weeklyMenus"],
  classes: DetailSchool["classes"],
): SupplierForecastDayMenu {
  const approvedMenus = menus.filter(({ status }) => status === "APPROVED");
  if (!approvedMenus.length) return dayMenuStatus("NO_MENU");
  const grades = new Set(classes.map(({ gradeId }) => gradeId));
  if (grades.has(null)) return dayMenuStatus("DATA_INCOMPLETE");
  if (approvedMenus.some(({ isSchoolWide }) => isSchoolWide))
    return dayMenuStatus("OK");
  const approvedGrades = new Set(
    approvedMenus.flatMap(({ grades }) => grades.map(({ gradeId }) => gradeId)),
  );
  const covered = [...grades].filter(
    (gradeId) => gradeId !== null && approvedGrades.has(gradeId),
  ).length;
  return covered === grades.size
    ? dayMenuStatus("OK")
    : {
        menuStatus: "PARTIAL_MENU",
        approvedGrades: covered,
        totalGrades: grades.size,
      };
}

/** Chuyến còn đang chuẩn bị, đang giao hoặc chờ trường kiểm tra. */
const OPEN_DELIVERY_STATUSES = new Set([
  "CREATED",
  "PREPARING",
  "IN_TRANSIT",
  "ARRIVED",
  "PENDING_APPROVAL",
  "APPROVED",
]);

/**
 * Đơn đã giao xong: có chuyến được trường kiểm tra nhận (RECEIVED) và không còn chuyến nào đang giao hay chờ
 * kiểm tra. Chuyến bị từ chối không tính; bị từ chối mà chưa giao lại thì đơn vẫn là "Đã đặt".
 */
function orderDelivered(order: { deliveries?: { status: string }[] }) {
  const deliveries = order.deliveries ?? [];
  return (
    deliveries.some(({ status }) => status === "RECEIVED") &&
    !deliveries.some(({ status }) => OPEN_DELIVERY_STATUSES.has(status))
  );
}

function mapWeekBatch(
  batchNo: 1 | 2,
  deliveryTime: Date | undefined,
  orders: WeekDetail["orders"],
): SupplierForecastWeekBatch {
  const items = new Map<string, SupplierForecastWeekItem>();
  for (const order of orders) {
    for (const item of order.supplyRequestItems) {
      const { ingredientEntryId, unit, requestedQuantity } = item;
      const quantity = requestedQuantity.toNumber();
      const existing = items.get(ingredientEntryId);
      if (existing) {
        existing.quantity = roundQuantity(existing.quantity + quantity);
      } else {
        items.set(ingredientEntryId, {
          ingredientEntryId,
          name: item.IngredientEntry.Ingredient.name,
          unit,
          quantity,
        });
      }
    }
  }
  return {
    batchNo,
    status: !orders.length
      ? "NONE"
      : orders.every(orderDelivered)
        ? "DELIVERED"
        : "ORDERED",
    deliveryTime: formatMealTime(deliveryTime ?? null),
    items: [...items.values()],
    orders: orders.map(({ id, requestNo }) => ({ requestId: id, requestNo })),
  };
}

function batchWindow(
  start: Date | undefined,
  end: Date | undefined,
): SupplierForecastBatchWindow | null {
  const startTime = formatMealTime(start ?? null);
  const endTime = formatMealTime(end ?? null);
  return startTime || endTime ? { start: startTime, end: endTime } : null;
}

type WeekSchool = Awaited<
  ReturnType<typeof loadSupplierSchoolWeekSummaries>
>["schools"][number];

/**
 * Cả tuần nghỉ bán trú: mọi ngày Thứ Hai–Thứ Sáu trong hạn hợp đồng đều thuộc một đợt tạm dừng.
 * Cùng quy tắc với chi tiết ngày (MEAL_PAUSED), để tóm tắt tuần không báo thiếu thực đơn.
 */
export function isWeekMealPaused(
  pauses: readonly { fromDate: Date; toDate: Date | null }[],
  contracts: readonly SupplierContractDates[],
  weekStart: Date,
): boolean {
  if (!pauses.length) return false;
  const days = Array.from(
    { length: 5 },
    (_, offset) => new Date(weekStart.getTime() + offset * 86_400_000),
  ).filter((day) => isDateInContracts(day, contracts));
  return (
    days.length > 0 &&
    days.every((day) =>
      pauses.some(
        ({ fromDate, toDate }) =>
          fromDate <= day && (toDate === null || day <= toDate),
      ),
    )
  );
}

function menuStatus(
  week: WeekSchool | undefined,
  contracts: readonly SupplierContractDates[],
  weekStart: Date,
): SupplierForecastSchool["week"]["menuStatus"] {
  if (week && isWeekMealPaused(week.mealPauses, contracts, weekStart))
    return "MEAL_PAUSED";
  if (!week?.weeklyMenus.length) return "NO_MENU";
  if (week.weeklyMenus.some((menu) => menu.isSchoolWide)) return "OK";
  const approvedGrades = new Set(
    week.weeklyMenus.flatMap((menu) =>
      menu.grades.map(({ gradeId }) => gradeId),
    ),
  );
  return week.classes.every(
    ({ gradeId }) => gradeId !== null && approvedGrades.has(gradeId),
  )
    ? "OK"
    : "PARTIAL_MENU";
}

export function createSupplierSupplyForecastService(
  getDb: () => Promise<SupplierForecastDb> = getPrisma,
  now: () => Date = () => new Date(),
  loadDemand: typeof loadForecastDemand = loadForecastDemand,
) {
  return {
    async listSchools(
      query: SupplierForecastSchoolsQuery,
      principal: AuthPrincipal,
    ): Promise<SupplierForecastSchoolsResponse> {
      const { supplierId } = supplierSupplyForecastScope(principal);
      const weekStart =
        query.weekStart ?? addDays(getSchoolMonday(vietnamToday(now())), 7);
      const nextMonday = addDays(weekStart, 7);
      const db = await getDb();
      const scope = await loadSupplierSchoolScope(db, supplierId);
      const response: SupplierForecastSchoolsResponse = {
        weekStart: isoDateOnly(weekStart),
        intakePaused: scope.intakePaused,
        schools: [],
      };
      if (!scope.schools.length) return response;

      const summary = await loadSupplierSchoolWeekSummaries(
        db,
        supplierId,
        scope.schools.map(({ schoolId }) => schoolId),
        weekStart,
        nextMonday,
      );
      const weeks = new Map(
        summary.schools.map((school) => [school.id, school]),
      );
      const orderCounts = new Map<string, number>();
      for (const { schoolId } of summary.orderedCells) {
        orderCounts.set(schoolId, (orderCounts.get(schoolId) ?? 0) + 1);
      }

      response.schools = scope.schools.map((school) => {
        const week = weeks.get(school.schoolId);
        const menuDates = new Set<string>();
        for (const { menuDate } of (week?.weeklyMenus ?? []).flatMap(
          (menu) => menu.menuDays,
        )) {
          const paused = week?.mealPauses.some(
            ({ fromDate, toDate }) =>
              fromDate <= menuDate && (toDate === null || menuDate <= toDate),
          );
          if (!paused && isDateInContracts(menuDate, school.contracts)) {
            menuDates.add(isoDateOnly(menuDate));
          }
        }
        const endsInWeek = school.contracts
          .flatMap(({ endsOn }) =>
            endsOn && endsOn >= weekStart && endsOn < nextMonday
              ? [isoDateOnly(endsOn)]
              : [],
          )
          .sort();
        return {
          schoolId: school.schoolId,
          schoolName: school.schoolName,
          relationshipStatus: school.relationshipStatus,
          contractEndsOn: endsInWeek[0] ?? null,
          batch1: batchWindow(
            school.windows.get("SUPPLY_REQUEST_BATCH_1"),
            school.windows.get("DELIVERY_RECEIPT_BATCH_1"),
          ),
          batch2: batchWindow(
            school.windows.get("SUPPLY_REQUEST_BATCH_2"),
            school.windows.get("DELIVERY_RECEIPT_BATCH_2"),
          ),
          week: {
            menuStatus: menuStatus(week, school.contracts, weekStart),
            orderedCells: orderCounts.get(school.schoolId) ?? 0,
            totalCells: menuDates.size * 2,
          },
        };
      });
      response.schools.sort(
        (a, b) =>
          (a.batch1?.start ?? "24:00").localeCompare(
            b.batch1?.start ?? "24:00",
          ) || schoolNameOrder.compare(a.schoolName, b.schoolName),
      );
      return response;
    },

    async getSchoolWeek(
      query: SupplierForecastSchoolWeekRequest,
      principal: AuthPrincipal,
    ): Promise<SupplierForecastSchoolWeekResponse> {
      const { supplierId } = supplierSupplyForecastScope(principal);
      const { schoolId } = query;
      const db = await getDb();
      const {
        schools: [scope],
        intakePaused,
      } = await loadSupplierSchoolScope(db, supplierId, schoolId);
      if (!scope)
        throw new HttpError(
          404,
          "Không tìm thấy trường trong phạm vi hợp đồng.",
        );

      let weekStart = query.weekStart;
      let defaultWeekReason: SupplierForecastSchoolWeekResponse["defaultWeekReason"] =
        null;
      if (!weekStart) {
        const currentMonday = getSchoolMonday(vietnamToday(now()));
        const nextMonday = addDays(currentMonday, 7);
        const preferred = await findPreferredApprovedWeek(
          db,
          schoolId,
          currentMonday,
          nextMonday,
        );
        weekStart = preferred?.weekStartDate ?? nextMonday;
        if (!preferred) defaultWeekReason = "NONE";
        else if (weekStart.getTime() === nextMonday.getTime())
          defaultWeekReason = "NEXT";
        else if (weekStart.getTime() === currentMonday.getTime())
          defaultWeekReason = "CURRENT";
        else defaultWeekReason = "LATEST";
      }

      const { school, orders } = await loadSupplierSchoolWeek(
        db,
        supplierId,
        schoolId,
        weekStart,
        addDays(weekStart, 7),
      );
      if (!school)
        throw new HttpError(
          404,
          "Không tìm thấy trường trong phạm vi hợp đồng.",
        );

      const selectedMonday = weekStart;
      const dates = Array.from({ length: 7 }, (_, index) =>
        addDays(selectedMonday, index),
      );
      const forecastPaused =
        intakePaused || scope.relationshipStatus === "SUSPENDED";
      const days = (
        await Promise.all(
          dates.map(async (day): Promise<SupplierForecastWeekDay | null> => {
            const date = isoDateOnly(day);
            const dayOrders = orders.filter(
              ({ requestedDeliveryDate }) =>
                requestedDeliveryDate?.getTime() === day.getTime(),
            );
            const menus = school.weeklyMenus.filter(({ menuDays }) =>
              menuDays.some(
                ({ menuDate }) => menuDate.getTime() === day.getTime(),
              ),
            );
            const weekday = day.getUTCDay();
            const isWeekend = weekday === 0 || weekday === 6;
            if (isWeekend && !dayOrders.length && !menus.length) return null;

            const batches = ([1, 2] as const).map((batchNo) =>
              mapWeekBatch(
                batchNo,
                scope.windows.get(`DELIVERY_RECEIPT_BATCH_${batchNo}`),
                dayOrders.filter((order) => order.batchNo === batchNo),
              ),
            );
            if (!isDateInContracts(day, scope.contracts))
              return { date, batches, ...dayMenuStatus("OUT_OF_CONTRACT") };
            if (
              school.mealPauses.some(
                ({ fromDate, toDate }) =>
                  fromDate <= day && (toDate === null || day <= toDate),
              )
            )
              return { date, batches, ...dayMenuStatus("MEAL_PAUSED") };

            let menu: SupplierForecastDayMenu | undefined;
            for (const batch of batches) {
              if (
                batch.status === "ORDERED" ||
                batch.status === "DELIVERED" ||
                forecastPaused
              )
                continue;
              const demand = await loadDemand(
                db,
                schoolId,
                date,
                batch.batchNo,
              );
              if (demand.status !== "OK") {
                menu =
                  demand.status === "PARTIAL_MENU"
                    ? {
                        menuStatus: demand.status,
                        approvedGrades: demand.approvedGrades,
                        totalGrades: demand.totalGrades,
                      }
                    : dayMenuStatus(demand.status);
                for (const previous of batches) {
                  if (previous.status !== "FORECAST") continue;
                  previous.status = "NONE";
                  previous.items = [];
                }
                break;
              }
              menu = dayMenuStatus("OK");
              batch.items = demand.items.flatMap((item) => {
                const quantity = roundQuantity(
                  item.roundedOrderQuantity ?? item.orderQuantity,
                );
                return item.supplierId === supplierId && quantity > 0
                  ? [
                      {
                        ingredientEntryId: item.ingredientEntryId,
                        name: item.name,
                        unit: item.unit,
                        quantity,
                      },
                    ]
                  : [];
              });
              if (batch.items.length) batch.status = "FORECAST";
            }
            return {
              date,
              batches,
              ...(menu ?? summarizeDayMenus(menus, school.classes)),
            };
          }),
        )
      ).filter((day) => day !== null);

      return {
        weekStart: isoDateOnly(weekStart),
        defaultWeekReason,
        intakePaused,
        school: {
          schoolId,
          schoolName: scope.schoolName,
          relationshipStatus: scope.relationshipStatus,
        },
        days,
      };
    },
  };
}

export type SupplierSupplyForecastService = ReturnType<
  typeof createSupplierSupplyForecastService
>;
export const supplierSupplyForecastService =
  createSupplierSupplyForecastService();
