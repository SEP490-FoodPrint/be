# Implementation Plan: Lọc ngày ở Kiểm tra nguyên liệu so đúng ngày giao của đơn

**Spec**: [spec.md](./spec.md)

## Thay đổi

- `src/modules/delivery/delivery.service.ts`: `inspectionDateRange` trả `{ at, days }`; `at` là khoảng thời điểm giờ trường như trước, `days` là cùng các ngày đó ở 00:00Z để so với cột `@db.Date`.
- `src/modules/delivery/delivery.repository.ts`: thêm type `InspectionDateRange`; `inspectionWhere`, `list`, `counts` nhận kiểu mới; các cột thời điểm dùng `range.at`, `SupplyRequest.requestedDeliveryDate` dùng `range.days`.
- `tests/delivery-inspections.test.ts`: test khoảng lọc cho ngày cụ thể và cho tuần.

## Không đổi

Schema, migration, API, DTO, quyền.
