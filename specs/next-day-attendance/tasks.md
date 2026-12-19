# Tasks: Điểm danh trước mốc tạo Đợt 1

- [x] T001 Hạn điểm danh = mốc tạo Đợt 1 của ngày ăn − 30 phút (`batch1-meal.ts`) — FR-001
- [x] T002 Repository `isMealDayServed`: bữa cuối đã phân bổ (`MEAL_ALLOCATED_STATUSES`, class-meal-lock) — FR-002
- [x] T003 Service `nextDayWindow`: ngày đang điểm danh, mở sau khi ngày học trước phân bổ xong, chặn chưa mở/quá hạn — FR-002
- [x] T004 `getMySchedule` trả `opened` — FR-003
- [x] T005 Job tự chốt quá hạn cho mọi bữa — FR-004
- [x] T006 Email nhắc, mốc nhắc, nhãn quy trình — FR-005
- [x] T007 Nhập tự động Đợt 1 đúng ngày giao (`auto-send.service.ts`) — FR-007
- [x] T008 Test `meal-attendance`, `process-reminders`, `auto-send` — SC-001
- [x] T009 FE màn điểm danh GVCN — FR-006
- [x] T010 Gửi lại bữa đã gửi bếp trước hạn (service `saveDraft`, repository `clearPortionGroups`, FE nút "Gửi lại") — FR-008
- [x] T011 Chặn gửi lại khi ngày đã đặt hàng/lập mẻ; hoãn bước sau điểm danh tới khi đóng điểm danh (job) — FR-008, FR-009
- [x] T012 Đợt 1 theo ngày: hạn chót là mốc BGH ngày giao (tạo và gửi), trường có bữa sáng tạo sau khi điểm danh đóng (`supplier-onboarding.service.ts`, test `tests/supplier-onboarding.test.ts`) — FR-010, FR-011
- [x] T013 Job nhập tự động hẹn giờ mốc − 2 phút, không gửi sau mốc (`auto-send.service.ts`, `auto-send.runtime.ts`, test `tests/auto-send.test.ts`) — FR-012
- [x] T014 Tính hạn, cửa sổ, khóa gửi lại và tự chốt theo nhóm bữa — FR-013 đến FR-015
- [x] T015 Lập mẻ theo nhóm ngày không có đồ tươi, hỗ trợ món chung nhóm A/B — FR-016
- [x] T016 Nhắc việc theo nhóm bữa và thêm kiểm thử trường có nhiều bữa A — FR-017
