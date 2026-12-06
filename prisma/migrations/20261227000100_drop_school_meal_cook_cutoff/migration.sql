-- TASK-22: bỏ hạn nấu xong. Bữa chỉ còn giờ bắt đầu và giờ kết thúc.
-- Xóa CHECK tường minh trước, rồi xóa cột.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '15s';

ALTER TABLE "foodprint"."school_meals"
  DROP CONSTRAINT IF EXISTS "school_meals_cook_cutoff_check";

ALTER TABLE "foodprint"."school_meals"
  DROP COLUMN IF EXISTS "cook_cutoff";

COMMIT;
