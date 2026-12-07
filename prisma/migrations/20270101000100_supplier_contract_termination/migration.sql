-- specs/supplier-contract-termination: trường hoặc NCC yêu cầu chấm dứt hợp đồng, hiệu lực hết Chủ nhật
-- của tuần kế tiếp; bên kia xác nhận đã nhận thông báo; trường ghép nguyên liệu của NCC cũ sang NCC khác.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '15s';

CREATE TABLE "foodprint"."supplier_contract_terminations" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "contract_id" uuid NOT NULL,
  "school_id" uuid NOT NULL,
  "supplier_id" uuid NOT NULL,
  "initiated_by" varchar(10) NOT NULL,
  "requested_by_user_id" uuid NOT NULL,
  "reason" text NOT NULL,
  "requested_at" timestamptz(6) NOT NULL DEFAULT now(),
  "effective_on" date NOT NULL,
  "previous_ends_on" date NOT NULL,
  "status" varchar(20) NOT NULL DEFAULT 'PENDING',
  "acknowledged_at" timestamptz(6),
  "acknowledged_by_user_id" uuid,
  "withdrawn_at" timestamptz(6),
  "withdrawn_by_user_id" uuid,
  "completed_at" timestamptz(6),
  "created_at" timestamptz(6) NOT NULL DEFAULT now(),
  "updated_at" timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT "supplier_contract_terminations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ck_supplier_contract_terminations_initiated_by"
    CHECK ("initiated_by" IN ('SCHOOL', 'SUPPLIER')),
  CONSTRAINT "ck_supplier_contract_terminations_status"
    CHECK ("status" IN ('PENDING', 'WITHDRAWN', 'COMPLETED')),
  CONSTRAINT "ck_supplier_contract_terminations_effective"
    CHECK ("effective_on" <= "previous_ends_on"),
  CONSTRAINT "fk_supplier_contract_terminations_contract"
    FOREIGN KEY ("contract_id", "school_id", "supplier_id")
    REFERENCES "foodprint"."supplier_contracts" ("id", "school_id", "supplier_id")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "fk_supplier_contract_terminations_requested_by"
    FOREIGN KEY ("requested_by_user_id") REFERENCES "foodprint"."users" ("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "fk_supplier_contract_terminations_acknowledged_by"
    FOREIGN KEY ("acknowledged_by_user_id") REFERENCES "foodprint"."users" ("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "fk_supplier_contract_terminations_withdrawn_by"
    FOREIGN KEY ("withdrawn_by_user_id") REFERENCES "foodprint"."users" ("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION
);

-- Mỗi hợp đồng chỉ một yêu cầu đang chờ.
CREATE UNIQUE INDEX "uq_supplier_contract_terminations_pending"
  ON "foodprint"."supplier_contract_terminations" ("contract_id")
  WHERE "status" = 'PENDING';
CREATE INDEX "idx_supplier_contract_terminations_school"
  ON "foodprint"."supplier_contract_terminations" ("school_id", "status");
CREATE INDEX "idx_supplier_contract_terminations_supplier"
  ON "foodprint"."supplier_contract_terminations" ("supplier_id", "status");

CREATE TABLE "foodprint"."supplier_ingredient_replacements" (
  "termination_id" uuid NOT NULL,
  "from_entry_id" uuid NOT NULL,
  "to_entry_id" uuid NOT NULL,
  "school_id" uuid NOT NULL,
  "created_by_user_id" uuid NOT NULL,
  "applied_at" timestamptz(6),
  "created_at" timestamptz(6) NOT NULL DEFAULT now(),
  "updated_at" timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT "supplier_ingredient_replacements_pkey" PRIMARY KEY ("termination_id", "from_entry_id"),
  CONSTRAINT "ck_supplier_ingredient_replacements_distinct"
    CHECK ("from_entry_id" <> "to_entry_id"),
  CONSTRAINT "fk_supplier_ingredient_replacements_termination"
    FOREIGN KEY ("termination_id") REFERENCES "foodprint"."supplier_contract_terminations" ("id")
    ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "fk_supplier_ingredient_replacements_from"
    FOREIGN KEY ("from_entry_id") REFERENCES "foodprint"."ingredient_entries" ("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "fk_supplier_ingredient_replacements_to"
    FOREIGN KEY ("to_entry_id") REFERENCES "foodprint"."ingredient_entries" ("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "fk_supplier_ingredient_replacements_school"
    FOREIGN KEY ("school_id") REFERENCES "foodprint"."schools" ("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "fk_supplier_ingredient_replacements_created_by"
    FOREIGN KEY ("created_by_user_id") REFERENCES "foodprint"."users" ("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION
);

CREATE INDEX "idx_supplier_ingredient_replacements_to"
  ON "foodprint"."supplier_ingredient_replacements" ("to_entry_id");

-- Quản trị NCC gửi/rút yêu cầu chấm dứt và xác nhận yêu cầu của trường.
INSERT INTO foodprint.permissions (code, name, module, action, description)
VALUES ('supplier_contract.terminate', 'Chấm dứt hợp đồng với trường', 'supplier_relationship', 'terminate',
        'Gửi, rút yêu cầu chấm dứt hợp đồng với trường và xác nhận yêu cầu chấm dứt của trường.')
ON CONFLICT (code) DO NOTHING;

INSERT INTO foodprint.role_permissions (role_id, permission_id)
SELECT role.id, permission.id
FROM foodprint.roles role
JOIN foodprint.permissions permission ON permission.code = 'supplier_contract.terminate'
WHERE role.code = 'INGREDIENT_SUPPLIER_ADMIN'
ON CONFLICT DO NOTHING;
COMMIT;
