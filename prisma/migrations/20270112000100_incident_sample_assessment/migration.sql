-- specs/incident-sample-assessment: xác nhận mẫu lưu theo (mẻ nấu, món), lô bị chọn và lỗi bếp theo bữa (E1-E8).
-- Không có dữ liệu mẫu, không đổi dữ liệu hiện có.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '15s';

CREATE TYPE "foodprint"."food_safety_sample_assessment_status" AS ENUM ('NO_ISSUE', 'HAS_ISSUE');

-- Xác nhận của một món trong mẻ nấu; mỗi lần lưu thay toàn bộ tập của phiếu.
CREATE TABLE "foodprint"."food_safety_incident_sample_assessments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "incident_id" UUID NOT NULL,
    "cooking_batch_id" UUID NOT NULL,
    "dish_id" UUID NOT NULL,
    "retained_food_sample_id" UUID,
    "status" "foodprint"."food_safety_sample_assessment_status" NOT NULL,
    "description" TEXT,
    "inspection_id" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "assessed_by_user_id" UUID NOT NULL,
    "assessed_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "food_safety_incident_sample_assessments_pkey" PRIMARY KEY ("id"),
    -- E4/E5: "Có vấn đề" bắt buộc mô tả; "Không có vấn đề" không có mô tả.
    CONSTRAINT "ck_fs_sample_assessments_description" CHECK (
        ("status" = 'HAS_ISSUE'
          AND "description" IS NOT NULL
          AND char_length(btrim("description")) > 0
          AND char_length("description") <= 2000)
        OR ("status" = 'NO_ISSUE' AND "description" IS NULL)
    ),
    CONSTRAINT "ck_fs_sample_assessments_revision" CHECK ("revision" >= 1)
);

-- Lô nguyên liệu bị chọn của một xác nhận "Có vấn đề".
CREATE TABLE "foodprint"."food_safety_incident_sample_assessment_lots" (
    "assessment_id" UUID NOT NULL,
    "cooking_batch_id" UUID NOT NULL,
    "dish_id" UUID NOT NULL,
    "ingredient_lot_id" UUID NOT NULL,

    CONSTRAINT "food_safety_incident_sample_assessment_lots_pkey" PRIMARY KEY ("assessment_id","ingredient_lot_id")
);

-- E6: lỗi chế biến hoặc bảo quản tại bếp theo bữa (ngày, bữa của trường).
CREATE TABLE "foodprint"."food_safety_incident_meal_assessments" (
    "incident_id" UUID NOT NULL,
    "meal_date" DATE NOT NULL,
    "school_meal_id" UUID NOT NULL,
    "kitchen_fault" BOOLEAN NOT NULL,
    "kitchen_fault_description" TEXT,
    "revision" INTEGER NOT NULL,
    "assessed_by_user_id" UUID NOT NULL,
    "assessed_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "food_safety_incident_meal_assessments_pkey" PRIMARY KEY ("incident_id","meal_date","school_meal_id"),
    CONSTRAINT "ck_fs_meal_assessments_kitchen_fault" CHECK (
        ("kitchen_fault"
          AND "kitchen_fault_description" IS NOT NULL
          AND char_length(btrim("kitchen_fault_description")) > 0
          AND char_length("kitchen_fault_description") <= 2000)
        OR (NOT "kitchen_fault" AND "kitchen_fault_description" IS NULL)
    ),
    CONSTRAINT "ck_fs_meal_assessments_revision" CHECK ("revision" >= 1)
);

CREATE INDEX "idx_fs_sample_assessments_batch_dish" ON "foodprint"."food_safety_incident_sample_assessments"("cooking_batch_id", "dish_id");

CREATE UNIQUE INDEX "uq_fs_sample_assessments_item" ON "foodprint"."food_safety_incident_sample_assessments"("incident_id", "cooking_batch_id", "dish_id");

-- Đích của FK kép từ bảng lô bị chọn (lô phải cùng mẻ nấu, món với dòng cha).
CREATE UNIQUE INDEX "uq_fs_sample_assessments_id_item" ON "foodprint"."food_safety_incident_sample_assessments"("id", "cooking_batch_id", "dish_id");

CREATE INDEX "idx_fs_sample_assessment_lots_batch_lot" ON "foodprint"."food_safety_incident_sample_assessment_lots"("cooking_batch_id", "dish_id", "ingredient_lot_id");

CREATE INDEX "idx_fs_meal_assessments_school_meal" ON "foodprint"."food_safety_incident_meal_assessments"("school_meal_id");

ALTER TABLE "foodprint"."food_safety_incident_sample_assessments" ADD CONSTRAINT "fk_fs_sample_assessments_incident" FOREIGN KEY ("incident_id") REFERENCES "foodprint"."food_safety_incidents"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- Đợt kiểm tra phải thuộc chính phiếu sự cố.
ALTER TABLE "foodprint"."food_safety_incident_sample_assessments" ADD CONSTRAINT "fk_fs_sample_assessments_inspection" FOREIGN KEY ("incident_id", "inspection_id") REFERENCES "foodprint"."food_safety_inspections"("incident_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "foodprint"."food_safety_incident_sample_assessments" ADD CONSTRAINT "fk_fs_sample_assessments_batch_dish" FOREIGN KEY ("cooking_batch_id", "dish_id") REFERENCES "foodprint"."cooking_batch_dishes"("cooking_batch_id", "dish_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "foodprint"."food_safety_incident_sample_assessments" ADD CONSTRAINT "fk_fs_sample_assessments_sample" FOREIGN KEY ("retained_food_sample_id") REFERENCES "foodprint"."retained_food_samples"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

ALTER TABLE "foodprint"."food_safety_incident_sample_assessments" ADD CONSTRAINT "fk_fs_sample_assessments_assessed_by" FOREIGN KEY ("assessed_by_user_id") REFERENCES "foodprint"."users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- FK kép tới dòng cha: (mẻ nấu, món) của lô trùng với xác nhận chứa nó.
ALTER TABLE "foodprint"."food_safety_incident_sample_assessment_lots" ADD CONSTRAINT "fk_fs_sample_assessment_lots_assessment" FOREIGN KEY ("assessment_id", "cooking_batch_id", "dish_id") REFERENCES "foodprint"."food_safety_incident_sample_assessments"("id", "cooking_batch_id", "dish_id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- FK kép tới khóa chính cooking_batch_lots: lô thuộc đúng món trong mẻ nấu đó.
ALTER TABLE "foodprint"."food_safety_incident_sample_assessment_lots" ADD CONSTRAINT "fk_fs_sample_assessment_lots_batch_lot" FOREIGN KEY ("cooking_batch_id", "dish_id", "ingredient_lot_id") REFERENCES "foodprint"."cooking_batch_lots"("cooking_batch_id", "dish_id", "ingredient_lot_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "foodprint"."food_safety_incident_meal_assessments" ADD CONSTRAINT "fk_fs_meal_assessments_incident" FOREIGN KEY ("incident_id") REFERENCES "foodprint"."food_safety_incidents"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

ALTER TABLE "foodprint"."food_safety_incident_meal_assessments" ADD CONSTRAINT "fk_fs_meal_assessments_school_meal" FOREIGN KEY ("school_meal_id") REFERENCES "foodprint"."school_meals"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "foodprint"."food_safety_incident_meal_assessments" ADD CONSTRAINT "fk_fs_meal_assessments_assessed_by" FOREIGN KEY ("assessed_by_user_id") REFERENCES "foodprint"."users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

COMMIT;
