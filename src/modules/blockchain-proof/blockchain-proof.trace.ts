/**
 * Pure assembly for the reverse-trace graph (specs/reverse-trace-graph): rows
 * the repository collected tier by tier become one two-direction tree plus an
 * impact summary. No queries, no chain reads — everything here is unit-testable
 * with plain arrays.
 */
import type {
  TraceImpactDTO,
  TraceMealDTO,
  TraceResultTreeDTO,
  TraceNodeType,
} from "./blockchain-proof.response.dto";

export type TraceDeliveryRow = {
  id: string;
  deliveryNo: string;
  status: string;
  receivedAt: Date | null;
  supplierId: string;
  supplierName: string;
};

export type TraceLotRow = {
  id: string;
  lotCode: string;
  ingredientName: string;
  deliveryId: string;
};

/** One (batch, dish, lot) usage link from `cooking_batch_lots`. */
export type TraceBatchLink = {
  cookingBatchId: string;
  dishId: string;
  ingredientLotId: string;
};

export type TraceBatchRow = {
  id: string;
  batchCode: string;
  status: string;
  completedAt: Date | null;
  serviceDate: Date;
  mealType: string;
  mealName: string | null;
  dishes: { dishId: string; name: string }[];
};

export type TraceSampleRow = {
  id: string;
  cookingBatchId: string;
  dishId: string;
  dishName: string;
  status: string;
  sampledAt: Date | null;
  disposedAt: Date | null;
};

export type TraceAllocationRow = {
  mealAllocationId: string;
  cookingBatchId: string;
  dishId: string;
  dishName: string;
  allocatedPortions: number;
  status: string;
  distributedAt: Date | null;
  classId: string;
  className: string;
  mealDate: Date;
  mealType: string;
  mealName: string | null;
  schoolId: string;
};

/** A shared-seasoning use of a lot: applies to the whole school's meal, not one batch. */
export type TraceSeasoningRow = {
  ingredientLotId: string;
  date: Date;
  mealType: string;
  mealName: string | null;
  schoolId: string;
};

export type TraceRows = {
  deliveries: TraceDeliveryRow[];
  lots: TraceLotRow[];
  batchLinks: TraceBatchLink[];
  batches: TraceBatchRow[];
  samples: TraceSampleRow[];
  allocations: TraceAllocationRow[];
  seasonings: TraceSeasoningRow[];
  /** Tiers whose query hit its cap: the rest of that tier is reported, never dropped silently. */
  truncated: { layer: string; total: number }[];
};

const day = (value: Date) => value.toISOString().slice(0, 10);
const iso = (value: Date | null) => (value ? value.toISOString() : null);

function uniqueMeals(
  values: { date: Date; mealType: string; mealName: string | null }[],
): TraceMealDTO[] {
  const map = new Map<string, TraceMealDTO>();
  for (const value of values) {
    const key = `${day(value.date)}:${value.mealType}`;
    if (!map.has(key))
      map.set(key, {
        date: day(value.date),
        mealType: value.mealType,
        mealName: value.mealName,
      });
  }
  return [...map.values()].sort(
    (a, b) =>
      a.date.localeCompare(b.date) || a.mealType.localeCompare(b.mealType),
  );
}

/** The two-direction tree: suppliers → deliveries → lots above, batches → samples/classes below. */
export function assembleTraceTree(rows: TraceRows): TraceResultTreeDTO {
  const lotsByDelivery = new Map<string, TraceLotRow[]>();
  for (const lot of rows.lots) {
    const list = lotsByDelivery.get(lot.deliveryId) ?? [];
    list.push(lot);
    lotsByDelivery.set(lot.deliveryId, list);
  }

  const suppliers = new Map<
    string,
    { id: string; name: string; deliveries: TraceDeliveryRow[] }
  >();
  for (const delivery of rows.deliveries) {
    const supplier = suppliers.get(delivery.supplierId) ?? {
      id: delivery.supplierId,
      name: delivery.supplierName,
      deliveries: [],
    };
    supplier.deliveries.push(delivery);
    suppliers.set(delivery.supplierId, supplier);
  }

  const samplesByBatch = new Map<string, TraceSampleRow[]>();
  for (const sample of rows.samples) {
    const list = samplesByBatch.get(sample.cookingBatchId) ?? [];
    list.push(sample);
    samplesByBatch.set(sample.cookingBatchId, list);
  }

  const allocationsByBatch = new Map<string, TraceAllocationRow[]>();
  for (const allocation of rows.allocations) {
    const list = allocationsByBatch.get(allocation.cookingBatchId) ?? [];
    list.push(allocation);
    allocationsByBatch.set(allocation.cookingBatchId, list);
  }

  const lotIdsByBatch = new Map<string, Set<string>>();
  for (const link of rows.batchLinks) {
    const set = lotIdsByBatch.get(link.cookingBatchId) ?? new Set<string>();
    set.add(link.ingredientLotId);
    lotIdsByBatch.set(link.cookingBatchId, set);
  }

  return {
    upstream: {
      suppliers: [...suppliers.values()]
        .sort((a, b) => a.name.localeCompare(b.name, "vi"))
        .map((supplier) => ({
          id: supplier.id,
          name: supplier.name,
          deliveries: supplier.deliveries
            .sort((a, b) => a.deliveryNo.localeCompare(b.deliveryNo, "vi"))
            .map((delivery) => ({
              id: delivery.id,
              deliveryNo: delivery.deliveryNo,
              status: delivery.status,
              receivedAt: iso(delivery.receivedAt),
              lots: (lotsByDelivery.get(delivery.id) ?? []).map((lot) => ({
                id: lot.id,
                lotCode: lot.lotCode,
                ingredientName: lot.ingredientName,
              })),
            })),
        })),
    },
    downstream: {
      batches: [...rows.batches]
        .sort(
          (a, b) =>
            a.serviceDate.getTime() - b.serviceDate.getTime() ||
            a.batchCode.localeCompare(b.batchCode, "vi"),
        )
        .map((batch) => ({
          id: batch.id,
          batchCode: batch.batchCode,
          status: batch.status,
          completedAt: iso(batch.completedAt),
          serviceDate: day(batch.serviceDate),
          mealType: batch.mealType,
          mealName: batch.mealName,
          dishes: batch.dishes.map((dish) => dish.name),
          lotIds: [...(lotIdsByBatch.get(batch.id) ?? [])],
          samples: (samplesByBatch.get(batch.id) ?? []).map((sample) => ({
            id: sample.id,
            dishName: sample.dishName,
            status: sample.status,
            sampledAt: iso(sample.sampledAt),
            disposedAt: iso(sample.disposedAt),
          })),
          classes: (allocationsByBatch.get(batch.id) ?? [])
            .sort((a, b) => a.className.localeCompare(b.className, "vi"))
            .map((allocation) => ({
              mealAllocationId: allocation.mealAllocationId,
              classId: allocation.classId,
              className: allocation.className,
              dishName: allocation.dishName,
              portions: allocation.allocatedPortions,
              status: allocation.status,
              distributedAt: iso(allocation.distributedAt),
              date: day(allocation.mealDate),
              mealType: allocation.mealType,
            })),
        })),
      seasoningMeals: uniqueMeals(rows.seasonings),
    },
  };
}

