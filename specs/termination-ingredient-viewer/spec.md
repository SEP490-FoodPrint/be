# Feature Specification: Ban quản lý nguyên liệu xem chấm dứt hợp đồng

**Feature Branch**: `feat/termination-ingredient-viewer`
**Status**: Approved
**Liên quan**: [specs/supplier-contract-termination](../supplier-contract-termination/spec.md) (FR-019, FR-020)

## Bối cảnh

Ban quản lý nguyên liệu (`INGREDIENT_MANAGEMENT_DEPARTMENT`) tạo yêu cầu nhập hàng Đợt 1/Đợt 2 và đã nhận email khi có yêu cầu chấm dứt hợp đồng NCC, nhưng không xem được màn chấm dứt hợp đồng và không thấy cảnh báo như nhân viên dinh dưỡng. Họ cần biết NCC nào sắp hết hợp đồng, từ ngày nào, nguyên liệu nào mất nguồn và đã được thay bằng gì để không đặt nhầm hàng.

## Yêu cầu

- **FR-001**: `GET /contract-terminations/notices` và `POST /contract-terminations/:id/dismiss` cho thêm Ban quản lý nguyên liệu của trường (cùng nội dung cảnh báo với BGH và nhân viên dinh dưỡng; tắt cảnh báo cho riêng người bấm).
- **FR-002**: Ban quản lý nguyên liệu xem danh sách và chi tiết yêu cầu chấm dứt của trường mình (đã có sẵn qua quyền `supplier_relationship.view`; giữ nguyên).
- **FR-003**: Ban quản lý nguyên liệu chỉ xem: không gửi, rút, xác nhận yêu cầu, không chọn nguyên liệu thay thế (giữ 403 như hiện tại).
- **FR-004**: Các role khác của trường (ví dụ bếp) vẫn không xem cảnh báo (403).

## Tiêu chí thành công

- **SC-001**: Unit test: `noticeParty`, `readParty` nhận Ban quản lý nguyên liệu; `mappingParty`, `writeParty` trả 403; role bếp xem cảnh báo trả 403.
