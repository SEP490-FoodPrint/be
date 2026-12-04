# Implementation Plan: Yêu cầu nhập hàng Đợt 1 theo tuần

**Spec**: [spec.md](./spec.md)

## DB

- Migration `20261219000100_weekly_batch1_order`: `supply_request_weeks` (mã `FP-WR-NNNNN`, Thứ Hai, biển số, người/giờ tiếp nhận), `supply_request_week_sources`, cột `supply_requests.week_id`, `supply_requests.requested_delivery_time`, CHECK đơn tuần chỉ là đồ tươi Đợt 1 có ngày/giờ, unique (week_id, ngày).
- `src/utils/business-code.ts`: đăng ký `WR`.

## Module `src/modules/supply-week/` (mount `/api/supply-request-weeks`)

- `GET /demand?weekStart=`: chặn thực đơn chưa duyệt; bỏ ngày đã qua/hôm nay và ngày đã có đơn Đợt 1; `loadFreshDemand(…, 1)` từng ngày; tổng theo NCC.
- `POST /`: khóa (trường, tuần); `saveBatch1Snapshot` từng ngày; mỗi NCC: guard `SCHOOL_CREATE_ORDER`, kiểm danh mục, chọn hợp đồng hiệu lực mọi ngày và phủ nguyên liệu, cấp mã `WR`, tạo đơn ngày `SENT` kèm hợp đồng và giờ giao.
- `GET /`, `GET /:id`: phạm vi `listScopes["supply-week"]` (trường/NCC).
- `PATCH /:id/days/:date`: chỉ ngày sau hôm nay; đổi giờ/ghi chú; ngày đã tiếp nhận thì hủy phiếu giao chưa xuất và đưa đơn về `SENT`.
- `POST /:id/accept`: chuẩn bị mã QR ngoài transaction; khóa trường → tuần; mỗi ngày `SENT` (từ hôm nay): guard `SUPPLIER_ACCEPT_ORDER`, tiếp nhận, guard `START_ORDER_PROCESSING`, tạo phiếu giao `PREPARING` (số lượng = lượng đặt, hạn dùng = ngày giao), đơn sang `IN_PROGRESS`; lưu cơ sở cung ứng và biển số.
- `supply-week-dispatch.runtime.ts`: mỗi 5 phút `dispatchDue()` chuyển phiếu giao tới ngày sang `IN_TRANSIT` (giờ đến = ngày + giờ giao, giờ VN) và ghi bằng chứng khai báo.

## Thay đổi khác

- `supplier-onboarding.service.ts`: `createOrderDraft` từ chối Đợt 1 đồ tươi.
- `menu-notification`: audience `INGREDIENT` (quyền `supply_request.create`); khi thực đơn cuối cùng của tuần được duyệt, email báo tạo yêu cầu Đợt 1.
- `process-reminder.runtime.ts`: bỏ nhắc theo giờ của `SUPPLY_REQUEST_BATCH_1`.
- `resource-access.ts`: phạm vi `supply-week`.
- `server.ts`: khởi chạy job chuyển phiếu giao.
