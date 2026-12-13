# Feature Specification: Bếp tự quản lý tỷ lệ hao hụt

**Feature Branch**: `feat/kitchen-waste-rate-direct`
**Status**: Approved
**Thay thế một phần**: [specs/waste-rate-approval](../waste-rate-approval/spec.md) (phần A: BGH duyệt tỷ lệ hao hụt)

## Bối cảnh

Tỷ lệ hao hụt nguyên liệu là việc vận hành của Bếp. Bước Ban Giám hiệu (BGH) duyệt đề xuất làm Bếp phải chờ và không cần thiết. Từ nay Bếp tự lưu và áp dụng; BGH không còn liên quan.

## Yêu cầu

- **FR-001**: Bếp (`ingredient_waste_rate.manage`) lưu thay đổi tỷ lệ hao hụt của nhiều nguyên liệu trong một lần (`POST /api/waste-rate-requests`). Lý do không bắt buộc (bỏ trống thì lưu "Bếp cập nhật tỷ lệ hao hụt"). Không còn giới hạn một đề xuất chờ.
- **FR-002**: Mỗi lần lưu tạo một dòng lịch sử ở trạng thái `APPROVED` với người quyết định là chính Bếp, rồi áp dụng ngay. Nguyên liệu đang bị khoá (có đơn hoặc mẻ của ngày chưa phân bổ xong) giữ `WAITING` và tự áp dụng khi mở khoá (job, lúc tạo Đợt 1) như quy tắc khoá hiện có. Dòng `WAITING` cũ của cùng nguyên liệu thành `SUPERSEDED`.
- **FR-003**: Bỏ `POST .../:id/approve`, `POST .../:id/reject`, `POST .../:id/cancel` và quyền `ingredient_waste_rate.approve`. `GET` danh sách và chi tiết chỉ cho `ingredient_waste_rate.manage`.
- **FR-004**: Migration chuyển đề xuất đang `PENDING` sang `CANCELLED` (ghi chú lý do), xoá quyền `ingredient_waste_rate.approve` cùng các gán quyền và từ chối quyền của người dùng.

### Tiêu chí thành công

- **SC-001**: `npm run test:unit`, typecheck, lint qua; test: lưu áp dụng ngay (không cần duyệt), lý do tuỳ chọn, tỷ lệ không đổi bị từ chối, BGH không có thao tác duyệt.
