# Feature Specification: Email luồng thực đơn

**Feature Branch**: `feat/menu-email-notifications`
**Created**: 2026-11-29
**Status**: Approved for implementation
**Input**: Người dùng yêu cầu bổ sung email BGH cho thực đơn mới/sửa gửi lại, chống trùng và lưu trạng thái để tự gửi lại khi lỗi sau khi xem danh sách thiếu.

## User Scenarios & Testing

### User Story 1 - BGH biết có thực đơn cần xử lý (Priority: P1)

BGH nhận email ngay khi người lập gửi duyệt lần đầu hoặc sửa và gửi lại. Lưu nháp không báo BGH. Gửi nhiều khối cùng một thao tác gom theo tuần.

**Independent Test**: Gửi duyệt đơn/nhóm khối, lặp yêu cầu rồi sửa và gửi lại; mỗi người nhận có đúng một thông báo cho mỗi phiên bản thực sự gửi.

**Acceptance Scenarios**:

1. **Given** thực đơn nháp hợp lệ, **When** gửi duyệt, **Then** BGH cùng trường đang hoạt động có quyền xem và nhận xét/duyệt nhận thông báo gồm tuần, khối, người lập và liên kết mở trang duyệt.
2. **Given** thực đơn đã chờ duyệt, **When** lặp yêu cầu gửi, **Then** không phát sinh email mới.
3. **Given** thực đơn cần sửa hoặc đang chờ, **When** chỉnh sửa và gửi lại, **Then** có thông báo phiên bản mới để BGH xem lại.

### User Story 2 - Theo dõi và phục hồi email lỗi (Priority: P1)

Mọi email thực đơn lưu trạng thái chờ gửi, đang xử lý, dịch vụ đã tiếp nhận hoặc thất bại. Lỗi dịch vụ email không làm mất thao tác gửi/duyệt thực đơn.

**Independent Test**: Giả lập dịch vụ lỗi rồi phục hồi; email tự thử lại cùng định danh, dừng sau tối đa năm lần hoặc hết cửa sổ an toàn 24 giờ. Người vận hành tra cứu/gửi lại bằng công cụ hiện có.

**Acceptance Scenarios**:

1. **Given** một thao tác gửi/duyệt bị rollback, **When** kiểm tra email, **Then** không có thông báo cho thao tác chưa lưu.
2. **Given** email gửi lỗi tạm thời, **When** tới lần thử tiếp, **Then** dùng lại cùng định danh để hạn chế gửi trùng.
3. **Given** máy chủ khởi động lại hoặc hai lịch nhắc chạy đồng thời, **When** xử lý cùng sự kiện, **Then** chỉ ghi nhận một email cho cùng người nhận.

### User Story 3 - Kết quả duyệt và nhắc xử lý (Priority: P2)

Giữ email quyết định của BGH về người lập, thêm email cho bếp khi đã duyệt và nhắc BGH nếu tuần tới còn thực đơn chờ xử lý. Giữ nhắc tạo/hoàn thành cho dinh dưỡng.

**Independent Test**: Giả lập Thứ Sáu–Chủ nhật sau 8 giờ Việt Nam; mỗi nhóm người nhận được tối đa một email nhắc/ngày cho cùng tuần. Tuần nghỉ hoàn toàn không nhắc.

### Edge Cases

- Tài khoản khác trường, ngừng hoạt động, thiếu quyền hoặc bị từ chối quyền không nhận email theo quyền đó; bỏ email thiếu/sai và loại trùng không phân biệt hoa thường.
- Bản nháp có dị ứng chưa giải quyết và thao tác gửi thất bại không báo BGH.
- Cấu hình gửi email thiếu vẫn giữ thông báo trong hàng chờ để có thể đối soát; không in email/nội dung/secret vào log.
- Email được dịch vụ tiếp nhận không đồng nghĩa đã vào hộp thư; không hiển thị trạng thái đã phát tới người nhận.

## Requirements

### Functional Requirements

- **FR-001**: Tất cả đường gửi duyệt đơn, nhóm, tạo-và-gửi và sửa-và-gửi phải ghi nhận thông báo BGH cùng thao tác nghiệp vụ.
- **FR-002**: Thông báo chỉ xuất hiện cho phiên bản đã gửi thành công; không gửi mạng trong thao tác lưu nghiệp vụ.
- **FR-003**: Chống trùng bền vững theo loại sự kiện, phiên bản gửi, người nhận; gom các khối cùng tuần trong một thao tác gửi.
- **FR-004**: Email quyết định gồm nhận xét BGH; duyệt thành công báo thêm nhân viên bếp có quyền xem thực đơn.
- **FR-005**: Nhắc sau 8 giờ Việt Nam Thứ Sáu–Chủ nhật: dinh dưỡng khi còn thiếu/nháp/cần sửa; BGH khi tuần tới còn chờ duyệt. Kiểm tra mỗi giờ, không cam kết đúng 8:00.
- **FR-006**: Ghi trạng thái, số lần thử, thời điểm thử tiếp và mã dịch vụ; tối đa 5 lần, phục hồi qua công cụ hiện có; giữ cơ chế an toàn 24 giờ.
- **FR-007**: Chọn người nhận đúng trường, tài khoản ACTIVE và quyền hiệu lực; không thay đổi quyền duyệt hoặc hợp đồng HTTP hiện hành.
- **FR-008**: Giữ nguyên hành vi email hồ sơ và khiếu nại; không tự gửi email thật, chạy migration hoặc thay đổi dữ liệu môi trường đang dùng trong tác vụ.

### Key Entities

- Thông báo thực đơn: sự kiện/phiên bản, người nhận, nội dung và trạng thái xử lý; định danh duy nhất cho phép thử lại cùng thông báo.
- Thực đơn tuần và quyết định duyệt: giữ nguyên định danh, trạng thái và phiên bản gửi hiện hành.

## Success Criteria

- **SC-001**: Mọi ca gửi hợp lệ trong bộ kiểm thử tạo đủ thông báo BGH; các ca nháp, lặp hoặc rollback tạo 0 thông báo thừa.
- **SC-002**: Khởi động lại/lặp lịch không tạo trùng cho cùng ngày, tuần và người nhận.
- **SC-003**: Lỗi gửi tạm thời có thể phục hồi; mọi lần thử giữ cùng định danh và dừng đúng giới hạn.
- **SC-004**: Không gửi thông báo qua trường khác hoặc quyền đã bị từ chối trong các ca hồi quy.

## Assumptions

- Tái sử dụng email thương hiệu, công cụ theo dõi và cơ chế gửi lại hiện có; không thêm giao diện quản trị hoặc trao đổi nhận xét độc lập.
- Nhắc BGH áp dụng cùng khung giờ cuối tuần hiện có, không tự đặt hạn phê duyệt mới.
- Tác vụ chuẩn bị thay đổi schema và migration để review; triển khai vào database thực tế là bước riêng.
