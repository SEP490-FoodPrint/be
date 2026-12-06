# Feature Specification: Hệ thống tự gửi đơn đồ tươi đúng mốc BGH

**Feature Branch**: `feat/batch1-auto-send-run`

**Created**: 2026-12-06

**Status**: Approved (User duyệt 06/12/2026, "ok làm phần 4")

**Input**: Trường bật "Nhập tự động" (specs/batch1-auto-send) thì hệ thống tự tạo và gửi đơn đồ tươi cho nhà cung cấp đúng mốc của BGH. BQL NL không phải bấm tạo đơn nhưng vẫn theo dõi đơn như bình thường.

## Clarifications

### Session 2026-12-06

- TH1 theo tuần + tự động: Đợt 1 vẫn là yêu cầu tuần do BQL NL tạo; Đợt 2 hệ thống tự gửi lúc mốc "Tạo yêu cầu nhập hàng đợt 2" (`SUPPLY_REQUEST_BATCH_2`) của ngày giao.
- TH3 theo ngày + tự động:
  - Đợt 1 tự gửi lúc mốc `SUPPLY_REQUEST_BATCH_1` của ngày liền trước ngày học kế tiếp (đơn Thứ Hai gửi vào Chủ nhật).
  - Đợt 2 tự gửi lúc mốc `SUPPLY_REQUEST_BATCH_2` của ngày giao.
  - Lớp chưa chốt điểm danh lúc đó thì hệ thống chốt đủ sĩ số bán trú.
- TH2, TH4 (không tự động): giữ nguyên.
- Không gửi được (chưa có thực đơn đã duyệt, hợp đồng hết hiệu lực, nguyên liệu không còn thuộc NCC, trường không có tài khoản ghi nhận...): không gửi, email BQL NL. Mỗi lý do báo một lần; hệ thống tự thử lại các lượt sau.
- Đơn tự gửi: trường không sửa, không hủy; danh sách đơn hiện "Hệ thống tự gửi". Nhà cung cấp xử lý như đơn thường.
- Theo tuần: sĩ số thực tế chênh với Đợt 1 (50% sĩ số bán trú) được bù qua Đợt 2. Đã có sẵn: yêu cầu tuần lưu ảnh chụp Đợt 1 từng ngày, Đợt 2 tính theo sĩ số đã chốt trừ phần Đợt 1; không đổi yêu cầu tuần đã gửi.
- Bật nhập tự động mà BGH chưa đặt đủ mốc: không chặn bật, báo BGH (màn cấu hình hiện mốc thiếu; email BGH mỗi ngày một lần vào ngày học hoặc ngày liền trước ngày học). Đợt thiếu mốc không tự gửi.

## User Scenarios & Testing _(mandatory)_

### User Story 1 - Tự gửi Đợt 1 theo ngày (Priority: P1)

1. **Given** trường theo ngày + tự động, mốc Đợt 1 lúc 15:00, **When** tới 15:00 Chủ nhật, **Then** hệ thống gửi đơn Đợt 1 cho Thứ Hai, mỗi NCC một đơn, trạng thái SENT, `autoSent = true`.
2. **Given** BQL NL đã tự tạo đơn Đợt 1 ngày đó, **Then** hệ thống không gửi thêm.

### User Story 2 - Tự gửi Đợt 2 (Priority: P1)

1. **Given** trường tự động (tuần hoặc ngày), **When** tới mốc Đợt 2 của ngày học, **Then** lớp chưa chốt được chốt đủ sĩ số và hệ thống gửi đơn Đợt 2.
2. **Given** Đợt 2 "không cần nhập", **Then** không gửi.

### User Story 3 - Không gửi được (Priority: P1)

1. **Given** NCC không có hợp đồng còn hiệu lực ngày giao, **Then** không tạo đơn nào của đợt đó, BQL NL nhận email nêu lý do.

### User Story 4 - Không tạo tay trùng (Priority: P2)

1. **Given** hệ thống đã tự gửi đợt của ngày, **When** BQL NL tạo đơn tay cùng đợt, **Then** 409.

## Requirements _(mandatory)_

- **FR-001**: Cột `supply_requests.auto_sent boolean NOT NULL DEFAULT false`.
- **FR-002**: Job 5 phút một lượt, không chạy chồng; tính đợt tới hạn theo FR mốc ở Clarifications. Ngày học theo năm học và ngày nghỉ của trường.
- **FR-003**: Lượng đặt = lượng hệ thống tính ở màn Đồ tươi (`loadFreshDemand`, Đợt 2 dùng lượng làm tròn), gom theo NCC, chọn hợp đồng như yêu cầu tuần (`pickContract`), lưu ảnh chụp hợp đồng, `sentAt`.
- **FR-004**: Người ghi nhận đơn (`created_by_user_id`): tài khoản BQL NL đang hoạt động tạo sớm nhất; không có thì BGH; không có ai thì báo lỗi theo FR-005.
- **FR-005**: Lỗi nghiệp vụ: không ghi gì (một transaction cho cả đợt), xếp email `email_outbox` cho từng BQL NL có email, khóa `auto-send:<trường>:<ngày>:<đợt>:<hash lý do>:<hash email>`.
- **FR-006**: Mã đơn `PN-<yyyymmdd>-TD-<8 ký tự đầu id trường>-D<đợt>[-<thứ tự NCC>]`.
- **FR-007**: Danh sách đơn phía trường trả `autoSent`; phía NCC không đổi.
- **FR-009**: Mốc cần có: theo ngày cần `SUPPLY_REQUEST_BATCH_1` và `SUPPLY_REQUEST_BATCH_2`; theo tuần cần `SUPPLY_REQUEST_BATCH_2`. `GET/PATCH /organizations/me/batch1-order-mode` trả `autoSendMissingMilestones` (tên mốc thiếu, rỗng khi tắt hoặc đủ). Job email BGH đang hoạt động có email, khóa `auto-send-milestone:<trường>:<ngày>:<hash email>`.
- **FR-008**: `POST /supply-requests` đồ tươi Đợt 1/2 trả 409 khi đã có đơn tự gửi cùng ngày, cùng đợt.

## Success Criteria _(mandatory)_

- **SC-001**: `tests/auto-send.test.ts`: mốc theo ngày/tuần, bỏ qua khi đã có đơn, email khi bị chặn, Đợt 2 không cần nhập, runtime.
- **SC-003**: `tests/organization.test.ts`: `autoSendMissingMilestones` theo chế độ và mốc đã đặt; `tests/auto-send.test.ts`: email BGH khi thiếu mốc.
- **SC-002**: `tests/supplier-onboarding.test.ts`: chặn tạo tay sau khi tự gửi.
