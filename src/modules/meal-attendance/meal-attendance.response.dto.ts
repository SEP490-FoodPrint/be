export interface AssignedClassResponseDTO {
  id: string;
  name: string;
  academicYear: string | null;
  registeredMealPortions: number;
  classAllergies: Array<{
    ingredientEntryId: string;
    affectedCount: number;
    IngredientEntry: { Ingredient: { name: string } };
  }>;
}

export interface MyClassMealResponseDTO {
  class: AssignedClassResponseDTO;
  hasMenu: boolean;
  submission: unknown;
}

export interface MyMealScheduleResponseDTO {
  today: string;
  meals: Array<{
    mealType: string;
    name: string;
    group: "A" | "B";
    nextDay: boolean;
    date: string | null;
    deadline: string | null;
    opened: boolean;
    opensAt: string | null;
    lastMealName: string | null;
    closed: boolean;
    configured: boolean;
  }>;
}

export interface MealAttendanceClassDetailDTO {
  classId: string;
  className: string;
  gradeId?: string | null;
  gradeName?: string | null;
  registeredPortions: number;
  actualPortions: number;
  status: "FINALIZED" | "DRAFT" | "NOT_REPORTED";
  teacherName: string | null;
  finalizedAt: string | null;
  allergyNotes: string | null;
}

export interface MealAttendanceSummaryDTO {
  date: string;
  mealType: string;
  totalPortions: number;
  finalizedClasses: number;
  pendingClasses: number;
  classes: MealAttendanceClassDetailDTO[];
}
