-- specs/foodprint-updates (mục 9): chuẩn hóa điều chỉnh 4 quy trình niêm phong blockchain (hạn 2 ngày)
-- 1. Giao hàng NCC (DELIVERY_DECLARATION): nhân viên gửi -> Admin NCC duyệt; Admin NCC tự sửa -> tự duyệt.
-- 2. Duyệt hàng / Kiểm nhận (DELIVERY_INSPECTION): đổi quyết định Đạt <-> Không đạt và ảnh/ghi chú -> BGH duyệt.
-- 3. Lưu mẫu (RETAINED_SAMPLE): sửa bản ghi mẫu lưu đang STORED (đổi tủ/ngăn/số lượng/ảnh/giờ lấy) -> BGH duyệt.
-- 4. Phân bổ (MEAL_DISTRIBUTION): sửa phân bổ suất giữa các lớp -> BGH duyệt.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '15s';

-- Cho phép tạo phiên bản mới cho RETAINED_SAMPLE (STORED) và DELIVERY_DECLARATION (DECLARED).
DROP INDEX IF EXISTS "foodprint"."uq_blockchain_proofs_sample_event";

ALTER TABLE "foodprint"."blockchain_proofs"
  DROP CONSTRAINT IF EXISTS "chk_blockchain_proofs_event",
  ADD CONSTRAINT "chk_blockchain_proofs_event" CHECK (
    (entity_type = 'REGISTRATION' AND event_type IN ('SUBMITTED', 'APPROVED'))
    OR (entity_type = 'DELIVERY_DECLARATION' AND event_type = 'DECLARED' AND version >= 1)
    OR (entity_type = 'DELIVERY_INSPECTION' AND event_type = 'INSPECTED' AND version >= 1)
    OR (entity_type = 'COOKING_BATCH' AND event_type = 'COMPLETED' AND version >= 1)
    OR (entity_type = 'RETAINED_SAMPLE' AND (
      (event_type = 'STORED' AND version >= 1) OR (event_type = 'DISPOSED' AND version >= 2)
    ))
    OR (entity_type = 'MEAL_DISTRIBUTION' AND event_type = 'DISTRIBUTED' AND version >= 1)
  );

-- Mở rộng record_corrections cho 4 quy trình (giữ COOKING_BATCH trong CHECK để tương thích bản ghi lịch sử nếu có).
ALTER TABLE "foodprint"."record_corrections"
  ALTER COLUMN "school_id" DROP NOT NULL,
  ADD COLUMN "supplier_id" uuid,
  ADD COLUMN "retained_food_sample_id" uuid,
  ADD COLUMN "subject_date" date,
  ADD COLUMN "meal_type" varchar(30);

