import type {
  DeliveryPreparationStage,
  DeliveryStatus,
} from "../../generated/prisma/client";
import type { SupplierDeliveryNextAction } from "../../utils/delivery-status";
import type { SealViewDTO } from "../blockchain-proof/blockchain-proof.response.dto";

export type SupplierOrderSourceType = "REQUEST" | "STANDALONE";

export type SupplierOrderNextAction = SupplierDeliveryNextAction;

export interface SupplierOrderSourceFacilityDTO {
  id: string;
  name: string;
  facilityCode: string | null;
}

export interface SupplierOrderItemLotDTO {
  id: string;
  lotCode: string;
  receivedQuantity: string;
  unit: string;
  manufactureDate: string | null;
  expiryDate: string | null;
}

export interface SupplierOrderItemDTO {
  id: string;
  ingredientId: string;
  ingredientName: string;
  ingredientEntryId: string | null;
  supplyRequestItemId: string | null;
  sourceFacility: SupplierOrderSourceFacilityDTO | null;
  traceUrl: string | null;
  actualQuantity: string;
  sampleTopUpQuantity?: string;
  unit: string;
  note: string | null;
  lots?: SupplierOrderItemLotDTO[];
}

export interface SupplierOrderSummaryDTO {
  id: string;
  deliveryNo: string;
  sourceType: SupplierOrderSourceType;
  traceabilityVersion: number | null;
  workflowVersion: number | null;
  nextAction: SupplierOrderNextAction;
  schoolId: string;
  schoolName: string;
  supplierId: string;
  supplyRequestId: string | null;
  requestNo: string | null;
  orderType: "DIRECT_USE" | "DRY_STOCK" | null;
  batchNo: number | null;
  status: DeliveryStatus;
  preparationStage?: DeliveryPreparationStage;
  statusLabel: string;
  expectedArrivalAt: string | null;
  arrivedAt: string | null;
  receivedAt: string | null;
  vehiclePlate: string | null;
  /** Tài xế của chuyến; thiếu thì lấy theo yêu cầu tuần. */
  driverName: string | null;
  driverPhone: string | null;
  note: string | null;
  createdByUserId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SupplierOrderDetailDTO extends SupplierOrderSummaryDTO {
  /**
   * Giờ giao xong BGH cấu hình cho chuyến đi luồng lưu mẫu (chưa bắt đầu giao); NCC không sửa,
   * khi bắt đầu giao hệ thống dùng giờ này làm giờ dự kiến đến.
   */
  dispatchDueAt?: string | null;
  /** Lock state of the declaration once dispatched (specs/sealed-record-lock). */
  declarationSeal: SealViewDTO;
  /** Có mẻ dùng hàng của chuyến đã vào nấu: không điều chỉnh khai báo được nữa (phần G). */
  cookingStarted?: boolean;
  items: SupplierOrderItemDTO[];
  topUpLots?: {
    ingredientLotId: string;
    lotCode: string;
    unit: string;
    sampleTopUpQuantity: string;
    /** TASK-10 v8: để FE nhóm theo nguyên liệu và hiện nguồn cung. */
    deliveryItemId?: string;
    ingredientEntryId?: string | null;
    ingredientName?: string;
    sourceFacilityName?: string | null;
  }[];
  /**
   * Đợt 2 nấu riêng (V22, V24, V31): trạng thái theo nguyên liệu của chuyến.
   * `ready`: mọi món chứa nguyên liệu đã lập mẻ (NCC thấy lượng cần thêm);
   * `approved`: kho đã duyệt các món đó. Nút xác nhận bật khi mọi nguyên liệu `approved`.
   */
  topUpReadiness?: {
    ingredientEntryId: string;
    ingredientName: string;
    ready: boolean;
    approved: boolean;
    /** Có món lập mẻ lỗi. */
    failed: boolean;
    /** Có món còn chờ nhà cung cấp khác khai báo lô. */
    waitingSuppliers: boolean;
    waitingFor: string[];
  }[];
  /**
   * TASK-30: thông báo bước 2 theo tình huống (M1 có lượng lấy thêm, M2 chờ NCC khác, M3 đang lập mẻ,
   * M4 không cần lấy thêm, M5 lập mẻ lỗi). Chỉ có ở chuyến có giai đoạn chuẩn bị.
   */
  sampleNotice?: {
    kind: "M1" | "M2" | "M3" | "M4" | "M5";
    topUpLines: { ingredientName: string; quantity: string; unit: string }[];
  } | null;
  /** TASK-30: bảng nguyên liệu ở màn khai báo xe. */
  dispatchItems?: {
    deliveryItemId: string;
    ingredientName: string;
    sourceFacilityName: string | null;
    unit: string;
    orderedQuantity: string;
    sampleTopUpQuantity: string;
    totalQuantity: string;
  }[];
}

export interface SupplierOrderCreateResultDTO extends SupplierOrderDetailDTO {
  created: boolean;
}

export interface SupplierOrderListResponseDTO {
  items: SupplierOrderSummaryDTO[];
  pagination: {
    page: number;
    limit: number;
    hasNext: boolean;
  };
}

export interface SupplierSchoolOptionDTO {
  id: string;
  code: string | null;
  name: string;
  /** Giờ giao xong hôm nay của đơn thủ công theo cấu hình BGH; null nếu trường chưa cấu hình. */
  dispatchDueAt: string | null;
}

export interface SupplierSchoolOptionListResponseDTO {
  items: SupplierSchoolOptionDTO[];
  pagination: {
    page: number;
    limit: number;
    hasNext: boolean;
  };
}

export interface SupplierIngredientOptionDTO {
  id: string;
  name: string;
  defaultUnit: string;
  categoryId: string | null;
  categoryName: string | null;
  approvedSourceIds?: string[];
  missingApprovedSources?: boolean;
}

export interface SupplierIngredientOptionListResponseDTO {
  items: SupplierIngredientOptionDTO[];
  pagination: {
    page: number;
    limit: number;
    hasNext: boolean;
  };
}

export interface SupplierSourceFacilityOptionDTO {
  id: string;
  facilityCode: string | null;
  name: string;
  suspended?: boolean;
  approved?: boolean;
}

export interface SupplierSourceFacilityOptionListResponseDTO {
  items: SupplierSourceFacilityOptionDTO[];
  missingApprovedSources?: boolean;
  pagination: {
    page: number;
    limit: number;
    hasNext: boolean;
  };
}

export interface DeliveryLabelSourceFacilityDTO {
  name: string;
  facilityCode: string | null;
}

export interface DeliveryLabelItemDTO {
  deliveryItemId: string;
  deliveryNo: string;
  supplierName: string;
  ingredientName: string;
  actualQuantity: string;
  unit: string;
  sourceFacility: DeliveryLabelSourceFacilityDTO;
  /** Mã lô NCC đã khai cho dòng này (có thể nhiều lô); rỗng nếu chưa khai lô. */
  lotCodes: string[];
  traceUrl: string;
  qrImageDataUrl: string;
}

export interface DeliveryLabelListResponseDTO {
  items: DeliveryLabelItemDTO[];
  pagination: {
    page: number;
    limit: number;
    hasNext: boolean;
  };
}
