import type {
  ContractSourceRequestStatus,
  Prisma,
  PrismaClient,
} from "../../generated/prisma/client";
import {
  allocateBusinessCode,
  normalizeSearchCode,
} from "../../utils/business-code";
import { getPrisma } from "../../utils/database";

export type ContractSourceRequestDb = PrismaClient | Prisma.TransactionClient;

export const contractSourceRequestSelect = {
  id: true,
  code: true,
  contractId: true,
  ingredientId: true,
  sourceFacilityId: true,
  status: true,
  note: true,
  requestedAt: true,
  decidedAt: true,
  decisionNote: true,
  requestedBy: { select: { fullName: true } },
  decidedBy: { select: { fullName: true } },
  sourceFacility: {
    select: {
      name: true,
      facilityCode: true,
      status: true,
      isVisible: true,
    },
  },
  contractItem: {
    select: {
      ingredient: { select: { name: true } },
      contract: {
        select: {
          number: true,
          status: true,
          schoolId: true,
          supplierId: true,
          school: { select: { name: true } },
          supplier: { select: { name: true } },
        },
      },
    },
  },
} as const satisfies Prisma.ContractSourceRequestSelect;

export type ContractSourceRequestRow = Prisma.ContractSourceRequestGetPayload<{
  select: typeof contractSourceRequestSelect;
}>;

export interface ContractSourceRequestListCommand {
  scope: Prisma.ContractSourceRequestWhereInput;
  status?: ContractSourceRequestStatus;
  contractId?: string;
  search?: string;
  skip: number;
  take: number;
}

