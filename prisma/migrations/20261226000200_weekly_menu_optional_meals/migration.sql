-- Lưu bữa tùy chọn cho cả tuần; hai khóa ngoại ghép giữ thực đơn và bữa cùng trường.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '15s';

CREATE TABLE "foodprint"."weekly_menu_optional_meals" (
  "weekly_menu_id" uuid NOT NULL,
  "school_meal_id" uuid NOT NULL,
  "school_id" uuid NOT NULL,
  "week_start_date" date NOT NULL,
  "created_at" timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT "weekly_menu_optional_meals_pkey" PRIMARY KEY ("weekly_menu_id", "school_meal_id"),
  CONSTRAINT "fk_weekly_menu_optional_meals_menu"
    FOREIGN KEY ("weekly_menu_id", "school_id", "week_start_date")
    REFERENCES "foodprint"."weekly_menus" ("id", "school_id", "week_start_date")
    ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "fk_weekly_menu_optional_meals_meal"
    FOREIGN KEY ("school_meal_id", "school_id")
    REFERENCES "foodprint"."school_meals" ("id", "school_id")
    ON DELETE RESTRICT ON UPDATE NO ACTION
);

CREATE INDEX "idx_weekly_menu_optional_meals_school_meal"
  ON "foodprint"."weekly_menu_optional_meals" ("school_meal_id");

COMMIT;
