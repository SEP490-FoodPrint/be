-- TASK-19 Đợt 1, PR6b "bước 3b" (plan C14): khóa composite chuyển từ meal_type sang school_meal_id.
-- school_meal_id NOT NULL ở 13 bảng; meal_type còn giữ (nullable) tới bước 4 để bữa mới (MEAL_n) ghi được.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '300s';
SET LOCAL search_path TO foodprint, public;
SET CONSTRAINTS ALL IMMEDIATE;

-- 0. Chặn nếu còn dòng chưa có school_meal_id (đã kiểm 0 dòng ngày 04/12/2026).
DO $$
DECLARE
  t text;
  missing bigint;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'cooking_batch_groups','cooking_batches','meal_allocation_drafts','daily_meal_portions',
    'menu_day_dishes','menu_day_dish_ingredients','menu_meal_seasonings','menu_meal_seasoning_lots',
    'menu_meal_portion_groups','menu_meal_portion_group_dishes','cooking_batch_dishes',
    'cooking_batch_menu_dishes','supply_round_leftovers']
  LOOP
    EXECUTE format('SELECT count(*) FROM %I WHERE school_meal_id IS NULL', t) INTO missing;
    IF missing > 0 THEN
      RAISE EXCEPTION 'Bảng % còn % dòng thiếu school_meal_id', t, missing;
    END IF;
  END LOOP;
END $$;

-- 1. Bỏ FK composite theo meal_type.
ALTER TABLE cooking_batch_dishes           DROP CONSTRAINT cooking_batch_dishes_cooking_batch_id_menu_day_id_meal_typ_fkey;
ALTER TABLE cooking_batch_dishes           DROP CONSTRAINT cooking_batch_dishes_menu_day_id_dish_id_meal_type_fkey;
ALTER TABLE cooking_batch_menu_dishes      DROP CONSTRAINT cooking_batch_menu_dishes_menu_day_id_dish_id_meal_type_fkey;
ALTER TABLE cooking_batches                DROP CONSTRAINT fk_cooking_batch_group;
ALTER TABLE cooking_batches                DROP CONSTRAINT fk_cooking_batch_menu_dish_meal;
ALTER TABLE menu_day_dish_ingredients      DROP CONSTRAINT fk_menu_dish_ingredient_menu_dish;
ALTER TABLE menu_meal_portion_group_dishes DROP CONSTRAINT fk_portion_group_dish_group;
ALTER TABLE menu_meal_portion_group_dishes DROP CONSTRAINT fk_portion_group_dish_menu;
ALTER TABLE menu_meal_seasoning_lots       DROP CONSTRAINT fk_menu_meal_seasoning_lot_standard;

-- 2. Bỏ PK/unique/index theo meal_type.
ALTER TABLE daily_meal_portions      DROP CONSTRAINT daily_meal_portions_class_id_meal_date_meal_type_key;
ALTER TABLE meal_allocation_drafts   DROP CONSTRAINT meal_allocation_drafts_pkey;
ALTER TABLE menu_day_dish_ingredients DROP CONSTRAINT menu_day_dish_ingredients_pkey;
ALTER TABLE menu_day_dishes          DROP CONSTRAINT menu_day_dishes_pkey;
ALTER TABLE menu_meal_portion_groups DROP CONSTRAINT uq_portion_group_meal;
ALTER TABLE menu_meal_portion_groups DROP CONSTRAINT uq_portion_group_name;
ALTER TABLE menu_meal_seasoning_lots DROP CONSTRAINT uq_menu_meal_seasoning_lot;
ALTER TABLE menu_meal_seasonings     DROP CONSTRAINT menu_meal_seasonings_pkey;
DROP INDEX cooking_batch_groups_id_menu_day_id_meal_type_key;
DROP INDEX cooking_batches_id_menu_day_id_meal_type_key;
DROP INDEX uq_menu_meal_default_group;
DROP INDEX idx_cooking_batch_groups_meal;
DROP INDEX idx_cooking_batch_menu_dishes_menu_meal;
DROP INDEX idx_cooking_batches_meal_state;
DROP INDEX idx_cooking_batches_school_date_meal;
DROP INDEX idx_dmp_class_date_meal;
DROP INDEX idx_menu_day_dishes_meal;
DROP INDEX idx_portion_group_dish_meal;

