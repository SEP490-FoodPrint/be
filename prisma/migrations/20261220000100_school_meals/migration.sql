-- TASK-19 Đợt 1, bước 1–2: bảng bữa ăn của trường + school_meal_id (nullable, backfill) ở các bảng đang dùng meal_type.
-- Chỉ thêm; meal_type, enum MealType/DishMealType và School.lunchTime/afternoonMealTime giữ nguyên tới bước 4.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';
SET LOCAL search_path TO foodprint, public;

CREATE TABLE school_meals (
  id            uuid         NOT NULL DEFAULT gen_random_uuid(),
  school_id     uuid         NOT NULL,
  code          varchar(40)  NOT NULL,
  name          varchar(100) NOT NULL,
  serving_start time(6),
  serving_end   time(6),
  cook_cutoff   time(6),
  sort_order    smallint     NOT NULL,
  is_active     boolean      NOT NULL DEFAULT true,
  created_at    timestamptz(6) NOT NULL DEFAULT now(),
  updated_at    timestamptz(6) NOT NULL DEFAULT now(),
  deleted_at    timestamptz(6),
  CONSTRAINT school_meals_pkey PRIMARY KEY (id),
  CONSTRAINT school_meals_school_id_fkey FOREIGN KEY (school_id) REFERENCES schools (id) ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT school_meals_code_check CHECK (code ~ '^[A-Z][A-Z0-9_]{1,39}$'),
  CONSTRAINT school_meals_name_check CHECK (btrim(name) <> ''),
  CONSTRAINT school_meals_sort_order_check CHECK (sort_order > 0),
  CONSTRAINT school_meals_serving_window_check CHECK (serving_start IS NULL OR serving_end IS NULL OR serving_start < serving_end),
  CONSTRAINT school_meals_cook_cutoff_check CHECK (cook_cutoff IS NULL OR serving_start IS NULL OR cook_cutoff <= serving_start)
);
-- Mã bữa cố định vĩnh viễn trong trường (kể cả bữa đã xóa mềm): bằng chứng blockchain tham chiếu theo mã.
CREATE UNIQUE INDEX uq_school_meals_school_code ON school_meals (school_id, code);
CREATE INDEX idx_school_meals_school_active ON school_meals (school_id, sort_order) WHERE deleted_at IS NULL;
COMMENT ON TABLE school_meals IS 'TASK-19: bữa ăn do BGH cấu hình. LUNCH/AFTERNOON là hai bữa mặc định, giữ mã vĩnh viễn.';

-- Seed hai bữa mặc định cho mọi trường từ giờ đang có.
INSERT INTO school_meals (school_id, code, name, serving_start, sort_order)
SELECT s.id, m.code, m.name, CASE m.code WHEN 'LUNCH' THEN s.lunch_time ELSE s.afternoon_meal_time END, m.sort_order
FROM schools s
CROSS JOIN (VALUES ('LUNCH', 'Bữa trưa', 1), ('AFTERNOON', 'Bữa xế', 2)) AS m(code, name, sort_order);

-- Trường mới tự có hai bữa mặc định.
CREATE FUNCTION school_meals_seed_defaults() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO foodprint.school_meals (school_id, code, name, serving_start, sort_order)
  VALUES (NEW.id, 'LUNCH', 'Bữa trưa', NEW.lunch_time, 1),
         (NEW.id, 'AFTERNOON', 'Bữa xế', NEW.afternoon_meal_time, 2)
  ON CONFLICT (school_id, code) DO NOTHING;
  RETURN NEW;
END;
$$;
CREATE TRIGGER school_meals_seed_defaults AFTER INSERT ON schools
FOR EACH ROW EXECUTE FUNCTION school_meals_seed_defaults();

-- Quyền cấu hình bữa: chỉ Ban giám hiệu (quyết định 6).
INSERT INTO permissions (code, name, module, action, description)
VALUES ('school_meal.manage', 'Cấu hình bữa ăn của trường', 'school_meal', 'manage',
        'Thêm, sửa, ẩn bữa ăn và khung giờ phát của trường.')
ON CONFLICT (code) DO NOTHING;
INSERT INTO role_permissions (role_id, permission_id)
SELECT role.id, permission.id
FROM roles role
JOIN permissions permission ON permission.code = 'school_meal.manage'
WHERE role.code = 'SCHOOL_MANAGEMENT_BOARD'
ON CONFLICT DO NOTHING;

