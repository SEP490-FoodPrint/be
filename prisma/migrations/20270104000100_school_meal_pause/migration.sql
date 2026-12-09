-- specs/meal-pause-on-urgent-termination: trường tạm dừng bán trú khi BGH chấm dứt khẩn hợp đồng.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '15s';

CREATE TABLE "foodprint"."school_meal_pauses" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "school_id" uuid NOT NULL,
  "termination_id" uuid NOT NULL,
  "from_date" date NOT NULL,
  "to_date" date NOT NULL,
  "status" varchar(12) NOT NULL DEFAULT 'ACTIVE',
  "created_by_user_id" uuid NOT NULL,
  "created_at" timestamptz(6) NOT NULL DEFAULT now(),
  "notice_sent_at" timestamptz(6),
  "notice_sent_by_user_id" uuid,
  "applied_at" timestamptz(6),
  "effects" jsonb,
  CONSTRAINT "school_meal_pauses_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ck_school_meal_pauses_range" CHECK ("to_date" >= "from_date"),
  CONSTRAINT "ck_school_meal_pauses_status" CHECK ("status" IN ('ACTIVE', 'CANCELLED')),
  CONSTRAINT "school_meal_pauses_school_id_fkey" FOREIGN KEY ("school_id")
    REFERENCES "foodprint"."schools" ("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "school_meal_pauses_termination_id_fkey" FOREIGN KEY ("termination_id")
    REFERENCES "foodprint"."supplier_contract_terminations" ("id") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "school_meal_pauses_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id")
    REFERENCES "foodprint"."users" ("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "school_meal_pauses_notice_sent_by_user_id_fkey" FOREIGN KEY ("notice_sent_by_user_id")
    REFERENCES "foodprint"."users" ("id") ON DELETE RESTRICT ON UPDATE NO ACTION
);

CREATE UNIQUE INDEX "uq_school_meal_pauses_termination"
  ON "foodprint"."school_meal_pauses" ("termination_id");
CREATE INDEX "idx_school_meal_pauses_school"
  ON "foodprint"."school_meal_pauses" ("school_id", "status", "to_date");
COMMIT;
