-- specs/waste-rate-approval (TASK-30 phần A): bếp đề xuất đổi tỷ lệ hao hụt, BGH duyệt; bảng dòng giữ
-- lịch sử số cũ → số mới và lúc áp dụng. `ingredient_entries.waste_rate` vẫn là số đang áp dụng.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '15s';

CREATE TABLE "foodprint"."waste_rate_change_requests" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "school_id" uuid NOT NULL,
  "status" varchar(20) NOT NULL DEFAULT 'PENDING',
  "reason" varchar(500) NOT NULL,
  "requested_by_user_id" uuid NOT NULL,
  "requested_at" timestamptz(6) NOT NULL DEFAULT now(),
  "reviewed_by_user_id" uuid,
  "reviewed_at" timestamptz(6),
  "review_note" varchar(500),
  CONSTRAINT "waste_rate_change_requests_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ck_waste_rate_change_requests_status"
    CHECK ("status" IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')),
  CONSTRAINT "ck_waste_rate_change_requests_reason" CHECK (length(btrim("reason")) > 0),
  -- Đã duyệt / từ chối thì có người và giờ xem xét; đang chờ thì chưa có.
  CONSTRAINT "ck_waste_rate_change_requests_review" CHECK (
    ("status" IN ('APPROVED', 'REJECTED')) = ("reviewed_by_user_id" IS NOT NULL AND "reviewed_at" IS NOT NULL)
  ),
  CONSTRAINT "ck_waste_rate_change_requests_reject_note" CHECK (
    "status" <> 'REJECTED' OR length(btrim(coalesce("review_note", ''))) > 0
  ),
  CONSTRAINT "fk_waste_rate_change_requests_school"
    FOREIGN KEY ("school_id") REFERENCES "foodprint"."schools" ("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "fk_waste_rate_change_requests_requested_by"
    FOREIGN KEY ("requested_by_user_id") REFERENCES "foodprint"."users" ("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "fk_waste_rate_change_requests_reviewed_by"
    FOREIGN KEY ("reviewed_by_user_id") REFERENCES "foodprint"."users" ("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION
);

-- Mỗi trường tối đa một đề xuất đang chờ.
CREATE UNIQUE INDEX "uq_waste_rate_change_requests_school_pending"
  ON "foodprint"."waste_rate_change_requests" ("school_id") WHERE "status" = 'PENDING';
CREATE INDEX "idx_waste_rate_change_requests_school_time"
  ON "foodprint"."waste_rate_change_requests" ("school_id", "requested_at" DESC, "id" DESC);

CREATE TABLE "foodprint"."waste_rate_change_items" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "request_id" uuid NOT NULL,
  "ingredient_entry_id" uuid NOT NULL,
  "old_rate" decimal(5, 4) NOT NULL,
  "new_rate" decimal(5, 4) NOT NULL,
  "apply_status" varchar(20) NOT NULL DEFAULT 'WAITING',
  "applied_at" timestamptz(6),
  "note" varchar(300),
  CONSTRAINT "waste_rate_change_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ck_waste_rate_change_items_apply_status"
    CHECK ("apply_status" IN ('WAITING', 'APPLIED', 'SUPERSEDED')),
  CONSTRAINT "ck_waste_rate_change_items_rates" CHECK (
    "old_rate" >= 0 AND "old_rate" < 1 AND "new_rate" >= 0 AND "new_rate" < 1 AND "old_rate" <> "new_rate"
  ),
  CONSTRAINT "ck_waste_rate_change_items_applied" CHECK (("apply_status" = 'APPLIED') = ("applied_at" IS NOT NULL)),
  CONSTRAINT "fk_waste_rate_change_items_request"
    FOREIGN KEY ("request_id") REFERENCES "foodprint"."waste_rate_change_requests" ("id")
    ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "fk_waste_rate_change_items_entry"
    FOREIGN KEY ("ingredient_entry_id") REFERENCES "foodprint"."ingredient_entries" ("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION
);

CREATE UNIQUE INDEX "uq_waste_rate_change_items_request_entry"
  ON "foodprint"."waste_rate_change_items" ("request_id", "ingredient_entry_id");
CREATE INDEX "idx_waste_rate_change_items_waiting"
  ON "foodprint"."waste_rate_change_items" ("ingredient_entry_id") WHERE "apply_status" = 'WAITING';

INSERT INTO foodprint.permissions (code, name, module, action, description)
VALUES ('ingredient_waste_rate.approve', 'Duyệt đề xuất tỷ lệ hao hụt', 'ingredient_waste_rate', 'approve',
        'Xem, duyệt hoặc từ chối đề xuất đổi tỷ lệ hao hụt của bếp và xem lịch sử thay đổi.')
ON CONFLICT (code) DO NOTHING;

INSERT INTO foodprint.role_permissions (role_id, permission_id)
SELECT role.id, permission.id
FROM foodprint.roles role
JOIN foodprint.permissions permission ON permission.code = 'ingredient_waste_rate.approve'
WHERE role.code = 'SCHOOL_MANAGEMENT_BOARD'
ON CONFLICT DO NOTHING;

UPDATE foodprint.permissions
SET description = 'Xem tỷ lệ hao hụt, gửi hoặc huỷ đề xuất thay đổi để BGH duyệt và xem lịch sử.'
WHERE code = 'ingredient_waste_rate.manage';
COMMIT;
