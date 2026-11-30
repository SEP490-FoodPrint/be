# Implementation Plan: Mốc thời gian quy trình của trường và cảnh báo

**Branch**: `feat/school-time-windows` | **Spec**: [spec.md](./spec.md)

## Technical Context

TypeScript, Express, Prisma/PostgreSQL, Zod. Email qua `EmailOutbox` (BullMQ + Resend) sẵn có. Job nền chạy trong tiến trình API theo mẫu `src/utils/complaint-auto-close.ts`. Một migration mới; không seed.

## Thiết kế

### Phần A — Cấu hình (PR1)

1. `prisma/schema.prisma` + một migration mới: enum `SchoolProcess` (`school_process`), bốn bảng cấu hình/nhật ký cảnh báo theo giờ, bảng `lot_expiry_alert_dispatches`, cột `schools.dry_stock_min_shelf_days`; CHECK viết trong SQL (FR-003, FR-004, Key Entities).
2. `src/constants/permission-catalog.ts`: ba quyền mới và gán vai trò (FR-005); cập nhật `docs/AUTHORIZATION.md`.
3. Module `src/modules/school-time-window/` (routes, controller, validation, service, repository, request/response DTO): API của BGH và System Admin (FR-001–FR-004). Service lấy `schoolId` từ `AuthPrincipal`; ghi trong một transaction.
4. `src/routes/index.ts`: mount `/school-time-windows` và `/process-reminders`; cập nhật `src/modules/README.md`.
5. `src/modules/delivery/delivery.service.ts`: ngưỡng hạn dùng đọc từ trường, mặc định 7 (FR-011).

### Phần B — Cảnh báo theo giờ (PR2)

6. `src/modules/school-time-window/process-reminder.ts` (hàm thuần: thời điểm đến hạn, ngày học, người nhận mặc định) và `process-reminder.runtime.ts` + repository riêng: tick mỗi phút, claim bằng UNIQUE rồi ghi `EmailOutbox` cùng transaction (FR-006–FR-010, FR-014).
7. Email dùng `renderLetterEmail` trong `src/utils/branded-email.ts`.

### Phần C — Cảnh báo đồ kho sắp hết hạn (PR3)

8. `src/modules/warehouse/lot-expiry-alert.ts` + repository: tick định kỳ, chỉ xử lý từ 07:00 giờ Việt Nam; gom lô theo trường, ghi nhật ký và `EmailOutbox` cùng transaction (FR-012, FR-014).

### Điều chỉnh sau rà soát

- `src/modules/supplier-order/`: `assertLotDates` nhận ngưỡng của trường nhận hàng, đọc qua repository trong luồng tạo chuyến giao (FR-011).
- `src/modules/warehouse/lot-expiry-alert*`: lọc `DRY_STOCK` theo cách suy ra `handlingType` của lô trong luồng tiếp nhận (FR-012).
- `src/modules/menu-notification/menu-notification.service.ts`: bỏ nhánh gửi email nhắc dinh dưỡng trong `runMenuDeadlineReminders` (FR-015).

### Tích hợp

9. `src/server.ts` khởi động và dừng hai runtime mới; test mới thêm vào `test:unit` trong `package.json`.

## Constitution Check

Controller chỉ nhận HTTP và gọi validation; service giữ nghiệp vụ và transaction; repository giữ truy vấn Prisma; Request/Response DTO tách file. Phạm vi tổ chức lấy từ `AuthPrincipal`. Migration mới, không sửa migration đã áp dụng; không seed, reset hay `db push`. Lỗi tiếng Việt qua `HttpError`. Không đổi luồng nghiệp vụ hiện có ngoài ngưỡng hạn dùng (FR-011) và việc bỏ email nhắc dinh dưỡng cố định (FR-015); FR-013 giữ nguyên.
