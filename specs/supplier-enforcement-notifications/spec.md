# Feature Specification: Thông báo chế tài cho nhà cung cấp (Giai đoạn 6)

**Feature Branch**: `feat/supplier-enforcement-notifications`

**Created**: 2026-12-15

**Status**: Implemented

**Input**: Kế hoạch `docs/food-safety-incident-v2-plan.md` mục 12, 13 (quyết định E21, E23) và mục 15 "Giai đoạn 6: Thông báo chế tài cho nhà cung cấp". Chỉ gồm E21 và E23; độc lập về code với giai đoạn 5 (xác nhận mẫu lưu, module `food-safety-incident`/`food-safety-inspection` không đổi).

## Bối cảnh

Sau v2 (`specs/food-safety-incident-v2`), nhà cung cấp (NCC) chỉ nhận email khi cơ sở nguồn cung bị đình chỉ hoặc gỡ đình chỉ (nấc 1, D17). Nấc 2 (`PAUSE_INTAKE`) và nấc 3 (`LOCK_ACCOUNT`) do System Admin duyệt, cùng `RESTORE`, không báo gì cho NCC. NCC cũng không xem được quyết định chế tài: `listScopes["supplier-enforcement"]` trả 403 cho tổ chức SUPPLIER.

- **E21**: email cho quản trị NCC khi tạm dừng nhận đơn hoặc khóa tài khoản được áp dụng sau khi System Admin duyệt, và khi gỡ. Nội dung: loại quyết định, thời điểm hiệu lực, lý do, những thao tác bị chặn. Không có mã phiếu, tên trường.
- **E23**: tài khoản NCC có trang chỉ đọc liệt kê quyết định chế tài và hạn chế đang hiệu lực của chính họ: loại, đối tượng (NCC hoặc cơ sở nguồn cung), lý do, thời điểm hiệu lực, trạng thái. Không lộ mã phiếu sự cố.

## Clarifications

### Session 2026-12-15

- Thời điểm xếp email (E21): trong cùng transaction với lúc quyết định được chốt `APPLIED`.
  - `PAUSE_INTAKE` và `RESTORE`: transaction duyệt (đã `APPLIED` ngay).
  - `LOCK_ACCOUNT`: phiên bị thu hồi sau commit nên trạng thái cuối chỉ biết ở bước chốt (`finish`). Email được dựng trong transaction duyệt (người nhận đọc trước khi khóa) rồi xếp hàng trong transaction chốt `APPLIED`. Thu hồi lỗi (`FAILED`) thì không gửi; `POST …/:actionId/retry` thành công (`FAILED` → `APPLIED`) mới gửi.
  - Từ chối, duyệt thất bại (409, transaction rollback) hoặc chạy lại vẫn lỗi: không gửi.
- Người nhận: quản trị NCC (`INGREDIENT_SUPPLIER_ADMIN`) có email, như `findSupplierAdminRecipients`.
  - `PAUSE_INTAKE`, `LOCK_ACCOUNT`: đọc **trước** khi áp dụng (khóa tài khoản làm họ hết `ACTIVE`).
  - `RESTORE`: đọc **sau** khi gỡ để gồm tài khoản vừa được mở khóa.
  - Chạy lại `LOCK_ACCOUNT`: quản trị đang `ACTIVE` cộng quản trị đang bị khóa bởi chính yêu cầu đó (trạng thái trước khóa là `ACTIVE`). Nếu hạn chế của yêu cầu đã bị `RESTORE` gỡ trong lúc `FAILED` thì chạy lại không gửi thư khóa.
