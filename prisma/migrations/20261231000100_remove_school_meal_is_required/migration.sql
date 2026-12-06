-- TASK-25: bỏ phân loại bữa bắt buộc/tùy chọn. Điền sẵn bữa đã chọn cho thực đơn cũ rồi xoá cột is_required.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- 1. Mọi thực đơn: chọn các bữa đã có món hoặc gia vị.
INSERT INTO "foodprint"."weekly_menu_optional_meals" ("weekly_menu_id", "school_meal_id", "school_id", "week_start_date")
SELECT DISTINCT wm."id", used."school_meal_id", wm."school_id", wm."week_start_date"
FROM "foodprint"."weekly_menus" wm
JOIN "foodprint"."menu_days" md ON md."weekly_menu_id" = wm."id"
JOIN (
  SELECT "menu_day_id", "school_meal_id" FROM "foodprint"."menu_day_dishes"
  UNION
  SELECT "menu_day_id", "school_meal_id" FROM "foodprint"."menu_meal_seasonings"
) used ON used."menu_day_id" = md."id"
ON CONFLICT DO NOTHING;

-- 2. Thực đơn của tuần chưa kết thúc: chọn thêm các bữa từng là bắt buộc, đang hoạt động.
INSERT INTO "foodprint"."weekly_menu_optional_meals" ("weekly_menu_id", "school_meal_id", "school_id", "week_start_date")
SELECT wm."id", sm."id", wm."school_id", wm."week_start_date"
FROM "foodprint"."weekly_menus" wm
JOIN "foodprint"."school_meals" sm ON sm."school_id" = wm."school_id"
WHERE sm."is_required" = true
  AND sm."is_active" = true
  AND sm."deleted_at" IS NULL
  AND wm."week_start_date" + 6 >= (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
ON CONFLICT DO NOTHING;

ALTER TABLE "foodprint"."school_meals" DROP COLUMN "is_required";

COMMIT;
