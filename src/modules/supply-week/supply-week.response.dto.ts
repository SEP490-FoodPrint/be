/** Nguyên liệu Đợt 1 của một ngày (lượng đặt đã làm tròn theo quy tắc Đợt 1). */
export interface SupplyWeekDemandItemDTO {
  ingredientEntryId: string;
  name: string;
  unit: string;
  supplierId: string;
  supplierName: string;
  quantity: number;
  carryOverQuantity: number;
}

export interface SupplyWeekDemandDayDTO {
  date: string;
  grades: {
    gradeId: string;
    gradeName: string;
    plannedPortions: number;
    batch1Portions: number;
  }[];
  /** Bữa giữa Đợt 1 và Đợt 2: đặt đủ 100% suất ở Đợt 1 (specs/batch1-mid-meal). */
  midMeals: {
    mealType: string;
    mealName: string;
    grades: { gradeId: string; gradeName: string; portions: number }[];
  }[];
  items: SupplyWeekDemandItemDTO[];
}

export interface SupplyWeekSupplierTotalDTO {
  supplierId: string;
  supplierName: string;
  items: {
    ingredientEntryId: string;
    name: string;
    unit: string;
    total: number;
    byDate: Record<string, number>;
  }[];
}

export interface SupplyWeekDemandResponseDTO {
  weekStart: string;
  weekEnd: string;
  /** Giờ giao mặc định (HH:mm): mốc "Nhận đơn hàng đợt 1" của trường, chưa cấu hình thì 06:30. */
  defaultDeliveryTime: string;
  /** Tuần đã có yêu cầu Đợt 1. */
  created: boolean;
  /** Ngày có thực đơn nhưng không tạo được: đã qua/hôm nay hoặc đã có đơn Đợt 1 cũ. */
  skippedDates: { date: string; reason: string }[];
  days: SupplyWeekDemandDayDTO[];
  suppliers: SupplyWeekSupplierTotalDTO[];
}

export type SupplyWeekStatus = "WAITING_SUPPLIER" | "ACCEPTED" | "COMPLETED";

export interface SupplyWeekDayDTO {
  requestId: string;
  requestNo: string;
  date: string;
  deliveryTime: string;
  status: string;
  statusLabel: string;
  note: string | null;
  /** BQL NL còn sửa được (chưa tới ngày giao, đơn chưa hoàn tất). */
  editable: boolean;
  delivery: {
    id: string;
    deliveryNo: string;
    status: string;
    expectedArrivalAt: string | null;
  } | null;
  items: {
    ingredientEntryId: string;
    ingredientId: string;
    name: string;
    unit: string;
    quantity: string;
  }[];
}

export interface SupplyWeekResponseDTO {
  id: string;
  code: string;
  school: { id: string; name: string };
  supplier: { id: string; name: string };
  weekStart: string;
  weekEnd: string;
  note: string | null;
  vehiclePlate: string | null;
  acceptedAt: string | null;
  acceptedByName: string | null;
  status: SupplyWeekStatus;
  statusLabel: string;
  createdAt: string;
  days: SupplyWeekDayDTO[];
  /** Tổng cả tuần theo nguyên liệu và cơ sở cung ứng NCC đã chọn. */
  items: {
    ingredientEntryId: string;
    ingredientId: string;
    name: string;
    unit: string;
    total: string;
    sourceFacilityId: string | null;
    sourceFacilityName: string | null;
  }[];
}
