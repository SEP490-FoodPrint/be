# Tasks: Tạm dừng bán trú khi chấm dứt khẩn

- [x] T001 Migration + Prisma model `SchoolMealPause`
- [x] T002 Rules thuần và mẫu thư NCC / phụ huynh (`meal-pause.rules.ts`)
- [x] T003 Repository + service + routes `/meal-pauses`
- [x] T004 Tích hợp `contract-termination` (payload, tạo, rút, hoàn tất, chi tiết)
- [x] T005 Test `tests/meal-pause.test.ts` và thêm vào `test:unit`
- [x] T006 Đợt nghỉ không ngày kết thúc, nút gửi thông báo bán trú trở lại, job hủy tiếp đơn
- [x] T007 Cảnh báo/email nhắc trước ngày bán trú trở lại
- [x] T008 `planOne` luôn tự duyệt; quét món còn chờ kho duyệt (`supply-round.service.ts`) — FR-009, FR-010
- [x] T009 Bỏ `isAutoSentDish` và test tương ứng; bỏ `autoSent` ở `requests` — FR-011