/**
 * "Phạm vi cần kiểm tra": distinct counts over the traversal result. Portions
 * stay per dish and are never summed across dishes; the shared-seasoning
 * branch only lists (date, meal) pairs so it cannot inflate the class count.
 */
export function traceImpactOf(rows: TraceRows): TraceImpactDTO {
  const unique = <T>(values: T[]) => new Set(values).size;
  const portionsByDish = new Map<string, number>();
  for (const allocation of rows.allocations) {
    portionsByDish.set(
      allocation.dishName,
      (portionsByDish.get(allocation.dishName) ?? 0) +
        allocation.allocatedPortions,
    );
  }
  const dishIds = new Set<string>();
  for (const batch of rows.batches)
    for (const dish of batch.dishes) dishIds.add(dish.dishId);

  return {
    suppliers: unique(rows.deliveries.map((row) => row.supplierId)),
    deliveries: unique(rows.deliveries.map((row) => row.id)),
    lots: unique(rows.lots.map((row) => row.id)),
    batches: unique(rows.batches.map((row) => row.id)),
    dishes: dishIds.size,
    samples: unique(rows.samples.map((row) => row.id)),
    classes: unique(rows.allocations.map((row) => row.classId)),
    allocations: unique(rows.allocations.map((row) => row.mealAllocationId)),
    portionsByDish: [...portionsByDish.entries()]
      .map(([dish, portions]) => ({ dish, portions }))
      .sort((a, b) => a.dish.localeCompare(b.dish, "vi")),
    meals: uniqueMeals(
      rows.allocations.map((row) => ({
        date: row.mealDate,
        mealType: row.mealType,
        mealName: row.mealName,
      })),
    ),
    seasoningMeals: uniqueMeals(rows.seasonings),
    truncated: rows.truncated.length > 0,
  };
}

/** Human label of the traced root, from what the traversal already loaded. */
export function traceRootLabel(
  nodeType: TraceNodeType,
  id: string,
  rows: TraceRows,
): string {
  if (nodeType === "delivery") {
    const delivery = rows.deliveries.find((row) => row.id === id);
    return delivery
      ? `Phiếu giao ${delivery.deliveryNo} · ${delivery.supplierName}`
      : "Phiếu giao hàng";
  }
  if (nodeType === "lot") {
    const lot = rows.lots.find((row) => row.id === id);
    return lot ? `Lô ${lot.lotCode} · ${lot.ingredientName}` : "Lô nguyên liệu";
  }
  if (nodeType === "cooking-batch") {
    const batch = rows.batches.find((row) => row.id === id);
    return batch ? `Mẻ nấu ${batch.batchCode}` : "Mẻ nấu";
  }
  if (nodeType === "sample") {
    const sample = rows.samples.find((row) => row.id === id);
    const batch = sample
      ? rows.batches.find((row) => row.id === sample.cookingBatchId)
      : undefined;
    return sample
      ? `Mẫu lưu ${sample.dishName}${batch ? ` · ${batch.batchCode}` : ""}`
      : "Mẫu lưu";
  }
  const allocation = rows.allocations.find(
    (row) => row.mealAllocationId === id,
  );
  return allocation
    ? `Suất ăn ${allocation.className} · ${day(allocation.mealDate)}`
    : "Suất ăn của lớp";
}
