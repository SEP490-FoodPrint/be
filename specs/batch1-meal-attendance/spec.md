# Feature Specification: Điểm danh bữa sáng hôm sau (bữa giữa Đợt 1 và Đợt 2)

**Feature Branch**: `feat/batch1-meal-attendance`

**Created**: 2026-12-06

**Status**: Approved (User duyệt 06/12/2026)

**Input**: GVCN điểm danh bữa sáng của ngày học kế tiếp, hạn 1 tiếng trước mốc "Tạo yêu cầu nhập hàng đợt 1" của Ban Giám hiệu (BGH); quá hạn lấy đủ sĩ số bán trú; System Admin cấu hình nhắc cho quy trình mới. Giao diện điểm danh rộng như các màn khác.

## Clarifications

### Session 2026-12-06

- "Bữa sáng" = bữa đang hoạt động có giờ bắt đầu phát sau mốc "Nhận đơn hàng đợt 1" và trước mốc "Nhận đơn hàng đợt 2" của trường. Suy ra từ giờ, không thêm cột.
- Hạn điểm danh cho ngày ăn D = mốc "Tạo yêu cầu nhập hàng đợt 1" của ngày D−1 trừ 60 phút (giờ Việt Nam). Ăn Thứ Hai thì hạn là Chủ nhật: Thứ Sáu điểm danh được qua cuối tuần.
- Chỉ điểm danh cho ngày học kế tiếp (bỏ cuối tuần, ngày nghỉ, ngoài năm học); không điểm danh bữa này trong ngày ăn.
- Quá hạn mà lớp chưa chốt: hệ thống chốt đủ sĩ số bán trú, suất dị ứng bằng số em từng nhóm, người chốt ghi là GVCN của lớp.
- BGH chưa cấu hình mốc tạo yêu cầu Đợt 1: không điểm danh được bữa này, báo nhờ BGH cấu hình.
- Đợt 1 đặt đủ suất bữa này, các bữa khác 50%; tự động gửi đơn: làm ở các đợt sau.

## User Scenarios & Testing _(mandatory)_

### User Story 1 - GVCN điểm danh bữa sáng hôm sau (Priority: P1)

1. **Given** mốc nhận hàng Đợt 1 06:00, Đợt 2 09:00, tạo yêu cầu Đợt 1 14:00 và bữa sáng 07:00, **When** 08:00 Thứ Tư GVCN gửi bữa sáng Thứ Năm, **Then** lưu được.
2. **When** gửi bữa sáng cho hôm nay, **Then** 422 nêu ngày học kế tiếp.
3. **When** 14:00 Thứ Tư (đã quá 13:00), **Then** 422 nêu hạn đã qua.

### User Story 2 - Quá hạn tự lấy đủ sĩ số (Priority: P1)

1. **Given** lớp chưa chốt bữa sáng Thứ Năm, **When** qua 13:00 Thứ Tư, **Then** job tự chốt đủ sĩ số bán trú.

### User Story 3 - Nhắc GVCN (Priority: P2)

1. **Given** System Admin cài nhắc "Điểm danh bữa sáng hôm sau" trước 30 phút, **When** 12:30 Thứ Hai và Thứ Ba có thực đơn bữa sáng, **Then** GVCN nhận email nhắc điểm danh bữa sáng Thứ Ba hạn 13:00.
2. Ăn Thứ Hai thì nhắc vào Chủ nhật.

## Requirements _(mandatory)_

- **FR-001**: Thêm quy trình `BATCH1_MEAL_ATTENDANCE` ("Điểm danh bữa sáng hôm sau", mặc định nhắc GVCN), mốc suy ra, trường không nhập.
- **FR-002**: `POST /meal-portions`, `POST /meal-portions/:id/finalize` với bữa sáng chỉ nhận ngày học kế tiếp và trước hạn; bữa thường giữ quy tắc chỉ hôm nay.
- **FR-003**: `GET /meal-portions/my-class/schedule` trả từng bữa: `mealType`, `name`, `nextDay`, `date`, `deadline`, `closed`, `configured`.
- **FR-004**: Job 5 phút tự chốt đủ sĩ số bữa sáng quá hạn cho lớp chưa chốt (có thực đơn, có GVCN).
- **FR-005**: Nhắc theo quy tắc System Admin; mốc rơi cả cuối tuần; chỉ nhắc khi ngày ăn có thực đơn bữa đó.
- **FR-006**: FE GVCN: màn điểm danh full width; thẻ "Hôm nay" và thẻ "Bữa sáng hôm sau" kèm hạn.

## Success Criteria _(mandatory)_

- **SC-001**: `tests/meal-attendance.test.ts`, `tests/process-reminders.test.ts` qua; `tsc`, ESLint, Prettier sạch.
