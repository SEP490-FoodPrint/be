import { Prisma } from "../../generated/prisma/client";
import { convertQuantity } from "../../utils/quantity-conversion";
import {
  supplierTopUpRepository,
  type SupplierOrderDb,
} from "./supplier-order.repository";

type TopUpLot = Awaited<
  ReturnType<typeof supplierTopUpRepository.lots>
>[number];

/** Lượng lấy thêm cho lưu mẫu của một lô theo các mẻ đã duyệt (đơn vị của lô). */
export function plannedTopUp(lot: TopUpLot) {
  return lot.cookingBatchLots.reduce(
    (total, line) =>
      total.add(convertQuantity(line.sampleQuantity ?? 0, line.unit, lot.unit)),
    new Prisma.Decimal(0),
  );
}

/**
 * TASK-30 phần B: khi mẻ của chuyến đã duyệt, hệ thống tự cộng phần lấy thêm cho lưu mẫu vào lô,
 * dòng giao và dòng đơn rồi cho chuyến sẵn sàng giao (thay bước NCC xác nhận bổ sung lưu mẫu).
 * Chỉ cộng một lần: chuyến đã có `topUpConfirmedAt` thì chỉ chuyển giai đoạn.
 * `actorId`: người làm bước khiến chuyến sẵn sàng (NCC khai báo lô, kho duyệt/đồng bộ); DB đòi người và thời điểm
 * xác nhận cùng có (`deliveries_top_up_confirmed_check`, specs/supply-round-qa-fixes phần A).
 */
export async function applySampleTopUp(
  db: SupplierOrderDb,
  deliveryId: string,
  confirmedAt: Date,
  actorId: string,
): Promise<boolean> {
  const delivery = await db.delivery.findUnique({
    where: { id: deliveryId },
    select: {
      supplierId: true,
      status: true,
      preparationStage: true,
      topUpConfirmedAt: true,
    },
  });
  if (!delivery || delivery.status !== "PREPARING") return false;
  if (delivery.topUpConfirmedAt === null) {
    const lots = await supplierTopUpRepository.lots(db, deliveryId, {
      supplierId: delivery.supplierId,
    });
    for (const lot of lots) {
      const quantity = plannedTopUp(lot);
      const { id, supplyRequestItemId, unit } = lot.DeliveryItem;
      if (
        quantity.lte(0) ||
        !supplyRequestItemId ||
        lot.status !== "BLOCKED" ||
        lot.unit !== unit
      )
        continue;
      await supplierTopUpRepository.confirmLot(
        db,
        lot.id,
        id,
        supplyRequestItemId,
        quantity,
      );
    }
  }
  const changed = await db.delivery.updateMany({
    where: { id: deliveryId, status: "PREPARING" },
    data: {
      preparationStage: "READY_TO_DISPATCH",
      ...(delivery.topUpConfirmedAt === null
        ? { topUpConfirmedAt: confirmedAt, topUpConfirmedByUserId: actorId }
        : {}),
    },
  });
  return changed.count > 0;
}
