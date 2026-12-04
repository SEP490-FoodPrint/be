export interface SchoolMealResponseDTO {
  id: string;
  code: string;
  name: string;
  servingStart: string | null;
  servingEnd: string | null;
  cookCutoff: string | null;
  sortOrder: number;
  isActive: boolean;
  isDefault: boolean;
  inUse: boolean;
}
