import type { WeeklyMenuStatus } from "../../generated/prisma/enums";

export interface AcademicWeekDTO {
  weekNumber: number;
  weekLabel: string;
  label: string;
  weekStartDate: string;
  weekEndDate: string;
  isCurrentWeek: boolean;
}

export interface MenuAcademicYearDTO {
  id: string;
  academicYear: string;
  label: string;
  startDate: string;
  endDate: string;
  isCurrent: boolean;
  holidays: { date: string; reason: string | null }[];
  weeks: AcademicWeekDTO[];
}

export interface MenuAcademicCalendarDTO {
  academicYears: MenuAcademicYearDTO[];
}

export interface MenuWeekScheduleDTO {
  isSchoolWide: boolean;
  optionalMealIds: string[];
  availableMenus: {
    id: string;
    title: string | null;
    status: WeeklyMenuStatus;
    isSchoolWide: boolean;
    gradeIds: string[];
    gradeNames: string[];
    optionalMealIds: string[];
  }[];
  gradeIds: string[];
  targetScope: string;
  targetDate: string;
  targetDayOfWeek: number;
  targetDayLabel: string;
  isTargetSchoolDay: boolean;
  weekNumber: number | null;
  weekLabel: string | null;
  academicYear: string | null;
  weekStartDate: string;
  weekEndDate: string;
  weeklyMenuId: string | null;
  weeklyMenuStatus: WeeklyMenuStatus | null;
  weeklyMenuTitle: string | null;
  days: {
    date: string;
    dayOfWeek: number;
    dayLabel: string;
    isSchoolDay: boolean;
    isHoliday?: boolean;
    holidayReason?: string | null;
    hasMenu: boolean;
    menuDayId: string | null;
    status: string;
    dishCount: number;
    isComplete: boolean;
  }[];
  totalSchoolDays: number;
  completedDays: number;
  missingDays: string[];
  isWeekComplete: boolean;
  /** Hạn chót tạo và gửi duyệt: hết Chủ nhật trước tuần (YYYY-MM-DD, giờ VN). */
  deadline: string;
  /** Tuần đã bắt đầu và BGH chưa yêu cầu sửa: không tạo/sửa/gửi duyệt được. */
  editLocked: boolean;
  editLockReason: string | null;
}

export interface MenuSummaryDTO {
  optionalMealIds: string[];
  gradeIds: string[];
  gradeNames: string[];
  isSchoolWide: boolean;
  id: string;
  schoolId: string;
  weekStartDate: string;
  title: string | null;
  status: WeeklyMenuStatus;
  submittedAt: string | null;
  approvedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MenuSummaryPageResponseDTO {
  items: MenuSummaryDTO[];
  pagination: {
    page: number;
    limit: number;
    hasNext: boolean;
  };
}

export interface MenuMealDTO<Dish, Seasoning, PortionGroup> {
  mealType: string;
  mealName: string | null;
  dishes: Dish[];
  seasonings: Seasoning[];
  portionGroups: PortionGroup[];
}

export interface MenuCreationAllergyReportDTO {
  hasUnresolvedAllergies: boolean;
  allergyChecks: {
    menuDayId: string;
    menuDate: string;
    mealType: string;
    hasConflict: boolean;
    hasUnresolvedConflicts: boolean;
    conflicts: {
      ingredientId: string;
      ingredientEntryId: string;
      ingredientName: string;
      coveredBySeparateGroup: boolean;
      affectedClasses: { classId: string; className: string; count: number }[];
    }[];
  }[];
}

export interface MenuGradeBatchResponseDTO {
  menus: {
    id: string;
    gradeIds: string[];
    gradeNames: string[];
    status: WeeklyMenuStatus;
    optionalMealIds: string[];
  }[];
  submitted: boolean;
  hasUnresolvedAllergies: boolean;
  allergyChecks: (MenuCreationAllergyReportDTO["allergyChecks"][number] & {
    gradeId: string;
    gradeName: string;
  })[];
}
