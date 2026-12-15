# Implementation Plan: `fix/delete-draft-menu-portion-groups`

**Branch**: `fix/delete-draft-menu-portion-groups` | **Date**: 2026-12-15 | **Spec**: [spec.md](./spec.md)

## Technical Scope

- `src/modules/menu/menu.repository.ts`: thêm `deleteMenuPortionGroups`, `deleteDayPortionGroups`. Món và nguyên liệu tránh của nhóm tự cascade theo nhóm.
- `src/modules/menu/menu.service.ts`: gọi hai hàm trên trong `remove()` và nhánh bỏ ngày của `writeDays()`.
- `tests/menu-create-allergies.test.ts`: kiểm tra thứ tự xóa cho hai trường hợp và việc không xóa gì khi ngày đã dùng nấu.

## Verification

- `npm run typecheck`, `eslint --max-warnings=0`, `prettier --check`.
- Test thực đơn (158 test).
- PostgreSQL local, transaction luôn rollback: cách cũ lỗi `fk_portion_group_dish_menu`, cách mới xóa được, dữ liệu không đổi.
