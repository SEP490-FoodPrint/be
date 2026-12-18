import type { WardLocationDTO } from "../../utils/ward-location";
import type {
  Batch1OrderMode,
  CookingMode,
} from "../../generated/prisma/client";

export interface CookingModeResponseDTO {
  cookingMode: CookingMode | null;
}

export interface Batch1OrderModeResponseDTO {
  batch1OrderMode: Batch1OrderMode;
  /** Hệ thống tự gửi đơn cho nhà cung cấp đúng mốc của BGH (specs/batch1-auto-send). */
  supplyAutoSend: boolean;
  /** Trường có bữa giữa Đợt 1 và Đợt 2: chỉ được nhập theo ngày. */
  weeklyLocked: boolean;
  /**
   * Bật nhập tự động nhưng BGH chưa đặt đủ mốc (specs/batch1-auto-send-run FR-009):
   * tên các mốc còn thiếu; rỗng khi tắt hoặc đã đủ.
   */
  autoSendMissingMilestones: string[];
}

export interface SamplePolicyCountUnitDTO {
  unitId: string;
  symbol: string;
  name: string;
  /** Chuỗi thập phân. */
  quantity: string;
}

export interface SamplePolicyResponseDTO {
  /** Lượng mẫu cho món có mốc chuẩn tính theo g (chuỗi thập phân). */
  sampleGrams: string;
  /** Lượng mẫu cho món có mốc chuẩn tính theo ml (chuỗi thập phân). */
  sampleMilliliters: string;
  /** TASK-35: lượng mẫu cho món có mốc chuẩn là từng đơn vị đếm đang dùng, sắp theo tên; chưa cấu hình là "1". */
  countUnits: SamplePolicyCountUnitDTO[];
  /** true khi trường chưa lưu cấu hình và đang dùng mặc định. */
  isDefault: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
  /** Cảnh báo thấp hơn mức tối thiểu; không chặn lưu. */
  warnings: string[];
}

export interface DeliveryInspectionRoleConfigDTO {
  roleCode: string;
  roleName: string;
  tier: "PRIMARY" | "REQUIRED" | "OPTIONAL";
  tierLabel: string;
  editable: boolean;
}

export interface DeliveryInspectionRolesResponseDTO {
  configured: boolean;
  roles: DeliveryInspectionRoleConfigDTO[];
  updatedAt: string | null;
}

