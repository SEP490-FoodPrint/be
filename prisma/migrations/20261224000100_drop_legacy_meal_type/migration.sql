-- TASK-19 Đợt 1, PR8 "bước 4": bỏ hẳn nguồn bữa cứng.
-- Mọi bữa đi qua school_meals / school_meal_id; giờ bữa ở school_meals.serving_start/serving_end.
-- Không dùng CASCADE: còn object phụ thuộc thì migration phải lỗi.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';
SET LOCAL search_path TO foodprint, public;

-- 0. Tự kiểm tra trước khi xóa dữ liệu cột.
DO $$
DECLARE n bigint;
BEGIN
  -- Món có meal_type cũ nhưng chưa có dòng dish_school_meals → mất thông tin bữa.
  SELECT count(*) INTO n FROM dishes d
  WHERE d.meal_type IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM dish_school_meals dsm WHERE dsm.dish_id = d.id);
  IF n > 0 THEN RAISE EXCEPTION 'PR8: % món còn meal_type nhưng chưa có dish_school_meals', n; END IF;

  -- Giờ bữa nằm ở school_meals, không ở school_process_windows.
  SELECT count(*) INTO n FROM school_process_windows WHERE process::text IN ('LUNCH', 'AFTERNOON_MEAL');
  IF n > 0 THEN RAISE EXCEPTION 'PR8: % dòng school_process_windows còn LUNCH/AFTERNOON_MEAL', n; END IF;

  -- Dòng có cả hai cột phải khớp mã bữa.
  SELECT count(*) INTO n FROM menu_day_dishes x JOIN school_meals sm ON sm.id = x.school_meal_id
  WHERE x.meal_type IS NOT NULL AND x.meal_type::text <> sm.code;
  IF n > 0 THEN RAISE EXCEPTION 'PR8: % dòng menu_day_dishes lệch meal_type/school_meal_id', n; END IF;
END $$;

-- 1. Nhật ký nhắc việc cũ LUNCH/AFTERNOON_MEAL → MEAL gắn bữa LUNCH/AFTERNOON của trường.
--    Bản cũ trùng occurrence với bản MEAL đã có thì bỏ bản cũ.
DELETE FROM process_reminder_dispatches old
USING school_meals sm, process_reminder_dispatches cur
WHERE old.process::text IN ('LUNCH', 'AFTERNOON_MEAL')
  AND sm.school_id = old.school_id
  AND sm.code = CASE old.process::text WHEN 'LUNCH' THEN 'LUNCH' ELSE 'AFTERNOON' END
  AND cur.process = 'MEAL' AND cur.school_id = old.school_id AND cur.school_meal_id = sm.id
  AND cur.occurrence_date = old.occurrence_date AND cur.minutes_before = old.minutes_before;
ALTER TABLE process_reminder_dispatches DROP CONSTRAINT process_reminder_dispatches_school_meal_check;
UPDATE process_reminder_dispatches d
SET process = 'MEAL', school_meal_id = sm.id
FROM school_meals sm
WHERE d.process::text IN ('LUNCH', 'AFTERNOON_MEAL')
  AND sm.school_id = d.school_id
  AND sm.code = CASE d.process::text WHEN 'LUNCH' THEN 'LUNCH' ELSE 'AFTERNOON' END;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM process_reminder_dispatches WHERE process::text IN ('LUNCH', 'AFTERNOON_MEAL')) THEN
    RAISE EXCEPTION 'PR8: còn nhật ký LUNCH/AFTERNOON_MEAL không map được bữa';
  END IF;
END $$;

