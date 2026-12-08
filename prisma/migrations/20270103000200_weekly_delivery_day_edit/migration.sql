-- specs/weekly-delivery-day-edit (FR-007): NCC sửa nguồn cung, biển số, tài xế cho một ngày của yêu cầu Đợt 1
-- theo tuần tới khi trường xác nhận xe đến. Chuyến đã niêm phong khai báo thì ghi bản khai báo lại
-- (phiên bản kế tiếp, trỏ về bản trước).
-- Ràng buộc sự kiện giữ cả nhánh MEAL_DISTRIBUTION `version >= 1` của
-- 20270103000100_meal_distribution_proof_versions để thứ tự chạy hai migration không làm mất nhau.
-- Giữ nhánh DELIVERY_INSPECTION và COOKING_BATCH `version >= 1` của 20270102000100_record_corrections.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '15s';

ALTER TABLE "foodprint"."deliveries"
  ADD COLUMN "planned_vehicle_plate" varchar(40),
  ADD COLUMN "driver_name" varchar(100),
  ADD COLUMN "driver_phone" varchar(20);

ALTER TABLE "foodprint"."blockchain_proofs"
  DROP CONSTRAINT "chk_blockchain_proofs_event",
  ADD CONSTRAINT "chk_blockchain_proofs_event" CHECK (
    (entity_type = 'REGISTRATION' AND event_type IN ('SUBMITTED', 'APPROVED'))
    OR (entity_type = 'DELIVERY_DECLARATION' AND event_type = 'DECLARED' AND version >= 1)
    OR (entity_type = 'DELIVERY_INSPECTION' AND event_type = 'INSPECTED' AND version >= 1)
    OR (entity_type = 'COOKING_BATCH' AND event_type = 'COMPLETED' AND version >= 1)
    OR (entity_type = 'RETAINED_SAMPLE' AND ((event_type = 'STORED' AND version = 1) OR (event_type = 'DISPOSED' AND version = 2)))
    OR (entity_type = 'MEAL_DISTRIBUTION' AND event_type = 'DISTRIBUTED' AND version >= 1)
  );

COMMIT;