-- 3. school_meal_id NOT NULL; meal_type cho phép NULL (bữa mới không có giá trị enum).
ALTER TABLE cooking_batch_groups           ALTER COLUMN school_meal_id SET NOT NULL, ALTER COLUMN meal_type DROP NOT NULL;
ALTER TABLE cooking_batches                ALTER COLUMN school_meal_id SET NOT NULL, ALTER COLUMN meal_type DROP NOT NULL;
ALTER TABLE meal_allocation_drafts         ALTER COLUMN school_meal_id SET NOT NULL, ALTER COLUMN meal_type DROP NOT NULL;
ALTER TABLE daily_meal_portions            ALTER COLUMN school_meal_id SET NOT NULL, ALTER COLUMN meal_type DROP NOT NULL;
ALTER TABLE menu_day_dishes                ALTER COLUMN school_meal_id SET NOT NULL, ALTER COLUMN meal_type DROP NOT NULL;
ALTER TABLE menu_day_dish_ingredients      ALTER COLUMN school_meal_id SET NOT NULL, ALTER COLUMN meal_type DROP NOT NULL;
ALTER TABLE menu_meal_seasonings           ALTER COLUMN school_meal_id SET NOT NULL, ALTER COLUMN meal_type DROP NOT NULL;
ALTER TABLE menu_meal_seasoning_lots       ALTER COLUMN school_meal_id SET NOT NULL, ALTER COLUMN meal_type DROP NOT NULL;
ALTER TABLE menu_meal_portion_groups       ALTER COLUMN school_meal_id SET NOT NULL, ALTER COLUMN meal_type DROP NOT NULL;
ALTER TABLE menu_meal_portion_group_dishes ALTER COLUMN school_meal_id SET NOT NULL, ALTER COLUMN meal_type DROP NOT NULL;
ALTER TABLE cooking_batch_dishes           ALTER COLUMN school_meal_id SET NOT NULL, ALTER COLUMN meal_type DROP NOT NULL;
ALTER TABLE cooking_batch_menu_dishes      ALTER COLUMN school_meal_id SET NOT NULL, ALTER COLUMN meal_type DROP NOT NULL;
ALTER TABLE supply_round_leftovers         ALTER COLUMN school_meal_id SET NOT NULL, ALTER COLUMN meal_type DROP NOT NULL;

-- 4. PK/unique mới theo school_meal_id.
ALTER TABLE menu_day_dishes           ADD CONSTRAINT menu_day_dishes_pkey PRIMARY KEY (menu_day_id, dish_id, school_meal_id);
ALTER TABLE menu_day_dish_ingredients ADD CONSTRAINT menu_day_dish_ingredients_pkey PRIMARY KEY (menu_day_id, dish_id, school_meal_id, ingredient_id);
ALTER TABLE menu_meal_seasonings      ADD CONSTRAINT menu_meal_seasonings_pkey PRIMARY KEY (menu_day_id, school_meal_id, ingredient_entry_id);
ALTER TABLE meal_allocation_drafts    ADD CONSTRAINT meal_allocation_drafts_pkey PRIMARY KEY (school_id, meal_date, school_meal_id);
ALTER TABLE daily_meal_portions       ADD CONSTRAINT daily_meal_portions_class_id_meal_date_school_meal_id_key UNIQUE (class_id, meal_date, school_meal_id);
ALTER TABLE menu_meal_portion_groups  ADD CONSTRAINT uq_portion_group_meal UNIQUE (id, menu_day_id, school_meal_id);
ALTER TABLE menu_meal_portion_groups  ADD CONSTRAINT uq_portion_group_name UNIQUE (menu_day_id, school_meal_id, name);
ALTER TABLE menu_meal_seasoning_lots  ADD CONSTRAINT uq_menu_meal_seasoning_lot UNIQUE (menu_day_id, school_meal_id, ingredient_entry_id, ingredient_lot_id);
CREATE UNIQUE INDEX cooking_batch_groups_id_menu_day_id_school_meal_id_key ON cooking_batch_groups (id, menu_day_id, school_meal_id);
CREATE UNIQUE INDEX cooking_batches_id_menu_day_id_school_meal_id_key ON cooking_batches (id, menu_day_id, school_meal_id);
CREATE UNIQUE INDEX uq_menu_meal_default_group ON menu_meal_portion_groups (menu_day_id, school_meal_id) WHERE is_default;

