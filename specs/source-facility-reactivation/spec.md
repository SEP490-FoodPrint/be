# Feature Specification — Kích hoạt lại cơ sở nguồn cung

**Feature Branch**: `fix/source-facility-reactivation`

**Created**: 2026-12-18

**Status**: Approved

BUG9 mở rộng FR-012 của [spec 027](../027-source-facility-management/spec.md).

## User Scenarios & Testing

1. Admin NCC có quyền quản lý chọn cho cơ sở đã dừng hoạt động lại. Sau khi xác nhận, chi tiết, danh sách và thẻ đếm phản ánh trạng thái Hoạt động. Gọi lại trên cơ sở đã hoạt động trả thành công và giữ nguyên dữ liệu.
2. NCC vẫn xem được cơ sở đang bị ATTP đình chỉ. Danh sách và chi tiết hiển thị nhãn đình chỉ bên cạnh trạng thái hoạt động. API từ chối cả sửa, dừng và kích hoạt lại. Khi ATTP gỡ đình chỉ, các nút xuất hiện theo trạng thái NCC đã đặt.

## Functional Requirements

- **FR-001**: Thao tác kích hoạt lại dành cho admin NCC có quyền `source_facility.manage` thuộc NCC đang hoạt động. Cơ sở ngoài phạm vi sở hữu hoặc không tồn tại trả 404. Thiếu quyền trả 403. Body vắng hoặc `{}` hợp lệ, body có trường thừa trả 400.
- **FR-002**: Kích hoạt lại chuyển `INACTIVE` sang `ACTIVE` và ghi người cập nhật. Với `ACTIVE`, trả chi tiết hiện tại.
- **FR-003**: Hạn chế `SOURCE_SUSPENDED` còn hiệu lực chặn cập nhật, dừng và kích hoạt lại, kể cả gọi lặp. API trả 409 với thông báo “Cơ sở nguồn cung đang bị cơ quan an toàn thực phẩm đình chỉ, không thể chỉnh sửa” và không ghi dữ liệu.
- **FR-004**: Phản hồi danh sách, chi tiết và thao tác ghi trả `suspendedByAuthority`. Cơ sở mới trả `false`. Cơ chế đình chỉ giữ độc lập với trạng thái hoạt động. Các thao tác NCC giữ nguyên hạn chế, mã cơ sở, cờ hiển thị, liên kết lô và nguồn cung hợp đồng.
- **FR-005**: Chi tiết chỉ hiện hành động phù hợp với trạng thái và quyền sửa theo cờ đình chỉ. Khi đình chỉ, hiện lý do trên chi tiết. Hộp dừng giữ cảnh báo về lô mới. Hộp kích hoạt lại yêu cầu xác nhận.

## Success Criteria

- **SC-001**: Kiểm thử API xác nhận chuyển trạng thái, gọi lặp, phân quyền, phân lập NCC, body strict và ba thao tác ghi bị chặn.
- **SC-002**: Danh sách và chi tiết hiển thị trạng thái hoạt động và cờ đình chỉ đúng cho cả cơ sở bị và không bị đình chỉ.

## Phạm vi

BUG9 áp dụng cho quản lý cơ sở phía NCC. Quyết định ATTP, màn phía trường, quy tắc khai lô và giao hàng theo trạng thái, và blockchain nằm ngoài phạm vi.
