# Feature Specification: Điểm danh trước mốc tạo Đợt 1 (trường có bữa sáng)

**Feature Branch**: `feat/next-day-attendance`

**Created**: 2026-12-07

**Status**: Approved (User yêu cầu 07/12/2026)

**Input**: Trường có bữa sáng (bữa sau Đợt 1) bắt buộc nhập Đợt 1 theo ngày. Khi phân bổ xong bữa trưa Thứ Tư, GVCN điểm danh được cho Thứ Năm (cả ngày) và điều chỉnh lại được, trong khoảng từ lúc phân bổ xong Thứ Tư tới 30 phút trước mốc tạo yêu cầu Đợt 1 của Thứ Năm. Yêu cầu Đợt 1 giữ logic cũ: ngày nào tạo ngày đó, theo giờ BGH cấu hình.

## TASK-36 · Hạn theo nhóm bữa

User duyệt PR1 backend ngày 19/12/2026. Các quy tắc dưới đây thay thế phần tương ứng của FR-001 đến FR-005, FR-008 và FR-009, cùng FR-005 của `specs/batch1-order-finalize-breakfast` đối với bữa B.

- **FR-013** Bữa nhóm A là bữa đang hoạt động bắt đầu sau mốc nhận Đợt 1 và trước mốc nhận Đợt 2. Nhóm B gồm các bữa đang hoạt động còn lại. Hạn A là mốc tạo yêu cầu Đợt 1, hạn B là mốc “Điểm danh”, đều tính trên ngày ăn theo giờ Việt Nam.
- **FR-014** Với bữa có hạn, ngày đang điểm danh là ngày học sớm nhất từ hôm nay còn trong hạn. Cửa sổ mở sau giờ kết thúc bữa cuối có thực đơn của ngày học trước. Lịch GVCN trả nhóm và cửa sổ của từng bữa. Bữa B thiếu mốc “Điểm danh” chỉ khai hôm nay, giữ quy tắc chốt cũ. Khi qua hạn, job tự chốt đủ sĩ số bán trú cho từng bữa chưa chốt.
- **FR-015** Trong hạn, bữa A đã chốt giữ các khóa gửi lại hiện tại. Bữa B đã chốt khóa gửi lại khi có đơn Đợt 2 đang hiệu lực, đợt cung ứng số 2, phân bổ của bữa, hoặc mẻ của chính bữa đó trong ngày không có đơn đồ tươi.
- **FR-016** Ngày không có đồ tươi lập mẻ nhóm A khi đã qua hạn A và đủ điểm danh nhóm A. Nhóm B lập mẻ khi đủ điểm danh nhóm B. Món chung hai nhóm có mẻ riêng cho từng bữa. Chỉ kết luận Đợt 2 khi đủ điểm danh cả ngày. Lượng đặt và luồng nhận đồ tươi giữ quy tắc hiện hành.
- **FR-017** Nhắc việc Đợt 1 nêu tên bữa A và hạn A. Nhắc “Điểm danh” áp dụng cho nhóm B có thực đơn theo hạn B, kể cả trường chỉ có nhóm B.

## Clarifications

### Session 2026-12-07

- Đợt 1 theo ngày của ngày D: mốc "Tạo yêu cầu nhập hàng đợt 1" của BGH tính trên chính ngày D là hạn chót (tạo trước được, sau thì không; nhập tự động gửi lúc mốc − 2 phút) (thứ tự mốc trong ngày: tạo Đợt 1 → nhận Đợt 1 → tạo Đợt 2 → nhận Đợt 2). Nhập tự động (specs/batch1-auto-send-run) trước đây gửi Đợt 1 vào hôm trước: sửa lại cho đúng.
- Trường có bữa sáng: bữa đang hoạt động có giờ phát sau mốc "Nhận đơn hàng đợt 1" và trước mốc "Nhận đơn hàng đợt 2". Chế độ Đợt 1 bắt buộc theo ngày (specs/batch1-auto-send). Trường không có bữa sáng giữ nguyên điểm danh trong ngày.
- Điểm danh ngày D gồm mọi bữa đang hoạt động của D. Mở khi ngày học liền trước D đã phân bổ xong (đã phân bổ bữa cuối cùng của ngày, không cố định bữa nào: mọi lớp đã chốt và đã phân bổ mọi bữa có thực đơn duyệt, không cần đợi bàn giao; ngày đó không có thực đơn thì mở luôn; không có ngày học trước thì mở luôn). Đóng ở mốc tạo Đợt 1 của ngày D trừ 30 phút.
- Trong khoảng mở, GVCN gửi bếp như hiện tại và được **gửi lại** bữa đã gửi bếp: hệ thống ghi đè số suất, suất dị ứng, chốt lại ngay và chia lại nhóm suất; bữa đã có phân bổ thì không gửi lại. Hết hạn thì khóa. Ngày đang điểm danh là ngày học sớm nhất từ hôm nay chưa quá hạn.
- Quá hạn mà lớp chưa chốt: hệ thống chốt đủ sĩ số bán trú cho mọi bữa của ngày.
- Nhắc GVCN theo quy trình `BATCH1_MEAL_ATTENDANCE`, tên "Điểm danh ngày học kế tiếp", hạn theo mốc mới.

