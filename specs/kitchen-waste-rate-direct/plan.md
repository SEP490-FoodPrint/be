# Implementation Plan: Bếp tự quản lý tỷ lệ hao hụt

- `waste-rate-request.service.ts`: `create` ghi nhận Bếp là người quyết định (`APPROVED`), thay các dòng chờ cũ, áp dụng; bỏ `approve`, `reject`, `cancel`.
- Routes/controller/validation/DTO: bỏ approve/reject/cancel, lý do tuỳ chọn.
- `permission-catalog.ts`: bỏ quyền `ingredient_waste_rate.approve` và gán cho BGH; `ingredient-entry.service.ts` chỉ còn `manage`.
- Migration `20270108000100_waste_rate_kitchen_only`: huỷ đề xuất đang chờ, xoá quyền duyệt.
- Test `tests/waste-rate-request.test.ts`.
