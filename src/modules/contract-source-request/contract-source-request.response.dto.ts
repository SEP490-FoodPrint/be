import type { ContractSourceRequestStatus } from "../../generated/prisma/client";

export interface ContractSourceRequestItemDTO {
  id: string;
  code: string;
  contractId: string;
  contractNumber: string | null;
  schoolId: string;
  schoolName: string;
  supplierId: string;
  supplierName: string;
  ingredientId: string;
  ingredientName: string;
  sourceFacilityId: string;
  sourceFacilityName: string;
  sourceFacilityCode: string | null;
  sourceSuspended: boolean;
  status: ContractSourceRequestStatus;
  note: string | null;
  requestedByName: string;
  requestedAt: string;
  decidedByName: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
}

export interface ContractSourceRequestListResponseDTO {
  items: ContractSourceRequestItemDTO[];
  pagination: {
    page: number;
    limit: number;
    hasNext: boolean;
  };
}
