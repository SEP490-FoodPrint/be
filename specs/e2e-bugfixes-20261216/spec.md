# Feature Specification: Tổng hợp sửa lỗi E2E L6, L9, L13 và L15

**Branch**: `fix/e2e-bugfixes-20261216`

## Yêu cầu nghiệp vụ

- **FR-001 (L6.1 - Định lượng món theo đủ khối)**: Tạo hoặc cập nhật món ăn (`POST/PUT /api/dishes`) bắt buộc phải có định lượng khẩu phần cho đầy đủ tất cả các khối đang hoạt động của trường; thiếu khối nào trả `422` kèm tên khối còn thiếu.
- **FR-002 (L9.11 - Chuẩn hóa nhãn tủ lưu mẫu)**: Loại bỏ tiền tố lặp `"Tủ Tủ ..."` khi hiển thị tên/vị trí tủ lưu mẫu ở điều chỉnh bản ghi và tạo/xem mẫu lưu.
- **FR-003 (L13 - Tạm dừng bán trú & Chấm dứt hợp đồng)**:
  - Vai trò Ban đại diện phụ huynh (`PARENTS_COMMITTEE`) chỉ thấy cảnh báo tạm dừng bán trú sau khi Ban Giám hiệu đã gửi thông báo (`noticeSentAt != null`).
  - Mở rộng endpoint cảnh báo và tắt cảnh báo chấm dứt hợp đồng (`notices`, `dismissNotice`) cho Quản trị nhà cung cấp (`SUPPLIER`) và đảm bảo Ban quản lý nguyên liệu (`INGREDIENT_MANAGEMENT_DEPARTMENT`) truy cập được theo quyền xem liên kết/thực đơn.
  - Hàm gợi ý (`suggestTarget`) và tự động ghép (`autoTarget`) nguyên liệu thay thế chỉ chọn nguyên liệu quy đổi được đơn vị tính (`convertible`), kèm danh sách `compatibleCandidateIds` trên chi tiết yêu cầu.
  - Ghi nhận nhật ký thao tác (`audit_logs`) trong cùng transaction cho các hành động tạo, rút, xác nhận, cập nhật thay thế, hoàn tất chấm dứt hợp đồng và gửi thông báo tạm dừng / bán trú trở lại.
- **FR-004 (L15 - Thực đơn công khai & Truy xuất nguồn gốc)**:
  - Thực đơn công khai ngày/tuần (`getPublicDailyMenu`, `getPublicWeeklyMenu`) trả thông tin đợt tạm dừng bán trú và ngày nghỉ của trường, gắn nhãn `"Nghỉ"` và không trả món ăn cho ngày nghỉ.
  - Truy xuất nguồn gốc bữa ăn theo khối (`getGradeMealTraceability`) trả thêm `process.deliver.classes` (`classId`, `className`, `status`, `distributedAt`, không công bố số suất) và cây truy xuất ngược trả thêm `mealAllocationId` cho từng lớp.

## Tiêu chí nghiệm thu

1. Tất cả unit tests của `dish-create-handler`, `cooking-batch-groups`, `meal-pause`, `contract-termination`, `audit-log`, `meal-traceability`, `organization` đều pass.
2. `npm run validate` và `node .github/scripts/spec-gate.mjs` đạt trạng thái `PASSED`.
