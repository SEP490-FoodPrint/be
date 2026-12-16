/** Truy vấn của yêu cầu chấm dứt hợp đồng (specs/supplier-contract-termination). */
import { Prisma, type PrismaClient } from "../../generated/prisma/client";
import { ROLES } from "../../constants/roles";
import {
  MEAL_ALLOCATED_STATUSES,
  readMealDayDone,
} from "../class/class-meal-lock";

type Db = PrismaClient | Prisma.TransactionClient;

const terminationInclude = {
  contract: {
    select: {
      id: true,
      number: true,
      startsOn: true,
      endsOn: true,
      status: true,
      relationshipId: true,
      school: { select: { id: true, name: true, locationId: true } },
      supplier: { select: { id: true, name: true } },
    },
  },
  requestedBy: { select: { fullName: true } },
  acknowledgedBy: { select: { fullName: true } },
  withdrawnBy: { select: { fullName: true } },
} as const;

export type TerminationRow = Prisma.SupplierContractTerminationGetPayload<{
  include: typeof terminationInclude;
}>;

const entrySelect = {
  id: true,
  ingredientId: true,
  handlingType: true,
  dryStockKind: true,
  Ingredient: {
    select: {
      name: true,
      defaultUnit: true,
      supplierId: true,
      ingredientCategory: { select: { categoryName: true } },
      Supplier: { select: { name: true } },
    },
  },
} as const;

export type EntryRow = Prisma.IngredientEntryGetPayload<{
  select: typeof entrySelect;
}>;

