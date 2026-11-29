-- TASK-13 (.task_specs/TASK-13-dry-stock-seasoning-split.md): tách đồ lưu kho thành Gia vị / Đồ khô.
-- Thêm cột loại con, phân loại dữ liệu đang có, đổi vai trò các dòng công thức dùng gia vị làm
-- nguyên liệu chính, rồi mới thêm CHECK.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
SET LOCAL search_path TO foodprint, public;

ALTER TABLE ingredient_entries
  ADD COLUMN dry_stock_kind dry_stock_kind NULL;
ALTER TABLE supplier_contract_items
  ADD COLUMN dry_stock_kind dry_stock_kind NULL;

-- Quy tắc phân loại dữ liệu cũ (User duyệt 29/11/2026): nhóm "Gia vị / Phụ gia" + "Hành hoa" + "Sả & Gừng"
-- là Gia vị; mọi đồ lưu kho còn lại là Đồ khô.
UPDATE ingredient_entries e
SET dry_stock_kind = CASE
    WHEN c.category_name = 'Gia vị / Phụ gia' OR i.name IN ('Hành hoa', 'Sả & Gừng')
      THEN 'SEASONING'::dry_stock_kind
    ELSE 'DRY_GOODS'::dry_stock_kind
  END
FROM ingredients i
LEFT JOIN ingredient_categories c ON c.id = i.category_id
WHERE i.id = e.ingredient_id
  AND e.handling_type = 'DRY_STOCK';

UPDATE supplier_contract_items ci
SET dry_stock_kind = CASE
    WHEN c.category_name = 'Gia vị / Phụ gia' OR i.name IN ('Hành hoa', 'Sả & Gừng')
      THEN 'SEASONING'::dry_stock_kind
    ELSE 'DRY_GOODS'::dry_stock_kind
  END
FROM ingredients i
LEFT JOIN ingredient_categories c ON c.id = i.category_id
WHERE i.id = ci.ingredient_id
  AND ci.handling_type = 'DRY_STOCK';

-- Dòng nguyên liệu chính (MAIN hoặc NULL = MAIN) đang trỏ tới gia vị → đổi thành gia vị của món,
-- trừ món mà sau khi đổi sẽ không còn dòng nguyên liệu chính nào (giữ nguyên, xử lý tay).
WITH seasoning_lines AS (
  SELECT d.dish_id, d.ingredient_entry_id
  FROM dish_ingredient_entries d
  JOIN ingredient_entries e ON e.id = d.ingredient_entry_id
  WHERE e.dry_stock_kind = 'SEASONING'
    AND COALESCE(d.ingredient_role, 'MAIN') = 'MAIN'
),
dishes_keeping_main AS (
  SELECT d.dish_id
  FROM dish_ingredient_entries d
  WHERE COALESCE(d.ingredient_role, 'MAIN') = 'MAIN'
    AND NOT EXISTS (
      SELECT 1 FROM seasoning_lines s
      WHERE s.dish_id = d.dish_id AND s.ingredient_entry_id = d.ingredient_entry_id
    )
  GROUP BY d.dish_id
)
UPDATE dish_ingredient_entries d
SET ingredient_role = 'SEASONING'
FROM seasoning_lines s
WHERE s.dish_id = d.dish_id
  AND s.ingredient_entry_id = d.ingredient_entry_id
  AND d.dish_id IN (SELECT dish_id FROM dishes_keeping_main);

ALTER TABLE ingredient_entries
  ADD CONSTRAINT ingredient_entries_dry_stock_kind_check
  CHECK ((handling_type = 'DRY_STOCK') = (dry_stock_kind IS NOT NULL));
ALTER TABLE supplier_contract_items
  ADD CONSTRAINT supplier_contract_items_dry_stock_kind_check
  CHECK (dry_stock_kind IS NULL OR handling_type = 'DRY_STOCK');

COMMIT;
