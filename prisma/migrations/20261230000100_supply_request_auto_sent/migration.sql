-- specs/batch1-auto-send-run: đơn do hệ thống tự gửi đúng mốc của BGH (trường bật "Nhập tự động").
-- Đơn cũ giữ false. Không sửa, không hủy đơn tự gửi ở phía trường.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '15s';

ALTER TABLE "foodprint"."supply_requests"
  ADD COLUMN "auto_sent" BOOLEAN NOT NULL DEFAULT false;
COMMIT;
