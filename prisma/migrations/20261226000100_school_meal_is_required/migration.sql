-- Phân loại bữa bắt buộc và bữa tùy chọn. Các bữa hiện có mặc định là bắt buộc.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '15s';

ALTER TABLE "foodprint"."school_meals"
  ADD COLUMN "is_required" boolean NOT NULL DEFAULT true;

COMMIT;
