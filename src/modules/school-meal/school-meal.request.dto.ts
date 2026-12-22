import type { z } from "zod";
import type {
  schoolMealCreateSchema,
  schoolMealListQuerySchema,
  schoolMealOverdueQuerySchema,
  schoolMealUpdateSchema,
} from "./school-meal.validation";

export type SchoolMealCreateRequestDTO = z.infer<typeof schoolMealCreateSchema>;
export type SchoolMealUpdateRequestDTO = z.infer<typeof schoolMealUpdateSchema>;
export type SchoolMealListQueryDTO = z.infer<typeof schoolMealListQuerySchema>;
export type SchoolMealOverdueQueryDTO = z.infer<
  typeof schoolMealOverdueQuerySchema
>;
