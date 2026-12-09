-- specs/meal-pause-on-urgent-termination: đợt tạm dừng không có ngày kết thúc cho tới khi BGH gửi
-- thông báo bán trú trở lại (kèm ngày trở lại).
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '15s';

ALTER TABLE "foodprint"."school_meal_pauses"
  ALTER COLUMN "to_date" DROP NOT NULL,
  ADD COLUMN "resume_on" date,
  ADD COLUMN "resume_notice_sent_at" timestamptz(6),
  ADD COLUMN "resume_notice_sent_by_user_id" uuid;

ALTER TABLE "foodprint"."school_meal_pauses"
  ADD CONSTRAINT "school_meal_pauses_resume_notice_user_fkey"
    FOREIGN KEY ("resume_notice_sent_by_user_id") REFERENCES "foodprint"."users" ("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  ADD CONSTRAINT "ck_school_meal_pauses_resume"
    CHECK ("resume_on" IS NULL OR ("to_date" IS NOT NULL AND "resume_on" > "to_date"));
COMMIT;
