import type {
  DeliveryStatus,
  SupplyRequestStatus,
} from "../../generated/prisma/client";
export type OrderTypeValue = "DIRECT_USE" | "DRY_STOCK";
export interface SupplyOrderListResponseDTO {
  items: {
    id: string;
    requestNo: string;
    schoolId: string;
    supplierId: string;
    status: SupplyRequestStatus;
    orderType: OrderTypeValue | null;
    orderTypeLabel: string | null;
    batchNo: number | null;
    batchLabel: string | null;
    /** Hệ thống tự gửi đúng mốc của BGH (specs/batch1-auto-send-run). */
    autoSent: boolean;
    acceptedAt: string | null;
    createdAt: string;
    updatedAt: string;
    /** Chỉ có khi trường gọi với ?include=items. */
    requestedDeliveryDate?: string | null;
    sentAt?: string | null;
    note?: string | null;
    supplierName?: string;
    supplierPhone?: string | null;
    items?: {
      id: string;
      ingredientEntryId: string;
      ingredientName: string;
      handlingType: string;
      requestedQuantity: string;
      sampleTopUpQuantity?: string;
      carryOverQuantity?: string;
      sampleCompensationQuantity?: string;
      unit: string;
      note: string | null;
    }[];
  }[];
  pagination: { page: number; limit: number; hasNext: boolean };
}
export interface SupplyOrderAcceptResponseDTO {
  id: string;
  status: SupplyRequestStatus;
  acceptedByUserId: string | null;
  acceptedAt: string | null;
}

export type SupplyOrderNextAction =
  | "ADD_INGREDIENTS"
  | "ENTER_SHIPPING"
  | "TRACK_DELIVERY"
  | "VIEW_DELIVERY"
  | "NONE";

export interface SupplyOrderProgressResponseDTO {
  stage: DeliveryStatus | "CONFIRMED";
  statusLabel: string;
  deliveryId: string | null;
  nextAction: SupplyOrderNextAction;
}

export interface SupplierOrderListItemResponseDTO {
  id: string;
  requestNo: string;
  schoolId: string;
  supplierId: string;
  schoolName: string;
  status: SupplyRequestStatus;
  orderType: OrderTypeValue | null;
  orderTypeLabel: string | null;
  batchNo: number | null;
  batchLabel: string | null;
  orderProgress: SupplyOrderProgressResponseDTO | null;
  /** ID chuyến bị từ chối mới nhất khi đơn đang cần NCC tạo chuyến giao lại. */
  pendingRedeliveryId?: string | null;
  requestedDeliveryDate: string | null;
  sentAt: string | null;
  acceptedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SupplierOrderListResponseDTO {
  items: SupplierOrderListItemResponseDTO[];
  pagination: { page: number; limit: number; hasNext: boolean };
}

export interface SupplierOrderDetailResponseDTO extends SupplierOrderListItemResponseDTO {
  requiresSampleStep: boolean;
  /** Giờ giao xong BGH cấu hình cho đơn Đợt 1/2 (NCC không sửa); null nếu không áp dụng. */
  dispatchDueAt: string | null;
  note: string | null;
  acceptedByUserId: string | null;
  items: {
    id: string;
    ingredientEntryId: string;
    ingredientName: string;
    handlingType: string | null;
    requestedQuantity: string;
    sampleTopUpQuantity?: string;
    unit: string;
    note: string | null;
  }[];
}
