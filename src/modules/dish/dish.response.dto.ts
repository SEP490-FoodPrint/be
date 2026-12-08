import type { DishCategory, EntityStatus } from "../../generated/prisma/enums";

export type DishEditMode = "IN_PLACE" | "NEW_VERSION" | "LOCKED";

interface DishSchoolMealDTO {
  code: string;
  name: string;
}

export interface DishListItemDTO {
  id: string;
  schoolId: string;
  name: string;
  category: DishCategory | null;
  schoolMeals: DishSchoolMealDTO[];
  description: string | null;
  status: EntityStatus;
  createdAt: string;
  updatedAt: string;
}

export interface DishCategoryOptionDTO {
  key: DishCategory;
  label: string;
}

export interface DishRecipeDTO {
  id: string;
  name: string;
  schoolMeals: DishSchoolMealDTO[];
  category: string | null;
  categoryLabel: string | null;
  description: string | null;
  /**
   * Món đang nằm trong thực đơn đã gửi duyệt/đã duyệt chưa qua ngày ăn: khóa mọi thay đổi.
   * `lockedUntil` là ngày ăn cuối cùng (YYYY-MM-DD); sửa được từ ngày hôm sau.
   */
  editLock: { locked: boolean; lockedUntil: string | null };
  editMode: DishEditMode;
  previousDishId: string | null;
  hasVersions: boolean;
  /** Mốc chuẩn của món. */
  standardQuantity: string;
  standardUnit: string;
  gradeRecipes?: {
    gradeId: string;
    gradeName: string;
    /** Khẩu phần 1 suất của khối, đơn vị = standardUnit. */
    portionQuantity: string;
    /** Định lượng 1 suất của khối, tính sẵn từ mốc chuẩn × khẩu phần. */
    lines: {
      ingredientEntryId: string;
      ingredientId: string;
      name: string;
      supplierId: string;
      supplierName: string;
      ingredientRole: string;
      requiredQuantity: string;
      unit: string;
    }[];
  }[];
  lines: {
    ingredientEntryId: string;
    ingredientId: string;
    name: string;
    supplierId: string;
    supplierName: string;
    ingredientRole: string | null;
    requiredQuantity: string;
    unit: string;
  }[];
}

export interface DishSaveResponseDTO extends DishRecipeDTO {
  replacedDishId: string | null;
  updatedMenuIds: string[];
}

export interface DishVersionDTO {
  id: string;
  name: string;
  status: EntityStatus;
  createdAt: string;
  isCurrent: boolean;
}

export interface DishVersionListDTO {
  items: DishVersionDTO[];
}