## User Scenarios & Testing _(mandatory)_

Mốc: tạo Đợt 1 05:00, nhận Đợt 1 06:00, bữa sáng 07:00, nhận Đợt 2 09:00.

### User Story 1 - Điểm danh Thứ Năm (Priority: P1)

1. **Given** Thứ Tư mới phân bổ bữa trưa, bữa cuối (bữa chiều) chưa phân bổ, **When** GVCN gửi điểm danh Thứ Năm, **Then** 422 "mở sau khi phân bổ xong các bữa của ngày học trước đó".
2. **Given** Thứ Tư đã phân bổ bữa cuối (chưa cần bàn giao), **When** GVCN gửi bữa sáng, bữa trưa Thứ Năm, **Then** lưu được; lịch trả hạn 04:30 Thứ Năm.
3. **When** 04:00 Thứ Năm GVCN sửa điểm danh Thứ Năm, **Then** lưu được.
4. **When** 05:00 Thứ Năm, **Then** 422 quá hạn 04:30; lịch chuyển sang Thứ Sáu.

### User Story 2 - Nhập tự động Đợt 1 đúng ngày (Priority: P1)

1. **When** 05:00 Thứ Hai, **Then** hệ thống gửi Đợt 1 của Thứ Hai; Chủ nhật không gửi gì.

### User Story 3 - Quá hạn tự lấy đủ sĩ số (Priority: P1)

1. **Given** lớp chưa chốt Thứ Năm, **When** qua 04:30 Thứ Năm, **Then** job tự chốt đủ sĩ số mọi bữa Thứ Năm.

## Requirements _(mandatory)_

- **FR-001**: Hạn điểm danh ngày D = mốc tạo yêu cầu Đợt 1 của ngày D − 30 phút.
- **FR-002**: Trường có bữa sáng: `POST /meal-portions` và `POST /meal-portions/:id/finalize` với mọi bữa chỉ nhận ngày đang điểm danh, sau khi ngày học trước đó phân bổ xong và trước hạn.
- **FR-003**: `GET /meal-portions/my-class/schedule` trả thêm `opened`; trường có bữa sáng thì mọi bữa `nextDay: true` với ngày đang điểm danh.
- **FR-004**: Job tự chốt quá hạn áp dụng mọi bữa của trường có bữa sáng.
- **FR-005**: Email nhắc nói điểm danh các bữa của ngày, mốc nhắc theo hạn mới.
- **FR-006**: FE GVCN: thẻ điểm danh gồm mọi bữa; chưa mở thì báo chờ phân bổ xong.
- **FR-007**: Nhập tự động theo ngày gửi Đợt 1 của ngày học D lúc mốc tạo Đợt 1 của chính ngày D.
- **FR-008**: Trường có bữa sáng, trước hạn: `POST /meal-portions` với bữa đã chốt thì ghi đè, chốt lại và chia lại nhóm suất; bữa đã phân bổ, hoặc ngày đã có đơn đồ tươi (không tính nháp/hủy), đợt cung ứng hay mẻ nấu thì trả 409. FE thẻ đã gửi bếp có nút "Gửi lại" tới hạn.
- **FR-009**: Trường có bữa sáng: GVCN chốt trong khoảng điểm danh trước thì chưa chạy bước sau điểm danh (lập mẻ ngày không đồ tươi, kết luận Đợt 2). Job 5 phút chạy bước này khi đã đóng điểm danh ngày D, mọi lớp đã chốt, ngày chưa có đơn đồ tươi và chưa có đợt Đợt 1; ngày có đơn đồ tươi chạy theo luồng nhận hàng như cũ.
- **FR-010**: Mốc "Tạo yêu cầu nhập hàng đợt 1" của BGH tính trên chính ngày giao D là **hạn chót** của Đợt 1 đồ tươi theo ngày: BQL NL tạo trước mốc được, sau mốc thì 409. Khi tạo, trường có bữa sáng còn phải đợi điểm danh ngày D đóng (mốc − 30 phút), trước đó 409 nêu giờ đóng. Chưa cấu hình mốc thì không chặn.
- **FR-011**: Gửi đơn nháp Đợt 1 đồ tươi theo ngày cho NCC sau mốc của ngày giao trả 409; đơn Đợt 1 theo tuần không bị chặn.
- **FR-012**: Nhập tự động không chạy định kỳ: job hẹn giờ đúng mốc "Tạo yêu cầu nhập hàng" (Đợt 1 theo ngày, Đợt 2) của BGH − 2 phút và chỉ gửi trong khoảng [mốc − 2 phút, mốc]; sau mốc không gửi, không thử lại. Job đọc lại lịch tối đa mỗi 30 phút để nhận mốc mới (lượt đọc lịch không gửi đơn).

## Success Criteria _(mandatory)_

- **SC-001**: `tests/meal-attendance.test.ts`, `tests/process-reminders.test.ts`, `tests/auto-send.test.ts`, `tests/supplier-onboarding.test.ts` qua; `tsc`, ESLint, Prettier sạch.
