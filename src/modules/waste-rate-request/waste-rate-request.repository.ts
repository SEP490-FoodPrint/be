import type { Prisma } from "../../generated/prisma/client";

type Db = Prisma.TransactionClient;

const person = { select: { id: true, fullName: true } } as const;

export const wasteRateRequestSelect = {
  id: true,
  status: true,
  reason: true,
  requestedAt: true,
  reviewedAt: true,
  reviewNote: true,
  requestedBy: person,
  reviewedBy: person,
  items: {
    orderBy: [{ id: "asc" }],
    select: {
      id: true,
      ingredientEntryId: true,
      oldRate: true,
      newRate: true,
      applyStatus: true,
      appliedAt: true,
      note: true,
      IngredientEntry: {
        select: { Ingredient: { select: { name: true, defaultUnit: true } } },
      },
    },
  },
} as const satisfies Prisma.WasteRateChangeRequestSelect;

export type WasteRateRequestRow = Prisma.WasteRateChangeRequestGetPayload<{
  select: typeof wasteRateRequestSelect;
}>;

const waitingItemSelect = {
  id: true,
  requestId: true,
  ingredientEntryId: true,
  oldRate: true,
  newRate: true,
  IngredientEntry: {
    select: {
      id: true,
      status: true,
      wasteRate: true,
      Ingredient: { select: { name: true } },
    },
  },
} as const satisfies Prisma.WasteRateChangeItemSelect;

export type WaitingItemRow = Prisma.WasteRateChangeItemGetPayload<{
  select: typeof waitingItemSelect;
}>;

export const wasteRateRequestRepository = {
  findPendingId(db: Db, schoolId: string) {
    return db.wasteRateChangeRequest.findFirst({
      where: { schoolId, status: "PENDING" },
      select: { id: true },
    });
  },

  /** Nguyên liệu đang dùng của trường, để đối chiếu đề xuất với số đang áp dụng. */
  findActiveEntries(db: Db, schoolId: string, ids: string[]) {
    return db.ingredientEntry.findMany({
      where: { id: { in: ids }, schoolId, status: "ACTIVE" },
      select: { id: true, wasteRate: true },
    });
  },

  create(
    db: Db,
    input: {
      schoolId: string;
      reason: string;
      requestedByUserId: string;
      items: { ingredientEntryId: string; oldRate: string; newRate: string }[];
    },
  ) {
    return db.wasteRateChangeRequest.create({
      data: {
        schoolId: input.schoolId,
        reason: input.reason,
        requestedByUserId: input.requestedByUserId,
        items: { create: input.items },
      },
      select: wasteRateRequestSelect,
    });
  },

  findById(db: Db, schoolId: string, id: string) {
    return db.wasteRateChangeRequest.findFirst({
      where: { id, schoolId },
      select: wasteRateRequestSelect,
    });
  },

  /** Đổi trạng thái chỉ khi đề xuất còn PENDING; trả về số dòng đã đổi (0 = đã có người xử lý). */
  async closePending(
    db: Db,
    schoolId: string,
    id: string,
    data: {
      status: "APPROVED" | "REJECTED" | "CANCELLED";
      reviewedByUserId?: string;
      reviewedAt?: Date;
      reviewNote?: string | null;
    },
  ) {
    const result = await db.wasteRateChangeRequest.updateMany({
      where: { id, schoolId, status: "PENDING" },
      data,
    });
    return result.count;
  },

  async list(
    db: Db,
    schoolId: string,
    filter: { status?: string; skip: number; take: number },
  ) {
    const where = {
      schoolId,
      ...(filter.status ? { status: filter.status } : {}),
    };
    const [rows, total, pendingCount] = await Promise.all([
      db.wasteRateChangeRequest.findMany({
        where,
        orderBy: [{ requestedAt: "desc" }, { id: "desc" }],
        skip: filter.skip,
        take: filter.take,
        select: wasteRateRequestSelect,
      }),
      db.wasteRateChangeRequest.count({ where }),
      db.wasteRateChangeRequest.count({
        where: { schoolId, status: "PENDING" },
      }),
    ]);
    return { rows, total, pendingCount };
  },

  /** Dòng đã duyệt nhưng chưa áp dụng của trường. */
  waitingItems(db: Db, schoolId: string) {
    return db.wasteRateChangeItem.findMany({
      where: {
        applyStatus: "WAITING",
        request: { schoolId, status: "APPROVED" },
      },
      orderBy: [{ id: "asc" }],
      select: waitingItemSelect,
    });
  },

  /** Đề xuất vừa duyệt thay các dòng đã duyệt trước đó (chưa áp dụng) của cùng nguyên liệu. */
  supersedeOlderWaiting(
    db: Db,
    schoolId: string,
    requestId: string,
    entryIds: string[],
  ) {
    return db.wasteRateChangeItem.updateMany({
      where: {
        applyStatus: "WAITING",
        ingredientEntryId: { in: entryIds },
        requestId: { not: requestId },
        request: { schoolId, status: "APPROVED" },
      },
      data: {
        applyStatus: "SUPERSEDED",
        note: "Đã có đề xuất mới hơn được duyệt cho nguyên liệu này",
      },
    });
  },

  markApplied(db: Db, itemId: string, appliedAt: Date) {
    return db.wasteRateChangeItem.update({
      where: { id: itemId },
      data: { applyStatus: "APPLIED", appliedAt },
    });
  },

  markSuperseded(db: Db, itemId: string, note: string) {
    return db.wasteRateChangeItem.update({
      where: { id: itemId },
      data: { applyStatus: "SUPERSEDED", note },
    });
  },

  setWasteRate(db: Db, entryId: string, wasteRate: Prisma.Decimal) {
    return db.ingredientEntry.update({
      where: { id: entryId },
      data: { wasteRate },
      select: { id: true },
    });
  },

  /** Khoá dòng trường (cùng khoá withSchoolTransaction dùng) trước khi job áp dụng. */
  async lockSchool(db: Db, schoolId: string) {
    await db.$queryRaw`SELECT id FROM foodprint.schools WHERE id = ${schoolId}::uuid FOR UPDATE`;
  },

  /** Trường còn dòng chờ áp dụng (cho job định kỳ). */
  async schoolsWithWaiting(db: Db) {
    const rows = await db.wasteRateChangeRequest.findMany({
      where: {
        status: "APPROVED",
        items: { some: { applyStatus: "WAITING" } },
      },
      distinct: ["schoolId"],
      select: { schoolId: true },
    });
    return rows.map((row) => row.schoolId);
  },

  /** Số đề xuất chờ / đã duyệt chờ áp dụng theo nguyên liệu (màn tỷ lệ hao hụt của bếp). */
  openItemsBySchool(db: Db, schoolId: string) {
    return db.wasteRateChangeItem.findMany({
      where: {
        OR: [
          { request: { schoolId, status: "PENDING" } },
          { applyStatus: "WAITING", request: { schoolId, status: "APPROVED" } },
        ],
      },
      select: {
        ingredientEntryId: true,
        newRate: true,
        request: { select: { status: true } },
      },
    });
  },
};

export type WasteRateRequestRepository = typeof wasteRateRequestRepository;