- `RESTORE` khi NCC vẫn còn hạn chế cấp NCC khác (sự cố khác): email nói các hạn chế theo quyết định trước đã được gỡ nhưng vẫn còn hạn chế khác, không nói "hoạt động trở lại".
- Thời điểm hiệu lực trong email hiển thị theo giờ Việt Nam (`dd/mm/yyyy hh:mm`). Email khóa tài khoản không có nút mở web (tài khoản không đăng nhập được); hai loại còn lại giữ nút mặc định tới trang chủ web.
- Trang NCC (E23): mỗi dòng là một quyết định chế tài đã áp dụng có tạo hạn chế (`SUSPEND_SOURCE`, `PAUSE_INTAKE`, `LOCK_ACCOUNT`), tức một dòng `supplier_restrictions` có `source_action_id`. `id` của dòng là `id` của quyết định. `LOCK_ACCOUNT` đang `FAILED` (chỉ lỗi thu hồi phiên) vẫn hiện vì hạn chế đã có hiệu lực. `liftedAt`/`LIFTED` lấy từ hạn chế được quyết định gỡ (`RESTORE`/`RESTORE_SOURCE`) cập nhật. Quyết định gỡ không thành dòng riêng.
- Envelope danh sách theo quy ước hiện có (`ListPage` trong `src/utils/list-query.ts`, giống `GET /api/supplier-enforcement-actions`): `data = { items, pagination: { page, limit, hasNext } }`, sắp xếp `effectiveAt` giảm dần.
- Quyền mới `supplier_enforcement.view_own` cấp cho `INGREDIENT_SUPPLIER_ADMIN` và `INGREDIENT_SUPPLIER_STAFF` trong catalog. `auth:bootstrap` không sửa quyền của role đã tồn tại, nên trên DB đang chạy operator tạo quyền bằng `npm run auth:bootstrap -- --permission-code=supplier_enforcement.view_own` rồi gán cho hai role qua API quản trị quyền (`PUT /api/roles/:roleId/permissions`). Không thêm migration.

## Phạm vi

- Trong phạm vi: hàm `renderSupplierEnforcementEmail`; xếp email trong luồng duyệt, chốt thực thi và chạy lại của `supplier-enforcement`; quyền `supplier_enforcement.view_own`; resource `supplier-enforcement-own`; endpoint `GET /api/supplier-enforcement-actions/mine`; tài liệu `docs/AUTHORIZATION.md`, `src/modules/README.md`.
- Ngoài phạm vi: email kết quả kiểm tra cho NCC (E22, giai đoạn 5); thay đổi schema hoặc migration; giao diện (repo frontend riêng); email đình chỉ nguồn cung (giữ nguyên `renderSourceEnforcementEmail`).

## User Scenarios & Testing _(mandatory)_

### User Story 1 - NCC nhận email khi bị tạm dừng nhận đơn hoặc khóa tài khoản (Priority: P1)

**Acceptance Scenarios**:

1. **Given** yêu cầu `PAUSE_INTAKE` đang `PENDING`, **When** System Admin duyệt, **Then** mỗi quản trị NCC `ACTIVE` có email nhận một thư "tạm dừng tiếp nhận đơn hàng" gồm lý do, thời điểm hiệu lực, thao tác bị chặn; không có mã `FP-IC`, chi tiết phiếu hay tên trường.
2. **Given** yêu cầu `LOCK_ACCOUNT` đang `PENDING`, **When** System Admin duyệt và thu hồi phiên thành công, **Then** quản trị NCC (đã bị khóa) vẫn nhận thư "khóa tài khoản".
3. **Given** duyệt `LOCK_ACCOUNT` nhưng thu hồi phiên lỗi (`FAILED`), **Then** chưa có thư; **When** chạy lại thành công, **Then** có thư.
4. **When** System Admin từ chối, hoặc duyệt thất bại, **Then** không có thư.

### User Story 2 - NCC nhận email khi được gỡ hạn chế (Priority: P1)

**Acceptance Scenarios**:

1. **Given** NCC chỉ còn hạn chế của một hồ sơ, **When** duyệt `RESTORE`, **Then** quản trị (kể cả tài khoản vừa được mở khóa) nhận thư "gỡ hạn chế", nội dung hoạt động trở lại.
2. **Given** NCC còn hạn chế của hồ sơ khác, **When** duyệt `RESTORE` của một hồ sơ, **Then** thư nói vẫn còn hạn chế khác đang hiệu lực.

### User Story 3 - NCC xem quyết định chế tài của mình (Priority: P1)

**Acceptance Scenarios**:

1. **Given** tài khoản quản trị hoặc nhân viên NCC có `supplier_enforcement.view_own`, **When** gọi `GET /api/supplier-enforcement-actions/mine`, **Then** nhận danh sách quyết định đã áp dụng của chính NCC (cả nấc 1 đình chỉ nguồn), mỗi dòng gồm loại, đối tượng có tên, lý do, thời điểm hiệu lực, thời điểm gỡ, trạng thái.
2. **When** lọc `status=ACTIVE` hoặc `status=LIFTED`, **Then** chỉ trả dòng tương ứng; không lọc thì trả cả hai.
3. **Given** tài khoản trường, ATTP hoặc System Admin, **When** gọi endpoint, **Then** 403. NCC A không thấy quyết định của NCC B; tham số `supplierId` bị từ chối 400.

### Edge Cases

