# Feature Specification: Tạo yêu cầu Đợt 1 chốt luôn bữa sáng của lớp chưa điểm danh

**Feature Branch**: `feat/batch1-order-finalize-breakfast`

**Created**: 2026-12-14

**Status**: Approved (User yêu cầu 14/12/2026)

**Input**: Khi BQL NL bấm tạo yêu cầu Đợt 1 mà GVCN chưa điểm danh, bữa sáng lấy luôn đủ sĩ số bán trú. Bỏ điều kiện phải đợi điểm danh đóng (specs/next-day-attendance FR-010).

## Clarifications

### Session 2026-12-14

- "Bữa sáng" là bữa giữa mốc "Nhận đơn hàng đợt 1" và "Nhận đơn hàng đợt 2" (`loadFullBatch1Meals`), nấu bằng hàng Đợt 1.
- Chọn "Bỏ chặn, bấm là chốt": tạo Đợt 1 theo ngày được bất cứ lúc nào trước mốc BGH của ngày giao; không còn 409 "Điểm danh ngày giao … chưa đóng".
- Chốt giống job quá hạn điểm danh: số suất = sĩ số bán trú, suất dị ứng = số em từng nhóm (không ai vắng), chia nhóm suất theo thực đơn đã duyệt. Lớp đã chốt bữa sáng, lớp không có thực đơn bữa sáng thì giữ nguyên.
- Người chốt ghi là GVCN; lớp chưa có GVCN thì là người tạo đơn (job vẫn bỏ qua lớp chưa có GVCN như cũ).
- Chỉ chốt bữa sáng; trưa/xế GVCN vẫn điểm danh như cũ. Bữa sáng đã chốt thì GVCN không gửi lại được (ngày đã đặt hàng, specs/next-day-attendance FR-008).
- Bỏ mốc trừ 30 phút (User 14/12/2026): điểm danh ngày D đóng đúng mốc "Tạo yêu cầu nhập hàng đợt 1" của D (vd. Minh Khai 07:00). Trước mốc: tạo đơn được và chốt bữa sáng lớp chưa điểm danh; sau mốc: job đóng điểm danh chốt mọi bữa như cũ. Nhắc GVCN và lịch điểm danh lấy hạn mới.
- Khung giờ vận hành chỉ để thông báo, trước hay sau vẫn làm được (User 14/12/2026), trừ: (1) tạo/gửi yêu cầu Đợt N sau giờ giao "Nhận đơn hàng đợt N" của ngày giao thì không được; (2) bếp giữ chặn tạo mẻ/bắt đầu nấu sau giờ kết thúc bữa (giờ phân bổ) và trước giờ kết thúc bữa liền trước. Điểm danh giữ chặn sau hạn (job tự chốt).
- Nhập tự động Đợt 1 (tự gửi) chốt cùng cách. Đợt 1 theo tuần không chốt (tạo trước nhiều ngày).

## User Scenarios & Testing _(mandatory)_

### User Story 1 - BQL NL tạo Đợt 1 khi lớp chưa điểm danh (Priority: P1)

1. **Given** trường có bữa sáng, 1A chưa điểm danh bữa sáng ngày giao (sĩ số 32, 2 em dị ứng tôm), 1C đã chốt 27, **When** BQL NL tạo yêu cầu Đợt 1 trước mốc BGH, **Then** đơn được tạo; 1A bữa sáng chốt 32, dị ứng tôm 2, chia nhóm suất; 1C giữ 27.
2. **Given** chiều hôm trước, điểm danh ngày giao chưa đóng, **When** tạo Đợt 1, **Then** tạo được (không 409 chưa đóng) và chốt như trên.
3. **Given** quá mốc BGH, **When** tạo Đợt 1, **Then** 409 "Đã qua mốc …", không chốt gì.
4. **Given** trường không có bữa sáng, **When** tạo Đợt 1, **Then** không chốt bữa nào.

## Requirements _(mandatory)_

- **FR-001**: Tạo đơn nháp Đợt 1 đồ tươi theo ngày không còn đợi điểm danh ngày giao đóng (thay FR-010 của specs/next-day-attendance); hạn chót theo FR-006.
- **FR-002**: Trong cùng transaction tạo đơn, trước khi tính suất, lớp đang hoạt động có suất bán trú chưa chốt bữa sáng ngày giao (có thực đơn bữa đó) được chốt đủ sĩ số bán trú, dị ứng đủ số em, chia nhóm suất; người chốt là GVCN hoặc người tạo đơn.
- **FR-003**: Nhập tự động Đợt 1 chốt như FR-002 trong transaction gửi đơn.
- **FR-004**: Job quá hạn điểm danh dùng chung bước chốt một lớp × một bữa, giữ nguyên hành vi.
- **FR-006**: Tạo hoặc gửi đơn đồ tươi theo ngày Đợt 1/Đợt 2 bị 409 khi đã qua mốc "Nhận đơn hàng đợt N" của chính ngày giao (thay hạn chót "Tạo yêu cầu nhập hàng đợt 1" của specs/next-day-attendance FR-010/FR-011); mốc "Tạo yêu cầu" chỉ để nhắc. Chưa cấu hình mốc thì không chặn. Đơn tuần không bị chặn khi gửi.
- **FR-005**: Hạn điểm danh ngày D của trường có bữa sáng = mốc "Tạo yêu cầu nhập hàng đợt 1" của D (`BATCH1_ATTENDANCE_LEAD_MINUTES = 0`), thay "mốc − 30 phút" của specs/next-day-attendance FR-001; áp cho GVCN gửi/gửi lại, lịch, job tự chốt, nhắc việc.

## Success Criteria _(mandatory)_

- **SC-001**: Test `tests/batch1-order-finalize-breakfast.test.ts`, `tests/supplier-onboarding.test.ts`, `tests/auto-send.test.ts`, `tests/meal-attendance.test.ts`, `tests/process-reminders.test.ts` qua.
