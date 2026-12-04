type AllocationDemand = {
  totalPortions: number;
  MealAllocation: { status: string } | null;
};

export function isServedAllocation(demand: AllocationDemand): boolean {
  const status = demand.MealAllocation?.status;
  return status === "DISTRIBUTED" || status === "FINALIZED";
}

export function isMealDistributed(
  demands: readonly AllocationDemand[],
): boolean {
  const required = demands.filter((demand) => demand.totalPortions > 0);
  return required.length > 0 && required.every(isServedAllocation);
}

export function hasBatchSamples(
  dishes: readonly { retainedFoodSamples: readonly unknown[] }[],
): boolean {
  return (
    dishes.length > 0 &&
    dishes.every((dish) => dish.retainedFoodSamples.length > 0)
  );
}