- NCC không có quản trị `ACTIVE` có email: không xếp thư, quyết định vẫn áp dụng.
- Hai lần chốt `APPLIED` cho cùng yêu cầu (chạy lại đồng thời): khóa chống trùng ở outbox giữ một thư mỗi địa chỉ.
- Hạn chế thiếu quyết định nguồn hoặc thiếu cơ sở nguồn cung (dữ liệu hỏng): 503, không trả dữ liệu thô.

## Requirements _(mandatory)_

### Functional Requirements

- **FR-001**: `renderSupplierEnforcementEmail` MUST dựng thư cho `PAUSE_INTAKE` (chặn lập và nhận đơn mới), `LOCK_ACCOUNT` (mọi tài khoản bị khóa và đăng xuất, đồng thời tạm dừng nhận đơn) và `RESTORE` (hoạt động trở lại, hoặc còn hạn chế khác), gồm tên NCC, loại quyết định, thời điểm hiệu lực, lý do; MUST NOT chứa mã phiếu, chi tiết phiếu, tên trường.
- **FR-002**: Thư MUST được xếp vào `email_outbox` trong cùng transaction với lúc quyết định được chốt `APPLIED` theo Clarifications (duyệt, chốt sau thu hồi phiên, chạy lại); MUST NOT xếp khi từ chối, duyệt thất bại hoặc thực thi `FAILED`.
- **FR-003**: Người nhận MUST theo Clarifications; với `LOCK_ACCOUNT` danh sách MUST được đọc trước khi khóa tài khoản.
- **FR-004**: Khóa chống trùng MUST là `supplier-enforcement/<actionId>/<hash email>` (SHA-256 của email chuẩn hóa, 16 ký tự hex đầu, như email đình chỉ nguồn).
- **FR-005**: Catalog MUST thêm `supplier_enforcement.view_own`, cấp cho `INGREDIENT_SUPPLIER_ADMIN` và `INGREDIENT_SUPPLIER_STAFF`.
- **FR-006**: `resource-access.ts` MUST có resource `supplier-enforcement-own`: yêu cầu `supplier_enforcement.view_own` và tổ chức SUPPLIER, trả phạm vi `{ supplierId }` lấy từ principal; tổ chức khác 403.
- **FR-007**: `GET /api/supplier-enforcement-actions/mine?status=ACTIVE|LIFTED&page=&limit=` MUST được đăng ký trước `/:actionId`, query kiểm tra bằng Zod `strictObject` (`page` ≥ 1 mặc định 1, `limit` 1–100 mặc định 20, `status` tùy chọn), trả `{ items, pagination: { page, limit, hasNext } }` với header `Cache-Control: private, no-store`.
- **FR-008**: Mỗi item MUST là Response DTO riêng đúng các trường `{ id, actionType: "SUSPEND_SOURCE"|"PAUSE_INTAKE"|"LOCK_ACCOUNT", target: { type: "SUPPLIER"|"SOURCE_FACILITY", id, name, facilityCode: string|null }, reason, effectiveAt, liftedAt: string|null, status: "ACTIVE"|"LIFTED" }` (thời điểm dạng ISO); MUST NOT có `incidentId`, mã phiếu, `evidenceInspectionId`, người đề nghị, người duyệt.
- **FR-009**: `docs/AUTHORIZATION.md` và `src/modules/README.md` MUST mô tả email E21, quyền và endpoint mới.

### Key Entities

- **SupplierEnforcementAction**: quyết định chế tài; nguồn của `id`, lý do (`request_reason`).
- **SupplierRestriction**: hạn chế do quyết định tạo; nguồn của đối tượng, `activated_at`, `lifted_at`, trạng thái.
- **EmailOutbox**: hàng đợi email, chống trùng theo `menu_event_key`.

## Success Criteria _(mandatory)_

- **SC-001**: Unit test xác nhận: nội dung ba loại thư không chứa mã phiếu/tên trường; không có thư khi từ chối hoặc `FAILED`; người nhận đọc trước khi khóa; DTO trang NCC không có trường cấm; 403 cho tổ chức khác SUPPLIER; phạm vi dùng `supplierId` của principal.
- **SC-002**: `npm run typecheck`, `lint`, `format:check`, `build`, `test:unit` pass.

## Assumptions

- Lý do hiển thị là lý do cán bộ ATTP nhập khi đề nghị (văn bản tự do); hệ thống không lọc nội dung này.
- Kiểm thử tích hợp trên PostgreSQL (duyệt khóa tài khoản có email dù tài khoản đã khóa, NCC A không thấy chế tài NCC B qua HTTP thật) cần ủy quyền chạy `test:local:*` riêng.
