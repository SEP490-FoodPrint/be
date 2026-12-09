import type { z } from "zod";
import type {
  closeFoodSafetyIncidentSchema,
  planFoodSafetyInspectionSchema,
  recordFoodSafetyInspectionResultSchema,
  updateFoodSafetyInspectionTeamSchema,
} from "./food-safety-inspection.validation";

export type PlanFoodSafetyInspectionRequestDTO = z.output<
  typeof planFoodSafetyInspectionSchema
>;
export type UpdateFoodSafetyInspectionTeamRequestDTO = z.output<
  typeof updateFoodSafetyInspectionTeamSchema
>;
export type RecordFoodSafetyInspectionResultRequestDTO = z.output<
  typeof recordFoodSafetyInspectionResultSchema
>;
export type CloseFoodSafetyIncidentRequestDTO = z.output<
  typeof closeFoodSafetyIncidentSchema
>;
