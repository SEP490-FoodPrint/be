-- specs/weekly-delivery-day-edit (FR-009): bản niêm phong giao bữa của một ngày là chuỗi phiên bản
-- (mỗi bữa xác nhận giao thêm một phiên bản, trỏ về bản trước); ràng buộc cũ chỉ cho phiên bản 1 nên
-- xác nhận giao bữa thứ hai trong ngày bị DB từ chối khi bật niêm phong.
-- Giữ nhánh DELIVERY_INSPECTION và COOKING_BATCH `version >= 1` của 20270102000100_record_corrections.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '15s';

ALTER TABLE "foodprint"."blockchain_proofs"
  DROP CONSTRAINT "chk_blockchain_proofs_event",
  ADD CONSTRAINT "chk_blockchain_proofs_event" CHECK (
    (entity_type = 'REGISTRATION' AND event_type IN ('SUBMITTED', 'APPROVED'))
    OR (entity_type = 'DELIVERY_DECLARATION' AND event_type = 'DECLARED' AND version = 1)
    OR (entity_type = 'DELIVERY_INSPECTION' AND event_type = 'INSPECTED' AND version >= 1)
    OR (entity_type = 'COOKING_BATCH' AND event_type = 'COMPLETED' AND version >= 1)
    OR (entity_type = 'RETAINED_SAMPLE' AND ((event_type = 'STORED' AND version = 1) OR (event_type = 'DISPOSED' AND version = 2)))
    OR (entity_type = 'MEAL_DISTRIBUTION' AND event_type = 'DISTRIBUTED' AND version >= 1)
  );

COMMIT;
