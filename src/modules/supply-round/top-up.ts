import type { Prisma } from "../../generated/prisma/client";
import type { CookingBatchStatus } from "../../generated/prisma/enums";

/**
 * Một nguồn duy nhất cho "phần NCC phải giao thêm để lưu mẫu" (TASK-10, BUG-2 mục 3):
 * dòng lô của mẻ có lượng mẫu > 0, mẻ theo chiến lược lấy thêm (mẻ cắt mẫu không làm lô tăng).
 * Dùng chung cho danh sách lô lấy thêm của NCC, bước chuyển chuyến sang TOP_UP_PENDING
 * và quyết định tự duyệt món Đợt 2 nấu riêng không cần bổ sung.
 */
export const TOP_UP_PREVIEW_STATUSES: readonly CookingBatchStatus[] = [
  "PENDING_APPROVAL",
  "ROUND1_APPROVED",
  "ROUND2_APPROVED",
];
export const TOP_UP_APPROVED_STATUSES: readonly CookingBatchStatus[] = [
  "ROUND1_APPROVED",
  "ROUND2_APPROVED",
];

export function topUpLineWhere(
  statuses: readonly CookingBatchStatus[],
  batch: Prisma.CookingBatchWhereInput = {},
): Prisma.CookingBatchLotWhereInput {
  return {
    sampleQuantity: { gt: 0 },
    CookingBatch: {
      ...batch,
      sampleStrategy: { not: "CUT" },
      status: { in: [...statuses] },
    },
  };
}

/** Lô thuộc chuyến của chính đợt giao (lô đang về), không phải lô tồn kho. */
export function incomingLotWhere(key: {
  schoolId: string;
  deliveryDate: Date;
  batchNo: number;
}): Prisma.IngredientLotWhereInput {
  return {
    DeliveryItem: {
      Delivery: {
        creationMode: "REQUEST",
        status: { notIn: ["REJECTED", "CANCELLED"] },
        SupplyRequest: {
          schoolId: key.schoolId,
          requestedDeliveryDate: key.deliveryDate,
          batchNo: key.batchNo,
          orderType: "DIRECT_USE",
        },
      },
    },
  };
}
