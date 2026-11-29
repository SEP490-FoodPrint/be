import type {
  DeliveryPreparationStage,
  DishPlanStatus,
  SupplyRoundStatus,
} from "../../generated/prisma/client";

export interface RoundSampleLineDTO {
  lotId: string;
  lotCode: string;
  source: string | null;
  quantity: string;
  unit: string;
  batchCode: string | null;
  dishName: string | null;
  sampleQuantity: string | null;
  sampleUnit: string | null;
  mealType: string;
}

export interface RoundSampleGroupDTO {
  ingredientName: string;
  supplierName: string | null;
  totalQuantity: string;
  unit: string;
  lines: RoundSampleLineDTO[];
}

export interface SupplyRoundResponseDTO {
  id: string | null;
  date: string;
  batchNo: number;
  status: SupplyRoundStatus | null;
  /** Ngày giao là hôm nay: kho được duyệt/lập lại kế hoạch. Ngày khác chỉ xem. */
  actionable: boolean;
  dishes: {
    id: string;
    name: string;
    status: DishPlanStatus;
    planVersion: string | null;
    failureMessage: string | null;
    /**
     * Món còn `WAITING_SUPPLIERS`: đang chờ NCC khai báo lô (`DECLARE`), NCC giao hàng (`DELIVER`),
     * kho nhận đủ hàng (`RECEIVE`) hoặc hệ thống lập mẻ (`PLANNING`). `null` với trạng thái khác.
     */
    waitingStage: "DECLARE" | "DELIVER" | "RECEIVE" | "PLANNING" | null;
    /** NCC đang ở giai đoạn chờ `waitingStage`. */
    waitingSuppliers: string[];
    /**
     * Đợt 2 nấu riêng: món có phần NCC phải giao thêm để lưu mẫu (cần kho duyệt).
     * `false` + `APPROVED` = hệ thống tự duyệt vì không cần bổ sung. `null` ở đợt/chế độ khác.
     */
    topUpRequired: boolean | null;
  }[];
  /**
   * Đợt 2 nấu riêng: `REQUIRED` khi có món cần bổ sung lưu mẫu, `NOT_REQUIRED` khi mọi món
   * đã duyệt mà không món nào cần, `PENDING` khi còn món chưa lập xong. `null` ở đợt/chế độ khác.
   */
  sampleTopUp: "REQUIRED" | "NOT_REQUIRED" | "PENDING" | null;
  deliveries: {
    id: string;
    supplierName: string;
    preparationStage: DeliveryPreparationStage | null;
  }[];
  topUps: RoundSampleGroupDTO[];
  fromStock: RoundSampleGroupDTO[];
  cookingMode: "SEPARATE_BY_LOT" | "COMBINE_LOTS" | null;
  /** Mẻ Đợt 1 của ngày đã tạo (Đợt 1 nhận đủ hàng hoặc ngày không đồ tươi). */
  round1Ready: boolean;
  batch2NotNeeded: boolean;
  /** Phần lưu mẫu đã cắt ở Đợt 1, bù ở Đợt 2 (FRESH: đặt NCC; STOCK: giữ từ kho). */
  compensations: {
    ingredientEntryId: string;
    ingredientName: string;
    kind: "FRESH" | "STOCK";
    quantity: string;
    unit: string;
  }[];
  /** Phần dư Đợt 1 do lệch tỉ lệ; `surplus` = Đợt 2 không cần nên hiển thị thừa (V37). */
  leftovers: {
    ingredientName: string;
    source: string | null;
    lotCode: string;
    dishName: string;
    mealType: string;
    quantity: string;
    unit: string;
    surplus: boolean;
  }[];
}
