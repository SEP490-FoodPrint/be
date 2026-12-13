import type { z } from "zod";
import type {
  cancelFoodSafetyIncidentSchema,
  directFoodSafetyIncidentSchema,
  foodSafetyIncidentListQuerySchema,
  foodSafetyIncidentMealOptionsQuerySchema,
  forwardFoodSafetyIncidentSchema,
  reportFoodSafetyIncidentSchema,
  sendFoodSafetyIncidentSchoolAlertsSchema,
  updateFoodSafetyIncidentCulpritsSchema,
} from "./food-safety-incident.validation";

export type FoodSafetyIncidentListRequestDTO = z.output<
  typeof foodSafetyIncidentListQuerySchema
>;
export type FoodSafetyIncidentMealOptionsRequestDTO = z.output<
  typeof foodSafetyIncidentMealOptionsQuerySchema
>;
export type ReportFoodSafetyIncidentRequestDTO = z.output<
  typeof reportFoodSafetyIncidentSchema
>;
export type DirectFoodSafetyIncidentRequestDTO = z.output<
  typeof directFoodSafetyIncidentSchema
>;
export type ForwardFoodSafetyIncidentRequestDTO = z.output<
  typeof forwardFoodSafetyIncidentSchema
>;
export type CancelFoodSafetyIncidentRequestDTO = z.output<
  typeof cancelFoodSafetyIncidentSchema
>;
export type UpdateFoodSafetyIncidentCulpritsRequestDTO = z.output<
  typeof updateFoodSafetyIncidentCulpritsSchema
>;
export type SendFoodSafetyIncidentSchoolAlertsRequestDTO = z.output<
  typeof sendFoodSafetyIncidentSchoolAlertsSchema
>;
