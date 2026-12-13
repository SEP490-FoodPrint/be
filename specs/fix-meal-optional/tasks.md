# Tasks: `fix/fix-meal-optional`

- [x] **T001**: Thêm migration `20270111000100_meal_complaint_optional_portion` bỏ `NOT NULL` của `meal_complaints.daily_meal_portion_id`; cập nhật `MealComplaint` trong `prisma/schema.prisma` (FR-003).
- [x] **T002**: `createComplaintSchema` nhận `dailyMealPortionId` tùy chọn, chuẩn hóa `""`/`null` (FR-001).
- [x] **T003**: `feedback.service.ts` chỉ kiểm tra phạm vi/trạng thái giao khi có suất ăn, lưu `NULL` khi không có; `feedback.repository.ts` nhận input nullable (FR-002).
- [x] **T004**: `meal` nullable trong `ComplaintResponseDTO` và `AuthorityComplaintSourceDTO`; cập nhật `toResponse`/`toDetail` (FR-004, FR-006).
- [x] **T005**: Bộ lọc tìm theo tên lớp dùng `DailyMealPortion: { is: … }` (FR-005).
- [x] **T006**: Cập nhật `tests/meal-complaint.test.ts`, `tests/authority-complaint.test.ts`, `tests/authorization.integration.test.ts`; chạy typecheck và unit test (FR-007).
- [x] **T007**: Bổ sung `specs/fix-meal-optional/{spec.md, plan.md, tasks.md}` và kiểm tra `npm run spec:check`.
