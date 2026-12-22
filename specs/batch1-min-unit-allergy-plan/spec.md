# Feature Specification: Đợt 1 tối thiểu 1 đơn vị và lập mẻ khi dị ứng chỉ ở Đợt 2

**Feature Branch**: `fix/batch1-min-unit-allergy-plan`

**Created**: 2026-12-21

**Status**: Approved (User duyệt 21/12/2026)

**Input**: Ngày 21/12 (DB local) Đợt 1 nhận đủ hàng nhưng vòng Đợt 1 kẹt `IN_REVIEW`, không tạo được đơn Đợt 2: "Thịt kho tàu" (món riêng nhóm dị ứng) báo "Chưa có số suất của đợt cho món trong thực đơn"; "bánh mì kẹp thịt" báo "Không đủ nguyên liệu trong kho: Thịt viên sạch" vì Thịt viên 0,8 kg bị làm tròn xuống 0 ở Đợt 1.

## Clarifications

### Session 2026-12-21

- Đợt 1 vẫn làm tròn xuống số nguyên của đơn vị đặt; riêng khi kết quả là 0 mà Đợt 1 có nhu cầu thì đặt 1 đơn vị (1 đơn vị đã bao phần mẫu đặt thêm). Đợt 2 trừ lại phần dư.
- Món không có suất Đợt 1 (dị ứng tính ở Đợt 2, specs/allergy-batch2-only) được bỏ qua khi lập mẻ Đợt 1; Đợt 2 lập mẻ cho món.
- Nấu chung: món chỉ có mẻ Đợt 2 mà mẻ quá nhỏ để cắt mẫu thì đơn Đợt 2 đặt thêm phần mẫu và lập mẻ giữ trước phần đó (trước đây Đợt 1 làm việc này). Nấu riêng có NCC lấy thêm mẫu trên lô (TOP_UP).

## User Scenarios & Testing _(mandatory)_

1. **Given** Đợt 1 cần 0,8 kg thịt viên, **When** tính đơn Đợt 1, **Then** đặt 1 kg, phần lẻ chuyển Đợt 2 là 0, phần dư 0,2 kg.
2. **Given** Đợt 1 đã đặt 1 kg, **When** tính đơn Đợt 2, **Then** lượng Đợt 2 trừ 0,2 kg (không âm). Đơn cũ Đợt 1 đặt 0 kg thì không trừ.
3. **Given** món thay thế chỉ thuộc nhóm suất riêng, **When** lập mẻ Đợt 1, **Then** không báo lỗi, không có mẻ; vòng Đợt 1 lên `READY` khi các món khác xong.
4. **Given** trường nấu chung, món thay thế 1 suất ở Đợt 2, **When** tính đơn Đợt 2, **Then** đặt thêm một phần mẫu; món đã có mẻ Đợt 1 thì không.

## Requirements _(mandatory)_

- **FR-001**: `computeFreshDemand` Đợt 1: làm tròn xuống ra 0 mà nhu cầu > 0 (và không có phần bữa đặt đủ) thì đặt 1 đơn vị, ghi `batch1ExcessQuantity`. Đợt 2 (`loadFreshDemand`, `loadForecastDemand`) trừ phần dư qua `batch1ExcessByEntry` + `applyBatch1Excess`, chỉ khi lượng Đợt 1 đã đặt thật đủ phần làm tròn lên (dự trù chưa có đơn thì giả định có).
- **FR-002**: `planRoundDish` Đợt 1: món 0 suất được bỏ qua (`deferredToBatch2`), kế hoạch món xong không có mẻ.
- **FR-003**: Nấu chung: `CalcInput.batch2SampleExtras` cho Đợt 2 đặt thêm mẫu với món không có suất Đợt 1; `demandContext` Đợt 2 giữ trước suất + mẫu cho các người dùng đó (`smallBatchReservations`).

## Ngoài phạm vi

- Không đổi dữ liệu ngày 21/12 đã giao: sau khi chạy bản sửa, mở lại màn Đợt 1/Đợt 2 để hệ thống lập lại các món lỗi (bánh mì vẫn thiếu Thịt viên ở Đợt 1 vì đơn cũ đã đặt 0 kg).

## Success Criteria _(mandatory)_

- **SC-001**: `tests/fresh-demand.test.ts`, `tests/batch1-meal-sample.test.ts` và các test lập mẻ, đặt hàng qua; `npm run test:unit`, `tsc`, ESLint, Prettier sạch.
