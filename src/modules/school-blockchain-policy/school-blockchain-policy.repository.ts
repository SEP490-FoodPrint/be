import type { Prisma, PrismaClient } from "../../generated/prisma/client";
import { getPrisma } from "../../utils/database";

type Db = PrismaClient | Prisma.TransactionClient;

const policySelect = {
  id: true,
  schoolId: true,
  blockchainEnabled: true,
  effectiveFrom: true,
  reason: true,
  requestedAt: true,
  cancelledAt: true,
  requestedBy: { select: { id: true, fullName: true } },
  cancelledBy: { select: { id: true, fullName: true } },
} as const satisfies Prisma.SchoolBlockchainPolicySelect;

export type PolicyRow = Prisma.SchoolBlockchainPolicyGetPayload<{
  select: typeof policySelect;
}>;

/** Sự cố ATTP còn mở: chưa đóng và chưa bị trường huỷ. */
const OPEN_INCIDENT_EXCLUDED = ["CLOSED", "CANCELLED_BY_SCHOOL"] as const;

export function createSchoolBlockchainPolicyRepository() {
  return {
    connect: getPrisma,

    /** Mọi lần đổi của trường, mới nhất trước. */
    list(db: Db, schoolId: string): Promise<PolicyRow[]> {
      return db.schoolBlockchainPolicy.findMany({
        where: { schoolId },
        select: policySelect,
        orderBy: [{ effectiveFrom: "desc" }, { requestedAt: "desc" }],
        take: 200,
      });
    },

    /** Lần đổi đang quyết định ngày `day`: mới nhất, chưa huỷ, đã tới ngày hiệu lực. */
    at(
      db: Db,
      schoolId: string,
      day: Date,
    ): Promise<{
      id: string;
      blockchainEnabled: boolean;
      effectiveFrom: Date;
    } | null> {
      return db.schoolBlockchainPolicy.findFirst({
        where: { schoolId, cancelledAt: null, effectiveFrom: { lte: day } },
        select: { id: true, blockchainEnabled: true, effectiveFrom: true },
        orderBy: { effectiveFrom: "desc" },
      });
    },

    findScheduled(
      db: Db,
      schoolId: string,
      after: Date,
    ): Promise<PolicyRow | null> {
      return db.schoolBlockchainPolicy.findFirst({
        where: { schoolId, cancelledAt: null, effectiveFrom: { gt: after } },
        select: policySelect,
        orderBy: { effectiveFrom: "asc" },
      });
    },

    create(
      db: Db,
      data: {
        schoolId: string;
        blockchainEnabled: boolean;
        effectiveFrom: Date;
        reason: string;
        requestedByUserId: string;
      },
    ): Promise<PolicyRow> {
      return db.schoolBlockchainPolicy.create({ data, select: policySelect });
    },

    /** Chỉ huỷ dòng chưa huỷ và chưa tới ngày hiệu lực; trả số dòng đã huỷ. */
    async cancel(
      db: Db,
      input: { id: string; schoolId: string; after: Date; userId: string },
    ): Promise<number> {
      const result = await db.schoolBlockchainPolicy.updateMany({
        where: {
          id: input.id,
          schoolId: input.schoolId,
          cancelledAt: null,
          effectiveFrom: { gt: input.after },
        },
        data: { cancelledAt: new Date(), cancelledByUserId: input.userId },
      });
      return result.count;
    },

    countOpenIncidents(db: Db, schoolId: string): Promise<number> {
      return db.foodSafetyIncident.count({
        where: { schoolId, status: { notIn: [...OPEN_INCIDENT_EXCLUDED] } },
      });
    },

    // Trường và ngày nghiệp vụ của bản ghi sắp được niêm phong.
    delivery(db: Db, id: string) {
      return db.delivery.findUnique({
        where: { id },
        select: {
          schoolId: true,
          expectedArrivalAt: true,
          receivedAt: true,
          createdAt: true,
        },
      });
    },
    cookingBatch(db: Db, id: string) {
      return db.cookingBatch.findUnique({
        where: { id },
        select: { schoolId: true, serviceDate: true },
      });
    },
    sample(db: Db, id: string) {
      return db.retainedFoodSample.findUnique({
        where: { id },
        select: {
          CookingBatch: { select: { schoolId: true, serviceDate: true } },
        },
      });
    },
  };
}

export type SchoolBlockchainPolicyRepository = ReturnType<
  typeof createSchoolBlockchainPolicyRepository
>;
export const schoolBlockchainPolicyRepository =
  createSchoolBlockchainPolicyRepository();
