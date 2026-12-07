-- TASK-27: sửa món đã dùng tạo phiên bản mới (chuỗi phiên bản + tên duy nhất cho món ACTIVE).
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE "foodprint"."dishes" ADD COLUMN "previous_dish_id" UUID;

ALTER TABLE "foodprint"."dishes"
  ADD CONSTRAINT "dishes_previous_dish_id_fkey"
  FOREIGN KEY ("previous_dish_id") REFERENCES "foodprint"."dishes"("id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;

CREATE UNIQUE INDEX "uq_dishes_previous_dish_id"
  ON "foodprint"."dishes"("previous_dish_id")
  WHERE previous_dish_id IS NOT NULL;

ALTER TABLE "foodprint"."dishes"
  ADD CONSTRAINT "chk_dishes_previous_not_self"
  CHECK (previous_dish_id IS NULL OR previous_dish_id <> id);

ALTER TABLE "foodprint"."dishes" DROP CONSTRAINT "dishes_school_id_name_key";

CREATE UNIQUE INDEX "uq_dishes_school_active_name"
  ON "foodprint"."dishes"("school_id", "name")
  WHERE status = 'ACTIVE';

COMMIT;
