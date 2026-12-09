# Tasks: Cập nhật FoodPrint (nhánh dùng chung)

## 1. Gọi "chấm dứt thường" là "hủy liên kết"

- [x] T001 Đổi chữ nhánh không khẩn (`contract-termination.service.ts`) — FR-001, FR-002
- [x] T002 Chạy typecheck, lint, test `contract-termination` — SC-001

## 2. Tài xế và số điện thoại tài xế cho đơn giao theo ngày

- [x] T001 Validation + repository + service + DTO nhận và trả tài xế (`supplier-order`, `supply-week.validation.ts`) — FR-001, FR-002, FR-003
- [x] T002 Test `tests/supplier-order-creation.test.ts` (cập nhật dữ liệu mẫu, thêm kiểm tra tài xế) — SC-001

## 3. Đổi tên giờ của bữa: "giờ bắt đầu chế biến", "giờ hoàn thành phân bổ"

- [x] T001 Đổi chữ thông báo (`school-meal.service.ts`, `utils/meal-timeline.ts`) — FR-001, FR-002
- [x] T002 Cập nhật test `meal-timeline`, `school-meals`, `school-time-windows` — SC-001
- [x] T003 Đổi chữ chặn tạo/bắt đầu mẻ (`kitchen/meal-window.ts`), cập nhật test `meal-window`, `kitchen-batch-lifecycle`, `cooking-batch-groups` — FR-001, SC-001

## 4. Giờ giao xong do BGH cấu hình, NCC không sửa

- [x] T001 `delivery-due.ts`, `findDispatchDueAt`, `listDispatchDueAtBySchool`, `dispatchDueAt` ở chi tiết chuyến, chi tiết đơn và danh sách trường — FR-001, FR-002
- [x] T002 `dispatch` dùng giờ cấu hình — FR-003
- [x] T003 Test `findDispatchDueAt`, danh sách trường; cập nhật dữ liệu mẫu `supplier-order-creation` — SC-001

## 5. Nhập tự động: món lưu mẫu tự duyệt, BQL nguyên liệu không phải bấm

- [x] T001 `autoSent` ở `requests`, `isAutoSentDish`, tự duyệt trong `planOne` (`supply-round`) — FR-001, FR-002
- [x] T002 Test `isAutoSentDish` trong `tests/supply-round.test.ts` — SC-001

## 6. Giờ điểm danh phải trước mốc tạo yêu cầu nhập hàng Đợt 2

- [x] T001 `attendanceOrderIssue` và kiểm tra khi lưu mốc (`meal-timeline.ts`, `school-time-window.validation.ts`) — FR-001, FR-002
- [x] T002 Test `tests/school-time-windows.test.ts` (thêm test, đổi giờ điểm danh mẫu về 06:30) — SC-001

## 7. Email: link vào đúng cổng web và giao diện responsive

- [x] T001 `readClientOrigin` và đổi link email sang cổng FE — FR-001
- [x] T002 Template email 600px responsive — FR-002
- [x] T003 Test `tests/complaint-email.test.ts` (cập nhật và thêm) — SC-001