export const contractTerminationRepository = {
  contract(db: Db, id: string) {
    return db.supplierContract.findUnique({
      where: { id },
      select: {
        id: true,
        number: true,
        status: true,
        endsOn: true,
        schoolId: true,
        supplierId: true,
        relationshipId: true,
        school: { select: { name: true } },
        supplier: { select: { name: true } },
      },
    });
  },

  pendingOf(db: Db, contractId: string) {
    return db.supplierContractTermination.findFirst({
      where: { contractId, status: "PENDING" },
      select: { id: true },
    });
  },

  create(
    tx: Prisma.TransactionClient,
    data: Prisma.SupplierContractTerminationUncheckedCreateInput,
  ) {
    return tx.supplierContractTermination.create({
      data,
      select: { id: true },
    });
  },

  find(db: Db, id: string) {
    return db.supplierContractTermination.findUnique({
      where: { id },
      include: terminationInclude,
    });
  },

  list(db: Db, where: Prisma.SupplierContractTerminationWhereInput) {
    return db.supplierContractTermination.findMany({
      where,
      include: terminationInclude,
      orderBy: [{ requestedAt: "desc" }, { id: "asc" }],
      take: 100,
    });
  },

  setContractEndsOn(tx: Prisma.TransactionClient, id: string, endsOn: Date) {
    return tx.supplierContract.update({
      where: { id },
      data: { endsOn, revision: { increment: 1 } },
    });
  },

  update(
    tx: Prisma.TransactionClient,
    id: string,
    data: Prisma.SupplierContractTerminationUncheckedUpdateInput,
  ) {
    return tx.supplierContractTermination.update({ where: { id }, data });
  },

  event(
    tx: Prisma.TransactionClient,
    data: {
      relationshipId: string;
      contractId: string;
      actorId: string;
      actorName: string;
      action: string;
      reason: string;
    },
  ) {
    return tx.supplierRelationshipEvent.create({ data });
  },

  /** Nguyên liệu của hợp đồng không còn hợp đồng ACTIVE nào khác của cùng cặp kéo dài qua ngày hiệu lực. */
  async affectedEntries(
    db: Db,
    termination: {
      contractId: string;
      schoolId: string;
      supplierId: string;
      effectiveOn: Date;
    },
  ): Promise<EntryRow[]> {
    const [items, others] = await Promise.all([
      db.supplierContractItem.findMany({
        where: { contractId: termination.contractId },
        select: { ingredientId: true },
      }),
      db.supplierContractItem.findMany({
        where: {
          contractId: { not: termination.contractId },
          contract: {
            schoolId: termination.schoolId,
            supplierId: termination.supplierId,
            status: "ACTIVE",
            endsOn: { gt: termination.effectiveOn },
            terminations: { none: { status: "PENDING" } },
          },
        },
        select: { ingredientId: true },
      }),
    ]);
    const kept = new Set(others.map((row) => row.ingredientId));
    const ids = items
      .map((row) => row.ingredientId)
      .filter((id) => !kept.has(id));
    if (!ids.length) return [];
    return db.ingredientEntry.findMany({
      where: { schoolId: termination.schoolId, ingredientId: { in: ids } },
      select: entrySelect,
      orderBy: { Ingredient: { name: "asc" } },
    });
  },

  /** Nguyên liệu của trường đặt được từ NCC khác sau ngày hiệu lực (đích của bảng ghép). */
  candidateEntries(
    db: Db,
    schoolId: string,
    supplierId: string,
    effectiveOn: Date,
  ): Promise<EntryRow[]> {
    return db.ingredientEntry.findMany({
      where: {
        schoolId,
        status: "ACTIVE",
        Ingredient: {
          status: "ACTIVE",
          supplierId: { not: supplierId },
          Supplier: { status: "ACTIVE" },
          contractItems: {
            some: {
              contract: {
                schoolId,
                status: "ACTIVE",
                endsOn: { gt: effectiveOn },
                relationship: { status: "ACTIVE" },
                terminations: {
                  none: {
                    status: "PENDING",
                    effectiveOn: { lte: effectiveOn },
                  },
                },
              },
            },
          },
        },
      },
      select: entrySelect,
      orderBy: { Ingredient: { name: "asc" } },
    });
  },

  /** Thông tin ngắn gọn của nhà cung cấp. */
  supplier(db: Db, supplierId: string) {
    return db.supplier.findUnique({
      where: { id: supplierId },
      select: { id: true, name: true, status: true },
    });
  },

  /** Nguyên liệu của một NCC cụ thể đang bán cho trường (kích hoạt sau chấm dứt). */
  candidateEntriesForSupplier(
    db: Db,
    schoolId: string,
    supplierId: string,
    today: Date,
  ): Promise<EntryRow[]> {
    return db.ingredientEntry.findMany({
      where: {
        schoolId,
        status: "ACTIVE",
        Ingredient: {
          status: "ACTIVE",
          supplierId,
          Supplier: { status: "ACTIVE" },
          contractItems: {
            some: {
              contract: {
                schoolId,
                status: "ACTIVE",
                endsOn: { gt: today },
                relationship: { status: "ACTIVE" },
                terminations: {
                  none: {
                    status: "PENDING",
                    effectiveOn: { lte: today },
                  },
                },
              },
            },
          },
        },
      },
      select: entrySelect,
      orderBy: { Ingredient: { name: "asc" } },
    });
  },

  /** Các hợp đồng đã chấm dứt hoàn tất của trường với NCC khác để ghép bổ sung khi liên kết NCC mới. */
  completedOfSchool(db: Db, schoolId: string, excludeSupplierId: string) {
    return db.supplierContractTermination.findMany({
      where: {
        schoolId,
        status: "COMPLETED",
        supplierId: { not: excludeSupplierId },
      },
      include: terminationInclude,
      orderBy: [{ completedAt: "desc" }, { requestedAt: "desc" }],
      take: 20,
    });
  },

  entries(db: Db, schoolId: string, ids: string[]): Promise<EntryRow[]> {
    return db.ingredientEntry.findMany({
      where: { schoolId, id: { in: ids } },
      select: entrySelect,
    });
  },

  /** Số món đang dùng, số dòng dị ứng lớp, tồn kho còn lại theo nguyên liệu. */
  async usage(db: Db, schoolId: string, entryIds: string[]) {
    if (!entryIds.length)
      return {
        dishes: new Map<string, number>(),
        allergies: new Map<string, number>(),
        stock: new Map<string, number>(),
      };
    const [dishLines, allergies, lots] = await Promise.all([
      db.dishIngredientEntry.findMany({
        where: {
          ingredientEntryId: { in: entryIds },
          Dish: { schoolId, status: "ACTIVE" },
        },
        select: { ingredientEntryId: true },
      }),
      db.classAllergy.findMany({
        where: {
          ingredientEntryId: { in: entryIds },
          Class: { schoolId },
        },
        select: { ingredientEntryId: true },
      }),
      db.ingredientLot.findMany({
        where: {
          availableQuantity: { gt: 0 },
          DeliveryItem: { ingredientEntryId: { in: entryIds } },
        },
        select: {
          availableQuantity: true,
          DeliveryItem: { select: { ingredientEntryId: true } },
        },
      }),
    ]);
    const count = (rows: { ingredientEntryId: string | null }[]) => {
      const map = new Map<string, number>();
      for (const row of rows)
        if (row.ingredientEntryId)
          map.set(
            row.ingredientEntryId,
            (map.get(row.ingredientEntryId) ?? 0) + 1,
          );
      return map;
    };
    const stock = new Map<string, number>();
    for (const lot of lots) {
      const id = lot.DeliveryItem.ingredientEntryId;
      if (id)
        stock.set(id, (stock.get(id) ?? 0) + Number(lot.availableQuantity));
    }
    return {
      dishes: count(dishLines),
      allergies: count(allergies),
      stock,
    };
  },

  replacements(db: Db, terminationId: string) {
    return db.supplierIngredientReplacement.findMany({
      where: { terminationId },
      select: {
        fromEntryId: true,
        toEntryId: true,
        appliedAt: true,
      },
    });
  },

  /** Đơn còn phải giao của cặp trường–NCC từ hôm nay. */
  openOrders(db: Db, schoolId: string, supplierId: string, from: Date) {
    return db.supplyRequest.findMany({
      where: {
        schoolId,
        supplierId,
        status: { in: ["SENT", "ACCEPTED", "IN_PROGRESS"] },
        requestedDeliveryDate: { gte: from },
      },
      select: {
        id: true,
        requestNo: true,
        requestedDeliveryDate: true,
        status: true,
        orderType: true,
        batchNo: true,
      },
      orderBy: [{ requestedDeliveryDate: "asc" }, { requestNo: "asc" }],
      take: 200,
    });
  },

  /** NCC đang hoạt động khác để đề xuất, kèm nguyên liệu, địa bàn, chứng nhận. */
  suggestionSuppliers(db: Db, excludeSupplierId: string, schoolId: string) {
    return db.supplier.findMany({
      where: {
        id: { not: excludeSupplierId },
        status: "ACTIVE",
        contracts: {
          none: {
            schoolId,
            terminations: { some: { status: "PENDING" } },
          },
        },
      },
      select: {
        id: true,
        name: true,
        location: { select: { id: true, parentId: true } },
        ingredients: {
          where: { status: "ACTIVE" },
          select: {
            name: true,
            ingredientCategory: { select: { categoryName: true } },
          },
        },
        supplierCertifications: {
          where: { status: "ACTIVE" },
          select: { expiryDate: true },
        },
      },
      take: 500,
    });
  },

  schoolLocation(db: Db, locationId: string | null) {
    if (!locationId) return Promise.resolve(null);
    return db.location.findUnique({
      where: { id: locationId },
      select: { id: true, parentId: true },
    });
  },

  /** Yêu cầu tới ngày hiệu lực (hôm nay hoặc đã qua); service xét thêm ngày đã phân bổ xong chưa. */
  dueTerminations(db: Db, today: Date) {
    return db.supplierContractTermination.findMany({
      where: { status: "PENDING", effectiveOn: { lte: today } },
      select: { id: true },
      orderBy: { effectiveOn: "asc" },
    });
  },

  reminderCandidates(db: Db, completedSince: Date) {
    return db.supplierContractTermination.findMany({
      where: {
        OR: [
          { status: "PENDING" },
          { status: "COMPLETED", effectiveOn: { gte: completedSince } },
        ],
      },
      include: terminationInclude,
    });
  },

  /** Còn hợp đồng ACTIVE khác của cặp kéo dài qua ngày hiệu lực. */
  otherActiveContracts(
    db: Db,
    termination: { contractId: string; schoolId: string; supplierId: string },
  ) {
    return db.supplierContract.count({
      where: {
        id: { not: termination.contractId },
        schoolId: termination.schoolId,
        supplierId: termination.supplierId,
        status: "ACTIVE",
      },
    });
  },

  /** Năm học (lịch ngày nghỉ) quanh khoảng ngày xét. */
  academicYears(db: Db, schoolId: string, from: Date, to: Date) {
    return db.schoolAcademicYear.findMany({
      where: { schoolId, startDate: { lte: to }, endDate: { gte: from } },
      select: { startDate: true, endDate: true, holidays: true },
    });
  },

  /**
   * Quy trình suất ăn của ngày đã xong (FR-017): mọi bữa có thực đơn đã duyệt đã phân bổ;
   * ngày không có thực đơn đã duyệt thì coi như xong.
   */
  async mealDayDone(tx: Prisma.TransactionClient, schoolId: string, day: Date) {
    const menus = await tx.menuDay.count({
      where: {
        menuDate: day,
        approvalStatus: "APPROVED",
        WeeklyMenu: { schoolId },
      },
    });
    return (
      menus === 0 || readMealDayDone(tx, schoolId, day, MEAL_ALLOCATED_STATUSES)
    );
  },

  /** Món đang dùng các nguyên liệu (xem trước món sẽ bị ngừng). */
  dishesUsing(db: Db, schoolId: string, entryIds: string[]) {
    if (!entryIds.length) return Promise.resolve([]);
    return db.dish.findMany({
      where: {
        schoolId,
        status: "ACTIVE",
        dishIngredientEntries: {
          some: { ingredientEntryId: { in: entryIds } },
        },
      },
      select: {
        name: true,
        dishIngredientEntries: {
          where: { ingredientEntryId: { in: entryIds } },
          select: { ingredientEntryId: true },
        },
      },
      orderBy: { name: "asc" },
    });
  },

  saveReplacement(
    tx: Prisma.TransactionClient,
    data: {
      terminationId: string;
      fromEntryId: string;
      toEntryId: string;
      schoolId: string;
      createdByUserId: string;
      appliedAt: Date;
    },
  ) {
    return tx.supplierIngredientReplacement.create({ data });
  },

  markApplied(
    tx: Prisma.TransactionClient,
    terminationId: string,
    fromEntryId: string,
    appliedAt: Date,
  ) {
    return tx.supplierIngredientReplacement.update({
      where: { terminationId_fromEntryId: { terminationId, fromEntryId } },
      data: { appliedAt },
    });
  },

  /** Yêu cầu đang chờ và kết quả chấm dứt gần đây của trường, kèm lần tắt cảnh báo của người dùng (FR-019). */
  notices(db: Db, schoolId: string, userId: string, since: Date) {
    return db.supplierContractTermination.findMany({
      where: {
        schoolId,
        OR: [
          { status: "PENDING" },
          { status: "COMPLETED", completedAt: { gte: since } },
        ],
      },
      select: {
        id: true,
        contractId: true,
        schoolId: true,
        supplierId: true,
        status: true,
        initiatedBy: true,
        urgent: true,
        effectiveOn: true,
        acknowledgedAt: true,
        completedAt: true,
        outcome: true,
        contract: {
          select: {
            number: true,
            school: { select: { name: true } },
            supplier: { select: { name: true } },
          },
        },
        noticeDismissals: {
          where: { userId },
          select: { dismissedAt: true },
        },
      },
      orderBy: [{ status: "desc" }, { requestedAt: "desc" }],
      take: 20,
    });
  },

  /** Yêu cầu đang chờ và kết quả chấm dứt gần đây của nhà cung cấp, kèm lần tắt cảnh báo của người dùng. */
  noticesForSupplier(db: Db, supplierId: string, userId: string, since: Date) {
    return db.supplierContractTermination.findMany({
      where: {
        supplierId,
        OR: [
          { status: "PENDING" },
          { status: "COMPLETED", completedAt: { gte: since } },
        ],
      },
      select: {
        id: true,
        contractId: true,
        schoolId: true,
        supplierId: true,
        status: true,
        initiatedBy: true,
        urgent: true,
        effectiveOn: true,
        acknowledgedAt: true,
        completedAt: true,
        outcome: true,
        contract: {
          select: {
            number: true,
            school: { select: { name: true } },
            supplier: { select: { name: true } },
          },
        },
        noticeDismissals: {
          where: { userId },
          select: { dismissedAt: true },
        },
      },
      orderBy: [{ status: "desc" }, { requestedAt: "desc" }],
      take: 20,
    });
  },

  dismissNotice(db: Db, terminationId: string, userId: string, now: Date) {
    return db.supplierTerminationNoticeDismissal.upsert({
      where: { terminationId_userId: { terminationId, userId } },
      create: { terminationId, userId, dismissedAt: now },
      update: { dismissedAt: now },
    });
  },

  recipients(db: Db, where: Prisma.UserWhereInput) {
    return db.user.findMany({
      where: { ...where, status: "ACTIVE", email: { not: null } },
      select: { email: true, fullName: true },
      orderBy: { id: "asc" },
    });
  },

  schoolRecipients(db: Db, schoolId: string) {
    return contractTerminationRepository.recipients(db, {
      schoolId,
      roleCode: {
        in: [ROLES.SCHOOL_MANAGEMENT_BOARD, ROLES.INGREDIENT_MANAGEMENT],
      },
    });
  },

  /** Nhân viên dinh dưỡng: xem trước bảng ghép, chọn lại món (FR-022). */
  nutritionRecipients(db: Db, schoolId: string) {
    return contractTerminationRepository.recipients(db, {
      schoolId,
      roleCode: ROLES.SCHOOL_NUTRITION_OFFICER,
    });
  },

  supplierRecipients(db: Db, supplierId: string) {
    return contractTerminationRepository.recipients(db, {
      supplierId,
      roleCode: ROLES.INGREDIENT_SUPPLIER_ADMIN,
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

export type ContractTerminationRepository =
  typeof contractTerminationRepository;
