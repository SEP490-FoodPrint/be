-- Mốc thời gian quy trình của trường và cảnh báo (specs/school-time-windows, Key Entities).
-- Expand-only: thêm kiểu enum, 5 bảng mới và một cột cho NULL trên schools. Không UPDATE/DELETE dữ liệu, không seed.
-- Enum tạo mới bằng CREATE TYPE nên dùng được ngay trong cùng transaction (chỉ ALTER TYPE ... ADD VALUE
-- mới phải tách migration riêng như 20261207000100_supply_round_sample_planning_enums).
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- CreateEnum
CREATE TYPE "foodprint"."school_process" AS ENUM ('MENU_SUBMISSION', 'SUPPLY_REQUEST_BATCH_1', 'DELIVERY_RECEIPT_BATCH_1', 'MEAL_ATTENDANCE', 'SUPPLY_REQUEST_BATCH_2', 'DELIVERY_RECEIPT_BATCH_2', 'LUNCH', 'AFTERNOON_MEAL');

-- AlterTable
ALTER TABLE "foodprint"."schools" ADD COLUMN     "dry_stock_min_shelf_days" SMALLINT;

-- CreateTable
CREATE TABLE "foodprint"."school_process_windows" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "school_id" UUID NOT NULL,
    "process" "foodprint"."school_process" NOT NULL,
    "day_of_week" SMALLINT,
    "time_of_day" TIME(6) NOT NULL,
    "updated_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "school_process_windows_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "foodprint"."process_reminder_rules" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "process" "foodprint"."school_process" NOT NULL,
    "minutes_before" INTEGER NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "process_reminder_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "foodprint"."process_reminder_roles" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "process" "foodprint"."school_process" NOT NULL,
    "role_code" VARCHAR(60) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "process_reminder_roles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "foodprint"."process_reminder_dispatches" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "school_id" UUID NOT NULL,
    "process" "foodprint"."school_process" NOT NULL,
    "occurrence_date" DATE NOT NULL,
    "minutes_before" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "process_reminder_dispatches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "foodprint"."lot_expiry_alert_dispatches" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "ingredient_lot_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lot_expiry_alert_dispatches_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "uq_school_process_windows_school_process" ON "foodprint"."school_process_windows"("school_id", "process");

-- CreateIndex
CREATE UNIQUE INDEX "uq_process_reminder_rules_process_minutes" ON "foodprint"."process_reminder_rules"("process", "minutes_before");

-- CreateIndex
CREATE INDEX "idx_process_reminder_roles_role_code" ON "foodprint"."process_reminder_roles"("role_code");

-- CreateIndex
CREATE UNIQUE INDEX "uq_process_reminder_roles_process_role" ON "foodprint"."process_reminder_roles"("process", "role_code");

-- CreateIndex
CREATE UNIQUE INDEX "uq_process_reminder_dispatches_occurrence" ON "foodprint"."process_reminder_dispatches"("school_id", "process", "occurrence_date", "minutes_before");

-- CreateIndex
CREATE UNIQUE INDEX "uq_lot_expiry_alert_dispatches_lot" ON "foodprint"."lot_expiry_alert_dispatches"("ingredient_lot_id");

-- AddForeignKey
ALTER TABLE "foodprint"."school_process_windows" ADD CONSTRAINT "school_process_windows_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "foodprint"."schools"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "foodprint"."school_process_windows" ADD CONSTRAINT "school_process_windows_updated_by_user_id_fkey" FOREIGN KEY ("updated_by_user_id") REFERENCES "foodprint"."users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "foodprint"."process_reminder_roles" ADD CONSTRAINT "process_reminder_roles_role_code_fkey" FOREIGN KEY ("role_code") REFERENCES "foodprint"."roles"("code") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "foodprint"."process_reminder_dispatches" ADD CONSTRAINT "process_reminder_dispatches_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "foodprint"."schools"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "foodprint"."lot_expiry_alert_dispatches" ADD CONSTRAINT "lot_expiry_alert_dispatches_ingredient_lot_id_fkey" FOREIGN KEY ("ingredient_lot_id") REFERENCES "foodprint"."ingredient_lots"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;


-- Mốc chỉ dùng cho 6 quy trình; giờ ăn trưa/bữa xế dùng schools.lunch_time/afternoon_meal_time.
ALTER TABLE "foodprint"."school_process_windows"
  ADD CONSTRAINT "school_process_windows_process_check"
    CHECK ("process" NOT IN ('LUNCH', 'AFTERNOON_MEAL')),
  -- Thực đơn: thứ (1 = Thứ Hai … 7 = Chủ nhật) + giờ; các quy trình khác chỉ có giờ.
  ADD CONSTRAINT "school_process_windows_day_of_week_required_check"
    CHECK (("process" = 'MENU_SUBMISSION') = ("day_of_week" IS NOT NULL)),
  ADD CONSTRAINT "school_process_windows_day_of_week_check"
    CHECK ("day_of_week" IS NULL OR "day_of_week" BETWEEN 1 AND 7);

-- Cảnh báo trước mốc tối đa 7 ngày (10080 phút).
ALTER TABLE "foodprint"."process_reminder_rules"
  ADD CONSTRAINT "process_reminder_rules_minutes_before_check"
    CHECK ("minutes_before" BETWEEN 1 AND 10080);
ALTER TABLE "foodprint"."process_reminder_dispatches"
  ADD CONSTRAINT "process_reminder_dispatches_minutes_before_check"
    CHECK ("minutes_before" BETWEEN 1 AND 10080);

-- Người nhận cảnh báo nhận hàng là nhà cung cấp, cố định trong code.
ALTER TABLE "foodprint"."process_reminder_roles"
  ADD CONSTRAINT "process_reminder_roles_process_check"
    CHECK ("process" NOT IN ('DELIVERY_RECEIPT_BATCH_1', 'DELIVERY_RECEIPT_BATCH_2'));

-- NULL = mặc định 7 ngày trong code.
ALTER TABLE "foodprint"."schools"
  ADD CONSTRAINT "schools_dry_stock_min_shelf_days_check"
    CHECK ("dry_stock_min_shelf_days" IS NULL OR "dry_stock_min_shelf_days" BETWEEN 1 AND 365);

COMMIT;
