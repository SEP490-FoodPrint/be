-- specs/food-safety-incident-v2: lược đồ 4 giai đoạn (lớp liên quan, thủ phạm, cảnh báo trường, đình chỉ nguồn cung, nguồn cung hợp đồng).
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '15s';

-- Giai đoạn 1: nhiều lớp cho một phiếu sự cố
CREATE TABLE "foodprint"."food_safety_incident_classes" (
  "incident_id" uuid NOT NULL,
  "class_id" uuid NOT NULL,
  "created_at" timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT "food_safety_incident_classes_pkey" PRIMARY KEY ("incident_id", "class_id"),
  CONSTRAINT "fk_food_safety_incident_classes_incident"
    FOREIGN KEY ("incident_id") REFERENCES "foodprint"."food_safety_incidents" ("id")
    ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "fk_food_safety_incident_classes_class"
    FOREIGN KEY ("class_id") REFERENCES "foodprint"."classes" ("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION
);

CREATE INDEX "idx_food_safety_incident_classes_class"
  ON "foodprint"."food_safety_incident_classes" ("class_id");

INSERT INTO "foodprint"."food_safety_incident_classes" ("incident_id", "class_id")
SELECT "id", "reported_class_id"
FROM "foodprint"."food_safety_incidents"
WHERE "reported_class_id" IS NOT NULL
ON CONFLICT DO NOTHING;

-- Giai đoạn 2: đánh dấu thủ phạm gây ngộ độc (lô / NCC / nguồn cung)
CREATE TABLE "foodprint"."food_safety_incident_culprits" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "incident_id" uuid NOT NULL,
  "node_type" "foodprint"."food_safety_incident_culprit_type" NOT NULL,
  "ingredient_lot_id" uuid,
  "supplier_id" uuid,
  "source_facility_id" uuid,
  "note" text,
  "marked_by_user_id" uuid NOT NULL,
  "marked_at" timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT "food_safety_incident_culprits_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ck_food_safety_incident_culprits_target" CHECK (
    ("node_type" = 'INGREDIENT_LOT' AND "ingredient_lot_id" IS NOT NULL AND "supplier_id" IS NULL AND "source_facility_id" IS NULL)
    OR ("node_type" = 'SUPPLIER' AND "supplier_id" IS NOT NULL AND "ingredient_lot_id" IS NULL AND "source_facility_id" IS NULL)
    OR ("node_type" = 'SOURCE_FACILITY' AND "source_facility_id" IS NOT NULL AND "ingredient_lot_id" IS NULL AND "supplier_id" IS NULL)
  ),
  CONSTRAINT "fk_food_safety_incident_culprits_incident"
    FOREIGN KEY ("incident_id") REFERENCES "foodprint"."food_safety_incidents" ("id")
    ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "fk_food_safety_incident_culprits_lot"
    FOREIGN KEY ("ingredient_lot_id") REFERENCES "foodprint"."ingredient_lots" ("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "fk_food_safety_incident_culprits_supplier"
    FOREIGN KEY ("supplier_id") REFERENCES "foodprint"."suppliers" ("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "fk_food_safety_incident_culprits_source"
    FOREIGN KEY ("source_facility_id") REFERENCES "foodprint"."source_facilities" ("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "fk_food_safety_incident_culprits_marked_by"
    FOREIGN KEY ("marked_by_user_id") REFERENCES "foodprint"."users" ("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION
);

CREATE UNIQUE INDEX "uq_food_safety_incident_culprits_lot"
  ON "foodprint"."food_safety_incident_culprits" ("incident_id", "ingredient_lot_id")
  WHERE "ingredient_lot_id" IS NOT NULL;
CREATE UNIQUE INDEX "uq_food_safety_incident_culprits_supplier"
  ON "foodprint"."food_safety_incident_culprits" ("incident_id", "supplier_id")
  WHERE "supplier_id" IS NOT NULL;
CREATE UNIQUE INDEX "uq_food_safety_incident_culprits_source"
  ON "foodprint"."food_safety_incident_culprits" ("incident_id", "source_facility_id")
  WHERE "source_facility_id" IS NOT NULL;
CREATE INDEX "idx_food_safety_incident_culprits_incident"
  ON "foodprint"."food_safety_incident_culprits" ("incident_id");

-- Giai đoạn 2: mã nghiệp vụ FP-SA-NNNNN và siêu dữ liệu mức liên đới trên incident_school_alerts
ALTER TABLE "foodprint"."incident_school_alerts"
  ADD COLUMN "code" varchar(20),
  ADD COLUMN "match_level" varchar(30),
  ADD COLUMN "context_summary" jsonb;

CREATE UNIQUE INDEX "incident_school_alerts_code_key"
  ON "foodprint"."incident_school_alerts" ("code");

ALTER TABLE "foodprint"."incident_school_alerts"
  ADD CONSTRAINT "ck_incident_school_alerts_code"
    CHECK ("code" IS NULL OR "code" ~ '^FP-SA-[0-9]{5}$'),
  ADD CONSTRAINT "ck_incident_school_alerts_match_level"
    CHECK ("match_level" IS NULL OR "match_level" IN ('SAME_LOT', 'SAME_SOURCE_SAME_DAY', 'SAME_SUPPLIER_SAME_DAY'));

-- Giai đoạn 3: đình chỉ nguồn cung trên supplier_enforcement_actions và supplier_restrictions
ALTER TABLE "foodprint"."supplier_enforcement_actions"
  ADD COLUMN "source_facility_id" uuid;

ALTER TABLE "foodprint"."supplier_enforcement_actions"
  ADD CONSTRAINT "fk_supplier_enforcement_actions_source_facility"
    FOREIGN KEY ("source_facility_id") REFERENCES "foodprint"."source_facilities" ("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  ADD CONSTRAINT "ck_supplier_enforcement_actions_source_facility" CHECK (
    ("action_type" IN ('SUSPEND_SOURCE', 'RESTORE_SOURCE') AND "source_facility_id" IS NOT NULL)
    OR ("action_type" NOT IN ('SUSPEND_SOURCE', 'RESTORE_SOURCE') AND "source_facility_id" IS NULL)
  );

CREATE INDEX "idx_supplier_enforcement_actions_source"
  ON "foodprint"."supplier_enforcement_actions" ("source_facility_id")
  WHERE "source_facility_id" IS NOT NULL;

ALTER TABLE "foodprint"."supplier_restrictions"
  ADD COLUMN "source_facility_id" uuid;

ALTER TABLE "foodprint"."supplier_restrictions"
  ADD CONSTRAINT "fk_supplier_restrictions_source_facility"
    FOREIGN KEY ("source_facility_id") REFERENCES "foodprint"."source_facilities" ("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  ADD CONSTRAINT "ck_supplier_restrictions_source_facility" CHECK (
    ("restriction_type" = 'SOURCE_SUSPENDED' AND "source_facility_id" IS NOT NULL)
    OR ("restriction_type" <> 'SOURCE_SUSPENDED' AND "source_facility_id" IS NULL)
  );

DROP INDEX "foodprint"."uq_supplier_restrictions_active";
CREATE UNIQUE INDEX "uq_supplier_restrictions_active"
  ON "foodprint"."supplier_restrictions" ("supplier_id", "incident_id", "restriction_type", "source_facility_id")
  NULLS NOT DISTINCT WHERE "is_active";

CREATE INDEX "idx_supplier_restrictions_source_active"
  ON "foodprint"."supplier_restrictions" ("source_facility_id")
  WHERE "is_active" AND "source_facility_id" IS NOT NULL;

-- Giai đoạn 4: nguồn cung đã duyệt theo dòng nguyên liệu hợp đồng
CREATE TABLE "foodprint"."supplier_contract_item_sources" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "contract_id" uuid NOT NULL,
  "ingredient_id" uuid NOT NULL,
  "source_facility_id" uuid NOT NULL,
  "approved_by_user_id" uuid NOT NULL,
  "approved_at" timestamptz(6) NOT NULL DEFAULT now(),
  "origin" "foodprint"."contract_source_origin" NOT NULL,
  CONSTRAINT "supplier_contract_item_sources_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "fk_contract_item_sources_item"
    FOREIGN KEY ("contract_id", "ingredient_id")
    REFERENCES "foodprint"."supplier_contract_items" ("contract_id", "ingredient_id")
    ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "fk_contract_item_sources_source_facility"
    FOREIGN KEY ("source_facility_id") REFERENCES "foodprint"."source_facilities" ("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "fk_contract_item_sources_approved_by"
    FOREIGN KEY ("approved_by_user_id") REFERENCES "foodprint"."users" ("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION
);

CREATE UNIQUE INDEX "uq_supplier_contract_item_sources_key"
  ON "foodprint"."supplier_contract_item_sources" ("contract_id", "ingredient_id", "source_facility_id");
CREATE INDEX "idx_supplier_contract_item_sources_facility"
  ON "foodprint"."supplier_contract_item_sources" ("source_facility_id");

-- Giai đoạn 4: yêu cầu thêm nguồn cung giữa kỳ (mã nghiệp vụ FP-CS-NNNNN)
CREATE TABLE "foodprint"."contract_source_requests" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "code" varchar(20) NOT NULL,
  "contract_id" uuid NOT NULL,
  "ingredient_id" uuid NOT NULL,
  "source_facility_id" uuid NOT NULL,
  "status" "foodprint"."contract_source_request_status" NOT NULL DEFAULT 'PENDING',
  "note" text,
  "requested_by_user_id" uuid NOT NULL,
  "requested_at" timestamptz(6) NOT NULL DEFAULT now(),
  "decided_by_user_id" uuid,
  "decided_at" timestamptz(6),
  "decision_note" text,
  CONSTRAINT "contract_source_requests_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ck_contract_source_requests_code" CHECK ("code" ~ '^FP-CS-[0-9]{5}$'),
  CONSTRAINT "ck_contract_source_requests_decision" CHECK (
    ("status" IN ('APPROVED', 'REJECTED') AND "decided_by_user_id" IS NOT NULL AND "decided_at" IS NOT NULL)
    OR ("status" NOT IN ('APPROVED', 'REJECTED') AND "decided_by_user_id" IS NULL AND "decided_at" IS NULL)
  ),
  CONSTRAINT "ck_contract_source_requests_reject_note" CHECK (
    "status" <> 'REJECTED' OR length(btrim(coalesce("decision_note", ''))) > 0
  ),
  CONSTRAINT "fk_contract_source_requests_item"
    FOREIGN KEY ("contract_id", "ingredient_id")
    REFERENCES "foodprint"."supplier_contract_items" ("contract_id", "ingredient_id")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "fk_contract_source_requests_source_facility"
    FOREIGN KEY ("source_facility_id") REFERENCES "foodprint"."source_facilities" ("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "fk_contract_source_requests_requested_by"
    FOREIGN KEY ("requested_by_user_id") REFERENCES "foodprint"."users" ("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "fk_contract_source_requests_decided_by"
    FOREIGN KEY ("decided_by_user_id") REFERENCES "foodprint"."users" ("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION
);

CREATE UNIQUE INDEX "contract_source_requests_code_key"
  ON "foodprint"."contract_source_requests" ("code");
CREATE UNIQUE INDEX "uq_contract_source_requests_pending"
  ON "foodprint"."contract_source_requests" ("contract_id", "ingredient_id", "source_facility_id")
  WHERE "status" = 'PENDING';
CREATE INDEX "idx_contract_source_requests_contract_status"
  ON "foodprint"."contract_source_requests" ("contract_id", "status", "requested_at" DESC);

-- Quyền mới trong danh mục phân quyền
INSERT INTO "foodprint"."permissions" ("code", "name", "module", "action", "description")
VALUES
  (
    'food_safety_incident.view_related_schools',
    'Xem danh sách trường liên đới sự cố',
    'food_safety_incident',
    'view_related_schools',
    'Cán bộ ATTP tra cứu các trường liên đới theo lô, nguồn cung hoặc nhà cung cấp của phiếu sự cố.'
  ),
  (
    'supplier_enforcement.suspend_source',
    'Đình chỉ và gỡ đình chỉ nguồn cung',
    'supplier_enforcement',
    'suspend_source',
    'Cán bộ ATTP ra quyết định đình chỉ hoặc gỡ đình chỉ cơ sở nguồn cung có hiệu lực ngay toàn hệ thống.'
  ),
  (
    'contract_source.request',
    'Gửi yêu cầu bổ sung nguồn cung hợp đồng',
    'contract_source',
    'request',
    'Nhà cung cấp gửi, xem và hủy yêu cầu bổ sung nguồn cung cho dòng nguyên liệu trong hợp đồng.'
  ),
  (
    'contract_source.approve',
    'Duyệt và quản lý nguồn cung hợp đồng',
    'contract_source',
    'approve',
    'Ban Giám hiệu thêm, gỡ trực tiếp và duyệt/từ chối yêu cầu bổ sung nguồn cung trong hợp đồng.'
  )
ON CONFLICT ("code") DO NOTHING;

INSERT INTO "foodprint"."role_permissions" ("role_id", "permission_id")
SELECT r."id", p."id"
FROM "foodprint"."roles" r
JOIN "foodprint"."permissions" p
  ON (r."code" = 'COMMUNE_FOOD_SAFETY_OFFICER' AND p."code" IN (
        'food_safety_incident.view_related_schools',
        'food_safety_incident.alert_schools',
        'school_alert.view',
        'supplier_enforcement.suspend_source'
      ))
  OR (r."code" = 'SCHOOL_MANAGEMENT_BOARD' AND p."code" IN (
        'school_alert.view',
        'contract_source.approve'
      ))
  OR (r."code" IN ('INGREDIENT_SUPPLIER_ADMIN', 'INGREDIENT_SUPPLIER_STAFF') AND p."code" = 'contract_source.request')
ON CONFLICT DO NOTHING;

COMMIT;
