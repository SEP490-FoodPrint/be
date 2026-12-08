-- specs/blockchain-correction-workflow (BC-04): sửa dữ liệu kiểm nhận và mẻ nấu đã niêm phong
-- bằng yêu cầu có Ban Giám hiệu duyệt. Duyệt tạo bằng chứng phiên bản mới; bằng chứng cũ giữ nguyên.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '15s';

CREATE TABLE "foodprint"."record_corrections" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "school_id" uuid NOT NULL,
  "kind" varchar(30) NOT NULL,
  "delivery_id" uuid,
  "cooking_batch_id" uuid,
  "base_proof_id" uuid,
  "new_proof_id" uuid,
  "changes" jsonb NOT NULL,
  "reason" varchar(255) NOT NULL,
  "status" varchar(20) NOT NULL DEFAULT 'PENDING',
  "requested_by_user_id" uuid NOT NULL,
  "requested_at" timestamptz(6) NOT NULL DEFAULT now(),
  "decided_by_user_id" uuid,
  "decided_at" timestamptz(6),
  "decision_note" varchar(255),
  CONSTRAINT "record_corrections_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ck_record_corrections_kind"
    CHECK ("kind" IN ('DELIVERY_INSPECTION', 'COOKING_BATCH')),
  CONSTRAINT "ck_record_corrections_subject" CHECK (
    ("kind" = 'DELIVERY_INSPECTION') = ("delivery_id" IS NOT NULL)
    AND ("kind" = 'COOKING_BATCH') = ("cooking_batch_id" IS NOT NULL)
  ),
  CONSTRAINT "ck_record_corrections_status"
    CHECK ("status" IN ('PENDING', 'APPROVED', 'REJECTED', 'WITHDRAWN')),
  CONSTRAINT "ck_record_corrections_changes"
    CHECK (jsonb_typeof("changes") = 'array' AND jsonb_array_length("changes") > 0),
  CONSTRAINT "ck_record_corrections_reason" CHECK (length(btrim("reason")) > 0),
  -- Chờ duyệt thì chưa có người quyết định; đã quyết định thì phải có người và thời điểm.
  CONSTRAINT "ck_record_corrections_decision" CHECK (
    ("status" = 'PENDING') = ("decided_at" IS NULL)
    AND ("status" IN ('APPROVED', 'REJECTED')) = ("decided_by_user_id" IS NOT NULL)
  ),
  CONSTRAINT "ck_record_corrections_rejection"
    CHECK ("status" <> 'REJECTED' OR length(btrim(coalesce("decision_note", ''))) > 0),
  -- Người duyệt không phải người yêu cầu.
  CONSTRAINT "ck_record_corrections_four_eyes"
    CHECK ("decided_by_user_id" IS NULL OR "decided_by_user_id" <> "requested_by_user_id"),
  -- Bằng chứng mới chỉ có khi đã duyệt (blockchain tắt thì duyệt mà không có bằng chứng).
  CONSTRAINT "ck_record_corrections_new_proof"
    CHECK ("new_proof_id" IS NULL OR "status" = 'APPROVED'),
  CONSTRAINT "fk_record_corrections_school"
    FOREIGN KEY ("school_id") REFERENCES "foodprint"."schools" ("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "fk_record_corrections_delivery"
    FOREIGN KEY ("delivery_id") REFERENCES "foodprint"."deliveries" ("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "fk_record_corrections_cooking_batch"
    FOREIGN KEY ("cooking_batch_id") REFERENCES "foodprint"."cooking_batches" ("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "fk_record_corrections_base_proof"
    FOREIGN KEY ("base_proof_id") REFERENCES "foodprint"."blockchain_proofs" ("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "fk_record_corrections_new_proof"
    FOREIGN KEY ("new_proof_id") REFERENCES "foodprint"."blockchain_proofs" ("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "fk_record_corrections_requested_by"
    FOREIGN KEY ("requested_by_user_id") REFERENCES "foodprint"."users" ("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "fk_record_corrections_decided_by"
    FOREIGN KEY ("decided_by_user_id") REFERENCES "foodprint"."users" ("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION
);

CREATE UNIQUE INDEX "uq_record_corrections_new_proof"
  ON "foodprint"."record_corrections" ("new_proof_id");
-- Mỗi bản ghi chỉ một yêu cầu đang chờ.
CREATE UNIQUE INDEX "uq_record_corrections_pending_delivery"
  ON "foodprint"."record_corrections" ("delivery_id")
  WHERE "status" = 'PENDING';
CREATE UNIQUE INDEX "uq_record_corrections_pending_cooking_batch"
  ON "foodprint"."record_corrections" ("cooking_batch_id")
  WHERE "status" = 'PENDING';
CREATE INDEX "idx_record_corrections_school"
  ON "foodprint"."record_corrections" ("school_id", "status", "requested_at" DESC);
CREATE INDEX "idx_record_corrections_delivery"
  ON "foodprint"."record_corrections" ("delivery_id");
CREATE INDEX "idx_record_corrections_cooking_batch"
  ON "foodprint"."record_corrections" ("cooking_batch_id");

-- Kiểm nhận và mẻ nấu được có phiên bản > 1 (bản điều chỉnh). Phát suất giữ nguyên quy tắc cũ:
-- điều chỉnh phát suất để đợt sau. chk_blockchain_proofs_version vẫn buộc phiên bản > 1 có bản trước.
ALTER TABLE "foodprint"."blockchain_proofs" DROP CONSTRAINT "chk_blockchain_proofs_event";
ALTER TABLE "foodprint"."blockchain_proofs" ADD CONSTRAINT "chk_blockchain_proofs_event" CHECK (
  (entity_type = 'REGISTRATION' AND event_type IN ('SUBMITTED', 'APPROVED'))
  OR (entity_type = 'DELIVERY_DECLARATION' AND event_type = 'DECLARED' AND version = 1)
  OR (entity_type = 'DELIVERY_INSPECTION' AND event_type = 'INSPECTED' AND version >= 1)
  OR (entity_type = 'COOKING_BATCH' AND event_type = 'COMPLETED' AND version >= 1)
  OR (entity_type = 'RETAINED_SAMPLE' AND (
    (event_type = 'STORED' AND version = 1) OR (event_type = 'DISPOSED' AND version = 2)
  ))
  OR (entity_type = 'MEAL_DISTRIBUTION' AND event_type = 'DISTRIBUTED' AND version = 1)
);

INSERT INTO foodprint.permissions (code, name, module, action, description)
VALUES ('record_correction.approve', 'Duyệt điều chỉnh dữ liệu đã niêm phong', 'record_correction', 'approve',
        'Duyệt hoặc từ chối yêu cầu điều chỉnh kiểm nhận và mẻ nấu đã niêm phong; duyệt tạo bằng chứng blockchain phiên bản mới.')
ON CONFLICT (code) DO NOTHING;

INSERT INTO foodprint.role_permissions (role_id, permission_id)
SELECT role.id, permission.id
FROM foodprint.roles role
JOIN foodprint.permissions permission ON permission.code = 'record_correction.approve'
WHERE role.code = 'SCHOOL_MANAGEMENT_BOARD'
ON CONFLICT DO NOTHING;
COMMIT;
