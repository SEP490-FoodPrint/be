# Feature Specification: Tạm dừng bán trú khi chấm dứt khẩn hợp đồng

**Feature Branch**: `feat/meal-pause-on-urgent-termination`
**Status**: Approved
**Liên quan**: [specs/supplier-contract-termination](../supplier-contract-termination/spec.md)

## Bối cảnh

BGH chấm dứt khẩn hợp đồng với một nhà cung cấp (NCC) thường vì sự cố an toàn thực phẩm. Trường cần tạm dừng bán trú chưa biết ngày kết thúc, báo cho NCC khác và phụ huynh, rồi báo lại khi bán trú trở lại; thực đơn các ngày nghỉ phải hiện "Nghỉ bán trú".

## Yêu cầu

- **FR-001**: Khi chấm dứt khẩn, BGH bắt buộc chọn ngày bắt đầu tạm dừng bán trú (từ ngày mai trở đi). Không có ngày kết thúc: nghỉ liên tục cho tới khi BGH gửi thông báo ăn bán trú trở lại. Hủy liên kết thường không có phần này.
- **FR-002**: Lưu vào `school_meal_pauses` (một dòng cho mỗi yêu cầu chấm dứt, `to_date` rỗng khi chưa biết ngày trở lại). Rút yêu cầu chấm dứt thì hủy đợt tạm dừng, trừ khi đã gửi thông báo (khi đó không rút được).
- **FR-003**: Khóa mọi ngày nghỉ: khi chấm dứt hoàn tất hủy đơn hàng của mọi NCC có ngày giao từ ngày nghỉ trở đi (chuyến chưa lên đường chuyển `CANCELLED_MEAL`), hủy mẻ nấu chưa bắt đầu, đóng đợt cung ứng, hủy phân bổ chưa bàn giao. Khi chưa có ngày trở lại, job hằng ngày hủy tiếp mọi đơn, mẻ, phân bổ phát sinh. Đơn đã có chuyến đang giao được giữ lại và báo trường xử lý.
- **FR-004**: Chi tiết yêu cầu có nút "Gửi thông báo" (chỉ BGH, một lần, mẫu cố định): email + cảnh báo trang đầu cho NCC khác đang liên kết (làm việc về ATTP, không giao hàng) và Ban đại diện phụ huynh (ăn tại nhà); nội dung hẹn thông báo sớm nhất khi bán trú trở lại.
- **FR-005**: Nút "Gửi thông báo ăn bán trú trở lại" (chỉ BGH, một lần, sau khi đã gửi thông báo tạm dừng): BGH nhập ngày trở lại (từ ngày mai, sau ngày bắt đầu nghỉ, là ngày học, tối đa 90 ngày kể từ ngày nghỉ). Đợt nghỉ kết thúc ngày hôm trước; email + cảnh báo cho NCC khác và phụ huynh. Không sửa ngày sau khi đã gửi.
- **FR-006**: `GET /meal-pauses` trả đợt còn hiệu lực: tài khoản trường thấy đợt của trường mình (để thực đơn hiện "Nghỉ bán trú"); NCC chỉ thấy đợt đã gửi thông báo của trường còn liên kết với mình (trừ NCC bị chấm dứt). `POST /meal-pauses/:id/notice` và `POST /meal-pauses/:id/resume` chỉ BGH của trường; gửi lần hai trả 409.
- **FR-007**: Thực đơn tuần coi ngày nghỉ như ngày lễ (có lý do "Nhà trường tạm dừng bán trú để đảm bảo an toàn thực phẩm"), kể cả khi chưa có ngày trở lại.
- **FR-008**: Từ 2 ngày trước ngày trở lại, nếu còn thiếu (nguyên liệu chưa có thay thế, thực đơn chưa duyệt, chưa có đơn nguyên liệu) thì hiện cảnh báo cho BGH, nhân viên dinh dưỡng, BQL nguyên liệu và gửi email nhắc mỗi sáng.

### Tiêu chí thành công

- **SC-001**: `npm run test:unit`, typecheck, lint qua; migration chỉ thêm bảng `school_meal_pauses` và cột của nó.

## Phần gộp: bỏ bước BQL nguyên liệu duyệt món lưu mẫu

Nhóm chung một nhánh với tạm dừng bán trú. Với trường nấu riêng, món cần NCC lấy thêm nguyên liệu để lưu mẫu trước đây chuyển "chờ kho duyệt" và BQL nguyên liệu phải bấm duyệt từng món. Bước này bị bỏ; lượng lấy thêm hiện thẳng trong số lượng đặt kèm dòng "gồm N lưu mẫu".

- **FR-009**: Khi lập kế hoạch món (Đợt 1 bữa sáng nấu riêng, Đợt 2 nấu riêng), mọi món có lượng lấy thêm cho lưu mẫu được tự duyệt; không còn trạng thái chờ kho duyệt mới và không gửi email nhờ kho duyệt.
- **FR-010**: Món đang chờ kho duyệt từ trước được tự duyệt ở lần lập kế hoạch kế tiếp của đợt giao đó.
- **FR-011**: Endpoint duyệt tay (`POST /supply-rounds/:id/dishes/:dishId/approve`) giữ nguyên, FE không còn gọi. Bỏ `isAutoSentDish` và cột `autoSent` ở `requests` của `supply-round.repository.ts`.
