# Tách đồ lưu kho thành Gia vị / Đồ khô

Nguồn: `.task_specs/TASK-13-dry-stock-seasoning-split.md` (User duyệt 29/11/2026).

Hiện mọi đồ lưu kho (`DRY_STOCK`) đều chọn được làm gia vị của món và gia vị chung của bữa, còn gia vị lại chọn được làm nguyên liệu chính. Trường cần phân biệt Gia vị với Đồ khô (mọi đồ lưu kho còn lại).

## Yêu cầu

- FR-001: `ingredient_entries.handling_type` giữ nguyên `DRY_STOCK` / `DIRECT_USE`. Thêm `dry_stock_kind` (`SEASONING` | `DRY_GOODS`): bắt buộc khi `DRY_STOCK`, `NULL` khi `DIRECT_USE` (CHECK SQL). Mọi luồng kho, đơn đồ khô, giữ hàng, lưu mẫu tiếp tục dựa trên `handling_type`, không đổi.
- FR-002: `supplier_contract_items.dry_stock_kind` lưu loại chọn ở hồ sơ hợp đồng; chỉ được có giá trị khi `handling_type = DRY_STOCK`. Kích hoạt hợp đồng ghi loại sang `ingredient_entries`; dòng lưu kho chưa có loại con thì không kích hoạt được (409).
- FR-003: API khai báo/đổi loại nguyên liệu nhận `dryStockKind`; `DRY_STOCK` thiếu `dryStockKind` hoặc `DIRECT_USE` có `dryStockKind` → 400. Đổi Gia vị ↔ Đồ khô không bị khóa theo đơn/đợt đang chạy (không ảnh hưởng tồn kho); đổi Lưu kho ↔ Dùng ngay giữ khóa hiện có. Đổi sang `DIRECT_USE` xóa `dry_stock_kind`. Lịch sử đổi loại ghi rõ "Lưu kho – Gia vị" / "Lưu kho – Đồ khô".
- FR-004: Tạo/sửa món: dòng `SEASONING` chỉ nhận đồ lưu kho loại Gia vị; dòng `MAIN` không nhận gia vị (422). Danh sách chọn nguyên liệu của món trả `dryStockKind`, `seasoningAllowed` = gia vị, `mainAllowed` = điều kiện NCC hiện có và không phải gia vị.
- FR-005: Gia vị chung của bữa (danh sách chọn và khi lưu thực đơn) chỉ nhận đồ lưu kho loại Gia vị.
- FR-006: Quy tắc FR-004/005 chỉ chạy khi tạo/sửa. Món, thực đơn, lô, mẻ, đơn đã có không bị kiểm tra lại khi đọc hay xem trước công thức.
- FR-007: `GET /ingredient-entries`, danh sách nguyên liệu NCC cung cấp và hồ sơ hợp đồng trả thêm `dryStockKind`.
- FR-008: Migration dữ liệu: đồ lưu kho thuộc nhóm "Gia vị / Phụ gia" và "Hành hoa", "Sả & Gừng" là Gia vị; còn lại là Đồ khô (cả `ingredient_entries` và `supplier_contract_items` có `DRY_STOCK`). Dòng công thức `MAIN`/`NULL` trỏ tới gia vị đổi thành `SEASONING`, trừ món sẽ không còn nguyên liệu chính nào (giữ nguyên để xử lý tay).

## Ngoài phạm vi

Không đổi nhóm nguyên liệu của NCC, mốc tồn kho, logic đơn đồ khô, giữ hàng, lưu mẫu; không seed dữ liệu. Migration lên Azure dev chạy qua CD sau khi merge vào `dev`.
