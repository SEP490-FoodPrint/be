export interface MenuApprovalDishResponseDTO {
  name: string;
  description: string | null;
  supplier: string | null;
  /** Món chỉ có ở nhóm suất riêng (không thuộc suất thường): tên các nhóm suất riêng. */
  specialPortionGroups?: string[];
  /** Món thay thế cho món này ở nhóm suất riêng (dị ứng); món thay thế không xuất hiện thành dòng riêng. */
  substituteDishes?: {
    name: string;
    description: string | null;
    supplier: string | null;
  }[];
}

export interface MenuApprovalDayResponseDTO {
  id: string;
  shortLabel: string;
  date: string;
  portions: number;
  lunch: MenuApprovalDishResponseDTO[];
  snack: MenuApprovalDishResponseDTO[];
  meals: {
    mealType: string;
    mealName: string | null;
    dishes: MenuApprovalDishResponseDTO[];
  }[];
}

export interface MenuApprovalDetailResponseDTO {
  id: string;
  optionalMealIds: string[];
  title: string | null;
  isSchoolWide: boolean;
  grades: { id: string; name: string }[];
  status: "DRAFT" | "PENDING_APPROVAL" | "REVISION_REQUIRED" | "APPROVED";
  canDecide: boolean;
  submittedAt: string | null;
  submissionVersion: string | null;
  summary: {
    audience: string;
    audienceDetail: string;
    servingPeriod: string;
    proposer: string;
    proposerDetail: string;
    supplier: string;
  };
  days: MenuApprovalDayResponseDTO[];
  approval: {
    approver: string | null;
    role: string;
    note: string;
    reviewedAt: string | null;
  };
}

export interface MenuApprovalDecisionResponseDTO {
  weeklyMenuId: string;
  weeklyStatus: "APPROVED" | "REVISION_REQUIRED";
  reviewedAt: string;
  reviewer: {
    id: string;
    fullName: string;
  };
}

export interface MenuApprovalWeekOptionDTO {
  weekStartDate: string;
  weekEndDate: string;
  /** Số tuần theo năm học (null khi tuần nằm ngoài mọi năm học đã khai báo). */
  weekNumber: number | null;
  total: number;
  pending: number;
}

export interface MenuApprovalWeekResponseDTO {
  /** null khi trường chưa có thực đơn nào được gửi duyệt. */
  weekStartDate: string | null;
  weekEndDate: string | null;
  weekNumber: number | null;
  weeks: MenuApprovalWeekOptionDTO[];
  menus: MenuApprovalDetailResponseDTO[];
}
