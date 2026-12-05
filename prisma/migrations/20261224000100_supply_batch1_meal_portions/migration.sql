-- specs/batch1-mid-meal: suất Đợt 1 của bữa giữa Đợt 1 và Đợt 2 (đặt đủ 100% ở Đợt 1), chốt khi tạo Đợt 1.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE "foodprint"."supply_batch1_meal_portions" (
    "school_id" UUID NOT NULL,
    "delivery_date" DATE NOT NULL,
    "school_meal_id" UUID NOT NULL,
    "grade_id" UUID NOT NULL,
    "portions" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "supply_batch1_meal_portions_pkey" PRIMARY KEY ("school_id", "delivery_date", "school_meal_id", "grade_id"),
    CONSTRAINT "supply_batch1_meal_portions_portions_check" CHECK ("portions" >= 0),
    CONSTRAINT "supply_batch1_meal_portions_meal_fkey" FOREIGN KEY ("school_meal_id", "school_id")
      REFERENCES "foodprint"."school_meals"("id", "school_id") ON DELETE RESTRICT ON UPDATE NO ACTION,
    CONSTRAINT "supply_batch1_meal_portions_grade_fkey" FOREIGN KEY ("school_id", "grade_id")
      REFERENCES "foodprint"."school_grades"("school_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION
);

COMMIT;
