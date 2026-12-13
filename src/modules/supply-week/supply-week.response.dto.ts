/** Nguyên liệu Đợt 1 của một ngày (lượng đặt đã làm tròn theo quy tắc Đợt 1). */
export interface SupplyWeekDemandItemDTO {
  ingredientEntryId: string;
  name: string;
  unit: string;
  supplierId: string;
  supplierName: string;
  quantity: number;
  carryOverQuantity: number;
  /** Phần mẫu đặt thêm cho mẻ quá nhỏ để cắt mẫu, đã gồm trong quantity (specs/weekly-delivery-day-edit FR-C011). */
  sampleExtraQuantity?: number;
}

export interface SupplyWeekDemandDayDTO {
  date: string;
  grades: {
    gradeId: string;
    gradeName: string;
    plannedPortions: number;
    batch1Portions: number;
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
    /** Phần mẫu đặt thêm theo ngày và cả tuần (đã gồm trong byDate/total); thiếu = 0. */
    sampleByDate?: Record<string, number>;
    sampleTotal?: number;
  }[];
}

export interface SupplyWeekDemandResponseDTO {
  weekStart: string;
  weekEnd: string;
  /** Giờ giao chung (HH:mm) cho mọi ngày: mốc "Nhận đơn hàng đợt 1" của BGH; null nếu BGH chưa cấu hình (không tạo được). */
  deliveryTime: string | null;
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
    /** Biển số, tài xế đang áp dụng cho chuyến: sửa riêng của ngày, thiếu thì theo tuần. */
    vehiclePlate: string | null;
    driverName: string | null;
    driverPhone: string | null;
    arrivedAt: string | null;
    /** NCC còn sửa được nguồn cung/xe của chuyến (chưa hủy, trường chưa xác nhận xe đến). */
    supplierEditable: boolean;
    /** Chuyến bị từ chối kiểm nhận và đơn còn lượt giao lại (<= 2). */
    canRedeliver?: boolean;
    sources: {
      ingredientEntryId: string;
      sourceFacilityId: string | null;
      sourceFacilityName: string | null;
    }[];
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
  /** Tài xế NCC nhập khi tiếp nhận tuần; null khi chưa tiếp nhận hoặc tiếp nhận trước khi có thông tin này. */
  driverName: string | null;
  driverPhone: string | null;
  acceptedAt: string | null;
  acceptedByName: string | null;
  status: SupplyWeekStatus;
  statusLabel: string;
  createdAt: string;
  /** True nếu có ít nhất 1 nguyên liệu chưa được đăng ký nguồn cung trong hợp đồng ACTIVE. */
  missingApprovedSources?: boolean;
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
    sourceSuspended?: boolean;
    approvedSourceIds?: string[];
    missingApprovedSources?: boolean;
  }[];
}
