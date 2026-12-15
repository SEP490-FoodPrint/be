# Implementation Plan: Thông báo chế tài cho nhà cung cấp (Giai đoạn 6)

**Branch**: `feat/supplier-enforcement-notifications` | **Date**: 2026-12-15 | **Spec**: [spec.md](./spec.md)

## Summary

Bổ sung email cho quản trị NCC khi quyết định nấc 2 (`PAUSE_INTAKE`), nấc 3 (`LOCK_ACCOUNT`) được áp dụng và khi `RESTORE` (E21), cùng trang chỉ đọc cho NCC xem quyết định chế tài của chính mình qua `GET /api/supplier-enforcement-actions/mine` (E23). Chỉ sửa module `supplier-enforcement`, catalog quyền và `resource-access.ts`; không đổi schema.

## Technical Context

Express + TypeScript strict (CommonJS), Prisma 7, PostgreSQL. Tái sử dụng `authorizationTransaction`, `renderLetterEmail`/`readEmailLogoUrl` (`src/utils/branded-email.ts`), `formatVietnamDateTime` (`src/utils/complaint-email.ts`), `email_outbox` (`createMany` + `skipDuplicates` theo `menu_event_key`), quy ước danh sách `ListPage` (`src/utils/list-query.ts`).

## Constitution Check (Nguyên tắc I–VII)

| Nguyên tắc                          | Đánh giá                                                                                                                                                                                                                     |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| I. Kiến trúc module phân lớp        | Thêm schema Zod `strictObject` cho query, Request DTO `z.output`, Response DTO riêng trong `supplier-enforcement.response.dto.ts`; truy vấn mới nằm trong repository; service ánh xạ allowlist; controller không import DTO. |
| II. Phân quyền & cô lập tổ chức     | Endpoint danh sách dùng `requireResource("supplier-enforcement-own")` và `listScopes` mới; phạm vi `{ supplierId }` lấy từ principal nạp lại mỗi request, không nhận `supplierId` từ query (400).                            |
| III. An toàn cơ sở dữ liệu          | Không có migration, DDL hay seed. Quyền mới vào catalog; operator chạy `auth:bootstrap` có chọn mã quyền và gán role qua API quản trị quyền.                                                                                 |
| IV. Transaction, cache & rate limit | Email xếp trong cùng transaction với lúc chốt `APPLIED` (transaction duyệt, hoặc transaction `markExecution` + `enqueueEmails` sau thu hồi phiên). Không dùng cache.                                                         |
| V. Hợp đồng HTTP & đầu ra           | `sendSuccess` + `Cache-Control: private, no-store`; `Date` → ISO; không trả `incidentId`, mã phiếu, căn cứ kiểm tra, người đề nghị/duyệt. Email không chứa mã phiếu, tên trường.                                             |
| VI. Phát triển theo spec            | Nhánh `feat/supplier-enforcement-notifications` khớp `specs/supplier-enforcement-notifications/`.                                                                                                                            |
| VII. Mã định danh nghiệp vụ         | Không có bảng danh sách nghiệp vụ mới, không cấp mã.                                                                                                                                                                         |

## Thiết kế mã

### E21: email

- `supplier-enforcement.service.ts`:
  - `renderSupplierEnforcementEmail({ actionType, recipientName, supplierName, reason, effectiveAt, stillRestricted? })` cạnh `renderSourceEnforcementEmail`.
  - `supplierEnforcementEmails(recipients, …)` dựng dòng outbox, khóa `supplier-enforcement/<actionId>/<hashEmail>`.
  - `Effect` thêm `stillRestricted` (chỉ `RESTORE`: còn hạn chế cấp NCC khác).
  - `approve`: đọc người nhận trước `applyRestriction` (`PAUSE_INTAKE`, `LOCK_ACCOUNT`) hoặc sau `restore` (`RESTORE`); không còn phiên cần thu hồi thì xếp email ngay trong transaction duyệt, ngược lại chuyển email cho `finish`.
  - `finish`: `markExecution` và `enqueueEmails` trong một `authorizationTransaction`, chỉ xếp khi chốt `APPLIED` và cập nhật đúng 1 dòng.
  - `retry`: đọc người nhận gồm quản trị bị khóa bởi chính yêu cầu (`lockedUserIdsOfAction`), chỉ khi hạn chế của yêu cầu còn hiệu lực (`hasActiveRestrictionOfAction`); không còn tài khoản cần thu hồi thì chốt `APPLIED` và xếp email ngay trong transaction quản trị; ngược lại qua `finish`.
