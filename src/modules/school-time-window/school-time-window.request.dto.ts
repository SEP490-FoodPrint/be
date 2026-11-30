import type { z } from "zod";
import type {
  processReminderBodySchema,
  schoolTimeWindowsBodySchema,
} from "./school-time-window.validation";

export type SchoolTimeWindowsRequestDTO = z.infer<
  typeof schoolTimeWindowsBodySchema
>;
export type ProcessReminderRequestDTO = z.infer<
  typeof processReminderBodySchema
>;
