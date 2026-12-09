# Implementation Plan: Ban quản lý nguyên liệu xem chấm dứt hợp đồng

**Spec**: [spec.md](./spec.md)

## Thiết kế

- `contract-termination.service.ts`: `noticeParty` kiểm tra role theo danh sách `NOTICE_ROLES` (BGH, nhân viên dinh dưỡng, Ban quản lý nguyên liệu); vẫn yêu cầu trường và quyền `menu.view`/`menu.update` (Ban quản lý nguyên liệu đã có `menu.view`).
- `readParty`, `mappingParty`, `writeParty` giữ nguyên: Ban quản lý nguyên liệu có `supplier_relationship.view` nên đọc được, không có `supplier_relationship.manage` nên mọi thao tác ghi bị 403.
- FE (repo riêng): thêm role vào mục sidebar, route và khung cảnh báo; gắn cảnh báo vào màn Danh mục nguyên liệu và Yêu cầu nhập hàng; màn chấm dứt hợp đồng ẩn nút thao tác với role này.
- Không đổi schema, không migration, không đổi quyền trong `permission-catalog`.
