-- specs/audit-log-management (BC-07): nhật ký thao tác của trường. Chỉ thêm dòng: không có API
-- sửa/xoá, và trigger dưới đây chặn UPDATE/DELETE kể cả khi gọi thẳng SQL bằng tài khoản ứng dụng.
-- Người có quyền chủ cơ sở dữ liệu vẫn gỡ được trigger; đây không phải bằng chứng bất biến.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '15s';

CREATE TABLE "foodprint"."audit_logs" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "school_id" uuid NOT NULL,
  "actor_user_id" uuid,
  "actor_role" varchar(60),
  "action" varchar(40) NOT NULL,
  "entity_type" varchar(40) NOT NULL,
  "entity_id" uuid,
  "entity_code" varchar(60),
  "summary" varchar(300) NOT NULL,
  "changes" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "reason" varchar(500),
  "correlation_id" uuid,
  "occurred_at" timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id"),
  -- Hành động và loại đối tượng là mã chữ hoa; danh sách hợp lệ nằm ở mã nguồn để thêm
  -- nghiệp vụ mới không cần migration.
  CONSTRAINT "ck_audit_logs_action" CHECK ("action" ~ '^[A-Z][A-Z_]{1,39}$'),
  CONSTRAINT "ck_audit_logs_entity_type" CHECK ("entity_type" ~ '^[A-Z][A-Z_]{1,39}$'),
  CONSTRAINT "ck_audit_logs_summary" CHECK (length(btrim("summary")) > 0),
  CONSTRAINT "ck_audit_logs_changes" CHECK (jsonb_typeof("changes") = 'array'),
  -- Thao tác của người thì có vai trò; thao tác của hệ thống thì không có cả hai.
  CONSTRAINT "ck_audit_logs_actor" CHECK (("actor_user_id" IS NULL) = ("actor_role" IS NULL)),
  CONSTRAINT "fk_audit_logs_school"
    FOREIGN KEY ("school_id") REFERENCES "foodprint"."schools" ("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "fk_audit_logs_actor"
    FOREIGN KEY ("actor_user_id") REFERENCES "foodprint"."users" ("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION
);

CREATE INDEX "idx_audit_logs_school_time"
  ON "foodprint"."audit_logs" ("school_id", "occurred_at" DESC, "id" DESC);
CREATE INDEX "idx_audit_logs_school_entity"
  ON "foodprint"."audit_logs" ("school_id", "entity_type", "entity_id");
CREATE INDEX "idx_audit_logs_school_actor"
  ON "foodprint"."audit_logs" ("school_id", "actor_user_id", "occurred_at" DESC);
CREATE INDEX "idx_audit_logs_school_action"
  ON "foodprint"."audit_logs" ("school_id", "action", "occurred_at" DESC);

CREATE OR REPLACE FUNCTION "foodprint"."audit_logs_append_only"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs chỉ cho phép thêm dòng' USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TRIGGER "audit_logs_append_only"
  BEFORE UPDATE OR DELETE ON "foodprint"."audit_logs"
  FOR EACH ROW EXECUTE FUNCTION "foodprint"."audit_logs_append_only"();

INSERT INTO foodprint.permissions (code, name, module, action, description)
VALUES ('audit_log.view', 'Xem nhật ký thao tác', 'audit_log', 'view',
        'Xem ai đã làm gì, lúc nào và giá trị trước/sau trong trường; không sửa hay xoá được nhật ký.')
ON CONFLICT (code) DO NOTHING;

INSERT INTO foodprint.role_permissions (role_id, permission_id)
SELECT role.id, permission.id
FROM foodprint.roles role
JOIN foodprint.permissions permission ON permission.code = 'audit_log.view'
WHERE role.code = 'SCHOOL_ADMINISTRATION'
ON CONFLICT DO NOTHING;
COMMIT;
