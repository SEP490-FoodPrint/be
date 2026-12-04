import type { z } from "zod";
import type {
  schoolMealCreateSchema,
  schoolMealOverdueQuerySchema,
  schoolMealUpdateSchema,
} from "./school-meal.validation";

export type SchoolMealCreateRequestDTO = z.infer<typeof schoolMealCreateSchema>;
export type SchoolMealUpdateRequestDTO = z.infer<typeof schoolMealUpdateSchema>;
export type SchoolMealOverdueQueryDTO = z.infer<
  typeof schoolMealOverdueQuerySchema
>;
