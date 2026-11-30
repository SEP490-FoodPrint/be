import type {
  CookingBatchStatus,
  DeliveryStatus,
  MealAllocationStatus,
  RetainedSampleStatus,
} from "../../generated/prisma/enums";
import { HttpError } from "../../utils/http-error";

/**
 * Lock rules for sealed records (specs/sealed-record-lock).
 *
 * A record is locked from the business milestone that creates its proof, in the same
 * transaction, without waiting for the chain. The rule follows the business status, so it
 * holds whether blockchain anchoring is on or off.
 */

export const SEALED_MESSAGE = "Dữ liệu đã niêm phong, không thể sửa.";
export const SEALED_CODE = "SEALED_RECORD";

/** Before dispatch the supplier can still change the declaration. */
const DECLARATION_OPEN: ReadonlySet<DeliveryStatus> = new Set([
  "CREATED",
  "PREPARING",
  // Cancelled before dispatch was never declared; one cancelled in transit is caught by its proof.
  "CANCELLED",
]);

const INSPECTION_DONE: ReadonlySet<DeliveryStatus> = new Set([
  "RECEIVED",
  "REJECTED",
]);

const DISTRIBUTED: ReadonlySet<MealAllocationStatus> = new Set([
  "DISTRIBUTED",
  "FINALIZED",
]);

/** The supplier confirmed dispatch (DELIVERY_DECLARED). */
export function isDeclarationSealed(status: DeliveryStatus): boolean {
  return !DECLARATION_OPEN.has(status);
}

/** The school finished the inspection, accepted or rejected (DELIVERY_INSPECTED). */
export function isInspectionSealed(status: DeliveryStatus): boolean {
  return INSPECTION_DONE.has(status);
}

/** The kitchen completed the batch (COOKING_COMPLETED). */
export function isCookingBatchSealed(status: CookingBatchStatus): boolean {
  return status === "COMPLETED";
}

/**
 * A stored sample is sealed (SAMPLE_STORED). Disposal is its one allowed transition and seals it
 * again (SAMPLE_DISPOSED); after that nothing changes.
 */
export function isSampleSealed(status: RetainedSampleStatus): boolean {
  return status === "STORED" || status === "DISPOSED";
}

/** The sample can still take its disposal step. */
export function canDisposeSample(status: RetainedSampleStatus): boolean {
  return status === "STORED";
}

/** The class meal was handed out (MEAL_DISTRIBUTED). */
export function isDistributionSealed(status: MealAllocationStatus): boolean {
  return DISTRIBUTED.has(status);
}

export function sealedError(): HttpError {
  return new HttpError(409, SEALED_MESSAGE, SEALED_CODE);
}

/** Rejects a write on a sealed record; call it on a row read under the write's own row lock. */
export function assertNotSealed(sealed: boolean): void {
  if (sealed) throw sealedError();
}
