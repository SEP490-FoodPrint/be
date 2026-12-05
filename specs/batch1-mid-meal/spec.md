# Feature Specification: Bữa giữa Đợt 1 và Đợt 2

**Feature Branch**: `feat/batch1-mid-meal`

**Created**: 2026-12-05

**Status**: Approved (User duyệt 05/12/2026)

**Input**: Trường cấu hình được nhiều bữa (`school_meals`). Hai bữa trưa và xế chiều vẫn chế biến sau khi nhận đủ cả hai đợt. Bữa phát **trước khi Đợt 2 về** (ví dụ xế sáng 08:30, Đợt 2 về 09:30) không chờ được Đợt 2: Đợt 1 ngoài phần cố định ~50% giao thêm đủ suất cho bữa đó, bữa đó nấu ngay khi Đợt 1 nhận đủ. Tiền đề: `specs/dynamic-school-meals/`, `specs/school-meal-time-rules/`, `specs/weekly-batch1-order/`.

## Clarifications

### Session 2026-12-05

- Bữa giữa đặt 100% sĩ số đăng ký của từng khối ở Đợt 1 (không chia 50%), không có phần ở Đợt 2.
- Hệ thống tự nhận biết bữa giữa theo giờ, không thêm cấu hình: bữa đang hoạt động có hạn nấu xong (`cook_cutoff`, thiếu thì dùng `serving_start`) **sớm hơn** mốc "Nhận đơn hàng đợt 2" (`DELIVERY_RECEIPT_BATCH_2`). Trường chưa có mốc Đợt 2 hoặc bữa chưa có giờ → không có bữa giữa (như cũ). Luật áp như nhau cho `LUNCH`/`AFTERNOON`.
- Loại bữa và suất được chốt khi tạo Đợt 1 (lưu theo ngày); BGH đổi giờ sau đó không đổi đơn đã gửi.
- Mẫu lưu của bữa giữa cắt từ mẻ Đợt 1 (cả nấu riêng và nấu chung), không bù ở Đợt 2.
- Bữa phát trước cả khi Đợt 1 về: ngoài phạm vi. Ngày không có đồ tươi (`ROUND1_NO_FRESH`): giữ nguyên.

## User Scenarios & Testing _(mandatory)_

### User Story 1 - BQL NL đặt Đợt 1 có bữa giữa (Priority: P1)

1. **Given** trường có bữa xế sáng (hạn nấu 08:15) và mốc nhận Đợt 2 là 09:30, **When** xem nhu cầu tuần, **Then** mỗi ngày có xế sáng hiển thị bữa giữa và suất 100% từng khối; lượng đặt = 50% các bữa thường + 100% bữa giữa.
2. **When** tạo yêu cầu tuần, **Then** lưu suất bữa giữa theo (ngày, bữa, khối) cùng mốc Đợt 1.
3. **Given** trường chỉ có trưa/xế chiều (hoặc chưa có mốc Đợt 2), **Then** kết quả như trước.

### User Story 2 - Bếp nấu bữa giữa ngay sau Đợt 1 (Priority: P1)

1. **Given** mọi đơn Đợt 1 của ngày đã nhận và mẻ Đợt 1 đã lập, **Then** mẻ của bữa giữa chuyển "Chính thức" (`CONFIRMED`) ngay, không chờ Đợt 2; luật giờ bữa ăn hiện hành vẫn áp khi bấm "Nấu".
2. Mẻ bữa giữa luôn cắt mẫu trong mẻ, kể cả trường nấu chung.

### User Story 3 - Đợt 2 bỏ qua bữa giữa (Priority: P1)

1. **When** tính Đợt 2, **Then** bữa giữa không có suất, không tính thiếu hụt Đợt 1, không bù mẫu, không ảnh hưởng quyết định "không cần Đợt 2".
2. Lớp chưa chốt điểm danh bữa giữa không chặn tạo Đợt 2.
3. Mẻ Đợt 2 không gộp vào mẻ bữa giữa; trưa/xế chiều xác nhận như cũ.

## Requirements _(mandatory)_

- **FR-001**: Migration bảng `supply_batch1_meal_portions` (school_id, delivery_date, school_meal_id, grade_id, portions ≥ 0, created_at), khóa chính 4 cột, FK tới `school_meals(id, school_id)` và `school_grades(school_id, id)`.
- **FR-002**: Hàm thuần nhận biết bữa giữa theo luật ở Clarifications.
- **FR-003**: Nhu cầu Đợt 1 (`loadFreshDemand(…, 1)`): bữa giữa dùng 100% suất kế hoạch khối; khi đã có mốc thì đọc mốc. Kết quả trả `midMeals` (mã, tên, suất theo khối). `saveBatch1Snapshot` lưu thêm suất bữa giữa.
- **FR-004**: Nhu cầu Đợt 2, quyết định "không cần Đợt 2" và kiểm tra lớp chưa chốt bỏ qua bữa giữa đã chốt ở mốc.
- **FR-005**: Lập mẻ Đợt 1 dùng suất bữa giữa từ mốc; lập mẻ Đợt 2 không có suất/thiếu hụt của bữa giữa; mẻ bữa giữa dùng mẫu `CUT`; phần bù mẫu Đợt 2 và hoàn mẫu kho bỏ mẻ bữa giữa.
- **FR-006**: Sau khi nhận hàng/lập mẻ: khi Đợt 1 `READY`/`CLOSED`, mọi đơn Đợt 1 đã nhận và mọi mẻ Đợt 1 của bữa giữa đã `ROUND1_APPROVED` → kiểm tồn rồi chuyển các mẻ đó sang `CONFIRMED`.
- **FR-007**: `GET /supply-request-weeks/demand` trả `midMeals` từng ngày.

## Success Criteria _(mandatory)_

- **SC-001**: Test thuần: nhận biết bữa giữa; Đợt 1 100% cho bữa giữa; Đợt 2 bỏ bữa giữa; điểm danh bỏ bữa giữa; trường 2 bữa cũ không đổi.
- **SC-002**: `tsc`, ESLint, Prettier, `test:unit` đạt. Migration chạy được trên PostgreSQL local.
