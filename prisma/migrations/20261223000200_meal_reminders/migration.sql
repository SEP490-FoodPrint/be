-- TASK-19 Đợt 2 (specs/school-meal-time-rules): nhắc việc bữa ăn theo school_meals.
-- 1. Gộp quy tắc và vai trò nhận của LUNCH/AFTERNOON_MEAL vào quy trình chung MEAL.
-- 2. Nhật ký gửi thêm school_meal_id (mỗi trường/bữa/ngày/số phút một lần).
-- Nhật ký cũ (process LUNCH/AFTERNOON_MEAL, school_meal_id NULL) giữ nguyên. Giá trị enum cũ dọn ở PR8.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- Quy tắc: hợp các số phút của hai quy trình cũ; bật nếu một trong hai đang bật.
INSERT INTO "foodprint"."process_reminder_rules" ("process", "minutes_before", "is_active")
SELECT 'MEAL', "minutes_before", bool_or("is_active")
FROM "foodprint"."process_reminder_rules"
WHERE "process" IN ('LUNCH', 'AFTERNOON_MEAL')
GROUP BY "minutes_before"
ON CONFLICT ("process", "minutes_before") DO NOTHING;

-- Vai trò: hợp các vai trò đã chọn. Quy trình cũ không có dòng nào nghĩa là dùng mặc định
-- (SCHOOL_KITCHEN_STAFF); nếu quy trình còn lại có chọn vai trò thì thêm mặc định để không mất người nhận.
INSERT INTO "foodprint"."process_reminder_roles" ("process", "role_code")
SELECT 'MEAL', "role_code"
FROM (
  SELECT "role_code" FROM "foodprint"."process_reminder_roles"
  WHERE "process" IN ('LUNCH', 'AFTERNOON_MEAL')
  UNION
  SELECT 'SCHOOL_KITCHEN_STAFF'
  WHERE EXISTS (SELECT 1 FROM "foodprint"."process_reminder_roles" WHERE "process" IN ('LUNCH', 'AFTERNOON_MEAL'))
    AND (NOT EXISTS (SELECT 1 FROM "foodprint"."process_reminder_roles" WHERE "process" = 'LUNCH')
      OR NOT EXISTS (SELECT 1 FROM "foodprint"."process_reminder_roles" WHERE "process" = 'AFTERNOON_MEAL'))
) AS merged
ON CONFLICT ("process", "role_code") DO NOTHING;

DELETE FROM "foodprint"."process_reminder_rules" WHERE "process" IN ('LUNCH', 'AFTERNOON_MEAL');
DELETE FROM "foodprint"."process_reminder_roles" WHERE "process" IN ('LUNCH', 'AFTERNOON_MEAL');

-- Không cấu hình lại hai quy trình cũ.
ALTER TABLE "foodprint"."process_reminder_rules"
  ADD CONSTRAINT "process_reminder_rules_legacy_meal_check"
    CHECK ("process" NOT IN ('LUNCH', 'AFTERNOON_MEAL'));
ALTER TABLE "foodprint"."process_reminder_roles"
  ADD CONSTRAINT "process_reminder_roles_legacy_meal_check"
    CHECK ("process" NOT IN ('LUNCH', 'AFTERNOON_MEAL'));

-- Giờ bữa lấy từ school_meals, không đặt mốc MEAL trong school_process_windows.
ALTER TABLE "foodprint"."school_process_windows"
  ADD CONSTRAINT "school_process_windows_meal_check"
    CHECK ("process" <> 'MEAL');

-- Nhật ký gửi theo từng bữa.
ALTER TABLE "foodprint"."process_reminder_dispatches" ADD COLUMN "school_meal_id" UUID;
ALTER TABLE "foodprint"."process_reminder_dispatches"
  ADD CONSTRAINT "process_reminder_dispatches_school_meal_id_fkey"
    FOREIGN KEY ("school_meal_id") REFERENCES "foodprint"."school_meals"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  -- MEAL luôn gắn một bữa; các quy trình khác không gắn bữa.
  ADD CONSTRAINT "process_reminder_dispatches_school_meal_check"
    CHECK (("process" = 'MEAL') = ("school_meal_id" IS NOT NULL));

DROP INDEX "foodprint"."uq_process_reminder_dispatches_occurrence";
CREATE UNIQUE INDEX "uq_process_reminder_dispatches_occurrence" ON "foodprint"."process_reminder_dispatches"("school_id", "process", "school_meal_id", "occurrence_date", "minutes_before") NULLS NOT DISTINCT;
CREATE INDEX "idx_process_reminder_dispatches_school_meal_id" ON "foodprint"."process_reminder_dispatches"("school_meal_id");

COMMIT;
