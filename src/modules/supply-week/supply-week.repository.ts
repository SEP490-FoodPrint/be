import type { Prisma } from "../../generated/prisma/client";
import { getPrisma } from "../../utils/database";
import { allocateBusinessCode } from "../../utils/business-code";
import { contractInclude } from "../supplier-onboarding/supplier-onboarding.repository";

type Tx = Prisma.TransactionClient;
type Db = Tx | Awaited<ReturnType<typeof getPrisma>>;

export const supplyWeekSelect = {
  id: true,
  code: true,
  schoolId: true,
  supplierId: true,
  weekStartDate: true,
  note: true,
  vehiclePlate: true,
  driverName: true,
  driverPhone: true,
  acceptedAt: true,
  createdAt: true,
  school: { select: { id: true, name: true } },
  supplier: { select: { id: true, name: true } },
  acceptedByUser: { select: { fullName: true } },
  sources: {
    select: {
      ingredientEntryId: true,
      sourceFacilityId: true,
      sourceFacility: { select: { name: true } },
    },
  },
  requests: {
    orderBy: { requestedDeliveryDate: "asc" },
    select: {
      id: true,
      requestNo: true,
      status: true,
      note: true,
      requestedDeliveryDate: true,
      requestedDeliveryTime: true,
      supplyRequestItems: {
        orderBy: { id: "asc" },
        select: {
          ingredientEntryId: true,
          requestedQuantity: true,
          unit: true,
          IngredientEntry: {
            select: {
              ingredientId: true,
              Ingredient: { select: { name: true } },
            },
          },
        },
      },
      deliveries: {
        where: { status: { not: "CANCELLED" } },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 10,
        select: {
          id: true,
          deliveryNo: true,
          status: true,
          replacesDeliveryId: true,
          expectedArrivalAt: true,
          arrivedAt: true,
          vehiclePlate: true,
          plannedVehiclePlate: true,
          driverName: true,
          driverPhone: true,
          deliveryItems: {
            orderBy: { id: "asc" },
            select: {
              ingredientEntryId: true,
              sourceFacilityId: true,
              sourceFacilityNameSnapshot: true,
            },
          },
        },
      },
    },
  },
} as const satisfies Prisma.SupplyRequestWeekSelect;

export type SupplyWeekRow = Prisma.SupplyRequestWeekGetPayload<{
  select: typeof supplyWeekSelect;
}>;

/** Đơn ngày đang chờ NCC tiếp nhận kèm dòng nguyên liệu để tạo phiếu giao. */
const pendingRequestSelect = {
  id: true,
  schoolId: true,
  status: true,
  requestedDeliveryDate: true,
  supplyRequestItems: {
    orderBy: { id: "asc" },
    select: {
      id: true,
      ingredientEntryId: true,
      requestedQuantity: true,
      unit: true,
      note: true,
      IngredientEntry: {
        select: {
          ingredientId: true,
          Ingredient: { select: { name: true } },
        },
      },
    },
  },
} as const satisfies Prisma.SupplyRequestSelect;

export type PendingRequestRow = Prisma.SupplyRequestGetPayload<{
  select: typeof pendingRequestSelect;
}>;