-- school_meal_id nullable + backfill theo (trường, mã = meal_type).
ALTER TABLE cooking_batch_groups           ADD COLUMN school_meal_id uuid;
ALTER TABLE cooking_batches                ADD COLUMN school_meal_id uuid;
ALTER TABLE meal_allocation_drafts         ADD COLUMN school_meal_id uuid;
ALTER TABLE daily_meal_portions            ADD COLUMN school_meal_id uuid;
ALTER TABLE menu_day_dishes                ADD COLUMN school_meal_id uuid;
ALTER TABLE menu_day_dish_ingredients      ADD COLUMN school_meal_id uuid;
ALTER TABLE menu_meal_seasonings           ADD COLUMN school_meal_id uuid;
ALTER TABLE menu_meal_seasoning_lots       ADD COLUMN school_meal_id uuid;
ALTER TABLE menu_meal_portion_groups       ADD COLUMN school_meal_id uuid;
ALTER TABLE menu_meal_portion_group_dishes ADD COLUMN school_meal_id uuid;
ALTER TABLE cooking_batch_dishes           ADD COLUMN school_meal_id uuid;
ALTER TABLE cooking_batch_menu_dishes      ADD COLUMN school_meal_id uuid;
ALTER TABLE supply_round_leftovers         ADD COLUMN school_meal_id uuid;

UPDATE cooking_batch_groups t SET school_meal_id = sm.id
FROM school_meals sm WHERE sm.school_id = t.school_id AND sm.code = t.meal_type::text;
UPDATE cooking_batches t SET school_meal_id = sm.id
FROM school_meals sm WHERE sm.school_id = t.school_id AND sm.code = t.meal_type::text;
UPDATE meal_allocation_drafts t SET school_meal_id = sm.id
FROM school_meals sm WHERE sm.school_id = t.school_id AND sm.code = t.meal_type::text;
UPDATE daily_meal_portions t SET school_meal_id = sm.id
FROM classes c JOIN school_meals sm ON sm.school_id = c.school_id
WHERE c.id = t.class_id AND sm.code = t.meal_type::text;

-- Bảng gắn với ngày thực đơn: menu_days → weekly_menus.school_id.
CREATE TEMP TABLE tmp_menu_day_school ON COMMIT DROP AS
SELECT d.id AS menu_day_id, w.school_id FROM menu_days d JOIN weekly_menus w ON w.id = d.weekly_menu_id;
CREATE INDEX ON tmp_menu_day_school (menu_day_id);

UPDATE menu_day_dishes t SET school_meal_id = sm.id
FROM tmp_menu_day_school x JOIN school_meals sm ON sm.school_id = x.school_id
WHERE x.menu_day_id = t.menu_day_id AND sm.code = t.meal_type::text;
UPDATE menu_day_dish_ingredients t SET school_meal_id = sm.id
FROM tmp_menu_day_school x JOIN school_meals sm ON sm.school_id = x.school_id
WHERE x.menu_day_id = t.menu_day_id AND sm.code = t.meal_type::text;
UPDATE menu_meal_seasonings t SET school_meal_id = sm.id
FROM tmp_menu_day_school x JOIN school_meals sm ON sm.school_id = x.school_id
WHERE x.menu_day_id = t.menu_day_id AND sm.code = t.meal_type::text;
UPDATE menu_meal_seasoning_lots t SET school_meal_id = sm.id
FROM tmp_menu_day_school x JOIN school_meals sm ON sm.school_id = x.school_id
WHERE x.menu_day_id = t.menu_day_id AND sm.code = t.meal_type::text;
UPDATE menu_meal_portion_groups t SET school_meal_id = sm.id
FROM tmp_menu_day_school x JOIN school_meals sm ON sm.school_id = x.school_id
WHERE x.menu_day_id = t.menu_day_id AND sm.code = t.meal_type::text;
UPDATE menu_meal_portion_group_dishes t SET school_meal_id = sm.id
FROM tmp_menu_day_school x JOIN school_meals sm ON sm.school_id = x.school_id
WHERE x.menu_day_id = t.menu_day_id AND sm.code = t.meal_type::text;
UPDATE cooking_batch_dishes t SET school_meal_id = sm.id
FROM tmp_menu_day_school x JOIN school_meals sm ON sm.school_id = x.school_id
WHERE x.menu_day_id = t.menu_day_id AND sm.code = t.meal_type::text;
UPDATE cooking_batch_menu_dishes t SET school_meal_id = sm.id
FROM tmp_menu_day_school x JOIN school_meals sm ON sm.school_id = x.school_id
WHERE x.menu_day_id = t.menu_day_id AND sm.code = t.meal_type::text;
UPDATE supply_round_leftovers t SET school_meal_id = sm.id
FROM tmp_menu_day_school x JOIN school_meals sm ON sm.school_id = x.school_id
WHERE x.menu_day_id = t.menu_day_id AND sm.code = t.meal_type::text;

-- cooking_batch_dishes có constraint trigger deferred (một món/mẻ): chạy ngay các sự kiện đang chờ
-- của lệnh UPDATE ở trên, nếu không ALTER TABLE phía dưới báo "pending trigger events".
SET CONSTRAINTS ALL IMMEDIATE;

