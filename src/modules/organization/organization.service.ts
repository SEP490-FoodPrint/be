import { missingAutoSendMilestones } from "../supply-order/auto-send-milestones";
import type { AuthPrincipal } from "../../types/auth";
import { ROLES, ORG_TYPES, ROLE_LABELS } from "../../constants/roles";
import {
  CONFIGURABLE_INSPECTION_ROLES,
  INSPECTION_TIER_LABELS,
  resolveSchoolTiers,
  type DeliveryInspectionRoleCode,
  type DeliveryInspectionTierCode,
} from "../../constants/delivery-inspection";
import type { Prisma, PrismaClient } from "../../generated/prisma/client";
import { convertQuantity } from "../kitchen/kitchen.service";
import {
  DEFAULT_COUNT_UNIT_SAMPLE,
  DEFAULT_SAMPLE_POLICY,
  samplePolicyWarnings,
} from "../kitchen/sample-planner";
import {
  assertPermission,
  withSchoolTransaction,
} from "../../utils/authorization";
import { getPrisma } from "../../utils/database";
import { toWardLocation } from "../../utils/ward-location";
import { HttpError } from "../../utils/http-error";
import { assertSchoolMealSettingsUnlocked } from "../supply-round/pipeline-lock";
import { expandMenuHolidays } from "../../utils/menu-week";
import { MENU_PAUSE_REASON } from "../meal-pause/meal-pause.rules";
import {
  formatMealTime,
  isLegacyMealCode,
  mealCodeOf,
  orderedMealCodes,
} from "../../utils/school-meal-code";
import { withReadTransaction } from "../../utils/read-transaction";
import { listScopes } from "../../utils/resource-access";
import {
  formatDateDMY,
  getDayOfWeekName,
  getWeekNumber,
  getSchoolMonday,
  getSchoolWeekSchedule,
  calculateAcademicWeekNumber,
  generateAcademicWeeks,
} from "../../utils/date-time";
import type {
  Batch1OrderModeRequestDTO,
  CookingModeRequestDTO,
  SamplePolicyRequestDTO,
  DeliveryInspectionRolesRequestDTO,
  OrganizationListRequestDTO,
  OrganizationSummaryRequestDTO,
  OrganizationDetailRequestDTO,
  PublicSchoolListRequestDTO,
  PublicDailyMenuRequestDTO,
  PublicWeeklyMenuRequestDTO,
  PublicSchoolGradesRequestDTO,
} from "./organization.request.dto";
import type {
  OrganizationListResponseDTO,
  OrganizationListItemResponseDTO,
  OrganizationSummaryResponseDTO,
  PublicSchoolDTO,
  PublicSchoolListResult,
  PublicLocationDTO,
  PublicDailyMenuDTO,
  PublicMealPauseDTO,
  PublicMenuHolidayDTO,
  PublicMenuMealDTO,
  PublicWeeklyMenuDTO,
  AvailableWeekSummaryDTO,
  CookingModeResponseDTO,
  Batch1OrderModeResponseDTO,
  SamplePolicyResponseDTO,
  DeliveryInspectionRolesResponseDTO,
  DishItemDTO,
  PublicDishIngredientDTO,
  PublicRecipeSource,
  SnackItemDTO,
  WeeklyMenuDayDTO,
  PublicSchoolGradeDTO,
  PublicSchoolSupplierDTO,
  PublicSupplierIngredientDTO,
} from "./organization.response.dto";
import {
  createOrganizationRepository,
  type OrganizationRepository,
  type PublicMenuDayDbRow,
  type PublicSchoolDbRow,
  type SamplePolicyRow,
  type SchoolDirectoryRow,
} from "./organization.repository";
import { gradeDishLines } from "../../utils/dish-portion";

function formatPauseRanges(
  rows: { fromDate: Date; toDate: Date | null }[],
): PublicMealPauseDTO[] {
  return rows.map((row) => ({
    fromDate: row.fromDate.toISOString().slice(0, 10),
    toDate: row.toDate ? row.toDate.toISOString().slice(0, 10) : null,
    reason: MENU_PAUSE_REASON,
  }));
}

function matchPauseOnIso(
  pauses: PublicMealPauseDTO[],
  iso: string,
): PublicMealPauseDTO | null {
  return (
    pauses.find(
      (item) => item.fromDate <= iso && (!item.toDate || iso <= item.toDate),
    ) || null
  );
}

