/**
 * Lô nấu phục vụ những thực đơn (khối) nào (specs/cooking-batch-menu-dishes).
 * Nguồn sự thật là bảng nối `cooking_batch_menu_dishes` (dishes[].menuDishes); lô chưa có dòng nối
 * (dữ liệu giả lập trong test) rơi về thực đơn chính `menuDayId`.
 */
export interface BatchMenuSource {
  menuDayId: string;
  dishes?: readonly {
    menuDishes?: readonly { menuDayId: string }[];
  }[];
}

export function servedMenuDayIds(batch: BatchMenuSource): string[] {
  const ids = new Set<string>();
  for (const dish of batch.dishes ?? [])
    for (const row of dish.menuDishes ?? []) ids.add(row.menuDayId);
  return ids.size ? [...ids] : [batch.menuDayId];
}

export function servesMenu(batch: BatchMenuSource, menuDayId: string) {
  return servedMenuDayIds(batch).includes(menuDayId);
}

/** Suất của một món trong lô dành cho một thực đơn; thiếu dòng nối thì dùng suất của món/lô. */
export function menuDishPortions(
  dish: {
    plannedPortions: number | null;
    menuDishes?: readonly { menuDayId: string; plannedPortions: number }[];
  },
  menuDayId: string,
  batchPortions: number | null,
) {
  const row = dish.menuDishes?.find((item) => item.menuDayId === menuDayId);
  return row?.plannedPortions ?? dish.plannedPortions ?? batchPortions ?? 0;
}