ALTER TABLE "foodprint"."record_corrections"
  ADD CONSTRAINT "fk_record_corrections_supplier"
    FOREIGN KEY ("supplier_id") REFERENCES "foodprint"."suppliers" ("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  ADD CONSTRAINT "fk_record_corrections_retained_food_sample"
    FOREIGN KEY ("retained_food_sample_id") REFERENCES "foodprint"."retained_food_samples" ("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "foodprint"."record_corrections"
  DROP CONSTRAINT IF EXISTS "ck_record_corrections_kind",
  DROP CONSTRAINT IF EXISTS "ck_record_corrections_subject",
  DROP CONSTRAINT IF EXISTS "ck_record_corrections_four_eyes";

ALTER TABLE "foodprint"."record_corrections"
  ADD CONSTRAINT "ck_record_corrections_kind"
    CHECK ("kind" IN ('DELIVERY_DECLARATION', 'DELIVERY_INSPECTION', 'RETAINED_SAMPLE', 'MEAL_DISTRIBUTION', 'COOKING_BATCH')),
  ADD CONSTRAINT "ck_record_corrections_subject" CHECK (
    ("kind" = 'DELIVERY_DECLARATION' AND "supplier_id" IS NOT NULL AND "delivery_id" IS NOT NULL AND "school_id" IS NULL AND "cooking_batch_id" IS NULL AND "retained_food_sample_id" IS NULL AND "subject_date" IS NULL AND "meal_type" IS NULL)
    OR ("kind" = 'DELIVERY_INSPECTION' AND "school_id" IS NOT NULL AND "delivery_id" IS NOT NULL AND "supplier_id" IS NULL AND "cooking_batch_id" IS NULL AND "retained_food_sample_id" IS NULL AND "subject_date" IS NULL AND "meal_type" IS NULL)
    OR ("kind" = 'RETAINED_SAMPLE' AND "school_id" IS NOT NULL AND "retained_food_sample_id" IS NOT NULL AND "supplier_id" IS NULL AND "delivery_id" IS NULL AND "cooking_batch_id" IS NULL AND "subject_date" IS NULL AND "meal_type" IS NULL)
    OR ("kind" = 'MEAL_DISTRIBUTION' AND "school_id" IS NOT NULL AND "subject_date" IS NOT NULL AND "meal_type" IS NOT NULL AND "supplier_id" IS NULL AND "delivery_id" IS NULL AND "cooking_batch_id" IS NULL AND "retained_food_sample_id" IS NULL)
    OR ("kind" = 'COOKING_BATCH' AND "school_id" IS NOT NULL AND "cooking_batch_id" IS NOT NULL AND "supplier_id" IS NULL AND "delivery_id" IS NULL AND "retained_food_sample_id" IS NULL AND "subject_date" IS NULL AND "meal_type" IS NULL)
  ),
  ADD CONSTRAINT "ck_record_corrections_four_eyes"
    CHECK ("decided_by_user_id" IS NULL OR "kind" = 'DELIVERY_DECLARATION' OR "decided_by_user_id" <> "requested_by_user_id");

DROP INDEX IF EXISTS "foodprint"."uq_record_corrections_pending_delivery";

CREATE UNIQUE INDEX "uq_record_corrections_pending_delivery_kind"
  ON "foodprint"."record_corrections" ("delivery_id", "kind")
  WHERE "status" = 'PENDING' AND "delivery_id" IS NOT NULL;

CREATE UNIQUE INDEX "uq_record_corrections_pending_sample"
  ON "foodprint"."record_corrections" ("retained_food_sample_id")
  WHERE "status" = 'PENDING' AND "retained_food_sample_id" IS NOT NULL;

CREATE UNIQUE INDEX "uq_record_corrections_pending_distribution"
  ON "foodprint"."record_corrections" ("school_id", "subject_date", "meal_type")
  WHERE "status" = 'PENDING' AND "kind" = 'MEAL_DISTRIBUTION';

CREATE INDEX "idx_record_corrections_supplier"
  ON "foodprint"."record_corrections" ("supplier_id", "status", "requested_at" DESC);

CREATE INDEX "idx_record_corrections_sample"
  ON "foodprint"."record_corrections" ("retained_food_sample_id");

-- Quyền yêu cầu & duyệt điều chỉnh khai báo giao hàng phía nhà cung cấp.
INSERT INTO foodprint.permissions (code, name, module, action, description)
VALUES
  ('supplier_delivery_correction.request', 'Gửi yêu cầu điều chỉnh khai báo giao hàng', 'record_correction', 'request',
   'Gửi yêu cầu sửa thông tin khai báo giao hàng khi chuyến đang ở trạng thái Đang giao hàng.'),
  ('supplier_delivery_correction.approve', 'Duyệt điều chỉnh khai báo giao hàng NCC', 'record_correction', 'approve',
   'Quản trị viên NCC duyệt yêu cầu sửa khai báo giao hàng đang giao hoặc tự sửa thông tin khai báo giao hàng.')
ON CONFLICT (code) DO NOTHING;

INSERT INTO foodprint.role_permissions (role_id, permission_id)
SELECT role.id, permission.id
FROM foodprint.roles role
JOIN foodprint.permissions permission
  ON permission.code IN ('supplier_delivery_correction.request', 'supplier_delivery_correction.approve')
WHERE role.code = 'INGREDIENT_SUPPLIER_ADMIN'
ON CONFLICT DO NOTHING;

INSERT INTO foodprint.role_permissions (role_id, permission_id)
SELECT role.id, permission.id
FROM foodprint.roles role
JOIN foodprint.permissions permission
  ON permission.code = 'supplier_delivery_correction.request'
WHERE role.code = 'INGREDIENT_SUPPLIER_STAFF'
ON CONFLICT DO NOTHING;

COMMIT;
