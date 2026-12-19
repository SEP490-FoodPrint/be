import type { MealStep } from "./meal-step-status";

export interface SchoolMealResponseDTO {
  id: string;
  code: string;
  name: string;
  servingStart: string | null;
  servingEnd: string | null;
  sortOrder: number;
  isActive: boolean;
  inUse: boolean;
  /** Chỉ `true` khi gọi `includeDeleted=true`: bữa đã xóa, giữ để hiển thị tên của dữ liệu cũ. */
  isDeleted: boolean;
}

export type SchoolMealOverdueResponseDTO = {
  schoolMealId: string;
  code: string;
  name: string;
  servingEnd: string;
  currentStep: MealStep;
} & (
  | { schoolId: string; schoolName: string }
  | { schoolId?: never; schoolName?: never }
);
