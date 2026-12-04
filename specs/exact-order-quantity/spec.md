# Feature Specification: Lượng đặt đồ tươi tính từ định lượng chưa làm tròn

**Feature Branch**: `fix/exact-order-quantity`

**Created**: 2026-12-04

**Status**: Approved (User duyệt 04/12/2026)

**Input**: Lượng đặt đồ tươi đang làm tròn định lượng 1 suất của khối (required × khẩu phần / mốc chuẩn) tới 3 chữ số rồi mới nhân số suất. Vd. mốc chuẩn 30 g có 10 g gà, khối A khẩu phần 10 g (500 suất), khối B 20 g (200 suất): hệ thống tính 500 × 3,333 + 200 × 6,667 = 2.999,9 g thay vì 500 × 10×10/30 + 200 × 10×20/30 = 3.000 g. Với đơn vị đặt kg, bước `mul` (6 chữ số) còn làm tròn định lượng 1 suất lần nữa.

## Clarifications

### Session 2026-12-04

- Chỉ đổi phần đặt hàng (màn Đồ tươi: Đợt 1, Đợt 2, kiểm tra đủ hàng). Lập mẻ, phân bổ, định lượng thực đơn (numeric(14,3)) giữ nguyên 3 chữ số; bếp lấy lô làm tròn lên tới 1 g nên phần lệch đã được bù.
- Không làm tròn gam nguyên cho lượng cấp từng lớp (không màn hình nào hiển thị lượng này).
- Định lượng 1 suất hiển thị trong chi tiết đặt hàng vẫn làm tròn 3 chữ số.

## User Scenarios & Testing _(mandatory)_

### User Story 1 - Lượng đặt đúng theo phân số (Priority: P1)

1. **Given** món mốc chuẩn 30 g có 10 g gà, khối A 10 g × 500 suất, khối B 20 g × 200 suất, **When** tính lượng đặt, **Then** gà = 3 kg (không phải 2,9999 kg).
2. **Given** chi tiết đặt hàng, **Then** định lượng 1 suất hiển thị 3,333 và 6,667.

## Requirements _(mandatory)_

- **FR-001**: `exactDishQuantity` trả về required × khẩu phần / mốc chuẩn chưa làm tròn; `scaleDishQuantity` = `exactDishQuantity` làm tròn 3 chữ số (giữ hành vi cũ); `scaleDishLines` có tùy chọn `exact`.
- **FR-002**: `fresh-demand.service.ts` dùng định lượng chưa làm tròn; định lượng sống 1 suất (sau hao hụt, quy đổi đơn vị đặt) không làm tròn; chỉ làm tròn lượng của dòng (6 chữ số) và các quy tắc Đợt 1/Đợt 2 như cũ.
- **FR-003**: `details[].quantityPerPortion` vẫn là định lượng làm tròn 3 chữ số.

## Success Criteria _(mandatory)_

- **SC-001**: Test ví dụ gà ra đúng 3 kg; test `exactDishQuantity`.
- **SC-002**: `tsc`, ESLint, Prettier, `test:unit` đạt.