export const supplyWeekRepository = {
  connect: getPrisma,

  /** Thực đơn tuần của trường kèm các ngày có thực đơn. */
  weekMenus(tx: Tx, schoolId: string, weekStart: Date) {
    return tx.weeklyMenu.findMany({
      where: { schoolId, weekStartDate: weekStart },
      select: {
        id: true,
        title: true,
        status: true,
        menuDays: { select: { menuDate: true } },
      },
      orderBy: { id: "asc" },
    });
  },

  /** Ngày đã có đơn Đợt 1 đồ tươi (đơn cũ theo ngày hoặc yêu cầu tuần), trừ đơn đã hủy. */
  async batch1Dates(tx: Tx, schoolId: string, dates: Date[]) {
    const rows = await tx.supplyRequest.findMany({
      where: {
        schoolId,
        orderType: "DIRECT_USE",
        batchNo: 1,
        status: { not: "CANCELLED" },
        requestedDeliveryDate: { in: dates },
      },
      select: { requestedDeliveryDate: true },
    });
    return new Set(
      rows.flatMap((row) =>
        row.requestedDeliveryDate
          ? [row.requestedDeliveryDate.toISOString().slice(0, 10)]
          : [],
      ),
    );
  },

  countSchoolWeeks(tx: Tx, schoolId: string, weekStart: Date) {
    return tx.supplyRequestWeek.count({
      where: { schoolId, weekStartDate: weekStart },
    });
  },

  /** Hợp đồng đang kích hoạt của cặp trường–NCC, mới kích hoạt trước. */
  activeContracts(tx: Tx, schoolId: string, supplierId: string) {
    return tx.supplierContract.findMany({
      where: {
        schoolId,
        supplierId,
        status: "ACTIVE",
        relationship: { status: "ACTIVE", schoolId, supplierId },
        supplier: { status: "ACTIVE" },
      },
      include: contractInclude,
      orderBy: [{ activatedAt: "desc" }, { id: "asc" }],
    });
  },

  allocateCode(tx: Tx) {
    return allocateBusinessCode(tx, "WR", async (codes) => {
      const rows = await tx.supplyRequestWeek.findMany({
        where: { code: { in: [...codes] } },
        select: { code: true },
      });
      return new Set(rows.map((row) => row.code));
    });
  },

  createWeek(
    tx: Tx,
    data: {
      code: string;
      schoolId: string;
      supplierId: string;
      weekStartDate: Date;
      note: string | null;
      createdByUserId: string;
    },
  ) {
    return tx.supplyRequestWeek.create({ data, select: { id: true } });
  },

  createDayRequest(
    tx: Tx,
    data: {
      weekId: string;
      requestNo: string;
      schoolId: string;
      supplierId: string;
      createdByUserId: string;
      deliveryDate: Date;
      deliveryTime: Date;
      note: string | null;
      contractId: string;
      contractSnapshot: Prisma.InputJsonObject;
      sentAt: Date;
      items: {
        ingredientEntryId: string;
        quantity: number;
        unit: string;
      }[];
    },
  ) {
    return tx.supplyRequest.create({
      data: {
        weekId: data.weekId,
        requestNo: data.requestNo,
        schoolId: data.schoolId,
        supplierId: data.supplierId,
        createdByUserId: data.createdByUserId,
        requestedDeliveryDate: data.deliveryDate,
        requestedDeliveryTime: data.deliveryTime,
        note: data.note,
        orderType: "DIRECT_USE",
        batchNo: 1,
        status: "SENT",
        sentAt: data.sentAt,
        contractId: data.contractId,
        contractSnapshot: data.contractSnapshot,
        supplyRequestItems: {
          create: data.items.map((item) => ({
            ingredientEntryId: item.ingredientEntryId,
            requestedQuantity: item.quantity,
            unit: item.unit,
          })),
        },
      },
      select: { id: true },
    });
  },

  list(db: Db, where: Prisma.SupplyRequestWeekWhereInput) {
    return db.supplyRequestWeek.findMany({
      where,
      select: supplyWeekSelect,
      orderBy: [{ weekStartDate: "desc" }, { code: "asc" }],
      take: 200,
    });
  },

  find(db: Db, where: Prisma.SupplyRequestWeekWhereInput) {
    return db.supplyRequestWeek.findFirst({ where, select: supplyWeekSelect });
  },

  /** Khóa dòng trường trước khóa yêu cầu tuần (cùng thứ tự với luồng của trường). */
  async lockSchool(tx: Tx, schoolId: string) {
    await tx.$queryRaw`SELECT id FROM foodprint.schools WHERE id = ${schoolId}::uuid FOR UPDATE`;
  },

  /** Khóa yêu cầu tuần để tiếp nhận/sửa ngày không chạy chồng nhau. */
  async lockWeek(tx: Tx, id: string) {
    await tx.$queryRaw`SELECT id FROM foodprint.supply_request_weeks WHERE id = ${id}::uuid FOR UPDATE`;
  },

  findDayRequest(tx: Tx, weekId: string, date: Date) {
    return tx.supplyRequest.findFirst({
      where: { weekId, requestedDeliveryDate: date },
      select: {
        id: true,
        status: true,
        note: true,
        requestedDeliveryTime: true,
        deliveries: {
          where: { status: { notIn: ["CANCELLED", "REJECTED"] } },
          select: { id: true, status: true },
        },
      },
    });
  },

  /** Mốc "Nhận đơn hàng đợt 1" của trường (BGH cấu hình ở Lịch nhắc việc); null nếu chưa cấu hình. */
  async deliveryReceiptTime(tx: Tx, schoolId: string) {
    const row = await tx.schoolProcessWindow.findUnique({
      where: {
        schoolId_process: { schoolId, process: "DELIVERY_RECEIPT_BATCH_1" },
      },
      select: { timeOfDay: true },
    });
    return row?.timeOfDay ?? null;
  },

  updateDayRequest(
    tx: Tx,
    id: string,
    data: { note?: string | null; reopen: boolean },
  ) {
    return tx.supplyRequest.update({
      where: { id },
      data: {
        ...(data.note !== undefined ? { note: data.note } : {}),
        ...(data.reopen
          ? { status: "SENT", acceptedByUserId: null, acceptedAt: null }
          : {}),
      },
      select: { id: true },
    });
  },

  /** Hủy phiếu giao chưa xuất của đơn ngày (NCC phải tiếp nhận lại). */
  cancelPreparingDeliveries(tx: Tx, supplyRequestId: string) {
    return tx.delivery.updateMany({
      where: { supplyRequestId, status: "PREPARING", expectedArrivalAt: null },
      data: { status: "CANCELLED" },
    });
  },

  pendingRequests(tx: Tx, weekId: string, fromDate: Date) {
    return tx.supplyRequest.findMany({
      where: {
        weekId,
        status: "SENT",
        requestedDeliveryDate: { gte: fromDate },
      },
      select: pendingRequestSelect,
      orderBy: { requestedDeliveryDate: "asc" },
    });
  },

  /** Nguyên liệu của mọi đơn ngày trong tuần (để kiểm tra NCC chọn đủ cơ sở cung ứng). */
  async weekEntryIds(tx: Tx, weekId: string) {
    const rows = await tx.supplyRequestItem.findMany({
      where: { SupplyRequest: { weekId } },
      select: { ingredientEntryId: true },
      distinct: ["ingredientEntryId"],
    });
    return rows.map((row) => row.ingredientEntryId);
  },

  /** Ghi cơ sở cung ứng của các nguyên liệu vừa tiếp nhận; giữ nguyên các nguyên liệu khác. */
  async upsertSources(
    tx: Tx,
    weekId: string,
    sources: { ingredientEntryId: string; sourceFacilityId: string }[],
  ) {
    if (!sources.length) return;
    await tx.supplyRequestWeekSource.deleteMany({
      where: {
        weekId,
        ingredientEntryId: { in: sources.map((s) => s.ingredientEntryId) },
      },
    });
    await tx.supplyRequestWeekSource.createMany({
      data: sources.map((source) => ({ weekId, ...source })),
    });
  },

  /** Số dòng nguyên liệu của các ngày đang chờ NCC tiếp nhận (để chuẩn bị mã QR trước transaction). */
  countPendingItems(
    db: Db,
    weekId: string,
    supplierId: string,
    fromDate: Date,
  ) {
    return db.supplyRequestItem.count({
      where: {
        SupplyRequest: {
          weekId,
          supplierId,
          status: "SENT",
          requestedDeliveryDate: { gte: fromDate },
        },
      },
    });
  },

  /** Khóa theo (trường, tuần) để hai lần tạo yêu cầu tuần không chạy chồng. */
  async lockSchoolWeek(tx: Tx, schoolId: string, weekStart: string) {
    const key = `foodprint:supply-week:${schoolId}:${weekStart}`;
    await tx.$queryRaw`SELECT 1 AS "locked" FROM pg_advisory_xact_lock(hashtext(${key}))`;
  },

  markWeekAccepted(
    tx: Tx,
    id: string,
    data: {
      vehiclePlate: string;
      driverName: string;
      driverPhone: string;
      acceptedByUserId: string;
      acceptedAt: Date;
    },
  ) {
    return tx.supplyRequestWeek.update({
      where: { id },
      data,
      select: { id: true },
    });
  },

  /** Chuyến của yêu cầu tuần mà NCC muốn sửa (specs/weekly-delivery-day-edit), khóa dòng chuyến. */
  async findWeekDelivery(tx: Tx, weekId: string, deliveryId: string) {
    await tx.$queryRaw`SELECT id FROM foodprint.deliveries WHERE id = ${deliveryId}::uuid FOR UPDATE`;
    return tx.delivery.findFirst({
      where: { id: deliveryId, SupplyRequest: { weekId } },
      select: {
        id: true,
        status: true,
        arrivedAt: true,
        vehiclePlate: true,
        plannedVehiclePlate: true,
        driverName: true,
        driverPhone: true,
        supplyRequestId: true,
        deliveryItems: {
          select: {
            id: true,
            ingredientId: true,
            ingredientEntryId: true,
            sourceFacilityId: true,
            ingredientNameSnapshot: true,
          },
        },
      },
    });
  },

  /** Đổi cơ sở cung ứng của một dòng giao và lô đi kèm. */
  async updateItemSource(
    tx: Tx,
    deliveryItemId: string,
    facility: { id: string; name: string; facilityCode: string | null },
  ) {
    await tx.deliveryItem.update({
      where: { id: deliveryItemId },
      data: {
        sourceFacilityId: facility.id,
        sourceFacilityNameSnapshot: facility.name,
        sourceFacilityCodeSnapshot: facility.facilityCode,
      },
      select: { id: true },
    });
    await tx.ingredientLot.updateMany({
      where: { deliveryItemId },
      data: { sourceFacilityId: facility.id },
    });
  },

  updateDeliveryTransport(
    tx: Tx,
    id: string,
    data: {
      vehiclePlate?: string;
      plannedVehiclePlate?: string;
      driverName?: string;
      driverPhone?: string;
    },
  ) {
    return tx.delivery.update({ where: { id }, data, select: { id: true } });
  },

  /** Phiếu giao của yêu cầu tuần đã tới ngày giao mà chưa chuyển "đang giao". */
  dueDeliveries(db: Db, today: Date) {
    return db.delivery.findMany({
      where: {
        status: "PREPARING",
        workflowVersion: 2,
        traceabilityVersion: 1,
        replacesDeliveryId: null,
        OR: [
          { preparationStage: null },
          { preparationStage: "READY_TO_DISPATCH" },
        ],
        expectedArrivalAt: null,
        vehiclePlate: null,
        SupplyRequest: {
          weekId: { not: null },
          requestedDeliveryDate: { lte: today },
        },
      },
      select: {
        id: true,
        supplierId: true,
        plannedVehiclePlate: true,
        SupplyRequest: {
          select: {
            requestedDeliveryDate: true,
            requestedDeliveryTime: true,
            week: { select: { vehiclePlate: true, acceptedByUserId: true } },
          },
        },
      },
      orderBy: { id: "asc" },
      take: 100,
    });
  },
};

export type SupplyWeekRepository = typeof supplyWeekRepository;
