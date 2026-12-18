# Implementation Plan: Cập nhật mở khóa điểm danh ngày kế tiếp, tổng quan quản trị trường và quy trình hợp đồng / đặt hàng

**Branch**: `feat/school-admin-ui-and-meal-unlock-updates`

## Kiến trúc & Phạm vi thay đổi

1. **Điểm danh ngày kế tiếp & Nhắc lịch (`meal-attendance`, `school-time-window`)**:
   - Thay `isMealDayServed` bằng `findLastMenuMealOnDay` trong `meal-attendance.repository.ts` để lấy bữa cuối có thực đơn đã duyệt của ngày học liền trước (ưu tiên `servingEnd`, sau đó `sortOrder`).
   - Cập nhật `nextDayWindow`, trả `opensAt` / `lastMealName` trong `meal-attendance.service.ts` và thông điệp trong `process-reminder.ts`.
2. **Tổng quan hệ thống trường (`school-overview`)**:
   - Định nghĩa interface `SystemOverview` và truy vấn song song dữ liệu `school`, `user`, `schoolGrade`, `class`, `schoolMeal`, `schoolAcademicYear`, `schoolProcessWindow`, `auditLog` có kiểm tra quyền trong `school-overview.service.ts`.
3. **Chấm dứt hợp đồng, Ký nháp hợp đồng NCC & Tạo đơn thủ công (`contract-termination`, `supplier-onboarding`, `supplier-order`)**:
   - Rút gọn payload bullet / intro trong `contract-termination.service.ts` bằng `countSummary` và chuẩn hóa thông báo `409`.
   - Gom logic lưu hợp đồng nháp vào `createContractDraftService` và tự động gán `contractNo` tại server.
   - Truyền `ingredientIds` của hợp đồng hiệu lực vào `supplierOrderRepository.listIngredientOptions` trong `supplier-order.service.ts`.
