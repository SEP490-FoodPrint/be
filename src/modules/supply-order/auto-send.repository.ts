import type { Prisma, PrismaClient } from "../../generated/prisma/client";
import { ROLES } from "../../constants/roles";

type Db = PrismaClient | Prisma.TransactionClient;

/** Truy vấn cho nhập tự động (specs/batch1-auto-send-run). */
export const autoSendRepository = {
  /**
   * Trường đang hoạt động bật "Nhập tự động", kèm mốc tạo yêu cầu và năm học quanh khoảng ngày xét.
   * Gồm cả trường chưa đặt mốc để báo BGH (FR-009).
   */
  schools(db: Db, range: { from: Date; to: Date }) {
    return db.school.findMany({
      where: { status: "ACTIVE", supplyAutoSend: true },
      select: {
        id: true,
        name: true,
        batch1OrderMode: true,
        processWindows: {
          where: {
            process: {
              in: ["SUPPLY_REQUEST_BATCH_1", "SUPPLY_REQUEST_BATCH_2"],
            },
          },
          select: { process: true, timeOfDay: true },
        },
        academicYears: {
          where: { startDate: { lte: range.to }, endDate: { gte: range.from } },
          select: { startDate: true, endDate: true, holidays: true },
        },
      },
      orderBy: { id: "asc" },
    });
  },

  /** Đã có đơn đồ tươi của đợt này cho ngày giao (tự gửi hoặc BQL NL tự tạo). */
  async hasRequest(db: Db, schoolId: string, date: Date, batchNo: 1 | 2) {
    return (
      (await db.supplyRequest.count({
        where: {
          schoolId,
          requestedDeliveryDate: date,
          orderType: "DIRECT_USE",
          batchNo,
          status: { not: "CANCELLED" },
        },
      })) > 0
    );
  },

  round2Status(db: Db, schoolId: string, date: Date) {
    return db.supplyRound
      .findUnique({
        where: {
          schoolId_deliveryDate_batchNo: {
            schoolId,
            deliveryDate: date,
            batchNo: 2,
          },
        },
        select: { status: true },
      })
      .then((row) => row?.status ?? null);
  },

  /**
   * Người ghi nhận đơn tự gửi: tài khoản BQL NL đang hoạt động tạo sớm nhất; không có thì BGH.
   * Đơn vẫn đánh dấu `autoSent` để hiện "Hệ thống tự gửi".
   */
  async actor(db: Db, schoolId: string) {
    for (const roleCode of [
      ROLES.INGREDIENT_MANAGEMENT,
      ROLES.SCHOOL_MANAGEMENT_BOARD,
    ]) {
      const user = await db.user.findFirst({
        where: { schoolId, roleCode, status: "ACTIVE" },
        select: { id: true },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      });
      if (user) return user;
    }
    return null;
  },

  /** BQL NL đang hoạt động có email: nhận thông báo khi không tự gửi được. */
  ingredientManagers(db: Db, schoolId: string) {
    return autoSendRepository.recipients(
      db,
      schoolId,
      ROLES.INGREDIENT_MANAGEMENT,
    );
  },

  /** BGH đang hoạt động có email: nhận thông báo thiếu mốc (FR-009). */
  boardMembers(db: Db, schoolId: string) {
    return autoSendRepository.recipients(
      db,
      schoolId,
      ROLES.SCHOOL_MANAGEMENT_BOARD,
    );
  },

  recipients(db: Db, schoolId: string, roleCode: string) {
    return db.user.findMany({
      where: {
        schoolId,
        roleCode,
        status: "ACTIVE",
        email: { not: null },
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

  createRequest(
    tx: Prisma.TransactionClient,
    data: {
      requestNo: string;
      schoolId: string;
      supplierId: string;
      createdByUserId: string;
      deliveryDate: Date;
      batchNo: 1 | 2;
      note: string;
      contractId: string;
      contractSnapshot: Prisma.InputJsonObject;
      sentAt: Date;
      items: {
        ingredientEntryId: string;
        quantity: number;
        unit: string;
        carryOverQuantity: number;
        sampleCompensationQuantity: number;
      }[];
    },
  ) {
    return tx.supplyRequest.create({
      data: {
        requestNo: data.requestNo,
        schoolId: data.schoolId,
        supplierId: data.supplierId,
        createdByUserId: data.createdByUserId,
        requestedDeliveryDate: data.deliveryDate,
        note: data.note,
        orderType: "DIRECT_USE",
        batchNo: data.batchNo,
        status: "SENT",
        sentAt: data.sentAt,
        autoSent: true,
        contractId: data.contractId,
        contractSnapshot: data.contractSnapshot,
        supplyRequestItems: {
          create: data.items.map((item) => ({
            ingredientEntryId: item.ingredientEntryId,
            requestedQuantity: item.quantity,
            unit: item.unit,
            carryOverQuantity: item.carryOverQuantity,
            sampleCompensationQuantity: item.sampleCompensationQuantity,
          })),
        },
      },
      select: { id: true, requestNo: true },
    });
  },
};

export type AutoSendRepository = typeof autoSendRepository;
export type AutoSendSchool = Awaited<
  ReturnType<AutoSendRepository["schools"]>
>[number];
