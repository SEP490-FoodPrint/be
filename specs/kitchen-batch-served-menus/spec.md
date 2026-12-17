# Feature Specification: API mẻ nấu của bếp trả mọi thực đơn mẻ phục vụ

**Feature Branch**: `fix/kitchen-batch-served-menus`

**Created**: 2026-12-18

**Status**: Draft

**Input**: Từ PR 2 (`specs/cooking-batch-shared-planning`), một mẻ nấu phục vụ mọi thực đơn khối có cùng món, cùng bữa qua bảng nối `cooking_batch_menu_dishes`; `cooking_batches.menu_day_id` chỉ còn là thực đơn chính. API mẻ nấu của bếp vẫn chỉ trả `menuDayId`, nên màn Chế biến không biết mẻ phục vụ thực đơn khối khác. Ví dụ 18/12: FP-CB-00060 Thịt kho tàu phục vụ 2 thực đơn khối (398 + 254 suất), đã nấu xong và lưu mẫu, nhưng món Thịt kho tàu của thực đơn khối thứ hai hiện "Chưa có lô, chờ nhập Đợt 1".

## User Scenarios & Testing _(mandatory)_

### User Story 1 - Bếp biết mẻ phục vụ những thực đơn nào (Priority: P1)

1. **Given** mẻ có dòng nối tới thực đơn A và B, **When** gọi danh sách / chi tiết mẻ của bếp, **Then** mẻ có `menuDayIds = [A, B]` (sắp xếp, không trùng) và `menuDayId` giữ nguyên thực đơn chính.
2. **Given** mẻ cũ chưa có dòng nối, **Then** `menuDayIds = [menuDayId]`.

## Requirements _(mandatory)_

- **FR-001**: `CookingBatchDetailDTO` và `CookingBatchSummaryDTO` có thêm `menuDayIds: string[]` lấy từ bảng nối của các món trong mẻ; không có dòng nối thì là `[menuDayId]`.
- **FR-002**: Không đổi `menuDayId`, bộ lọc, quyền, phạm vi trường hay schema (thêm trường, không phá API cũ).

## Success Criteria _(mandatory)_

- **SC-001**: Test đơn vị: mẻ nấu chung trả cả hai thực đơn, mẻ cũ trả thực đơn chính.
- **SC-002**: `tsc`, ESLint, Prettier, `test:unit` đạt.
