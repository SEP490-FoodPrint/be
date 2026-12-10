-- specs/school-blockchain-policy (BC-08): bật/tắt ghi bằng chứng blockchain theo từng trường.
-- Mỗi dòng là một lần đổi, có hiệu lực từ một Thứ Hai (ngày nghiệp vụ, giờ Việt Nam). Không sửa,
-- không xoá; chỉ được huỷ một lần đổi chưa tới ngày hiệu lực (ghi cancelled_*).
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '15s';

CREATE TABLE "foodprint"."school_blockchain_policies" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "school_id" uuid NOT NULL,
  "blockchain_enabled" boolean NOT NULL,
  "effective_from" date NOT NULL,
  "reason" varchar(500) NOT NULL,
  "requested_by_user_id" uuid NOT NULL,
  "requested_at" timestamptz(6) NOT NULL DEFAULT now(),
  "cancelled_by_user_id" uuid,
  "cancelled_at" timestamptz(6),
  CONSTRAINT "school_blockchain_policies_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ck_school_blockchain_policies_monday" CHECK (EXTRACT(ISODOW FROM "effective_from") = 1),
  CONSTRAINT "ck_school_blockchain_policies_reason" CHECK (length(btrim("reason")) >= 10),
  CONSTRAINT "ck_school_blockchain_policies_cancel"
    CHECK (("cancelled_at" IS NULL) = ("cancelled_by_user_id" IS NULL)),
  CONSTRAINT "fk_school_blockchain_policies_school"
    FOREIGN KEY ("school_id") REFERENCES "foodprint"."schools" ("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "fk_school_blockchain_policies_requested_by"
    FOREIGN KEY ("requested_by_user_id") REFERENCES "foodprint"."users" ("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "fk_school_blockchain_policies_cancelled_by"
    FOREIGN KEY ("cancelled_by_user_id") REFERENCES "foodprint"."users" ("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION
);

-- Tối đa một lần đổi còn hiệu lực cho mỗi tuần của mỗi trường.
CREATE UNIQUE INDEX "uq_school_blockchain_policies_week"
  ON "foodprint"."school_blockchain_policies" ("school_id", "effective_from")
  WHERE "cancelled_at" IS NULL;
CREATE INDEX "idx_school_blockchain_policies_school"
  ON "foodprint"."school_blockchain_policies" ("school_id", "effective_from" DESC);

-- Chỉ cho đổi một dòng chưa huỷ thành đã huỷ; không đổi nội dung, không xoá.
CREATE OR REPLACE FUNCTION "foodprint"."school_blockchain_policies_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'school_blockchain_policies không cho xoá' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD."cancelled_at" IS NOT NULL
     OR NEW."cancelled_at" IS NULL
     OR NEW."id" IS DISTINCT FROM OLD."id"
     OR NEW."school_id" IS DISTINCT FROM OLD."school_id"
     OR NEW."blockchain_enabled" IS DISTINCT FROM OLD."blockchain_enabled"
     OR NEW."effective_from" IS DISTINCT FROM OLD."effective_from"
     OR NEW."reason" IS DISTINCT FROM OLD."reason"
     OR NEW."requested_by_user_id" IS DISTINCT FROM OLD."requested_by_user_id"
     OR NEW."requested_at" IS DISTINCT FROM OLD."requested_at" THEN
    RAISE EXCEPTION 'school_blockchain_policies chỉ cho huỷ lần đổi chưa huỷ' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "school_blockchain_policies_guard"
  BEFORE UPDATE OR DELETE ON "foodprint"."school_blockchain_policies"
  FOR EACH ROW EXECUTE FUNCTION "foodprint"."school_blockchain_policies_guard"();

-- Chính sách đã áp dụng khi tạo bằng chứng; null với bằng chứng tạo trước BC-08 hoặc khi
-- trường chưa có lần đổi nào (mặc định ghi).
ALTER TABLE "foodprint"."blockchain_proofs" ADD COLUMN "policy_id" uuid;
ALTER TABLE "foodprint"."blockchain_proofs"
  ADD CONSTRAINT "fk_blockchain_proofs_policy"
  FOREIGN KEY ("policy_id") REFERENCES "foodprint"."school_blockchain_policies" ("id")
  ON DELETE RESTRICT ON UPDATE NO ACTION;
CREATE INDEX "idx_blockchain_proofs_policy" ON "foodprint"."blockchain_proofs" ("policy_id");

INSERT INTO foodprint.permissions (code, name, module, action, description)
VALUES
  ('school_blockchain_policy.manage', 'Bật/tắt blockchain của trường', 'school_blockchain_policy', 'manage',
   'Yêu cầu bật hoặc tắt ghi bằng chứng blockchain cho trường từ tuần sau, kèm lý do; huỷ yêu cầu chưa có hiệu lực.'),
  ('school_blockchain_policy.view', 'Xem chính sách blockchain của trường', 'school_blockchain_policy', 'view',
   'Xem trường đang bật hay tắt ghi bằng chứng blockchain và lịch sử các lần đổi.')
ON CONFLICT (code) DO NOTHING;

INSERT INTO foodprint.role_permissions (role_id, permission_id)
SELECT role.id, permission.id
FROM foodprint.roles role
JOIN foodprint.permissions permission
  ON (role.code = 'SCHOOL_ADMINISTRATION' AND permission.code IN ('school_blockchain_policy.manage', 'school_blockchain_policy.view'))
  OR (role.code = 'SCHOOL_MANAGEMENT_BOARD' AND permission.code = 'school_blockchain_policy.view')
ON CONFLICT DO NOTHING;
COMMIT;
