# Feature Specification: Nhập tự động hẹn lại khi giờ máy bị chỉnh

**Feature Branch**: `fix/auto-send-clock-jump`

**Created**: 2026-12-22

**Status**: Approved (User duyệt 22/12/2026)

**Input**: Thử mốc "Tạo yêu cầu nhập hàng đợt 2" 08:00 bằng cách chỉnh giờ máy về 07:56: tới 07:58 không có đơn Đợt 2. Runtime hẹn lượt kế tiếp bằng `setTimeout` (đếm thời gian trôi thật, tối đa 30 phút) nên giờ máy đổi thì lượt hẹn cũ lỡ khoảng [mốc − 2 phút, mốc] và không gửi bù sau mốc.

## Requirements _(mandatory)_

- **FR-001**: `startAutoSendRuntime` có nhịp mỗi 1 phút so thời gian trôi theo giờ máy với thời gian trôi thật (`performance.now()`); lệch quá 1 phút thì hủy lượt hẹn cũ, chạy một lượt ngay (chỉ gửi nếu đang trong khoảng mốc) và hẹn lại theo giờ mới.
- **FR-002**: Nhịp so giờ không đọc DB; giờ không đổi thì không làm gì; đang có lượt chạy thì để lượt đó hẹn lại theo giờ mới; `stop()` hủy cả nhịp.
- **FR-003**: Không đổi nghiệp vụ gửi đơn (`auto-send.service.ts`): vẫn chỉ gửi trong [mốc − 2 phút, mốc], không gửi sau mốc.

## Success Criteria _(mandatory)_

- **SC-001**: `tests/auto-send.test.ts` (chỉnh giờ lùi về 07:56 thì chạy lại và hẹn 2 phút tới 07:58) qua; `npm run test:unit`, `tsc`, ESLint, Prettier sạch.
