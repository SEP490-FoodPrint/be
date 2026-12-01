-- Bếp bấm "Nấu" mới chuyển mẻ sang Đang nấu (spec kitchen-start-cooking).
-- CONFIRMED chỉ còn nghĩa "chính thức – sẵn sàng nấu"; giờ bắt đầu nấu ghi riêng.
BEGIN;

ALTER TABLE foodprint.cooking_batches
  ADD COLUMN cooking_started_at timestamptz(6),
  ADD COLUMN cooking_started_by_user_id uuid;

ALTER TABLE foodprint.cooking_batches
  ADD CONSTRAINT cooking_batches_cooking_started_by_user_id_fkey
  FOREIGN KEY (cooking_started_by_user_id) REFERENCES foodprint.users(id)
  ON DELETE RESTRICT ON UPDATE NO ACTION;

-- Dữ liệu cũ: mẻ đã nấu xong coi như đã bắt đầu lúc xác nhận; mẻ CONFIRMED do người bấm
-- xác nhận (luồng thủ công cũ) cũng đã bắt đầu. Mẻ CONFIRMED tự động theo đợt giao
-- (confirmed_by_user_id NULL) để trống: bếp bấm "Nấu" như luồng mới.
UPDATE foodprint.cooking_batches
SET cooking_started_at = confirmed_at,
    cooking_started_by_user_id = COALESCE(confirmed_by_user_id, completed_by_user_id)
WHERE confirmed_at IS NOT NULL
  AND (status = 'COMPLETED' OR (status = 'CONFIRMED' AND confirmed_by_user_id IS NOT NULL));

ALTER TABLE foodprint.cooking_batches
  ADD CONSTRAINT chk_cooking_batch_started CHECK (
    (cooking_started_at IS NULL) = (cooking_started_by_user_id IS NULL)
    AND (cooking_started_at IS NULL OR status IN ('CONFIRMED', 'COMPLETED'))
  );

COMMIT;
