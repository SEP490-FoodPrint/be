import type { SupplyRequestStatus } from "../../generated/prisma/client";

export interface OrderDraftResponseDTO {
  id: string;
  status: SupplyRequestStatus;
  requestNo: string;
  orderType: "DIRECT_USE" | "DRY_STOCK";
  batchNo: 1 | 2 | null;
}
export interface OrderSendResponseDTO {
  id: string;
  status: SupplyRequestStatus;
  contractId: string | null;
}

type IngredientHandlingType = "DRY_STOCK" | "DIRECT_USE";
type DryStockKind = "SEASONING" | "DRY_GOODS";
type HandlingKind = {
  handlingType: IngredientHandlingType;
  dryStockKind: DryStockKind | null;
};

export interface SuppliedIngredientResponseDTO {
  ingredientId: string;
  name: string;
  unit: string;
  category: string | null;
  handlingType: IngredientHandlingType | null;
  dryStockKind: DryStockKind | null;
  contracts: {
    id: string;
    number: string | null;
    startsOn: string | null;
    endsOn: string | null;
  }[];
}
export interface IngredientHandlingResponseDTO {
  changes: {
    ingredientId: string;
    name: string;
    from: HandlingKind | null;
    to: HandlingKind;
  }[];
}

export interface ContractApprovedSourceResponseDTO {
  id: string;
  sourceFacilityId: string;
  name: string;
  facilityCode: string | null;
  address: string | null;
  suspended: boolean;
  origin: "CONTRACT_CREATION" | "SCHOOL_ADDED" | "SUPPLIER_REQUEST";
  approvedAt: string;
}

export interface RemoveContractItemSourceResponseDTO {
  removed: true;
  contractId: string;
  ingredientId: string;
  sourceFacilityId: string;
}