-- Dừng nếu còn dòng có meal_type mà chưa gán được bữa (không để dữ liệu lệch).
DO $$
DECLARE r record; missing bigint;
BEGIN
  FOR r IN SELECT unnest(ARRAY['cooking_batch_groups','cooking_batches','meal_allocation_drafts','daily_meal_portions',
    'menu_day_dishes','menu_day_dish_ingredients','menu_meal_seasonings','menu_meal_seasoning_lots',
    'menu_meal_portion_groups','menu_meal_portion_group_dishes','cooking_batch_dishes','cooking_batch_menu_dishes',
    'supply_round_leftovers']) AS tbl
  LOOP
    EXECUTE format('SELECT count(*) FROM foodprint.%I WHERE meal_type IS NOT NULL AND school_meal_id IS NULL', r.tbl) INTO missing;
    IF missing > 0 THEN
      RAISE EXCEPTION 'Backfill school_meal_id thiếu % dòng ở bảng %', missing, r.tbl;
    END IF;
  END LOOP;
END $$;

ALTER TABLE cooking_batch_groups           ADD CONSTRAINT cooking_batch_groups_school_meal_id_fkey           FOREIGN KEY (school_meal_id) REFERENCES school_meals (id) ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE cooking_batches                ADD CONSTRAINT cooking_batches_school_meal_id_fkey                FOREIGN KEY (school_meal_id) REFERENCES school_meals (id) ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE meal_allocation_drafts         ADD CONSTRAINT meal_allocation_drafts_school_meal_id_fkey         FOREIGN KEY (school_meal_id) REFERENCES school_meals (id) ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE daily_meal_portions            ADD CONSTRAINT daily_meal_portions_school_meal_id_fkey            FOREIGN KEY (school_meal_id) REFERENCES school_meals (id) ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE menu_day_dishes                ADD CONSTRAINT menu_day_dishes_school_meal_id_fkey                FOREIGN KEY (school_meal_id) REFERENCES school_meals (id) ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE menu_day_dish_ingredients      ADD CONSTRAINT menu_day_dish_ingredients_school_meal_id_fkey      FOREIGN KEY (school_meal_id) REFERENCES school_meals (id) ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE menu_meal_seasonings           ADD CONSTRAINT menu_meal_seasonings_school_meal_id_fkey           FOREIGN KEY (school_meal_id) REFERENCES school_meals (id) ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE menu_meal_seasoning_lots       ADD CONSTRAINT menu_meal_seasoning_lots_school_meal_id_fkey       FOREIGN KEY (school_meal_id) REFERENCES school_meals (id) ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE menu_meal_portion_groups       ADD CONSTRAINT menu_meal_portion_groups_school_meal_id_fkey       FOREIGN KEY (school_meal_id) REFERENCES school_meals (id) ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE menu_meal_portion_group_dishes ADD CONSTRAINT menu_meal_portion_group_dishes_school_meal_id_fkey FOREIGN KEY (school_meal_id) REFERENCES school_meals (id) ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE cooking_batch_dishes           ADD CONSTRAINT cooking_batch_dishes_school_meal_id_fkey           FOREIGN KEY (school_meal_id) REFERENCES school_meals (id) ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE cooking_batch_menu_dishes      ADD CONSTRAINT cooking_batch_menu_dishes_school_meal_id_fkey      FOREIGN KEY (school_meal_id) REFERENCES school_meals (id) ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE supply_round_leftovers         ADD CONSTRAINT supply_round_leftovers_school_meal_id_fkey         FOREIGN KEY (school_meal_id) REFERENCES school_meals (id) ON DELETE RESTRICT ON UPDATE NO ACTION;

CREATE INDEX idx_cooking_batch_groups_school_meal           ON cooking_batch_groups (school_meal_id);
CREATE INDEX idx_cooking_batches_school_meal                ON cooking_batches (school_meal_id);
CREATE INDEX idx_meal_allocation_drafts_school_meal         ON meal_allocation_drafts (school_meal_id);
CREATE INDEX idx_daily_meal_portions_school_meal            ON daily_meal_portions (school_meal_id);
CREATE INDEX idx_menu_day_dishes_school_meal                ON menu_day_dishes (school_meal_id);
CREATE INDEX idx_menu_day_dish_ingredients_school_meal      ON menu_day_dish_ingredients (school_meal_id);
CREATE INDEX idx_menu_meal_seasonings_school_meal           ON menu_meal_seasonings (school_meal_id);
CREATE INDEX idx_menu_meal_seasoning_lots_school_meal       ON menu_meal_seasoning_lots (school_meal_id);
CREATE INDEX idx_menu_meal_portion_groups_school_meal       ON menu_meal_portion_groups (school_meal_id);
CREATE INDEX idx_menu_meal_portion_group_dishes_school_meal ON menu_meal_portion_group_dishes (school_meal_id);
CREATE INDEX idx_cooking_batch_dishes_school_meal           ON cooking_batch_dishes (school_meal_id);
CREATE INDEX idx_cooking_batch_menu_dishes_school_meal      ON cooking_batch_menu_dishes (school_meal_id);
CREATE INDEX idx_supply_round_leftovers_school_meal         ON supply_round_leftovers (school_meal_id);

COMMIT;
