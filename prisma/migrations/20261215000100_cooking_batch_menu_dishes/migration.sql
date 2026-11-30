-- cooking-batch-menu-dishes (specs/cooking-batch-menu-dishes): một lô nấu có thể phục vụ nhiều thực đơn (khối)
-- khi bếp nấu chung một nồi. Thêm bảng nối lô ↔ thực đơn, thêm trường + ngày phục vụ cho lô và nhóm lô,
-- chép dữ liệu cũ (mỗi món của lô một dòng nối). Chỉ thêm, không xóa hay sửa dữ liệu hiện có.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';
SET LOCAL search_path TO foodprint, public;

-- 1. Trường + ngày phục vụ cho nhóm lô và lô.
ALTER TABLE cooking_batch_groups
  ADD COLUMN school_id uuid NULL,
  ADD COLUMN service_date date NULL;
ALTER TABLE cooking_batches
  ADD COLUMN school_id uuid NULL,
  ADD COLUMN service_date date NULL;

UPDATE cooking_batch_groups g
SET school_id = w.school_id,
    service_date = d.menu_date
FROM menu_days d
JOIN weekly_menus w ON w.id = d.weekly_menu_id
WHERE d.id = g.menu_day_id;

UPDATE cooking_batches b
SET school_id = w.school_id,
    service_date = d.menu_date
FROM menu_days d
JOIN weekly_menus w ON w.id = d.weekly_menu_id
WHERE d.id = b.menu_day_id;

ALTER TABLE cooking_batch_groups
  ALTER COLUMN school_id SET NOT NULL,
  ALTER COLUMN service_date SET NOT NULL,
  ADD CONSTRAINT cooking_batch_groups_school_id_fkey FOREIGN KEY (school_id)
    REFERENCES schools (id) ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE cooking_batches
  ALTER COLUMN school_id SET NOT NULL,
  ALTER COLUMN service_date SET NOT NULL,
  ADD CONSTRAINT cooking_batches_school_id_fkey FOREIGN KEY (school_id)
    REFERENCES schools (id) ON DELETE RESTRICT ON UPDATE NO ACTION;

CREATE INDEX idx_cooking_batch_groups_school_date
  ON cooking_batch_groups (school_id, service_date);
CREATE INDEX idx_cooking_batches_school_date_meal
  ON cooking_batches (school_id, service_date, meal_type);

-- 2. Bảng nối: món của lô phục vụ thực đơn nào, bao nhiêu suất.
CREATE TABLE cooking_batch_menu_dishes (
  cooking_batch_id uuid NOT NULL,
  dish_id uuid NOT NULL,
  menu_day_id uuid NOT NULL,
  meal_type meal_type NOT NULL,
  planned_portions numeric(20, 2) NOT NULL,
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT cooking_batch_menu_dishes_pkey PRIMARY KEY (cooking_batch_id, dish_id, menu_day_id),
  CONSTRAINT cooking_batch_menu_dishes_cooking_batch_id_dish_id_fkey FOREIGN KEY (cooking_batch_id, dish_id)
    REFERENCES cooking_batch_dishes (cooking_batch_id, dish_id) ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT cooking_batch_menu_dishes_menu_day_id_dish_id_meal_type_fkey FOREIGN KEY (menu_day_id, dish_id, meal_type)
    REFERENCES menu_day_dishes (menu_day_id, dish_id, meal_type) ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT chk_cooking_batch_menu_dishes_portions CHECK (planned_portions >= 0)
);
CREATE INDEX idx_cooking_batch_menu_dishes_menu_meal
  ON cooking_batch_menu_dishes (menu_day_id, meal_type);

-- 3. Dữ liệu cũ: mỗi món của lô phục vụ đúng thực đơn của lô.
INSERT INTO cooking_batch_menu_dishes
  (cooking_batch_id, dish_id, menu_day_id, meal_type, planned_portions, created_at)
SELECT bd.cooking_batch_id,
       bd.dish_id,
       bd.menu_day_id,
       bd.meal_type,
       COALESCE(bd.planned_portions, b.planned_portions, 0),
       b.created_at
FROM cooking_batch_dishes bd
JOIN cooking_batches b ON b.id = bd.cooking_batch_id;

COMMIT;
