# Feature Specification: Món thay thế hiện dưới món bị thay ở màn phê duyệt thực đơn

**Feature Branch**: `feat/approval-substitute-dishes`
**Status**: Approved
**Liên quan**: [specs/menu-approval-by-grade](../menu-approval-by-grade/spec.md)

## Bối cảnh

Thực đơn có món chứa nguyên liệu học sinh dị ứng được thay bằng món khác ở nhóm suất riêng. Màn phê duyệt của Ban Giám hiệu (BGH) hiện liệt kê món thay thế thành một dòng riêng cùng các món khác, nên BGH khó thấy món nào thay cho món nào.

## Yêu cầu

- **FR-001**: `GET` chi tiết thực đơn phê duyệt trả, với mỗi món bị thay, trường `substituteDishes` (tên, mô tả, nhà cung cấp) gồm các món thay thế của nhóm suất riêng. Món bị thay là món có ở nhóm thường nhưng thiếu ở nhóm riêng; món thay thế là món có ở nhóm riêng nhưng không có ở nhóm thường. Ghép theo thứ tự món trong bữa; món thay thừa gắn vào món bị thay cuối.
- **FR-002**: Món thay thế đã ghép **không** xuất hiện thành dòng riêng trong danh sách món của bữa.
- **FR-003**: Nhóm riêng chỉ thêm món (không bỏ món nào của nhóm thường) không ghép: món đó vẫn hiện thành dòng riêng kèm `specialPortionGroups` như trước.
- **FR-004**: Không đổi schema, không migration.

### Tiêu chí thành công

- **SC-001**: `npm run test:unit`, typecheck, lint qua; có test ghép món thay thế.

## Phần gộp: nút dẫn vào web trong mọi email

Nhiều email (nhắc việc, chấm dứt hợp đồng, tạm dừng bán trú, tự gửi đơn, khiếu nại, hết hạn lô…) không có nút mở web, hoặc chỉ có nút về trang chủ. Người nhận phải tự vào web và tìm màn liên quan.

- **FR-005**: `renderLetterEmail` luôn có nút dẫn vào web (`CLIENT_URL`): `action` bỏ trống thì tự thêm nút "Mở FoodPrint" tới trang chủ; `action: null` mới bỏ nút; link không phải http(s) bị bỏ. Thêm `appLink(path)` và `appAction(label, path)` để dựng nút theo đường dẫn FE.
- **FR-006**: Mỗi loại email truyền nút tới đúng màn của người nhận: yêu cầu chấm dứt hợp đồng (trường: `/school/contract-terminations/:id`, NCC: `/supplier/contract-terminations/:id`), tạm dừng/trở lại bán trú (NCC: `/supplier/ingredient-catalog`, phụ huynh: `/school/overview`), nhắc việc theo quy trình (thực đơn, đặt hàng, điểm danh, đơn hàng cung ứng), tự gửi đơn bị chặn (`/school/ingredient-orders`) và thiếu mốc (`/school/meal-serving-times`), lô sắp hết hạn (`/school/warehouse-management`), khiếu nại (trang đơn theo loại đơn).
- **FR-007**: Không đổi schema, không migration.
