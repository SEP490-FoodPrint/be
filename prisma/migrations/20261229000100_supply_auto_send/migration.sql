-- specs/batch1-auto-send: BGH bật/tắt "Nhập tự động" (mặc định tắt, giữ hành vi hiện tại).
-- Bật: hệ thống tự gửi đơn cho nhà cung cấp đúng mốc của BGH (theo tuần: chỉ Đợt 2; theo ngày: Đợt 1 và Đợt 2).
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '15s';

ALTER TABLE "foodprint"."schools"
  ADD COLUMN "supply_auto_send" BOOLEAN NOT NULL DEFAULT false;
COMMIT;
