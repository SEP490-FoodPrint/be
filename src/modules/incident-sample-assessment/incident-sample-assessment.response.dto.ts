import type { SAMPLE_ASSESSMENT_STATUSES } from "./incident-sample-assessment.validation";

export type SampleAssessmentStatusDTO =
  (typeof SAMPLE_ASSESSMENT_STATUSES)[number];
export type RetainedSampleStatusDTO = "STORED" | "DISPOSED";

export interface SampleAssessmentOptionLotDTO {
  ingredientLotId: string;
  ingredientName: string;
  lotCode: string;
}

export interface SampleAssessmentOptionItemDTO {
  cookingBatchId: string;
  cookingBatchCode: string | null;
  dishId: string;
  dishName: string;
  retainedSample: { id: string; status: RetainedSampleStatusDTO } | null;
  lots: SampleAssessmentOptionLotDTO[];
  assessment: {
    status: SampleAssessmentStatusDTO;
    ingredientLotIds: string[];
    description: string | null;
  } | null;
}

export interface SampleAssessmentOptionMealDTO {
  mealDate: string;
  schoolMealId: string;
  mealName: string;
  kitchenFault: { description: string } | null;
  items: SampleAssessmentOptionItemDTO[];
}

/** `GET /:id/sample-assessment-options` và kết quả `PUT /:id/sample-assessments`. */
export interface SampleAssessmentOptionsResponseDTO {
  editable: boolean;
  hasResult: boolean;
  meals: SampleAssessmentOptionMealDTO[];
}

export interface FoodTraceItemDTO {
  ingredientName: string;
  lotCode: string;
  dishName: string;
  cookingBatchCode: string | null;
  delivery: { code: string; deliveredAt: string } | null;
  supplier: { id: string; name: string };
  sourceFacility: {
    id: string;
    name: string;
    facilityCode: string | null;
  } | null;
}

export interface FoodTraceMealDTO {
  mealDate: string;
  schoolMealId: string;
  mealName: string;
  conclusion: SampleAssessmentStatusDTO | null;
  kitchenFault: { description: string } | null;
  items: FoodTraceItemDTO[];
}

/** `GET /:id/food-trace` (E16-E19). */
export interface FoodTraceResponseDTO {
  hasResult: boolean;
  meals: FoodTraceMealDTO[];
}
