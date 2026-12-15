# Feature Specification: Xóa bản nháp thực đơn có nhóm khẩu phần

**Feature Branch**: `fix/delete-draft-menu-portion-groups`
**Created**: 2026-12-15
**Status**: Implemented

## Problem & Clarifications

`DELETE /api/v1/menus/:menuId` trả 503 với mọi bản nháp có nhóm khẩu phần gắn món (ví dụ bản tạo bằng "Sao chép từ tuần trước"). Khóa ngoại `fk_portion_group_dish_menu` là `ON DELETE RESTRICT`, nên cascade xóa `menu_day_dishes` bị chặn trước khi nhóm kịp bị xóa. Sửa bản nháp để bỏ hẳn một ngày (`PUT /api/v1/menus/:menuId`) gặp cùng lỗi.

## Requirements

- **FR-001**: Xóa bản nháp chưa gửi duyệt phải xóa nhóm khẩu phần của mọi ngày trong thực đơn trước, trong cùng transaction.
- **FR-002**: Bỏ một ngày khỏi bản nháp phải xóa nhóm khẩu phần của ngày đó trước, trong cùng transaction.
- **FR-003**: Giữ nguyên điều kiện được xóa (bản nháp, chưa gửi duyệt, ngày chưa dùng nấu). Món ăn, nguyên liệu, khai báo dị ứng của lớp và thực đơn khác không bị ảnh hưởng.
- **FR-004**: Không đổi schema, không thêm migration.

## Ngoài phạm vi

- Thông báo "Không thể xử lý phân quyền" cho mọi lỗi database trong `databaseOperation`.
