import type { z } from "zod";
import type {
  sampleAssessmentItemSchema,
  updateIncidentSampleAssessmentsSchema,
} from "./incident-sample-assessment.validation";

export type SampleAssessmentItemRequestDTO = z.output<
  typeof sampleAssessmentItemSchema
>;
export type UpdateIncidentSampleAssessmentsRequestDTO = z.output<
  typeof updateIncidentSampleAssessmentsSchema
>;