function mapDirectory(
  row: SchoolDirectoryRow,
): OrganizationListItemResponseDTO {
  return {
    id: row.id,
    name: row.name,
    code: row.code,
    email: row.email,
    phone: row.phone,
    address: row.address,
    location: row.location ? toWardLocation(row.location) : null,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
function mapSchoolToDTO(school: PublicSchoolDbRow): PublicSchoolDTO {
  const district = school.location?.name || null;
  const city = school.location?.parent?.name || "Thành phố Hà Nội";
  let fullAddress = school.address || "";
  if (district && !fullAddress.includes(district)) {
    fullAddress = fullAddress ? `${fullAddress}, ${district}` : district;
  }
  if (city && !fullAddress.includes(city)) {
    fullAddress = fullAddress ? `${fullAddress}, ${city}` : city;
  }

  let boardingScale = school.boardingScale || "Đang cập nhật";
  if (school.classes && school.classes.length > 0) {
    const totalPortions = school.classes.reduce(
      (sum, c) => sum + (c.registeredMealPortions || 0),
      0,
    );
    if (totalPortions > 0) {
      boardingScale = `${totalPortions.toLocaleString("vi-VN")} học sinh bán trú`;
    }
  }

  const createdAtIso = school.createdAt.toISOString();
  const updatedAtIso = school.updatedAt.toISOString();

  return {
    id: school.id,
    code: school.code,
    name: school.name,
    email: school.email,
    phone: school.phone,
    locationId: school.locationId,
    address: fullAddress,
    district,
    city,
    websiteUrl: school.websiteUrl,
    description: school.description,
    logoUrl: school.logoUrl,
    coverImageUrl: school.coverImageUrl,
    cookingMode: school.cookingMode,
    boardingScale,
    status: school.status,
    createdAt: createdAtIso,
    updatedAt: updatedAtIso,
  };
}

const COOKING_MODE_PERMISSION = "school_cooking_mode.manage";

function assertCookingModeManager(
  principal: AuthPrincipal,
): asserts principal is AuthPrincipal & { schoolId: string } {
  assertPermission(principal, COOKING_MODE_PERMISSION);
  if (
    principal.role !== ROLES.SCHOOL_MANAGEMENT_BOARD ||
    principal.orgType !== "SCHOOL" ||
    !principal.schoolId
  )
    throw new HttpError(403, "Chỉ Ban Giám hiệu được cấu hình chế độ nấu");
}

const BATCH1_ORDER_MODE_PERMISSION = "school_batch1_order_mode.manage";

function mapBatch1OrderSettings(
  settings: {
    batch1OrderMode: Batch1OrderModeResponseDTO["batch1OrderMode"];
    supplyAutoSend: boolean;
  },
  weeklyLocked: boolean,
  milestones: readonly string[],
): Batch1OrderModeResponseDTO {
  return {
    batch1OrderMode: settings.batch1OrderMode,
    supplyAutoSend: settings.supplyAutoSend,
    weeklyLocked,
    autoSendMissingMilestones: missingAutoSendMilestones(settings, milestones),
  };
}

function assertBatch1OrderModeManager(
  principal: AuthPrincipal,
): asserts principal is AuthPrincipal & { schoolId: string } {
  assertPermission(principal, BATCH1_ORDER_MODE_PERMISSION);
  if (
    principal.role !== ROLES.SCHOOL_MANAGEMENT_BOARD ||
    principal.orgType !== "SCHOOL" ||
    !principal.schoolId
  )
    throw new HttpError(
      403,
      "Chỉ Ban Giám hiệu được cấu hình cách nhập hàng Đợt 1",
    );
}

const SAMPLE_POLICY_PERMISSION = "school_sample_policy.manage";

function assertSamplePolicyManager(
  principal: AuthPrincipal,
): asserts principal is AuthPrincipal & { schoolId: string } {
  assertPermission(principal, SAMPLE_POLICY_PERMISSION);
  if (
    principal.role !== ROLES.SCHOOL_MANAGEMENT_BOARD ||
    principal.orgType !== "SCHOOL" ||
    !principal.schoolId
  )
    throw new HttpError(403, "Chỉ Ban Giám hiệu được cấu hình lưu mẫu");
}

type CountUnitOption = { id: string; symbol: string; name: string };

// Đơn vị đếm đang dùng hiện đủ trong form; đơn vị chưa có dòng riêng dùng mặc định 1.
function mapSamplePolicy(
  row: SamplePolicyRow | null,
  units: CountUnitOption[],
): SamplePolicyResponseDTO {
  const saved = new Map(
    (row?.countUnits ?? []).map((item) => [
      item.measurementUnitId,
      item.sampleQuantity.toString(),
    ]),
  );
  const countUnits = units.map((unit) => ({
    unitId: unit.id,
    symbol: unit.symbol,
    name: unit.name,
    quantity: saved.get(unit.id) ?? DEFAULT_COUNT_UNIT_SAMPLE,
  }));
  const sampleGrams =
    row?.sampleGrams.toString() ?? DEFAULT_SAMPLE_POLICY.sampleGrams;
  const sampleMilliliters =
    row?.sampleMilliliters.toString() ??
    DEFAULT_SAMPLE_POLICY.sampleMilliliters;
  return {
    sampleGrams,
    sampleMilliliters,
    countUnits,
    isDefault: row === null,
    updatedAt: row?.updatedAt.toISOString() ?? null,
    updatedBy: row?.updatedByUser.fullName ?? null,
    warnings: samplePolicyWarnings({
      sampleGrams,
      sampleMilliliters,
      countUnits: countUnits.map((item) => ({
        sampleQuantity: item.quantity,
        measurementUnit: { symbol: item.symbol },
      })),
    }),
  };
}

const DELIVERY_INSPECTION_PERMISSION = "school_delivery_inspection.manage";

function assertDeliveryInspectionManager(
  principal: AuthPrincipal,
): asserts principal is AuthPrincipal & { schoolId: string } {
  assertPermission(principal, DELIVERY_INSPECTION_PERMISSION);
  if (
    principal.role !== ROLES.SCHOOL_MANAGEMENT_BOARD ||
    principal.orgType !== "SCHOOL" ||
    !principal.schoolId
  ) {
    throw new HttpError(
      403,
      "Chỉ Ban Giám hiệu được cấu hình nhóm duyệt nguyên liệu",
    );
  }
}

function mapToDeliveryInspectionRolesResponseDTO(
  rows: Array<{
    tier: DeliveryInspectionTierCode;
    updatedAt: Date;
    Role: { code: string };
  }>,
): DeliveryInspectionRolesResponseDTO {
  const configured = rows.length > 0;
  const tiers = resolveSchoolTiers(rows);

  let maxUpdatedAt: Date | null = null;
  if (configured) {
    for (const row of rows) {
      if (!maxUpdatedAt || row.updatedAt > maxUpdatedAt) {
        maxUpdatedAt = row.updatedAt;
      }
    }
  }

  const order: DeliveryInspectionRoleCode[] = [
    ...CONFIGURABLE_INSPECTION_ROLES,
    ROLES.PARENTS_COMMITTEE,
  ];

  const roles = order.map((code) => {
    const tier = tiers[code];
    return {
      roleCode: code,
      roleName: ROLE_LABELS[code] ?? code,
      tier,
      tierLabel: INSPECTION_TIER_LABELS[tier],
      editable: code !== ROLES.PARENTS_COMMITTEE,
    };
  });

  return {
    configured,
    roles,
    updatedAt: maxUpdatedAt ? maxUpdatedAt.toISOString() : null,
  };
}

export function createOrganizationService(
  repository?: OrganizationRepository,
  getClient: () => Promise<PrismaClient> = getPrisma,
) {
  const data = repository ?? createOrganizationRepository(getClient);
  return {
    async getAll(
      q: OrganizationListRequestDTO,
      p: AuthPrincipal,
    ): Promise<OrganizationListResponseDTO> {
      const scope = listScopes.organization(p);
      return withReadTransaction(async (tx) => {
        if (!data.listDirectory)
          throw new HttpError(503, "Không thể tải danh sách");
        const result = await data.listDirectory(tx, scope, q);
        return {
          items: result.items.map(mapDirectory),
          pagination: {
            page: q.page,
            limit: q.limit,
            total: result.total,
            hasNext:
              (q.page - 1) * q.limit + result.items.length < result.total,
          },
        };
      }, getClient);
    },
    async getSummary(
      _q: OrganizationSummaryRequestDTO,
      p: AuthPrincipal,
    ): Promise<OrganizationSummaryResponseDTO> {
      const scope = listScopes.organization(p);
      if (p.role !== ROLES.SYSTEM_ADMIN || p.orgType !== ORG_TYPES.SYSTEM)
        throw new HttpError(403, "Chỉ Quản trị hệ thống được thực hiện.");
      return withReadTransaction(async (tx) => {
        if (!data.summary) throw new HttpError(503, "Không thể tải tổng quan");
        const counts = await data.summary(tx, scope);
        return { total: counts.total, activeCount: counts.activeCount };
      }, getClient);
    },
    async getById(
      q: OrganizationDetailRequestDTO,
      p: AuthPrincipal,
    ): Promise<OrganizationListItemResponseDTO> {
      const scope = listScopes.organization(p);
      return withReadTransaction(async (tx) => {
        if (!data.detail) throw new HttpError(503, "Không thể tải chi tiết");
        const row = await data.detail(tx, scope, q.id);
        if (!row) throw new HttpError(404, "Không tìm thấy trường học");
        return mapDirectory(row);
      }, getClient);
    },

    async getCookingMode(
      principal: AuthPrincipal,
    ): Promise<CookingModeResponseDTO> {
      assertCookingModeManager(principal);
      return data.findCookingMode(principal.schoolId);
    },

    // Mẻ đã lập giữ chế độ cũ; giá trị mới chỉ áp dụng cho kế hoạch nấu sau đó.
    async updateCookingMode(
      input: CookingModeRequestDTO,
      principal: AuthPrincipal,
    ): Promise<CookingModeResponseDTO> {
      assertCookingModeManager(principal);
      return withSchoolTransaction(
        await getClient(),
        principal,
        COOKING_MODE_PERMISSION,
        async (tx, actor, schoolId) => {
          assertCookingModeManager(actor);
          const current = await data.findCookingMode(schoolId, tx);
          if (current.cookingMode === input.cookingMode) return current;
          await assertSchoolMealSettingsUnlocked(tx, schoolId, "chế độ nấu");
          return data.updateCookingMode(tx, schoolId, input.cookingMode);
        },
      );
    },

    // BGH cấu hình; BQL NL (người tạo yêu cầu nhập hàng) chỉ đọc để biết luồng tạo Đợt 1.
    async getBatch1OrderMode(
      principal: AuthPrincipal,
    ): Promise<Batch1OrderModeResponseDTO> {
      assertPermission(
        principal,
        BATCH1_ORDER_MODE_PERMISSION,
        "supply_request.create",
      );
      if (principal.orgType !== "SCHOOL" || !principal.schoolId)
        throw new HttpError(403, "Bạn không có quyền thực hiện thao tác này");
      const [settings, weeklyLocked, milestones] = await Promise.all([
        data.findBatch1OrderMode(principal.schoolId),
        data.hasBatch1Meal(principal.schoolId),
        data.findSupplyRequestMilestones(principal.schoolId),
      ]);
      return mapBatch1OrderSettings(settings, weeklyLocked, milestones);
    },

    // Chỉ áp dụng cho ngày chưa có đơn Đợt 1; yêu cầu tuần đã tạo vẫn chạy đến hết tuần.
    async updateBatch1OrderMode(
      input: Batch1OrderModeRequestDTO,
      principal: AuthPrincipal,
    ): Promise<Batch1OrderModeResponseDTO> {
      assertBatch1OrderModeManager(principal);
      return withSchoolTransaction(
        await getClient(),
        principal,
        BATCH1_ORDER_MODE_PERMISSION,
        async (tx, actor, schoolId) => {
          assertBatch1OrderModeManager(actor);
          const current = await data.findBatch1OrderMode(schoolId, tx);
          const weeklyLocked = await data.hasBatch1Meal(schoolId, tx);
          if (weeklyLocked && input.batch1OrderMode === "WEEKLY_AUTO")
            throw new HttpError(
              409,
              "Không chọn được “Đặt theo tuần”: trường có bữa sáng nên Đợt 1 phải đặt theo ngày, theo số suất GVCN chốt mỗi ngày. Chỉ cần một khối có bữa sáng là cả trường áp dụng.",
            );
          const changes: Partial<typeof current> = {};
          if (
            input.batch1OrderMode !== undefined &&
            input.batch1OrderMode !== current.batch1OrderMode
          )
            changes.batch1OrderMode = input.batch1OrderMode;
          if (
            input.supplyAutoSend !== undefined &&
            input.supplyAutoSend !== current.supplyAutoSend
          )
            changes.supplyAutoSend = input.supplyAutoSend;
          const saved = Object.keys(changes).length
            ? await data.updateBatch1OrderMode(tx, schoolId, changes)
            : current;
          return mapBatch1OrderSettings(
            saved,
            weeklyLocked,
            await data.findSupplyRequestMilestones(schoolId, tx),
          );
        },
      );
    },

    async getSamplePolicy(
      principal: AuthPrincipal,
    ): Promise<SamplePolicyResponseDTO> {
      assertSamplePolicyManager(principal);
      const [row, units] = await Promise.all([
        data.findSamplePolicy(principal.schoolId),
        data.findActiveCountUnits(),
      ]);
      return mapSamplePolicy(row, units);
    },

    // Mẻ đã lập giữ lượng mẫu đã chụp; giá trị mới chỉ áp dụng cho kế hoạch sau đó.
    async updateSamplePolicy(
      input: SamplePolicyRequestDTO,
      principal: AuthPrincipal,
    ): Promise<SamplePolicyResponseDTO> {
      assertSamplePolicyManager(principal);
      return withSchoolTransaction(
        await getClient(),
        principal,
        SAMPLE_POLICY_PERMISSION,
        async (tx, actor, schoolId) => {
          assertSamplePolicyManager(actor);
          const countUnits = input.countUnits ?? [];
          if (countUnits.length) {
            const valid = new Set(
              await data.findCountUnitIds(
                tx,
                countUnits.map((item) => item.unitId),
              ),
            );
            if (countUnits.some((item) => !valid.has(item.unitId)))
              throw new HttpError(400, "Đơn vị không thuộc nhóm đơn vị đếm");
          }
          const current = await data.findSamplePolicy(schoolId, tx);
          const currentCount = new Map(
            (current?.countUnits ?? []).map((item) => [
              item.measurementUnitId,
              Number(item.sampleQuantity),
            ]),
          );
          const values = mapSamplePolicy(current, []);
          if (
            Number(values.sampleGrams) !== Number(input.sampleGrams) ||
            Number(values.sampleMilliliters) !==
              Number(input.sampleMilliliters) ||
            countUnits.some(
              (item) =>
                (currentCount.get(item.unitId) ??
                  Number(DEFAULT_COUNT_UNIT_SAMPLE)) !== Number(item.quantity),
            )
          )
            await assertSchoolMealSettingsUnlocked(
              tx,
              schoolId,
              "chính sách lưu mẫu",
            );
          const row = await data.saveSamplePolicy(tx, schoolId, {
            sampleGrams: input.sampleGrams,
            sampleMilliliters: input.sampleMilliliters,
            countUnits,
            updatedByUserId: actor.id,
          });
          return mapSamplePolicy(row, await data.findActiveCountUnits(tx));
        },
      );
    },

    async getDeliveryInspectionRoles(
      principal: AuthPrincipal,
    ): Promise<DeliveryInspectionRolesResponseDTO> {
      assertDeliveryInspectionManager(principal);
      const rows = await data.findDeliveryInspectionRoles(principal.schoolId);
      return mapToDeliveryInspectionRolesResponseDTO(rows);
    },

    // Đợt giao đã xác nhận xe đến giữ snapshot cũ; cấu hình mới áp dụng cho đợt đến sau.
    async updateDeliveryInspectionRoles(
      input: DeliveryInspectionRolesRequestDTO,
      principal: AuthPrincipal,
    ): Promise<DeliveryInspectionRolesResponseDTO> {
      assertDeliveryInspectionManager(principal);
      const rows = await withSchoolTransaction(
        await getClient(),
        principal,
        DELIVERY_INSPECTION_PERMISSION,
        async (tx, actor, schoolId) => {
          assertDeliveryInspectionManager(actor);
          const roleCodes = input.roles.map((r) => r.roleCode);
          const roleRows = await data.findRoleIdsByCodes(tx, roleCodes);
          const roleIdByCode = new Map(roleRows.map((r) => [r.code, r.id]));

          const toInsert = input.roles.map((r) => {
            const roleId = roleIdByCode.get(r.roleCode);
            if (!roleId) {
              throw new HttpError(400, "Vai trò không hợp lệ.");
            }
            return {
              roleId,
              tier: r.tier,
              updatedByUserId: actor.id,
            };
          });

          return data.replaceDeliveryInspectionRoles(tx, schoolId, toInsert);
        },
      );
      return mapToDeliveryInspectionRolesResponseDTO(rows);
    },

    async getPublicSchools(
      query: PublicSchoolListRequestDTO,
    ): Promise<PublicSchoolListResult> {
      const page = query.page;
      const limit = query.limit;
      const skip = (page - 1) * limit;

      const { items: schools, total } = await data.findPublicSchools({
        skip,
        take: limit,
        search: query.search,
        locationId: query.locationId,
        city: query.city,
        district: query.district,
      });

      const items = schools.map(mapSchoolToDTO);
      const totalPages = Math.ceil(total / limit);
      const hasNext = page < totalPages;

      return {
        items,
        pagination: {
          page,
          limit,
          total,
          totalPages,
          hasNext,
        },
      };
    },

    async getPublicSchoolByCode(code: string): Promise<PublicSchoolDTO | null> {
      const school = await data.findPublicSchoolByCode(code);
      if (!school) return null;
      return mapSchoolToDTO(school);
    },

    async getPublicSchoolById(id: string): Promise<PublicSchoolDTO | null> {
      const school = await data.findPublicSchoolById(id);
      if (!school) return null;
      return mapSchoolToDTO(school);
    },

    async getPublicLocations(): Promise<PublicLocationDTO[]> {
      return data.findPublicLocations();
    },

    async getPublicSchoolGrades(
      schoolCode: string,
      query: PublicSchoolGradesRequestDTO = {},
    ): Promise<PublicSchoolGradeDTO[]> {
      const school = await data.findSchoolForMenu(schoolCode);
      if (!school) {
        throw new HttpError(404, "Không tìm thấy trường.");
      }
      if (!data.findSchoolGrades) return [];
      const grades = await data.findSchoolGrades(school.id);

      // Đánh dấu khối có thực đơn trong tuần: thực đơn toàn trường áp dụng
      // cho mọi khối, thực đơn riêng chỉ áp dụng cho khối được gán.
      const weekMonday = getSchoolMonday(
        query.week ? new Date(`${query.week}T00:00:00.000Z`) : new Date(),
      );
      const coverage = data.findWeekMenuCoverage
        ? await data.findWeekMenuCoverage(school.id, weekMonday)
        : { hasSchoolWideMenu: false, gradeIds: [] };
      const gradeIdsWithMenu = new Set(coverage.gradeIds);

      return grades.map((g) => ({
        id: g.id,
        name: g.name,
        hasMenu: coverage.hasSchoolWideMenu || gradeIdsWithMenu.has(g.id),
      }));
    },

    async getPublicDailyMenu(
      schoolCode: string,
      query: PublicDailyMenuRequestDTO,
    ): Promise<PublicDailyMenuDTO | null> {
      const school = await data.findSchoolForMenu(schoolCode);
      if (!school) {
        throw new HttpError(404, "Không tìm thấy trường.");
      }

      let targetDate: Date;
      if (query.date) {
        targetDate = new Date(`${query.date}T00:00:00.000Z`);
      } else {
        const now = new Date();
        const utc = now.getTime() + now.getTimezoneOffset() * 60000;
        const vnDate = new Date(utc + 3600000 * 7);
        const yyyy = vnDate.getFullYear();
        const mm = String(vnDate.getMonth() + 1).padStart(2, "0");
        const dd = String(vnDate.getDate()).padStart(2, "0");
        targetDate = new Date(`${yyyy}-${mm}-${dd}T00:00:00.000Z`);
      }

      const gradeId =
        query.grade && query.grade !== "all" ? query.grade : undefined;

      const targetIso = targetDate.toISOString().slice(0, 10);
      const dayPauseRows = data.findActiveMealPausesInRange
        ? await data.findActiveMealPausesInRange(
            school.id,
            targetDate,
            targetDate,
          )
        : [];
      const dayPause = matchPauseOnIso(
        formatPauseRanges(dayPauseRows),
        targetIso,
      );
      const dayAcademicYear = dayPause
        ? null
        : await data.findCurrentAcademicYear(school.id, targetDate);
      const dayHoliday = dayAcademicYear
        ? expandMenuHolidays(
            dayAcademicYear.holidays,
            targetIso,
            targetIso,
          )[0] || null
        : null;

      if (dayPause || dayHoliday) {
        const dmy = formatDateDMY(targetDate);
        const dayName = getDayOfWeekName(targetDate);
        const defaultLunchImage =
          school.coverImageUrl ||
          "https://images.unsplash.com/photo-1546069901-ba9599a7e63c?w=800&auto=format&fit=crop&q=80";
        const defaultSnackImage =
          "https://images.unsplash.com/photo-1550547660-d9450f859349?w=800&auto=format&fit=crop&q=80";
        return {
          date: targetIso,
          dateLabel: `${dayName}, ${dmy}`,
          menuTitle: null,
          updatedAt: formatDateDMY(new Date()),
          isPaused: true,
          pauseReason:
            dayPause?.reason ?? dayHoliday?.reason ?? MENU_PAUSE_REASON,
          lunch: {
            title: "Bữa trưa chính",
            servingWindow: "",
            trayImageUrl: defaultLunchImage,
            trayType: "Khay chia 5 ngăn inox chuẩn y tế",
            standardsNote: "",
            allergyWarning: "",
            dishes: [],
          },
          snack: {
            title: "Bữa phụ chiều",
            servingWindow: "",
            imageUrl: defaultSnackImage,
            items: [],
            dishes: [],
          },
          meals: [],
        };
      }

      let menuDay = await data.findMenuDayForDailyMenu(
        school.id,
        targetDate,
        gradeId,
      );

      if (!menuDay && !query.date) {
        menuDay = await data.findLatestApprovedMenuDay(school.id, gradeId);
      }

      if (!menuDay || menuDay.menuDayDishes.length === 0) {
        return null;
      }

      const dateStr = menuDay.menuDate.toISOString().slice(0, 10);
      const dmy = formatDateDMY(menuDay.menuDate);
      const dayName = getDayOfWeekName(menuDay.menuDate);

      const mealMetadata = publicMealMetadata(
        menuDay.menuDayDishes.map(mealCodeOf),
        school.schoolMeals,
      );
      const dishesByMeal = new Map(
        mealMetadata.map(({ mealType }) => [
          mealType,
          buildPublicMealDishes(menuDay, mealType, gradeId),
        ]),
      );
      const lunchDishes = dishesByMeal.get("LUNCH") ?? [];
      const snackDishes = dishesByMeal.get("AFTERNOON") ?? [];
      const servingWindow = (code: string) => {
        const config = school.schoolMeals.find((meal) => meal.code === code);
        return config
          ? [
              formatMealTime(config.servingStart),
              formatMealTime(config.servingEnd),
            ]
              .filter(Boolean)
              .join(" – ")
          : "";
      };
      const snackItems: SnackItemDTO[] = snackDishes.map((item) => {
        const lower = item.name.toLowerCase();
        const isDrink =
          lower.includes("sữa") ||
          lower.includes("nước") ||
          lower.includes("chè");
        return {
          id: item.id,
          name: item.name,
          desc: item.portion,
          icon: isDrink ? "coffee" : "cake",
        };
      });

      const defaultLunchImage =
        school.coverImageUrl ||
        "https://images.unsplash.com/photo-1546069901-ba9599a7e63c?w=800&auto=format&fit=crop&q=80";
      const defaultSnackImage =
        "https://images.unsplash.com/photo-1550547660-d9450f859349?w=800&auto=format&fit=crop&q=80";

      const lunch = {
        title: "Bữa trưa chính",
        servingWindow: servingWindow("LUNCH"),
        trayImageUrl: defaultLunchImage,
        trayType: "Khay chia 5 ngăn inox chuẩn y tế",
        standardsNote: menuDay.note || "Đạt chuẩn 4 nhóm chất dinh dưỡng",
        allergyWarning: "Đã kiểm thực 3 bước — An toàn dinh dưỡng học đường",
        dishes: lunchDishes,
      };
      const snack = {
        title: "Bữa phụ chiều",
        servingWindow: servingWindow("AFTERNOON"),
        imageUrl: defaultSnackImage,
        items: snackItems,
        dishes: snackDishes,
      };
      return {
        date: dateStr,
        dateLabel: `${dayName}, ${dmy}`,
        menuTitle: menuDay.WeeklyMenu?.title ?? null,
        updatedAt: "07:15 sáng nay",
        lunch,
        snack,
        meals: mealMetadata.map((meal) => ({
          ...(meal.mealType === "LUNCH"
            ? lunch
            : meal.mealType === "AFTERNOON"
              ? snack
              : {}),
          ...meal,
          servingWindow: servingWindow(meal.mealType),
          dishes: dishesByMeal.get(meal.mealType) ?? [],
        })),
      };
    },

    async getPublicWeeklyMenu(
      schoolCode: string,
      query: PublicWeeklyMenuRequestDTO,
    ): Promise<PublicWeeklyMenuDTO | null> {
      const school = await data.findSchoolForMenu(schoolCode);
      if (!school) {
        throw new HttpError(404, "Không tìm thấy trường.");
      }

      const now = new Date();
      const todayIso = now.toISOString().slice(0, 10);
      let targetWeekMonday: Date;

      if (query.week) {
        const rawDate = new Date(`${query.week}T00:00:00.000Z`);
        targetWeekMonday = getSchoolMonday(rawDate);
      } else {
        targetWeekMonday = getSchoolMonday(now);
      }

      const gradeId =
        query.grade && query.grade !== "all"
          ? query.grade
          : query.group && query.group !== "all"
            ? query.group
            : undefined;

      let weeklyMenu = await data.findWeeklyMenu(
        school.id,
        targetWeekMonday,
        gradeId,
      );

      // Nếu không truyền query.week và tuần hiện tại chưa có thực đơn, thử tìm thực đơn gần nhất được duyệt
      if (!weeklyMenu && !query.week) {
        const latestMenu = await data.findLatestApprovedWeeklyMenu(school.id);
        if (latestMenu) {
          targetWeekMonday = latestMenu.weekStartDate;
          weeklyMenu = await data.findWeeklyMenu(
            school.id,
            targetWeekMonday,
            gradeId,
          );
        }
      }

      // Lấy thông tin năm học tương ứng
      const academicYear = await data.findCurrentAcademicYear(
        school.id,
        targetWeekMonday,
      );

      // Sinh danh sách toàn bộ các tuần của năm học
      let academicWeeks = academicYear
        ? generateAcademicWeeks(
            academicYear.startDate,
            academicYear.endDate,
            now,
          )
        : [];

      // Fallback nếu trường chưa cấu hình năm học: tạo tuần xung quanh targetWeekMonday
      if (academicWeeks.length === 0) {
        const fallbackSchedule = getSchoolWeekSchedule(targetWeekMonday);
        const wNum = getWeekNumber(targetWeekMonday);
        academicWeeks = [
          {
            weekNumber: wNum,
            weekLabel: `Tuần ${wNum}`,
            weekStartDate: fallbackSchedule.weekStartDate,
            weekEndDate: fallbackSchedule.weekEndDate,
            weekRange: `${formatDateDMY(new Date(fallbackSchedule.weekStartDate))} – ${formatDateDMY(new Date(fallbackSchedule.weekEndDate))}`,
            isCurrentWeek:
              fallbackSchedule.weekStartDate ===
              getSchoolMonday(now).toISOString().slice(0, 10),
          },
        ];
      }

      // Lấy danh sách các tuần đã có thực đơn công bố của trường
      const approvedStartDates = await data.findApprovedWeekStartDates(
        school.id,
        academicYear?.startDate,
        academicYear?.endDate,
      );
      const approvedWeekSet = new Set(approvedStartDates);

      // Ánh xạ availableWeeks theo toàn bộ các tuần của năm học
      const availableWeeks: AvailableWeekSummaryDTO[] = academicWeeks.map(
        (w) => {
          const hasMenu = approvedWeekSet.has(w.weekStartDate);
          return {
            title: `Thực đơn ${w.weekLabel}`,
            weekNumber: w.weekNumber,
            weekStartDate: w.weekStartDate,
            weekEndDate: w.weekEndDate,
            weekRange: w.weekRange,
            isCurrentWeek: w.isCurrentWeek,
            hasMenu,
            status: hasMenu ? "APPROVED" : null,
          };
        },
      );

      // Danh sách khối được lấy riêng qua GET /public/:schoolCode/grades,
      // không suy ra từ thực đơn (tránh lẫn nhóm suất ăn Tiêu chuẩn/Dị ứng).
      const weekSchedule = getSchoolWeekSchedule(targetWeekMonday);
      const weekNumber = academicYear
        ? calculateAcademicWeekNumber(targetWeekMonday, academicYear.startDate)
        : getWeekNumber(targetWeekMonday);
      const weekRange = `${formatDateDMY(new Date(weekSchedule.weekStartDate))} – ${formatDateDMY(new Date(weekSchedule.weekEndDate))}`;
      const isCurrentWeek =
        weekSchedule.weekStartDate ===
        getSchoolMonday(now).toISOString().slice(0, 10);

      const weekStart = new Date(`${weekSchedule.weekStartDate}T00:00:00.000Z`);
      const weekEnd = new Date(`${weekSchedule.weekEndDate}T00:00:00.000Z`);
      const pauseRows = data.findActiveMealPausesInRange
        ? await data.findActiveMealPausesInRange(school.id, weekStart, weekEnd)
        : [];
      const pauses = formatPauseRanges(pauseRows);
      const holidays: PublicMenuHolidayDTO[] = academicYear
        ? expandMenuHolidays(
            academicYear.holidays,
            weekSchedule.weekStartDate,
            weekSchedule.weekEndDate,
          )
        : [];

      // Nếu tuần này chưa có thực đơn hoặc chưa có ngày ăn nào
      if (!weeklyMenu || weeklyMenu.menuDays.length === 0) {
        return {
          id: null,
          title: `Thực đơn dinh dưỡng tuần ${weekNumber}`,
          weekNumber,
          weekStartDate: weekSchedule.weekStartDate,
          weekEndDate: weekSchedule.weekEndDate,
          weekRange,
          isCurrentWeek,
          status: null,
          days: [],
          availableWeeks,
          pauses,
          holidays,
        };
      }

      const days: WeeklyMenuDayDTO[] = weeklyMenu.menuDays.map((day) => {
        const dateIso = day.menuDate.toISOString().slice(0, 10);
        const dayOfWeek = getDayOfWeekName(day.menuDate);
        const dateFormatted = formatDateDMY(day.menuDate);
        const dayPause = matchPauseOnIso(pauses, dateIso);
        const dayHoliday = holidays.find((h) => h.date === dateIso) || null;
        const offReason = dayPause?.reason ?? dayHoliday?.reason ?? null;

        const isToday = dateIso === todayIso;
        const isPast = dateIso < todayIso;
        const status: "SERVED" | "TODAY" | "UPCOMING" = isPast
          ? "SERVED"
          : isToday
            ? "TODAY"
            : "UPCOMING";
        const statusLabel = offReason
          ? "Nghỉ"
          : isPast
            ? "Đã phục vụ"
            : isToday
              ? "Đang phục vụ"
              : "Sắp phục vụ";

        if (offReason) {
          return {
            id: day.id,
            dayOfWeek,
            date: dateFormatted,
            dateIso,
            status,
            statusLabel,
            isToday,
            isPaused: true,
            isHoliday: Boolean(dayHoliday),
            pauseReason: offReason,
            lunchDishes: [],
            snackSummary: "Nghỉ",
            dishes: [],
            meals: [],
          };
        }

        const lunchDishes: string[] = [];
        const snackDishes: string[] = [];
        const legacyDishes: DishItemDTO[] = [];
        const dishesByMeal = new Map<string, DishItemDTO[]>();

        // Món thay thế: nhóm suất riêng bỏ đúng 1 món của nhóm mặc định và thêm đúng 1 món mới.
        const substituteFor = new Map<string, string>();
        for (const group of day.portionGroups) {
          if (group.isDefault) continue;
          const regular = day.portionGroups.find(
            (row) => row.isDefault && mealCodeOf(row) === mealCodeOf(group),
          );
          if (!regular) continue;
          const regularIds = new Set(regular.dishes.map((row) => row.dishId));
          const groupIds = new Set(group.dishes.map((row) => row.dishId));
          const removed = [...regularIds].filter((id) => !groupIds.has(id));
          const added = [...groupIds].filter((id) => !regularIds.has(id));
          if (removed.length === 1 && added.length === 1)
            substituteFor.set(`${mealCodeOf(group)}:${added[0]}`, removed[0]);
        }

        for (const mdd of day.menuDayDishes) {
          const portionStr =
            mdd.portionSize && mdd.portionUnit
              ? `${mdd.portionSize.toString()} ${mdd.portionUnit}`
              : mdd.portionSize
                ? `${mdd.portionSize.toString()} suất`
                : "1 suất";

          const dishItem: DishItemDTO = {
            id: mdd.dishId,
            name: mdd.Dish?.name || "Món ăn",
            portion: portionStr,
            portionSize: mdd.portionSize ? Number(mdd.portionSize) : null,
            portionUnit: mdd.portionUnit || null,
            order: mdd.displayOrder,
            mealType: mealCodeOf(mdd),
            description: mdd.Dish?.description || null,
            substituteForDishId:
              substituteFor.get(`${mealCodeOf(mdd)}:${mdd.dishId}`) ?? null,
          };

          const mealDishes = dishesByMeal.get(dishItem.mealType) ?? [];
          mealDishes.push(dishItem);
          dishesByMeal.set(dishItem.mealType, mealDishes);
          if (isLegacyMealCode(dishItem.mealType)) legacyDishes.push(dishItem);
          // Món thay thế không tính vào danh sách món chung của bữa
          if (dishItem.substituteForDishId) continue;
          if (dishItem.mealType === "LUNCH") {
            lunchDishes.push(dishItem.name);
          } else if (dishItem.mealType === "AFTERNOON") {
            snackDishes.push(dishItem.name);
          }
        }

        const snackSummary =
          snackDishes.length > 0
            ? snackDishes.join(" & ")
            : "Bữa phụ dinh dưỡng học đường";

        return {
          id: day.id,
          dayOfWeek,
          date: dateFormatted,
          dateIso,
          status,
          statusLabel,
          isToday,
          lunchDishes,
          snackSummary,
          dishes: legacyDishes,
          meals: publicMealMetadata(
            dishesByMeal.keys(),
            school.schoolMeals,
          ).map((meal) => ({
            ...meal,
            dishes: dishesByMeal.get(meal.mealType) ?? [],
          })),
        };
      });

      return {
        id: weeklyMenu.id,
        title: weeklyMenu.title || `Thực đơn dinh dưỡng tuần ${weekNumber}`,
        weekNumber,
        weekStartDate: weekSchedule.weekStartDate,
        weekEndDate: weekSchedule.weekEndDate,
        weekRange,
        isCurrentWeek,
        status: weeklyMenu.status,
        days,
        availableWeeks,
        pauses,
        holidays,
      };
    },

    async getPublicSchoolSuppliers(
      schoolCode: string,
    ): Promise<PublicSchoolSupplierDTO[]> {
      const school = await data.findSchoolForMenu(schoolCode);
      if (!school) {
        throw new HttpError(404, "Không tìm thấy trường học");
      }
      if (!data.findPublicSchoolSuppliers) {
        return [];
      }
      const relationships = await data.findPublicSchoolSuppliers(school.id);
      return relationships.map((rel) => {
        const contractedMap = new Map<string, PublicSupplierIngredientDTO>();
        for (const contract of rel.contracts) {
          for (const item of contract.items) {
            if (
              item.ingredient &&
              item.ingredient.status === "ACTIVE" &&
              !contractedMap.has(item.ingredient.id)
            ) {
              contractedMap.set(item.ingredient.id, {
                id: item.ingredient.id,
                name: item.ingredient.name,
                category:
                  item.ingredient.ingredientCategory?.categoryName ?? null,
                unit:
                  item.ingredient.measurementUnit?.name ||
                  item.ingredient.defaultUnit,
                coverImage: item.ingredient.coverImage,
                description: item.ingredient.description,
                handlingType: item.handlingType,
              });
            }
          }
        }
        return {
          id: rel.Supplier.id,
          name: rel.Supplier.name,
          taxCode: rel.Supplier.taxCode,
          phone: rel.Supplier.phone,
          email: rel.Supplier.email,
          address: rel.Supplier.address,
          status: rel.status,
          certifications: rel.Supplier.supplierCertifications.map((c) => ({
            id: c.id,
            certificationType: c.certificationType,
            certificateNo: c.certificateNo,
            issuedDate: c.issuedDate
              ? c.issuedDate.toISOString().slice(0, 10)
              : null,
            expiryDate: c.expiryDate
              ? c.expiryDate.toISOString().slice(0, 10)
              : null,
            documentUrl: c.documentUrl,
            status: c.status,
          })),
          contractedIngredients: Array.from(contractedMap.values()),
          availableIngredients: rel.Supplier.ingredients.map((ing) => ({
            id: ing.id,
            name: ing.name,
            category: ing.ingredientCategory?.categoryName ?? null,
            unit: ing.measurementUnit?.name || ing.defaultUnit,
            coverImage: ing.coverImage,
            description: ing.description,
          })),
        };
      });
    },
  };
}

export const organizationService = createOrganizationService();
export type OrganizationService = ReturnType<typeof createOrganizationService>;

// ---------------------------------------------------------------------------
// Thực đơn ngày công khai: định lượng / suất theo khối và nguyên liệu từng món
// ---------------------------------------------------------------------------

type PublicMenuDish = PublicMenuDayDbRow["menuDayDishes"][number];
type PublicIngredientRow = PublicMenuDish["ingredients"][number]["ingredient"];
type PublicRecipeLine = {
  ingredientRole: string | null;
  requiredQuantity: Prisma.Decimal;
  unit: string;
  ingredient: PublicIngredientRow;
};

const DISH_CATEGORY_LABELS: Record<string, string> = {
  RICE_STARCH: "Cơm / Tinh bột",
  MAIN_DISH: "Món mặn",
  VEGETABLE: "Rau",
  SOUP: "Canh",
  DESSERT: "Tráng miệng",
};

function formatPublicQuantity(value: Prisma.Decimal | number): string {
  const num = Number(value.toString());
  return String(Number.isFinite(num) ? Number(num.toFixed(3)) : value);
}

function toPublicIngredient(line: PublicRecipeLine): PublicDishIngredientDTO {
  const role =
    line.ingredientRole === "MAIN" || line.ingredientRole === "SEASONING"
      ? line.ingredientRole
      : null;
  const quantity = formatPublicQuantity(line.requiredQuantity);
  return {
    id: line.ingredient.id,
    name: line.ingredient.name,
    quantity: Number(quantity),
    unit: line.unit,
    portion: `${quantity} ${line.unit}`,
    role,
    note: role === "SEASONING" ? "Gia vị" : null,
    category: line.ingredient.ingredientCategory?.categoryName ?? null,
    supplierName: line.ingredient.Supplier?.name ?? null,
  };
}

/**
 * Chọn nguồn định lượng cho một món ở khối đang xem:
 * 1. Thực đơn riêng của khối: dùng nguyên liệu đã chốt trong thực đơn (MENU).
 * 2. Thực đơn toàn trường: ưu tiên định lượng riêng của khối (GRADE),
 *    sau đó nguyên liệu đã chốt trong thực đơn (MENU), cuối cùng là định lượng chuẩn (STANDARD).
 */
function resolvePublicDishRecipe(
  mdd: PublicMenuDish,
  gradeId: string | undefined,
  isSchoolWide: boolean,
): { source: PublicRecipeSource; lines: PublicRecipeLine[] } {
  const menuLines: PublicRecipeLine[] = mdd.ingredients.map((row) => ({
    ingredientRole: "MAIN",
    requiredQuantity: row.quantityPerPortion,
    unit: row.unit,
    ingredient: row.ingredient,
  }));
  const gradeLines: PublicRecipeLine[] = (
    (gradeId
      ? gradeDishLines(mdd.Dish, gradeId, mdd.Dish.dishIngredientEntries)
      : null) ?? []
  ).map((line) => ({
    ingredientRole: line.ingredientRole,
    requiredQuantity: line.requiredQuantity,
    unit: line.unit,
    ingredient: line.IngredientEntry.Ingredient,
  }));
  const standardLines: PublicRecipeLine[] = mdd.Dish.dishIngredientEntries.map(
    (line) => ({
      ingredientRole: line.ingredientRole,
      requiredQuantity: line.requiredQuantity,
      unit: line.unit,
      ingredient: line.IngredientEntry.Ingredient,
    }),
  );

  if (!isSchoolWide && menuLines.length)
    return { source: "MENU", lines: menuLines };
  if (gradeLines.length) return { source: "GRADE", lines: gradeLines };
  if (menuLines.length) return { source: "MENU", lines: menuLines };
  if (standardLines.length) return { source: "STANDARD", lines: standardLines };
  return { source: null, lines: [] };
}

/**
 * Định lượng 1 suất từ nguyên liệu chính: tổng gam khi mọi dòng quy đổi được
 * sang gam; nếu có đơn vị đếm (hộp, quả...) thì cộng theo từng đơn vị gốc,
 * vd. "1 hộp" hoặc "1 hộp + 50 g".
 */
function totalMainWeight(lines: PublicRecipeLine[]): string | null {
  const mains = lines.filter((line) => line.ingredientRole !== "SEASONING");
  if (!mains.length) return null;
  let total = 0;
  let allMass = true;
  for (const line of mains) {
    try {
      total += Number(
        convertQuantity(line.requiredQuantity, line.unit, "g").toString(),
      );
    } catch {
      allMass = false;
      break;
    }
  }
  if (allMass) return `${formatPublicQuantity(total)} g`;

  const byUnit = new Map<string, number>();
  for (const line of mains) {
    const unit = line.unit.trim() || "suất";
    byUnit.set(
      unit,
      (byUnit.get(unit) ?? 0) + Number(line.requiredQuantity.toString()),
    );
  }
  return [...byUnit]
    .map(([unit, qty]) => `${formatPublicQuantity(qty)} ${unit}`)
    .join(" + ");
}

function toPublicDishItem(
  mdd: PublicMenuDish,
  gradeId: string | undefined,
  isSchoolWide: boolean,
): DishItemDTO {
  const recipe = resolvePublicDishRecipe(mdd, gradeId, isSchoolWide);
  const ingredients = recipe.lines
    .map(toPublicIngredient)
    .sort(
      (a, b) =>
        Number(a.role === "SEASONING") - Number(b.role === "SEASONING") ||
        a.name.localeCompare(b.name, "vi"),
    );
  // UC 13: khẩu phần một suất = khẩu phần của khối (đơn vị mốc chuẩn của món);
  // khối chưa có khẩu phần thì dùng mốc chuẩn; chỉ món chưa có mốc chuẩn mới dùng
  // kích thước suất trình bày hoặc tổng nguyên liệu chính.
  const gradePortion = gradeId
    ? mdd.Dish.gradeRecipes.find((row) => row.gradeId === gradeId)
        ?.portionQuantity
    : undefined;
  const standardUnit = mdd.Dish.standardUnit || null;
  const servingQuantity =
    standardUnit && (gradePortion ?? mdd.Dish.standardQuantity)
      ? (gradePortion ?? mdd.Dish.standardQuantity)
      : null;
  const portion = servingQuantity
    ? `${formatPublicQuantity(servingQuantity)} ${standardUnit}`
    : mdd.portionSize
      ? `${formatPublicQuantity(mdd.portionSize)} ${mdd.portionUnit || "suất"}`
      : (totalMainWeight(recipe.lines) ?? "");

  return {
    id: mdd.dishId,
    name: mdd.Dish.name,
    portion,
    portionSize: servingQuantity
      ? Number(servingQuantity)
      : mdd.portionSize
        ? Number(mdd.portionSize)
        : null,
    portionUnit: servingQuantity ? standardUnit : mdd.portionUnit || null,
    order: mdd.displayOrder,
    mealType: mealCodeOf(mdd),
    description: mdd.Dish.description || null,
    category:
      mdd.Dish.schoolCategory?.name ??
      (mdd.Dish.category ? DISH_CATEGORY_LABELS[mdd.Dish.category] : null) ??
      null,
    recipeSource: recipe.source,
    ingredients,
    alternativeDish: null,
  };
}

/**
 * Món của một bữa. Nhóm suất ăn mặc định là món tiêu chuẩn; mỗi nhóm dị ứng
 * thay các món tiêu chuẩn không có trong nhóm bằng các món chỉ nhóm đó có
 * (ghép theo thứ tự hiển thị). Món chỉ dành cho nhóm dị ứng không hiện ở cột chính.
 */
function buildPublicMealDishes(
  menuDay: PublicMenuDayDbRow,
  mealType: string,
  gradeId: string | undefined,
): DishItemDTO[] {
  const isSchoolWide = menuDay.WeeklyMenu.isSchoolWide;
  const rows = menuDay.menuDayDishes.filter((d) => mealCodeOf(d) === mealType);
  const items = new Map(
    rows.map((row) => [
      row.dishId,
      toPublicDishItem(row, gradeId, isSchoolWide),
    ]),
  );

  const groups = menuDay.portionGroups.filter(
    (g) => mealCodeOf(g) === mealType,
  );
  const defaultGroup = groups.find((g) => g.isDefault);
  const substituteOnly = new Set<string>();

  if (defaultGroup) {
    const defaultIds = new Set(defaultGroup.dishes.map((d) => d.dishId));
    for (const group of groups.filter((g) => !g.isDefault)) {
      const groupIds = new Set(group.dishes.map((d) => d.dishId));
      const replaced = rows.filter(
        (r) => defaultIds.has(r.dishId) && !groupIds.has(r.dishId),
      );
      const substitutes = rows.filter(
        (r) => groupIds.has(r.dishId) && !defaultIds.has(r.dishId),
      );
      substitutes.forEach((sub) => substituteOnly.add(sub.dishId));
      replaced.forEach((main, index) => {
        const mainItem = items.get(main.dishId);
        const sub = substitutes[index];
        if (!mainItem || !sub || mainItem.alternativeDish) return;
        const subItem = items.get(sub.dishId);
        if (subItem)
          mainItem.alternativeDish = { ...subItem, allergyGroup: group.name };
      });
    }
  }

  return rows
    .filter((row) => !substituteOnly.has(row.dishId))
    .map((row) => items.get(row.dishId)!)
    .filter(Boolean);
}

function publicMealMetadata(
  codes: Iterable<string>,
  meals: readonly {
    code: string;
    name: string;
    sortOrder: number;
    servingStart: Date | null;
    servingEnd: Date | null;
  }[],
): Omit<PublicMenuMealDTO, "dishes">[] {
  const byCode = new Map(meals.map((meal) => [meal.code, meal]));
  return orderedMealCodes(codes, meals).map((mealType) => {
    const meal = byCode.get(mealType);
    return {
      mealType,
      mealName: meal?.name ?? null,
      servingStart: formatMealTime(meal?.servingStart ?? null),
      servingEnd: formatMealTime(meal?.servingEnd ?? null),
    };
  });
}