export interface OrganizationListItemResponseDTO {
  id: string;
  name: string;
  code: string | null;
  email: string | null;
  phone: string | null;
  address: string | null;
  /** Phường/xã của tổ chức; chưa gắn → `null`. */
  location: WardLocationDTO | null;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface OrganizationListResponseDTO {
  items: OrganizationListItemResponseDTO[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    hasNext: boolean;
  };
}

export interface PublicSchoolDTO {
  id: string;
  code: string | null;
  name: string;
  email: string | null;
  phone: string | null;
  locationId: string | null;
  address: string;
  district: string | null;
  city: string;
  websiteUrl: string | null;
  description: string | null;
  logoUrl: string | null;
  coverImageUrl: string | null;
  cookingMode: string | null;
  boardingScale: string;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface PublicSchoolListResult {
  items: PublicSchoolDTO[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
    hasNext: boolean;
  };
}

export interface PublicLocationDTO {
  id: string;
  code: string;
  name: string;
  type: string;
  level: number;
  parentId: string | null;
}

export interface PublicDishIngredientDTO {
  id: string;
  name: string;
  /** Định lượng cho 1 suất */
  quantity: number;
  unit: string;
  /** Chuỗi hiển thị, vd. "50 g" */
  portion: string;
  role: "MAIN" | "SEASONING" | null;
  note: string | null;
  category: string | null;
  supplierName: string | null;
}

/** Nguồn định lượng: riêng theo khối, đã chốt trong thực đơn, hoặc định lượng chuẩn của món */
export type PublicRecipeSource = "GRADE" | "MENU" | "STANDARD" | null;

export interface DishItemDTO {
  id: string;
  name: string;
  /** Định lượng / suất; chuỗi rỗng khi chưa có dữ liệu */
  portion: string;
  portionSize: number | null;
  portionUnit: string | null;
  order: number | null;
  mealType: string;
  description: string | null;
  category?: string | null;
  recipeSource?: PublicRecipeSource;
  ingredients?: PublicDishIngredientDTO[];
  alternativeDish?: (DishItemDTO & { allergyGroup: string }) | null;
  /** Có giá trị khi đây là món thay thế dị ứng cho món gốc này (chỉ trong thực đơn tuần công khai). */
  substituteForDishId?: string | null;
}

export interface SnackItemDTO {
  id: string;
  name: string;
  desc: string;
  icon: "cake" | "coffee";
}

export interface PublicMenuMealDTO {
  mealType: string;
  mealName: string | null;
  servingStart: string | null;
  servingEnd: string | null;
  dishes: DishItemDTO[];
}

export interface PublicMealPauseDTO {
  fromDate: string;
  toDate: string | null;
  reason: string;
}

export interface PublicMenuHolidayDTO {
  date: string;
  reason: string | null;
}

export interface WeeklyMenuDayDTO {
  id: string;
  dayOfWeek: string;
  date: string;
  dateIso: string;
  status: "SERVED" | "TODAY" | "UPCOMING";
  statusLabel: string;
  isToday: boolean;
  isPaused?: boolean;
  isHoliday?: boolean;
  pauseReason?: string | null;
  lunchDishes: string[];
  snackSummary: string;
  dishes: DishItemDTO[];
  meals: PublicMenuMealDTO[];
}

export interface PublicDailyMenuDTO {
  date: string;
  dateLabel: string;
  menuTitle?: string | null;
  updatedAt: string;
  isPaused?: boolean;
  pauseReason?: string | null;
  meals: (PublicMenuMealDTO &
    Partial<PublicDailyMenuDTO["lunch"] & PublicDailyMenuDTO["snack"]>)[];
  lunch: {
    title: string;
    servingWindow: string;
    trayImageUrl: string;
    trayType: string;
    standardsNote: string;
    allergyWarning: string;
    dishes: DishItemDTO[];
  };
  snack: {
    title: string;
    servingWindow: string;
    imageUrl: string;
    items: SnackItemDTO[];
    dishes: DishItemDTO[];
  };
}

export interface AvailableWeekSummaryDTO {
  id?: string | null;
  title: string;
  weekNumber: number;
  weekStartDate: string;
  weekEndDate: string;
  weekRange: string;
  isCurrentWeek: boolean;
  hasMenu: boolean;
  status?: string | null;
}

export interface PublicSchoolGradeDTO {
  id: string;
  name: string;
  hasMenu: boolean;
}

export interface PublicWeeklyMenuDTO {
  id: string | null;
  title: string;
  weekNumber: number;
  weekStartDate: string;
  weekEndDate: string;
  weekRange: string;
  isCurrentWeek: boolean;
  status: string | null;
  days: WeeklyMenuDayDTO[];
  availableWeeks: AvailableWeekSummaryDTO[];
  pauses?: PublicMealPauseDTO[];
  holidays?: PublicMenuHolidayDTO[];
}

export interface OrganizationSummaryResponseDTO {
  total: number;
  activeCount: number;
}

export interface PublicSupplierCertificationDTO {
  id: string;
  certificationType: string;
  certificateNo: string;
  issuedDate: string | null;
  expiryDate: string | null;
  documentUrl: string | null;
  status: string;
}

export interface PublicSupplierIngredientDTO {
  id: string;
  name: string;
  category: string | null;
  unit: string;
  coverImage: string | null;
  description: string | null;
  handlingType?: string | null;
}

export interface PublicSchoolSupplierDTO {
  id: string;
  code?: string;
  name: string;
  taxCode: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  status: string;
  certifications: PublicSupplierCertificationDTO[];
  contractedIngredients: PublicSupplierIngredientDTO[];
  availableIngredients: PublicSupplierIngredientDTO[];
}
