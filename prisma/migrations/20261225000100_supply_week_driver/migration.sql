-- NCC nhập tên và số điện thoại tài xế cùng biển số khi tiếp nhận yêu cầu Đợt 1 theo tuần; BQL NL xem được.
-- Cột cho phép NULL vì các tuần đã tiếp nhận trước đó chưa có thông tin này.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '15s';

ALTER TABLE "foodprint"."supply_request_weeks"
  ADD COLUMN "driver_name" varchar(100),
  ADD COLUMN "driver_phone" varchar(20);

COMMIT;
