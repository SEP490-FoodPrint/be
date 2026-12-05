import type { MealStep } from "./meal-step-status";

export interface SchoolMealResponseDTO {
  id: string;
  code: string;
  name: string;
  servingStart: string | null;
  servingEnd: string | null;
  cookCutoff: string | null;
  sortOrder: number;
  isActive: boolean;
  isRequired: boolean;
  isDefault: boolean;
  inUse: boolean;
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