-- 2. Bỏ giá trị LUNCH/AFTERNOON_MEAL khỏi enum school_process (dựng lại type).
--    Mọi CHECK có hằng kiểu school_process phải bỏ trước rồi tạo lại.
ALTER TABLE process_reminder_rules  DROP CONSTRAINT process_reminder_rules_legacy_meal_check;
ALTER TABLE process_reminder_roles  DROP CONSTRAINT process_reminder_roles_legacy_meal_check;
ALTER TABLE process_reminder_roles  DROP CONSTRAINT process_reminder_roles_process_check;
ALTER TABLE school_process_windows  DROP CONSTRAINT school_process_windows_meal_check;
ALTER TABLE school_process_windows  DROP CONSTRAINT school_process_windows_process_check;
ALTER TABLE school_process_windows  DROP CONSTRAINT school_process_windows_day_of_week_required_check;
ALTER TYPE school_process RENAME TO school_process_old;
CREATE TYPE school_process AS ENUM (
  'MENU_SUBMISSION',
  'SUPPLY_REQUEST_BATCH_1',
  'DELIVERY_RECEIPT_BATCH_1',
  'MEAL_ATTENDANCE',
  'SUPPLY_REQUEST_BATCH_2',
  'DELIVERY_RECEIPT_BATCH_2',
  'MEAL'
);
ALTER TABLE school_process_windows      ALTER COLUMN process TYPE school_process USING process::text::school_process;
ALTER TABLE process_reminder_rules      ALTER COLUMN process TYPE school_process USING process::text::school_process;
ALTER TABLE process_reminder_roles      ALTER COLUMN process TYPE school_process USING process::text::school_process;
ALTER TABLE process_reminder_dispatches ALTER COLUMN process TYPE school_process USING process::text::school_process;
DROP TYPE school_process_old;
ALTER TABLE school_process_windows
  ADD CONSTRAINT school_process_windows_meal_check CHECK (process <> 'MEAL'),
  ADD CONSTRAINT school_process_windows_day_of_week_required_check
    CHECK ((process = 'MENU_SUBMISSION') = (day_of_week IS NOT NULL));
ALTER TABLE process_reminder_roles
  ADD CONSTRAINT process_reminder_roles_process_check
    CHECK (process NOT IN ('DELIVERY_RECEIPT_BATCH_1', 'DELIVERY_RECEIPT_BATCH_2'));
ALTER TABLE process_reminder_dispatches
  ADD CONSTRAINT process_reminder_dispatches_school_meal_check
    CHECK ((process = 'MEAL') = (school_meal_id IS NOT NULL));

-- 3. Bỏ cột meal_type ở 13 bảng và enum meal_type.
ALTER TABLE cooking_batch_groups           DROP COLUMN meal_type;
ALTER TABLE cooking_batches                DROP COLUMN meal_type;
ALTER TABLE cooking_batch_dishes           DROP COLUMN meal_type;
ALTER TABLE cooking_batch_menu_dishes      DROP COLUMN meal_type;
ALTER TABLE daily_meal_portions            DROP COLUMN meal_type;
ALTER TABLE meal_allocation_drafts         DROP COLUMN meal_type;
ALTER TABLE menu_day_dishes                DROP COLUMN meal_type;
ALTER TABLE menu_day_dish_ingredients      DROP COLUMN meal_type;
ALTER TABLE menu_meal_seasonings           DROP COLUMN meal_type;
ALTER TABLE menu_meal_seasoning_lots       DROP COLUMN meal_type;
ALTER TABLE menu_meal_portion_groups       DROP COLUMN meal_type;
ALTER TABLE menu_meal_portion_group_dishes DROP COLUMN meal_type;
ALTER TABLE supply_round_leftovers         DROP COLUMN meal_type;
DROP TYPE meal_type;

-- 4. Bỏ dishes.meal_type và enum dish_meal_type (thay bằng dish_school_meals).
ALTER TABLE dishes DROP COLUMN meal_type;
DROP TYPE dish_meal_type;

-- 5. Bỏ schools.lunch_time / afternoon_meal_time. Bữa mặc định của trường mới chưa có giờ;
--    BGH nhập ở màn Bữa ăn.
CREATE OR REPLACE FUNCTION school_meals_seed_defaults() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO foodprint.school_meals (school_id, code, name, sort_order)
  VALUES (NEW.id, 'LUNCH', 'Bữa trưa', 1),
         (NEW.id, 'AFTERNOON', 'Bữa xế', 2)
  ON CONFLICT (school_id, code) DO NOTHING;
  RETURN NEW;
END;
$$;
ALTER TABLE schools DROP CONSTRAINT chk_school_meal_times_distinct;
ALTER TABLE schools DROP COLUMN lunch_time;
ALTER TABLE schools DROP COLUMN afternoon_meal_time;

COMMIT;
