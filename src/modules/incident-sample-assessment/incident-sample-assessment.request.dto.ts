import type { z } from "zod";
import type {
  mealAssessmentItemSchema,
  sampleAssessmentItemSchema,
  updateIncidentSampleAssessmentsSchema,
} from "./incident-sample-assessment.validation";

export type SampleAssessmentItemRequestDTO = z.output<
  typeof sampleAssessmentItemSchema
>;
export type MealAssessmentItemRequestDTO = z.output<
  typeof mealAssessmentItemSchema
>;
export type UpdateIncidentSampleAssessmentsRequestDTO = z.output<
  typeof updateIncidentSampleAssessmentsSchema
>;