-- 5. FK composite mới (cùng hành vi ON DELETE như cũ).
ALTER TABLE cooking_batch_dishes ADD CONSTRAINT cooking_batch_dishes_cooking_batch_id_menu_day_id_school_m_fkey
  FOREIGN KEY (cooking_batch_id, menu_day_id, school_meal_id) REFERENCES cooking_batches (id, menu_day_id, school_meal_id) ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE cooking_batch_dishes ADD CONSTRAINT cooking_batch_dishes_menu_day_id_dish_id_school_meal_id_fkey
  FOREIGN KEY (menu_day_id, dish_id, school_meal_id) REFERENCES menu_day_dishes (menu_day_id, dish_id, school_meal_id) ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE cooking_batch_menu_dishes ADD CONSTRAINT cooking_batch_menu_dishes_menu_day_id_dish_id_school_meal__fkey
  FOREIGN KEY (menu_day_id, dish_id, school_meal_id) REFERENCES menu_day_dishes (menu_day_id, dish_id, school_meal_id) ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE cooking_batches ADD CONSTRAINT fk_cooking_batch_group
  FOREIGN KEY (batch_group_id, menu_day_id, school_meal_id) REFERENCES cooking_batch_groups (id, menu_day_id, school_meal_id) ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE cooking_batches ADD CONSTRAINT fk_cooking_batch_menu_dish_meal
  FOREIGN KEY (menu_day_id, dish_id, school_meal_id) REFERENCES menu_day_dishes (menu_day_id, dish_id, school_meal_id) ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE menu_day_dish_ingredients ADD CONSTRAINT fk_menu_dish_ingredient_menu_dish
  FOREIGN KEY (menu_day_id, dish_id, school_meal_id) REFERENCES menu_day_dishes (menu_day_id, dish_id, school_meal_id) ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE menu_meal_portion_group_dishes ADD CONSTRAINT fk_portion_group_dish_group
  FOREIGN KEY (portion_group_id, menu_day_id, school_meal_id) REFERENCES menu_meal_portion_groups (id, menu_day_id, school_meal_id) ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE menu_meal_portion_group_dishes ADD CONSTRAINT fk_portion_group_dish_menu
  FOREIGN KEY (menu_day_id, dish_id, school_meal_id) REFERENCES menu_day_dishes (menu_day_id, dish_id, school_meal_id) ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE menu_meal_seasoning_lots ADD CONSTRAINT fk_menu_meal_seasoning_lot_standard
  FOREIGN KEY (menu_day_id, school_meal_id, ingredient_entry_id) REFERENCES menu_meal_seasonings (menu_day_id, school_meal_id, ingredient_entry_id) ON DELETE RESTRICT ON UPDATE NO ACTION;

-- 6. Index truy vấn theo bữa.
CREATE INDEX idx_cooking_batch_groups_meal           ON cooking_batch_groups (menu_day_id, school_meal_id, created_at);
CREATE INDEX idx_cooking_batch_menu_dishes_menu_meal ON cooking_batch_menu_dishes (menu_day_id, school_meal_id);
CREATE INDEX idx_cooking_batches_meal_state          ON cooking_batches (menu_day_id, school_meal_id, status);
CREATE INDEX idx_cooking_batches_school_date_meal    ON cooking_batches (school_id, service_date, school_meal_id);
CREATE INDEX idx_dmp_class_date_meal                 ON daily_meal_portions (class_id, meal_date, school_meal_id);
CREATE INDEX idx_menu_day_dishes_meal                ON menu_day_dishes (menu_day_id, school_meal_id);
CREATE INDEX idx_portion_group_dish_meal             ON menu_meal_portion_group_dishes (menu_day_id, school_meal_id, dish_id);

-- 7. meal_type, khi có giá trị, phải khớp mã của bữa (bảo vệ dữ liệu hai cột trong giai đoạn chuyển tiếp)
--    được bảo đảm ở tầng ứng dụng (helper ghi chung). Không thêm trigger để tránh đổi hành vi ghi.

COMMIT;
