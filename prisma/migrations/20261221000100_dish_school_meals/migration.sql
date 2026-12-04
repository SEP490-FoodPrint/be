-- TASK-19 Đợt 1, PR4 (plan C7): món ăn gắn với bữa của trường qua bảng nối dish_school_meals.
-- dishes.meal_type: LUNCH → 1 dòng, AFTERNOON → 1 dòng, BOTH → 2 dòng, NULL → không có dòng.
-- Chỉ thêm; dishes.meal_type và enum DishMealType giữ nguyên tới bước 4.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';
SET LOCAL search_path TO foodprint, public;

-- Khóa phụ để bảng nối bảo đảm món và bữa cùng một trường.
CREATE UNIQUE INDEX uq_school_meals_id_school ON school_meals (id, school_id);

CREATE TABLE dish_school_meals (
  dish_id        uuid        NOT NULL,
  school_meal_id uuid        NOT NULL,
  school_id      uuid        NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT dish_school_meals_pkey PRIMARY KEY (dish_id, school_meal_id),
  CONSTRAINT dish_school_meals_dish_fkey FOREIGN KEY (dish_id, school_id)
    REFERENCES dishes (id, school_id) ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT dish_school_meals_school_meal_fkey FOREIGN KEY (school_meal_id, school_id)
    REFERENCES school_meals (id, school_id) ON DELETE RESTRICT ON UPDATE NO ACTION
);

CREATE INDEX idx_dish_school_meals_school_meal ON dish_school_meals (school_meal_id);

INSERT INTO dish_school_meals (dish_id, school_meal_id, school_id)
SELECT d.id, sm.id, d.school_id
FROM dishes d
JOIN school_meals sm
  ON sm.school_id = d.school_id
 AND (sm.code = d.meal_type::text OR (d.meal_type = 'BOTH' AND sm.code IN ('LUNCH', 'AFTERNOON')));

DO $$
DECLARE
  missing bigint;
BEGIN
  SELECT count(*) INTO missing
  FROM dishes d
  WHERE d.meal_type IS NOT NULL
    AND (SELECT count(*) FROM dish_school_meals x WHERE x.dish_id = d.id)
        <> CASE WHEN d.meal_type = 'BOTH' THEN 2 ELSE 1 END;
  IF missing > 0 THEN
    RAISE EXCEPTION 'dish_school_meals backfill thiếu % món', missing;
  END IF;
END $$;

COMMIT;
