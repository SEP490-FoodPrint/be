-- specs/kitchen-waste-rate-direct: tỷ lệ hao hụt do Bếp tự quản lý, bỏ bước BGH duyệt.
-- Đề xuất đang chờ BGH duyệt chuyển sang huỷ (Bếp lưu lại nếu cần); bỏ quyền duyệt khỏi danh mục quyền.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '15s';

UPDATE "foodprint"."waste_rate_change_requests"
SET "status" = 'CANCELLED',
    "review_note" = 'Bếp tự quản lý tỷ lệ hao hụt, không còn bước Ban Giám hiệu duyệt.'
WHERE "status" = 'PENDING';

DELETE FROM "foodprint"."user_permission_denials"
WHERE "permission_id" IN (
  SELECT "id" FROM "foodprint"."permissions" WHERE "code" = 'ingredient_waste_rate.approve'
);
DELETE FROM "foodprint"."role_permissions"
WHERE "permission_id" IN (
  SELECT "id" FROM "foodprint"."permissions" WHERE "code" = 'ingredient_waste_rate.approve'
);
DELETE FROM "foodprint"."permissions" WHERE "code" = 'ingredient_waste_rate.approve';
COMMIT;
