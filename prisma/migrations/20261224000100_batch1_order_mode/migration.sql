-- BGH chọn cách nhập hàng Đợt 1 đồ tươi của trường.
-- WEEKLY_AUTO (mặc định, giữ hành vi hiện tại): BQL NL tạo yêu cầu cả tuần, đến ngày NCC tự giao theo giờ đã đặt.
-- DAILY_MANUAL: BQL NL tạo và xác nhận đơn Đợt 1 từng ngày như trước.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '15s';

CREATE TYPE "foodprint"."batch1_order_mode" AS ENUM ('WEEKLY_AUTO', 'DAILY_MANUAL');

ALTER TABLE "foodprint"."schools"
  ADD COLUMN "batch1_order_mode" "foodprint"."batch1_order_mode" NOT NULL DEFAULT 'WEEKLY_AUTO';

INSERT INTO foodprint.permissions (code, name, module, action, description)
VALUES
  ('school_batch1_order_mode.manage', 'Cấu hình nhập hàng Đợt 1', 'school', 'manage_batch1_order_mode',
   'Chọn nhập hàng Đợt 1 tự động theo tuần hoặc xác nhận từng ngày.')
ON CONFLICT (code) DO NOTHING;

INSERT INTO foodprint.role_permissions (role_id, permission_id)
SELECT role.id, permission.id
FROM foodprint.roles role
JOIN foodprint.permissions permission ON permission.code = 'school_batch1_order_mode.manage'
WHERE role.code IN ('SCHOOL_MANAGEMENT_BOARD')
ON CONFLICT DO NOTHING;
COMMIT;
