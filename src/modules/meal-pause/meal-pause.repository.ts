/** Truy vấn tạm dừng bán trú (specs/meal-pause-on-urgent-termination). */
import { Prisma, type PrismaClient } from "../../generated/prisma/client";
import { ROLES } from "../../constants/roles";

type Db = PrismaClient | Prisma.TransactionClient;
type Tx = Prisma.TransactionClient;

const pauseInclude = {
  school: { select: { id: true, name: true } },
  termination: {
    select: {
      id: true,
      supplierId: true,
      status: true,
      effectiveOn: true,
    },
  },
} as const;

export type PauseRow = Prisma.SchoolMealPauseGetPayload<{
  include: typeof pauseInclude;
}>;

/** Hàng giao còn hủy được (chưa lên đường). */
const CANCELLABLE_DELIVERIES: ReadonlySet<string> = new Set([
  "CREATED",
  "PREPARING",
  "CANCELLED",
  "CANCELLED_MEAL",
]);

export interface PauseEffects {
  cancelledOrders: string[];
  keptOrders: string[];
  cancelledBatches: number;
  closedRounds: number;
  cancelledAllocations: number;
}

export const mealPauseRepository = {
  create(
    tx: Tx,
    data: {
      schoolId: string;
      terminationId: string;
      fromDate: Date;
      createdByUserId: string;
    },
  ) {
    return tx.schoolMealPause.create({ data, select: { id: true } });
  },

  find(db: Db, id: string) {
    return db.schoolMealPause.findUnique({
      where: { id },
      include: pauseInclude,
    });
  },

  byTermination(db: Db, terminationId: string) {
    return db.schoolMealPause.findUnique({
      where: { terminationId },
      include: pauseInclude,
    });
  },

  /** Đợt tạm dừng còn hiệu lực (chưa qua ngày cuối) của trường. Phụ huynh chỉ thấy sau khi BGH gửi thông báo. */
  activeOfSchool(db: Db, schoolId: string, today: Date, onlyNoticed = false) {
    return db.schoolMealPause.findMany({
      where: {
        schoolId,
        status: "ACTIVE",
        ...(onlyNoticed ? { noticeSentAt: { not: null } } : {}),
        OR: [{ toDate: null }, { toDate: { gte: today } }],
      },
      include: pauseInclude,
      orderBy: { fromDate: "asc" },
      take: 20,
    });
  },

  /** Đợt tạm dừng còn hiệu lực chạm khoảng ngày [from, to] (thực đơn tuần hiện ngày nghỉ). */
  activeInRange(db: Db, schoolId: string, from: Date, to: Date) {
    return db.schoolMealPause.findMany({
      where: {
        schoolId,
        status: "ACTIVE",
        fromDate: { lte: to },
        OR: [{ toDate: null }, { toDate: { gte: from } }],
      },
      select: { fromDate: true, toDate: true },
      orderBy: { fromDate: "asc" },
    });
  },

  /** Đợt tạm dừng còn hiệu lực gần ngày quay lại (job nhắc mỗi sáng). */
  windowPauses(db: Db, today: Date) {
    return db.schoolMealPause.findMany({
      where: {
        status: "ACTIVE",
        OR: [
          { toDate: null },
          { toDate: { gte: new Date(today.getTime() - 7 * 86_400_000) } },
        ],
      },
      include: pauseInclude,
      take: 200,
    });
  },

  /** Việc cần xong cho ngày bán trú trở lại: thực đơn đã duyệt, đơn nguyên liệu. */
  async resumeFacts(db: Db, schoolId: string, day: Date) {
    const [approvedMenus, orders] = await Promise.all([
      db.menuDay.count({
        where: {
          menuDate: day,
          approvalStatus: "APPROVED",
          WeeklyMenu: { schoolId },
        },
      }),
      db.supplyRequest.count({
        where: {
          schoolId,
          requestedDeliveryDate: day,
          status: { notIn: ["DRAFT", "CANCELLED"] },
        },
      }),
    ]);
    return { approvedMenus, orders };
  },

  /** Đợt đã gửi thông báo, của các trường còn liên kết với NCC (trừ NCC bị chấm dứt). */
  noticedForSupplier(db: Db, supplierId: string, today: Date) {
    return db.schoolMealPause.findMany({
      where: {
        status: "ACTIVE",
        OR: [{ toDate: null }, { toDate: { gte: today } }],
        noticeSentAt: { not: null },
        termination: { supplierId: { not: supplierId } },
        school: {
          schoolSupplierRelationships: {
            some: { supplierId, status: "ACTIVE" },
          },
        },
      },
      include: pauseInclude,
      orderBy: { fromDate: "asc" },
      take: 50,
    });
  },

  markNoticeSent(tx: Tx, id: string, userId: string, at: Date) {
    return tx.schoolMealPause.updateMany({
      where: { id, noticeSentAt: null, status: "ACTIVE" },
      data: { noticeSentAt: at, noticeSentByUserId: userId },
    });
  },

  /** BGH gửi thông báo bán trú trở lại: đóng đợt nghỉ ở ngày trước ngày trở lại (một lần). */
  markResume(tx: Tx, id: string, resumeOn: Date, userId: string, at: Date) {
    return tx.schoolMealPause.updateMany({
      where: { id, status: "ACTIVE", resumeOn: null },
      data: {
        resumeOn,
        toDate: new Date(resumeOn.getTime() - 86_400_000),
        resumeNoticeSentAt: at,
        resumeNoticeSentByUserId: userId,
      },
    });
  },

  /** Đợt đã áp dụng hủy đơn nhưng chưa biết ngày trở lại (job tiếp tục hủy đơn ngày gần). */
  openApplied(db: Db) {
    return db.schoolMealPause.findMany({
      where: { status: "ACTIVE", toDate: null, appliedAt: { not: null } },
      select: { id: true, schoolId: true, fromDate: true, effects: true },
      take: 200,
    });
  },

  cancel(tx: Tx, terminationId: string) {
    return tx.schoolMealPause.updateMany({
      where: { terminationId, status: "ACTIVE" },
      data: { status: "CANCELLED" },
    });
  },

  saveEffects(tx: Tx, id: string, effects: PauseEffects) {
    return tx.schoolMealPause.update({
      where: { id },
      data: {
        effects: JSON.parse(JSON.stringify(effects)) as Prisma.InputJsonValue,
      },
    });
  },

  markApplied(tx: Tx, id: string, at: Date, effects: PauseEffects) {
    return tx.schoolMealPause.update({
      where: { id },
      data: {
        appliedAt: at,
        effects: JSON.parse(JSON.stringify(effects)) as Prisma.InputJsonValue,
      },
    });
  },

  /**
   * Hủy đơn hàng (mọi NCC), mẻ nấu chưa bắt đầu, đợt cung ứng và phân bổ chưa bàn giao của các ngày nghỉ.
   * Đơn đã có chuyến đang giao thì giữ lại, trả về để báo trường xử lý.
   */
  async cancelMealDays(
    tx: Tx,
    schoolId: string,
    from: Date,
    to: Date | null,
  ): Promise<PauseEffects> {
    const range = to ? { gte: from, lte: to } : { gte: from };
    const orders = await tx.supplyRequest.findMany({
      where: {
        schoolId,
        requestedDeliveryDate: range,
        status: { in: ["DRAFT", "SENT", "ACCEPTED", "IN_PROGRESS"] },
      },
      select: {
        id: true,
        requestNo: true,
        deliveries: { select: { status: true } },
      },
      orderBy: [{ requestedDeliveryDate: "asc" }, { requestNo: "asc" }],
    });
    const cancelledOrders: string[] = [];
    const keptOrders: string[] = [];
    for (const order of orders) {
      if (
        order.deliveries.some(
          (delivery) => !CANCELLABLE_DELIVERIES.has(delivery.status),
        )
      ) {
        keptOrders.push(order.requestNo);
        continue;
      }
      await tx.delivery.updateMany({
        where: {
          supplyRequestId: order.id,
          status: { in: ["CREATED", "PREPARING"] },
        },
        data: { status: "CANCELLED_MEAL" },
      });
      await tx.supplyRequest.update({
        where: { id: order.id },
        data: { status: "CANCELLED" },
      });
      cancelledOrders.push(order.requestNo);
    }
    const batches = await tx.cookingBatch.updateMany({
      where: {
        schoolId,
        serviceDate: range,
        status: { notIn: ["COMPLETED", "CANCELLED"] },
        cookingStartedAt: null,
      },
      data: { status: "CANCELLED" },
    });
    const rounds = await tx.supplyRound.updateMany({
      where: {
        schoolId,
        deliveryDate: range,
        status: { notIn: ["CLOSED", "NOT_NEEDED"] },
      },
      data: { status: "CLOSED" },
    });
    const allocations = await tx.mealAllocation.updateMany({
      where: {
        status: "ALLOCATED",
        DailyMealPortion: {
          mealDate: range,
          Class: { schoolId },
        },
      },
      data: { status: "CANCELLED" },
    });
    return {
      cancelledOrders,
      keptOrders,
      cancelledBatches: batches.count,
      closedRounds: rounds.count,
      cancelledAllocations: allocations.count,
    };
  },

  academicYears(db: Db, schoolId: string, from: Date, to: Date) {
    return db.schoolAcademicYear.findMany({
      where: { schoolId, startDate: { lte: to }, endDate: { gte: from } },
      select: { startDate: true, endDate: true, holidays: true },
    });
  },

  /** Ban đại diện phụ huynh của trường (nhận thông báo thay phụ huynh). */
  parentRecipients(db: Db, schoolId: string) {
    return db.user.findMany({
      where: {
        schoolId,
        roleCode: ROLES.PARENTS_COMMITTEE,
        status: "ACTIVE",
        email: { not: null },
      },
      select: { email: true, fullName: true },
      orderBy: { id: "asc" },
    });
  },

  /** Quản trị nhà cung cấp còn liên kết với trường, trừ NCC bị chấm dứt. */
  otherSupplierRecipients(db: Db, schoolId: string, excludeSupplierId: string) {
    return db.user.findMany({
      where: {
        roleCode: ROLES.INGREDIENT_SUPPLIER_ADMIN,
        status: "ACTIVE",
        email: { not: null },
        supplierId: { not: excludeSupplierId },
        Supplier: {
          schoolSupplierRelationships: {
            some: { schoolId, status: "ACTIVE" },
          },
        },
      },
      select: { email: true, fullName: true },
      orderBy: { id: "asc" },
    });
  },

  queueEmail(
    db: Db,
    data: {
      menuEventKey: string;
      recipientEmail: string;
      subject: string;
      text: string;
      html: string;
    },
  ) {
    return db.emailOutbox.createMany({ data: [data], skipDuplicates: true });
  },
};

export type MealPauseRepository = typeof mealPauseRepository;
