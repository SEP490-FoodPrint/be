# Feature Specification: Nhập tự động và khóa theo tuần khi có bữa sáng

**Feature Branch**: `feat/batch1-auto-send`

**Created**: 2026-12-06

**Status**: Approved (User duyệt 06/12/2026)

**Input**: Ban Giám hiệu (BGH) có thêm nút bật/tắt "Nhập tự động" ở màn cấu hình nhập hàng Đợt 1 (mặc định tắt). Trường có bữa giữa Đợt 1 và Đợt 2 ("bữa sáng") bắt buộc nhập Đợt 1 theo ngày.

## Clarifications

### Session 2026-12-06

- Bốn trường hợp:
  - TH1 theo tuần + tự động: yêu cầu tuần Đợt 1 vẫn do BQL NL tạo; Đợt 2 hệ thống tự gửi.
  - TH2 theo tuần + không tự động: như hiện tại.
  - TH3 theo ngày + tự động: Đợt 1 và Đợt 2 hệ thống tự gửi.
  - TH4 theo ngày + không tự động: như cũ.
- Đợt này chỉ lưu cấu hình và khóa theo tuần. Việc tự gửi đơn đúng mốc làm ở đợt sau.
- Bữa sáng = bữa đang hoạt động có giờ bắt đầu phát sau mốc "Nhận đơn hàng đợt 1" và trước mốc "Nhận đơn hàng đợt 2".
- Trường có bữa sáng: không chọn được "theo tuần" (409). Khi BGH lưu bữa hoặc mốc làm xuất hiện bữa sáng, trường đang theo tuần tự chuyển sang theo ngày. Yêu cầu tuần đã tạo vẫn chạy đến hết tuần.

## User Scenarios & Testing _(mandatory)_

### User Story 1 - BGH bật nhập tự động (Priority: P1)

1. **When** BGH bật "Nhập tự động" và lưu, **Then** `supplyAutoSend = true`; tắt thì `false`.

### User Story 2 - Khóa theo tuần (Priority: P1)

1. **Given** trường có bữa sáng, **When** BGH chọn theo tuần, **Then** 409; màn cấu hình hiện lựa chọn theo tuần bị khóa kèm lý do.
2. **Given** trường đang theo tuần, **When** BGH đổi giờ bữa hoặc mốc làm xuất hiện bữa sáng, **Then** trường chuyển sang theo ngày.

## Requirements _(mandatory)_

- **FR-001**: Cột `schools.supply_auto_send boolean NOT NULL DEFAULT false`.
- **FR-002**: `GET /organizations/me/batch1-order-mode` trả `batch1OrderMode`, `supplyAutoSend`, `weeklyLocked`.
- **FR-003**: `PATCH /organizations/me/batch1-order-mode` nhận `batch1OrderMode?`, `supplyAutoSend?` (ít nhất một); chọn theo tuần khi `weeklyLocked` thì 409.
- **FR-004**: Lưu bữa (`school-meal`) hoặc mốc (`school-time-window`) gọi `enforceDailyForBatch1Meal`.
- **FR-005**: FE BGH: nút "Nhập tự động" với mô tả theo cách nhập; khóa lựa chọn theo tuần khi `weeklyLocked`.

## Success Criteria _(mandatory)_

- **SC-001**: `tests/organization.test.ts`, `tests/school-meals.test.ts`, `tests/school-time-windows.test.ts` qua; `tsc`, ESLint, Prettier sạch.
