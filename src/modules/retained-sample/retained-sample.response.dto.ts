import type { SealViewDTO } from "../blockchain-proof/blockchain-proof.response.dto";

export interface RetainedSampleResponseDTO {
  id: string;
  cookingBatchId: string;
  dishId: string;
  recordedByUserId: string;
  sampledAt: string;
  expiresAt: string;
  quantity: string | null;
  unit: string | null;
  storageLocation: string | null;
  storageUnitId: string | null;
  storageUnitName: string | null;
  photoUrl: string | null;
  status: "STORED" | "DISPOSED";
  disposedAt: string | null;
  disposalNote: string | null;
  createdAt: string;
  updatedAt: string;
  /** Lock state: a stored sample is sealed; disposal is its one allowed step (specs/sealed-record-lock). */
  seal: SealViewDTO;
  CookingBatch: {
    batchCode: string;
    BatchGroup: { id: string; batchCode: string };
    mealType: string;
    mealName: string | null;
    plannedPortions: number | null;
    Dish: { name: string };
  };
}
export interface RetainedSampleListResponseDTO {
  items: RetainedSampleResponseDTO[];
  pagination: {
    page: number;
    limit: number;
    totalItems: number;
    hasNext: boolean;
  };
}
