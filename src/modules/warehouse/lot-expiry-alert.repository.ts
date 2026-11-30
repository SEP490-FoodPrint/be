import { Prisma, type PrismaClient } from "../../generated/prisma/client";
import { ROLES } from "../../constants/roles";

/**
 * Truy vấn của job cảnh báo đồ kho sắp hết hạn (specs/school-time-windows FR-012).
 * "Lô còn tồn trong kho của trường" dùng cùng định nghĩa với màn kho: lô `AVAILABLE` còn hàng
 * của chuyến đã `RECEIVED`. Chỉ báo đồ lưu kho: loại xử lý của lô suy ra như luồng tiếp nhận
 * (`DeliveryItem.IngredientEntry` rồi tới `SupplyRequestItem.IngredientEntry`, không có thì là đồ tươi).
 */

export type LotExpiryAlertDb = PrismaClient | Prisma.TransactionClient;

const dueLotSelect = {
  id: true,
  lotCode: true,
  availableQuantity: true,
  unit: true,
  status: true,
  expiryDate: true,
  expiryAlertDispatch: { select: { id: true } },
  DeliveryItem: {
    select: {
      ingredientNameSnapshot: true,
      Ingredient: { select: { name: true } },
      IngredientEntry: { select: { handlingType: true } },
      SupplyRequestItem: {
        select: { IngredientEntry: { select: { handlingType: true } } },
      },
      Delivery: {
        select: {
          schoolId: true,
          status: true,
          School: { select: { name: true } },
        },
      },
    },
  },
} as const satisfies Prisma.IngredientLotSelect;

export type DueLotRow = Prisma.IngredientLotGetPayload<{
  select: typeof dueLotSelect;
}>;

export interface AlertRecipientRow {
  id: string;
  email: string | null;
  fullName: string;
}

export interface LotExpiryOutboxRow {
  menuEventKey: string;
  recipientEmail: string;
  subject: string;
  text: string;
  html: string;
}

export interface LotExpiryAlertRepository {
  /** Lô đồ lưu kho còn tồn, hết hạn đúng ngày `expiryDate` (cột `@db.Date`), chưa có nhật ký cảnh báo. */
  findDueLots(db: LotExpiryAlertDb, expiryDate: Date): Promise<DueLotRow[]>;
  /** Tài khoản `ACTIVE` có email, vai trò Bộ phận Quản lý Kho & Nguyên liệu của trường. */
  recipients(
    db: LotExpiryAlertDb,
    schoolId: string,
  ): Promise<AlertRecipientRow[]>;
  /** Ghi nhật ký theo lô; vi phạm UNIQUE (lô đã được báo) làm hỏng transaction đang chạy. */
  recordDispatches(db: LotExpiryAlertDb, lotIds: string[]): Promise<void>;
  queueEmails(
    db: LotExpiryAlertDb,
    rows: LotExpiryOutboxRow[],
  ): Promise<number>;
  /** Lỗi do tiến trình khác đã ghi nhật ký cho cùng lô. */
  isDuplicateDispatch(error: unknown): boolean;
}

export const lotExpiryAlertRepository: LotExpiryAlertRepository = {
  findDueLots(db, expiryDate) {
    return db.ingredientLot.findMany({
      where: {
        status: "AVAILABLE",
        availableQuantity: { gt: 0 },
        expiryDate,
        expiryAlertDispatch: { is: null },
        DeliveryItem: {
          Delivery: { status: "RECEIVED" },
          // COALESCE(mục của dòng giao, mục của dòng yêu cầu nhập) = DRY_STOCK
          OR: [
            { IngredientEntry: { is: { handlingType: "DRY_STOCK" } } },
            {
              ingredientEntryId: null,
              SupplyRequestItem: {
                is: { IngredientEntry: { is: { handlingType: "DRY_STOCK" } } },
              },
            },
          ],
        },
      },
      select: dueLotSelect,
      orderBy: { id: "asc" },
    });
  },
  recipients(db, schoolId) {
    return db.user.findMany({
      where: {
        schoolId,
        status: "ACTIVE",
        roleCode: ROLES.INGREDIENT_MANAGEMENT,
        email: { not: null },
      },
      select: { id: true, email: true, fullName: true },
      orderBy: { id: "asc" },
    });
  },
  async recordDispatches(db, lotIds) {
    await db.lotExpiryAlertDispatch.createMany({
      data: lotIds.map((ingredientLotId) => ({ ingredientLotId })),
    });
  },
  async queueEmails(db, rows) {
    const result = await db.emailOutbox.createMany({
      data: rows,
      skipDuplicates: true,
    });
    return result.count;
  },
  isDuplicateDispatch(error) {
    return (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    );
  },
};
