# Sửa lỗi QA đợt 22/12/2026

## Bối cảnh

Đợt kiểm thử QA ghi nhận nhiều lỗi về phân quyền, email, chấm dứt hợp đồng và điều chỉnh bản ghi. Spec này gom các sửa đổi backend của cùng một đợt.

## Yêu cầu

- **FR-001 (BUG-01)**: Quản trị trường (`SCHOOL_ADMINISTRATION`) không có `menu.view`; migration thu hồi quyền còn sót trong `role_permissions`.
- **FR-002 (BUG-02, E23)**: Thêm quyền `supplier_enforcement.view_own` vào DB và gán cho `INGREDIENT_SUPPLIER_ADMIN`, `INGREDIENT_SUPPLIER_STAFF` để NCC xem quyết định chế tài của chính mình.
- **FR-003 (BUG-03, UC-63-3)**: Nhân viên NCC có `ingredient.view` xem, tìm danh mục nguyên liệu của NCC mình (`GET /api/ingredients/management*`); thêm, sửa, đổi trạng thái, tải ảnh vẫn chỉ quản trị NCC (403 trước khi validate).
- **FR-004**: Thu hồi `contract_source.request` khỏi `INGREDIENT_SUPPLIER_STAFF`.
- **FR-005 (BUG-08)**: `distribution.demands` của lịch sử phân bổ theo nguyên liệu trả `mealAllocationId`.
- **FR-006 (BUG-11)**: Kiểm tra số suất tối đa 2 chữ số thập phân dùng sai số nhỏ, không từ chối giá trị như 10.05 do sai số IEEE-754.
- **FR-007 (BUG-13)**: Hoàn tất chấm dứt hợp đồng không xóa món trong thực đơn đã lập mẻ nấu (giữ làm lịch sử); lỗi hoàn tất được ghi log kèm nguyên nhân.
- **FR-008 (BUG-14)**: Bỏ tạm dừng và ngừng liên kết thủ công (`POST /supplier-partnerships/:id/suspend|unlink` trả 404); trường dùng Chấm dứt hợp đồng. Giữ `POST /supplier-partnerships/:id/resume` cho liên kết `SUSPENDED` cũ.
- **FR-009 (BUG-17)**: Nút trong email trỏ đúng route FE: `/supplier/source-facilities`, `/school/incidents/:id`, `/school/incidents?tab=alerts`.

## Ngoài phạm vi

- Không đổi schema Prisma; migration chỉ sửa dữ liệu phân quyền.
