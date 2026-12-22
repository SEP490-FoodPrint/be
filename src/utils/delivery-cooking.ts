import type { Prisma, PrismaClient } from "../generated/prisma/client";

type Reader = Pick<PrismaClient | Prisma.TransactionClient, "ingredientLot">;

/** Mẻ "đã vào nấu": bếp đã bấm bắt đầu nấu hoặc mẻ đã hoàn thành. */
const STARTED: Prisma.CookingBatchWhereInput = {
  OR: [{ cookingStartedAt: { not: null } }, { status: "COMPLETED" }],
};

/**
 * Chuyến giao có lô nằm trong mẻ đã vào nấu (kể cả lô Đợt 2 đã gộp vào mẻ) thì không điều chỉnh khai báo được
 * nữa (specs/supply-round-qa-fixes phần G).
 */
export async function deliveryCookingStarted(
  db: Reader,
  deliveryId: string,
): Promise<boolean> {
  if (!db.ingredientLot?.findFirst) return false;
  const lot = await db.ingredientLot.findFirst({
    where: {
      DeliveryItem: { deliveryId },
      OR: [
        { cookingBatchLots: { some: { CookingBatch: STARTED } } },
        {
          roundPartLots: {
            some: {
              roundPart: { cookingBatchDish: { CookingBatch: STARTED } },
            },
          },
        },
      ],
    },
    select: { id: true },
  });
  return lot !== null;
}

export const DELIVERY_COOKING_STARTED_MESSAGE =
  "Mẻ dùng hàng của chuyến giao này đã vào nấu, không điều chỉnh khai báo được nữa.";
