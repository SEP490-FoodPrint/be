# Feature Specification: Cập nhật mở khóa điểm danh ngày kế tiếp, tổng quan quản trị trường và quy trình hợp đồng / đặt hàng

**Branch**: `feat/school-admin-ui-and-meal-unlock-updates`

## Yêu cầu nghiệp vụ

- **FR-001 (Mở khóa điểm danh ngày học kế tiếp theo giờ kết thúc phân bổ bữa cuối)**:
  - Ở trường có bữa sáng giữa Đợt 1 và Đợt 2, `nextDayWindow` xác định thời điểm mở điểm danh ngày học kế tiếp (`opensAt`) dựa trên `servingEnd` của bữa cuối cùng có thực đơn đã duyệt trong ngày học trước đó (`findLastMenuMealOnDay`).
  - Sau mốc `opensAt` (`clock() > opensAt`), hoặc khi ngày học trước không có thực đơn đã duyệt (`opensAt == null`), GVCN được phép điểm danh ngày kế tiếp mà không phụ thuộc trạng thái hoàn thành phân bổ của bếp; API trả kèm `opensAt` và `lastMealName`.
  - Cập nhật thông báo lỗi HTTP `422` và nội dung email nhắc điểm danh (`buildProcessReminderEmail`) theo mốc giờ hoàn thành phân bổ của bữa cuối.
- **FR-002 (Tổng quan hệ thống cho Quản trị hệ thống trường)**:
  - Bổ sung trường `system` vào `getSchoolOverview` theo quyền thực tế (`school.manage`, `school_user.manage`, `school_time_windows.view`, `audit_log.view`): thông tin cấu hình trường (`schoolProfile`), tổng hợp tài khoản theo trạng thái & vai trò (`accounts`), cơ cấu khối/lớp/suất/bữa/năm học/mốc giờ (`structure`), và số lượt nhật ký thao tác 7 ngày (`audit7dCount`).
  - Chặn `SCHOOL_ADMINISTRATION` đọc `incidents` trên overview khi không thuộc phạm vi theo dõi sự cố (`incidentScope = null`).
- **FR-003 (Chấm dứt hợp đồng & Liên kết nhà cung cấp mới)**:
  - Thu gọn thông báo và email chấm dứt hợp đồng (`contract-termination.service.ts`) bằng tóm tắt số lượng thay vì liệt kê danh sách dài món ăn/nguyên liệu.
  - Siết điều kiện `409` khi chọn nguyên liệu thay thế chỉ sau khi hợp đồng cũ chuyển sang `COMPLETED`.
  - Trong `supplier-onboarding.service.ts`, tách helper tạo/cập nhật hợp đồng nháp (`createContractDraftService` / `saveDraft`) tự sinh `contractNo` ở backend thay vì phụ thuộc client nhập.
- **FR-004 (Lọc nguyên liệu theo hợp đồng khi NCC tạo đơn thủ công)**:
  - `listIngredientOptions` trong `supplier-order.service.ts` lọc danh sách nguyên liệu theo `ingredientIds` thuộc hợp đồng hiệu lực giữa NCC và trường (`schoolId`), trả rỗng nếu hợp đồng chưa có nguyên liệu nào.

## Tiêu chí nghiệm thu

1. Các bộ test `tests/meal-attendance.test.ts`, `tests/school-overview.test.ts`, `tests/contract-termination.test.ts`, `tests/supplier-onboarding.test.ts`, `tests/supplier-order-creation.test.ts` pass đầy đủ.
2. `npm run validate` (lint, format check, typecheck, build) và `node .github/scripts/spec-gate.mjs` đạt trạng thái `PASSED`.
