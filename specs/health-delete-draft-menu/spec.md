# Feature Specification: Khóa chỉnh giờ giao tuần (áp theo mốc BGH) & hoàn thiện nút xóa thực đơn bản nháp

**Feature Branch**: `feat/health-delete-draft-menu`
**Created**: 2026-12-13
**Status**: Implemented

## Problem & Clarifications

1. **Giờ giao yêu cầu đặt hàng Đợt 1 theo tuần phải dùng cố định theo cấu hình của Ban Giám hiệu**: Trước đây module `supply-week` vẫn cho phép endpoint `PATCH /:id/days/:date` (`updateDay`) chỉnh sửa lại giờ giao của từng ngày sau khi gửi đơn tuần. Yêu cầu nghiệp vụ mới bỏ endpoint chỉnh sửa giờ giao theo ngày để giờ giao tuân thủ hoàn toàn mốc do BGH cấu hình (`editable: false`).
2. **Xóa thực đơn bản nháp (Frontend + kết nối API Backend hiện hữu)**: Backend `DELETE /api/v1/menus/:menuId` đã tồn tại nhưng giao diện chưa có nút xóa thực đơn bản nháp chưa từng gửi duyệt; Frontend triển khai bổ sung UI trên cùng nhánh.

## Requirements

- **FR-001**: Gỡ bỏ endpoint `PATCH /:id/days/:date` (`updateDay`) khỏi `supply-week.routes.ts`, `supply-week.controller.ts`, `supply-week.service.ts`, `supply-week.repository.ts`, `supply-week.validation.ts`, và `supply-week.request.dto.ts`.
- **FR-002**: `mapSupplyWeek` trả `editable: false` cho các ngày trong `SupplyWeekDayDTO`, giữ nguyên tham số `_today?: Date` và `sourceContext?: SupplyWeekSourceContext` từ `dev`.
- **FR-003**: Cập nhật `tests/supply-week.test.ts` phù hợp với quy tắc bỏ chỉnh sửa giờ giao ngày.
