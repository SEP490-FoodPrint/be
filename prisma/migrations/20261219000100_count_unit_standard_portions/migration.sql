-- TASK-18: mốc chuẩn món và lưu mẫu nhận mọi đơn vị trong danh mục measurement_units
-- (khối lượng / thể tích / đếm). Danh mục được kiểm tra ở BE; DB chỉ còn chặn chuỗi rỗng.
-- Expand-only: nới CHECK, thêm cột có mặc định. Không UPDATE/DELETE dữ liệu cũ
-- (mọi giá trị g/ml hiện có vẫn thỏa CHECK mới).
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
SET LOCAL search_path TO foodprint, public;

-- 1. Mốc chuẩn món: bỏ giới hạn ('g','ml').
ALTER TABLE dishes
  DROP CONSTRAINT dishes_standard_unit_check,
  ADD CONSTRAINT dishes_standard_unit_check CHECK (btrim(standard_unit) <> '');

-- 2. Kế hoạch mẫu trên mẻ: sample_unit theo đơn vị mốc chuẩn của món (kể cả đơn vị đếm).
ALTER TABLE cooking_batch_dishes
  DROP CONSTRAINT cooking_batch_dishes_sample_snapshot_check,
  ADD CONSTRAINT cooking_batch_dishes_sample_snapshot_check CHECK (
    (sample_quantity IS NULL AND sample_ratio IS NULL AND sample_unit IS NULL AND standard_quantity_snapshot IS NULL)
    OR (sample_quantity > 0 AND sample_ratio > 0 AND btrim(sample_unit) <> '' AND standard_quantity_snapshot > 0)
  );

-- 3. Cấu hình mẫu của trường: mức mẫu cho món có mốc chuẩn là đơn vị đếm (mặc định 1, cho lẻ).
ALTER TABLE school_sample_policies
  ADD COLUMN sample_count_units numeric(14,3) NOT NULL DEFAULT 1,
  ADD CONSTRAINT school_sample_policies_sample_count_units_check
    CHECK (sample_count_units > 0 AND sample_count_units <> 'NaN'::numeric);

COMMENT ON COLUMN dish_ingredient_entries.required_quantity IS
  'Lượng nguyên liệu/gia vị trong mốc chuẩn của món. Mọi dòng (kể cả đơn vị đếm) nhân theo khẩu phần khối / mốc chuẩn.';

COMMIT;
