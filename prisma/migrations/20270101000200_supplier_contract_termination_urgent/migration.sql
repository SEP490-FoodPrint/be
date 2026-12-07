-- specs/supplier-contract-termination (FR-016, FR-018, FR-019): chấm dứt khẩn của BGH, kết quả hoàn tất
-- (món ngừng, nguyên liệu đổi, dị ứng ẩn, tồn kho trả lại, đơn hủy), tắt cảnh báo theo người dùng,
-- lưu dị ứng lớp bị ẩn vì nguyên liệu của NCC cũ không còn nguồn.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '15s';

ALTER TABLE "foodprint"."supplier_contract_terminations"
  ADD COLUMN "urgent" boolean NOT NULL DEFAULT false,
  ADD COLUMN "outcome" jsonb;

-- Chỉ trường gửi được chấm dứt khẩn.
ALTER TABLE "foodprint"."supplier_contract_terminations"
  ADD CONSTRAINT "ck_supplier_contract_terminations_urgent"
  CHECK (NOT "urgent" OR "initiated_by" = 'SCHOOL');

CREATE TABLE "foodprint"."supplier_termination_notice_dismissals" (
  "termination_id" uuid NOT NULL,
  "user_id" uuid NOT NULL,
  "dismissed_at" timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT "supplier_termination_notice_dismissals_pkey" PRIMARY KEY ("termination_id", "user_id"),
  CONSTRAINT "fk_supplier_termination_notice_dismissals_termination"
    FOREIGN KEY ("termination_id") REFERENCES "foodprint"."supplier_contract_terminations" ("id")
    ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "fk_supplier_termination_notice_dismissals_user"
    FOREIGN KEY ("user_id") REFERENCES "foodprint"."users" ("id")
    ON DELETE CASCADE ON UPDATE NO ACTION
);

CREATE TABLE "foodprint"."class_allergy_archives" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "termination_id" uuid NOT NULL,
  "class_id" uuid NOT NULL,
  "group_no" smallint NOT NULL,
  "ingredient_entry_id" uuid NOT NULL,
  "affected_count" integer NOT NULL,
  "archived_at" timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT "class_allergy_archives_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "fk_class_allergy_archives_termination"
    FOREIGN KEY ("termination_id") REFERENCES "foodprint"."supplier_contract_terminations" ("id")
    ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "fk_class_allergy_archives_class"
    FOREIGN KEY ("class_id") REFERENCES "foodprint"."classes" ("id")
    ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "fk_class_allergy_archives_entry"
    FOREIGN KEY ("ingredient_entry_id") REFERENCES "foodprint"."ingredient_entries" ("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION
);

CREATE INDEX "idx_class_allergy_archives_termination"
  ON "foodprint"."class_allergy_archives" ("termination_id");
CREATE INDEX "idx_class_allergy_archives_class"
  ON "foodprint"."class_allergy_archives" ("class_id");
COMMIT;
