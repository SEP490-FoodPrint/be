-- TASK-35: mức lưu mẫu riêng cho từng đơn vị đếm (quả, hộp, cái…), thay mức chung sample_count_units.
-- Đơn vị chưa có dòng dùng mặc định 1 trong code. Trường đang đặt mức chung khác 1 được chép
-- sang mọi đơn vị đếm để kết quả tính mẫu không đổi, sau đó bỏ cột cũ.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
SET LOCAL search_path TO foodprint, public;

CREATE TABLE school_sample_count_unit_policies (
  school_id uuid NOT NULL REFERENCES school_sample_policies(school_id) ON DELETE RESTRICT ON UPDATE NO ACTION,
  measurement_unit_id uuid NOT NULL REFERENCES measurement_units(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
  sample_quantity numeric(14,3) NOT NULL CHECK (sample_quantity > 0 AND sample_quantity <> 'NaN'::numeric),
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  updated_at timestamptz(6) NOT NULL DEFAULT now(),
  PRIMARY KEY (school_id, measurement_unit_id)
);

INSERT INTO school_sample_count_unit_policies (school_id, measurement_unit_id, sample_quantity)
SELECT p.school_id, u.id, p.sample_count_units
FROM school_sample_policies p
CROSS JOIN measurement_units u
WHERE u."group" = 'COUNT'
  AND p.sample_count_units <> 1;

ALTER TABLE school_sample_policies
  DROP CONSTRAINT school_sample_policies_sample_count_units_check,
  DROP COLUMN sample_count_units;

COMMIT;