- `supplier-enforcement.repository.ts`: `findSupplierAdminRecipients(db, supplierId, alsoUserIds = [])`, mặc định giữ nguyên hành vi chỉ `ACTIVE`.

### E23: trang NCC

- `permission-catalog.ts`: quyền `supplier_enforcement.view_own` + 2 grant.
- `resource-access.ts`: `RESOURCE_PERMISSIONS["supplier-enforcement-own"]`, `listScopes["supplier-enforcement-own"]` trả `Prisma.SupplierRestrictionWhereInput` `{ supplierId }`, tổ chức khác 403.
- Validation `ownEnforcementListQuerySchema` (dùng chung `page`/`limit` với danh sách hiện có); Request DTO `OwnEnforcementListQueryRequestDTO`; Response DTO `SupplierOwnEnforcementItemDTO`, `SupplierOwnEnforcementListResponseDTO`.
- Repository `listOwnRestrictions(db, scope, status, page)`: `supplier_restrictions` trong phạm vi, có `SourceAction`, lọc `isActive` theo `status`, sắp `activatedAt desc, id desc`, lấy `limit + 1`.
- Service `listMine`: ánh xạ `SOURCE_SUSPENDED → SUSPEND_SOURCE`, `PAUSE_INTAKE → PAUSE_INTAKE`, `ACCOUNT_LOCKED → LOCK_ACCOUNT`; đối tượng là cơ sở nguồn cung (nấc 1) hoặc NCC.
- Controller `mine`, route `GET /mine` trước `GET /:actionId`.

### Hợp đồng `/mine`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Lấy danh sách quyết định chế tài thành công",
  "data": {
    "items": [
      {
        "id": "<uuid quyết định>",
        "actionType": "SUSPEND_SOURCE",
        "target": {
          "type": "SOURCE_FACILITY",
          "id": "<uuid>",
          "name": "Trang trại Minh Tâm",
          "facilityCode": "SF-001"
        },
        "reason": "…",
        "effectiveAt": "2026-12-15T02:30:00.000Z",
        "liftedAt": null,
        "status": "ACTIVE"
      }
    ],
    "pagination": { "page": 1, "limit": 20, "hasNext": false }
  }
}
```

## Kiểm thử

- `tests/supplier-enforcement.test.ts` (đã có trong `test:unit`): repository giả ghi email và thứ tự gọi; thêm test E21 (duyệt `PAUSE_INTAKE`, từ chối/duyệt lỗi không gửi, `LOCK_ACCOUNT` đọc người nhận trước khi khóa, `FAILED` không gửi tới khi chạy lại thành công, `RESTORE` còn/không còn hạn chế khác); cập nhật test catalog.
- `tests/supplier-enforcement-notifications.test.ts` (thêm vào `test:unit`): catalog, nội dung ba loại thư, phạm vi resource, validation, `listMine` ánh xạ allowlist và phạm vi, HTTP `/mine` đi trước `/:actionId` và 403 trước service.
- `tests/authorization.test.ts`: resource mới thuộc nhóm không có phạm vi SYSTEM.

## Rollback

Revert commit; không có thay đổi dữ liệu. Quyền đã bootstrap có thể tắt qua `PATCH /api/permissions/:permissionId/state`.

## Complexity Tracking

Không có vi phạm hiến chương.
