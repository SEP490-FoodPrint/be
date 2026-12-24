export interface SupplierForecastBatchWindow {
  start: string | null;
  end: string | null;
}

export interface SupplierForecastSchool {
  schoolId: string;
  schoolName: string;
  relationshipStatus: "ACTIVE" | "SUSPENDED";
  contractEndsOn: string | null;
  batch1: SupplierForecastBatchWindow | null;
  batch2: SupplierForecastBatchWindow | null;
  week: {
    /** MEAL_PAUSED: mọi ngày học trong hạn hợp đồng của tuần đều thuộc đợt tạm dừng bán trú. */
    menuStatus: "OK" | "NO_MENU" | "PARTIAL_MENU" | "MEAL_PAUSED";
    orderedCells: number;
    totalCells: number;
  };
}

export interface SupplierForecastSchoolsResponse {
  weekStart: string;
  intakePaused: boolean;
  schools: SupplierForecastSchool[];
}

type SupplierForecastIngredient = {
  ingredientEntryId: string;
  name: string;
  unit: string;
};

export type SupplierForecastWeekItem = SupplierForecastIngredient & {
  quantity: number;
};

export interface SupplierForecastWeekBatch {
  batchNo: 1 | 2;
  status: "FORECAST" | "ORDERED" | "DELIVERED" | "NONE";
  deliveryTime: string | null;
  items: SupplierForecastWeekItem[];
  orders: { requestId: string; requestNo: string }[];
}

export type SupplierForecastDayMenu = {
  menuStatus:
    | "OK"
    | "NO_MENU"
    | "PARTIAL_MENU"
    | "DATA_INCOMPLETE"
    | "MEAL_PAUSED"
    | "OUT_OF_CONTRACT";
  approvedGrades: number | null;
  totalGrades: number | null;
};

export type SupplierForecastWeekDay = SupplierForecastDayMenu & {
  date: string;
  batches: SupplierForecastWeekBatch[];
};

export interface SupplierForecastSchoolWeekResponse {
  weekStart: string;
  defaultWeekReason: "NEXT" | "CURRENT" | "LATEST" | "NONE" | null;
  intakePaused: boolean;
  school: Pick<
    SupplierForecastSchool,
    "schoolId" | "schoolName" | "relationshipStatus"
  >;
  days: SupplierForecastWeekDay[];
}
