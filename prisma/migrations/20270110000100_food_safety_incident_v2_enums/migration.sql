-- specs/food-safety-incident-v2: mở rộng enum hiện có và thêm enum mới.
-- Tách riêng khỏi migration DDL/CHECK để tránh lỗi PostgreSQL "unsafe use of new value of enum type" trong cùng transaction.

ALTER TYPE "foodprint"."supplier_enforcement_action_type" ADD VALUE IF NOT EXISTS 'SUSPEND_SOURCE';
ALTER TYPE "foodprint"."supplier_enforcement_action_type" ADD VALUE IF NOT EXISTS 'RESTORE_SOURCE';

ALTER TYPE "foodprint"."supplier_restriction_type" ADD VALUE IF NOT EXISTS 'SOURCE_SUSPENDED';

CREATE TYPE "foodprint"."food_safety_incident_culprit_type" AS ENUM (
  'INGREDIENT_LOT',
  'SUPPLIER',
  'SOURCE_FACILITY'
);

CREATE TYPE "foodprint"."contract_source_origin" AS ENUM (
  'CONTRACT_CREATION',
  'SCHOOL_ADDED',
  'SUPPLIER_REQUEST'
);

CREATE TYPE "foodprint"."contract_source_request_status" AS ENUM (
  'PENDING',
  'APPROVED',
  'REJECTED',
  'CANCELLED'
);
