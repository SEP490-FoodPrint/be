/** Một nguyên liệu trong danh mục trường kèm tỷ lệ hao hụt do bếp cấu hình. */
export interface IngredientWasteRateDTO {
  id: string;
  ingredientId: string;
  ingredientName: string;
  unit: string;
  handlingType: "DRY_STOCK" | "DIRECT_USE";
  /** Tỷ lệ thập phân 0 <= r < 1, ví dụ "0.2000" là 20%. */
  wasteRate: string;
  /** TASK-30: đang khoá vì có ngày dùng nguyên liệu chưa phân bổ xong. */
  locked: boolean;
  /** Ngày đang khoá (dd/MM/yyyy). */
  lockedUntilDay: string | null;
  /** Tỷ lệ trong đề xuất đang chờ BGH duyệt. */
  pendingRate: string | null;
  /** Tỷ lệ BGH đã duyệt, chờ mở khoá để áp dụng. */
  approvedWaitingRate: string | null;
}

export interface IngredientWasteRateListResponseDTO {
  items: IngredientWasteRateDTO[];
}