export const contractSourceRequestRepository = {
  connect(): Promise<PrismaClient> {
    return getPrisma();
  },

  list(
    db: ContractSourceRequestDb,
    command: ContractSourceRequestListCommand,
  ): Promise<ContractSourceRequestRow[]> {
    const filters: Prisma.ContractSourceRequestWhereInput[] = [command.scope];
    if (command.status) filters.push({ status: command.status });
    if (command.contractId) filters.push({ contractId: command.contractId });
    if (command.search) {
      const escaped = command.search.replace(/[\\%_]/g, "\\$&");
      const textFilter: Prisma.ContractSourceRequestWhereInput = {
        OR: [
          { code: { contains: escaped, mode: "insensitive" } },
          {
            contractItem: {
              ingredient: { name: { contains: escaped, mode: "insensitive" } },
            },
          },
          {
            sourceFacility: {
              name: { contains: escaped, mode: "insensitive" },
            },
          },
          {
            contractItem: {
              contract: {
                school: { name: { contains: escaped, mode: "insensitive" } },
              },
            },
          },
          {
            contractItem: {
              contract: {
                supplier: { name: { contains: escaped, mode: "insensitive" } },
              },
            },
          },
        ],
      };
      const normalizedCode = normalizeSearchCode(command.search);
      filters.push(
        normalizedCode === null
          ? textFilter
          : { OR: [{ code: normalizedCode }, textFilter] },
      );
    }

    return db.contractSourceRequest.findMany({
      where: { AND: filters },
      select: contractSourceRequestSelect,
      orderBy: [{ requestedAt: "desc" }, { id: "desc" }],
      skip: command.skip,
      take: command.take,
    });
  },

  async findContractItemForRequest(
    tx: Prisma.TransactionClient,
    contractId: string,
    ingredientId: string,
  ) {
    return tx.supplierContractItem.findUnique({
      where: { contractId_ingredientId: { contractId, ingredientId } },
      select: {
        contractId: true,
        ingredientId: true,
        contract: {
          select: {
            id: true,
            schoolId: true,
            supplierId: true,
            status: true,
          },
        },
      },
    });
  },

  async findSourceFacility(
    tx: Prisma.TransactionClient,
    sourceFacilityId: string,
  ) {
    return tx.sourceFacility.findUnique({
      where: { id: sourceFacilityId },
      select: {
        id: true,
        supplierId: true,
        status: true,
        isVisible: true,
      },
    });
  },

  async hasApprovedSource(
    tx: Prisma.TransactionClient,
    contractId: string,
    ingredientId: string,
    sourceFacilityId: string,
  ): Promise<boolean> {
    const existing = await tx.supplierContractItemSource.findUnique({
      where: {
        contractId_ingredientId_sourceFacilityId: {
          contractId,
          ingredientId,
          sourceFacilityId,
        },
      },
      select: { id: true },
    });
    return existing !== null;
  },

  async hasPendingRequest(
    tx: Prisma.TransactionClient,
    contractId: string,
    ingredientId: string,
    sourceFacilityId: string,
  ): Promise<boolean> {
    const existing = await tx.contractSourceRequest.findFirst({
      where: {
        contractId,
        ingredientId,
        sourceFacilityId,
        status: "PENDING",
      },
      select: { id: true },
    });
    return existing !== null;
  },

  allocateCode(tx: Prisma.TransactionClient): Promise<string> {
    return allocateBusinessCode(tx, "CS", async (codes) => {
      const rows = await tx.contractSourceRequest.findMany({
        where: { code: { in: [...codes] } },
        select: { code: true },
      });
      return new Set(rows.map((row) => row.code));
    });
  },

  create(
    tx: Prisma.TransactionClient,
    data: {
      code: string;
      contractId: string;
      ingredientId: string;
      sourceFacilityId: string;
      note: string | null;
      requestedByUserId: string;
      requestedAt: Date;
    },
  ): Promise<ContractSourceRequestRow> {
    return tx.contractSourceRequest.create({
      data: {
        code: data.code,
        contractId: data.contractId,
        ingredientId: data.ingredientId,
        sourceFacilityId: data.sourceFacilityId,
        status: "PENDING",
        note: data.note,
        requestedByUserId: data.requestedByUserId,
        requestedAt: data.requestedAt,
      },
      select: contractSourceRequestSelect,
    });
  },

  async lockRequest(tx: Prisma.TransactionClient, id: string): Promise<void> {
    await tx.$queryRaw`SELECT id FROM foodprint.contract_source_requests WHERE id = ${id}::uuid FOR UPDATE`;
  },

  findById(
    tx: Prisma.TransactionClient,
    id: string,
  ): Promise<ContractSourceRequestRow | null> {
    return tx.contractSourceRequest.findUnique({
      where: { id },
      select: contractSourceRequestSelect,
    });
  },

  updateStatus(
    tx: Prisma.TransactionClient,
    id: string,
    data: {
      status: ContractSourceRequestStatus;
      decidedByUserId?: string | null;
      decidedAt?: Date | null;
      decisionNote?: string | null;
    },
  ): Promise<ContractSourceRequestRow> {
    return tx.contractSourceRequest.update({
      where: { id },
      data,
      select: contractSourceRequestSelect,
    });
  },

  async upsertApprovedSource(
    tx: Prisma.TransactionClient,
    data: {
      contractId: string;
      ingredientId: string;
      sourceFacilityId: string;
      approvedByUserId: string;
      approvedAt: Date;
    },
  ) {
    return tx.supplierContractItemSource.upsert({
      where: {
        contractId_ingredientId_sourceFacilityId: {
          contractId: data.contractId,
          ingredientId: data.ingredientId,
          sourceFacilityId: data.sourceFacilityId,
        },
      },
      create: {
        contractId: data.contractId,
        ingredientId: data.ingredientId,
        sourceFacilityId: data.sourceFacilityId,
        approvedByUserId: data.approvedByUserId,
        approvedAt: data.approvedAt,
        origin: "SUPPLIER_REQUEST",
      },
      update: {},
      select: { id: true },
    });
  },
};

export type ContractSourceRequestRepository =
  typeof contractSourceRequestRepository;
