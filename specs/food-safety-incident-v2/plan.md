# Implementation Plan: Sự cố ATTP v2 (4 Giai đoạn)

**Branch**: `feat/food-safety-incident-v2` | **Date**: 2026-12-13 | **Spec**: [spec.md](./spec.md)

## Summary

Triển khai đồng bộ cả 4 giai đoạn của kế hoạch `docs/food-safety-incident-v2-plan.md` trên Backend (Express + TypeScript + Prisma + PostgreSQL) và Frontend (`../fe`, React + Vite + SCSS):

- **Shared Foundation**: 2 SQL migrations (tách `ALTER TYPE` enum và DDL/CHECK/indexes/permissions để an toàn với transaction PostgreSQL), cập nhật `prisma/schema.prisma`, đăng ký mã nghiệp vụ `CS` & `SA`, cập nhật danh mục quyền `permission-catalog.ts`, thêm cờ cấu hình `ENFORCE_CONTRACT_APPROVED_SOURCES`, xây dựng helper dùng chung `src/utils/source-facility-guard.ts`.
- **Track 1 (Backend Incidents, Trace Tree, Alerts & 3-Tier Enforcement)**: `food-safety-incident`, `food-safety-inspection`, `supplier-enforcement`, `school-alert`, `kitchen`.
- **Track 2 (Backend Contract Approved Sources & Supply Guards)**: `supplier-onboarding`, `contract-source-request` (module mới), `supply-week`, `delivery`, `supplier-order`, `warehouse`.
- **Track 3 (Frontend UI/UX)**: Cập nhật toàn bộ giao diện sự cố ATTP, cây truy xuất tương tác, trường liên đới & cảnh báo, chế tài 3 nấc và quản lý/duyệt nguồn cung hợp đồng tại `../fe`.

## Constitution Check (Nguyên tắc I–VII)

| Nguyên tắc                          | Đánh giá tuân thủ                                                                                                                                                                                                                                                                              |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| I. Kiến trúc module phân lớp        | Mọi module sửa và module mới `contract-source-request` tuân thủ tách 7 file (`routes`, `controller`, `validation` dùng `z.strictObject()`, `service`, `repository`, `request.dto`, `response.dto`). Service không dựng truy vấn Prisma; controller không import DTO.                           |
| II. Phân quyền & cô lập tổ chức     | Mọi truy vấn nhận phạm vi từ `AuthPrincipal` nạp lại từ DB. Truy vấn liên trường (`related-schools`) chỉ dành cho `COMMUNE_FOOD_SAFETY_OFFICER` có quyền `food_safety_incident.view_related_schools` sau khi xác nhận phiếu thuộc đơn vị ATTP của cán bộ; không rò rỉ dữ liệu giữa các trường. |
| III. An toàn cơ sở dữ liệu          | Giữ nguyên migration cũ, thêm 2 migration mới có `CHECK`, `partialIndexes`, backfill an toàn cho `food_safety_incident_classes`, giữ tạm cột `reported_class_id`. Chỉ chạy migration/kiểm thử trên PostgreSQL local khi có cấu hình local.                                                     |
| IV. Transaction, cache & rate limit | Mọi thao tác ghi đa bảng (tạo phiếu + lớp + suất ăn + snapshot; ghi kết quả + culprits + email outbox; gửi cảnh báo + email outbox; đình chỉ nguồn + email outbox; duyệt yêu cầu nguồn + thêm nguồn hợp đồng) chạy trong một `prisma.$transaction`.                                            |
| V. Hợp đồng HTTP & đầu ra           | Dùng `sendSuccess`/`sendError`, ánh xạ Response DTO theo allowlist, serialize `Date`/`Decimal` tường minh, email cảnh báo trường liên đới và email chế tài NCC tuân thủ tuyệt đối quy tắc che thông tin nhạy cảm (D13, D17).                                                                   |
| VI. Phát triển theo spec            | Nhánh `feat/food-safety-incident-v2` khớp 1-1 với `specs/food-safety-incident-v2/{spec.md,plan.md,tasks.md}`, mọi điểm mở đã được chốt đầy đủ.                                                                                                                                                 |
| VII. Mã định danh nghiệp vụ         | Đăng ký `CS` (`ContractSourceRequest`) và `SA` (`IncidentSchoolAlert`) trong `src/utils/business-code.ts`, cấp qua `allocateBusinessCode` dùng Feistel permutation có khóa trong transaction.                                                                                                  |

## Thiết kế cơ sở dữ liệu & Migrations

1. **`20270110000100_food_safety_incident_v2_enums/migration.sql`**:
   - `ALTER TYPE foodprint.supplier_enforcement_action_type ADD VALUE IF NOT EXISTS 'SUSPEND_SOURCE';`
   - `ALTER TYPE foodprint.supplier_enforcement_action_type ADD VALUE IF NOT EXISTS 'RESTORE_SOURCE';`
   - `ALTER TYPE foodprint.supplier_restriction_type ADD VALUE IF NOT EXISTS 'SOURCE_SUSPENDED';`
   - Tạo mới các enum: `food_safety_incident_culprit_type`, `contract_source_origin`, `contract_source_request_status`.
2. **`20270110000200_food_safety_incident_v2_schema/migration.sql`**:
   - Bảng `food_safety_incident_classes(incident_id, class_id)` + backfill từ `food_safety_incidents.reported_class_id`.
   - Bảng `food_safety_incident_culprits(id, incident_id, node_type, ingredient_lot_id, supplier_id, source_facility_id, note, marked_by_user_id, marked_at)` + CHECK đúng 1 FK khác NULL + 3 partial unique index cho từng loại.
   - Bổ sung cột `code`, `match_level`, `context_summary` cho `incident_school_alerts` + UNIQUE `code` + CHECK định dạng `^FP-SA-[0-9]{5}$`.
   - Bổ sung `source_facility_id` cho `supplier_enforcement_actions` và `supplier_restrictions` + CHECK bắt buộc khác NULL khi loại là `SUSPEND_SOURCE`/`RESTORE_SOURCE`/`SOURCE_SUSPENDED` + cập nhật `uq_supplier_restrictions_active` gồm `source_facility_id`.
   - Bảng `supplier_contract_item_sources` + composite FK tới `supplier_contract_items(contract_id, ingredient_id)` + UNIQUE `(contract_id, ingredient_id, source_facility_id)`.
   - Bảng `contract_source_requests` + `code` UNIQUE (`^FP-CS-[0-9]{5}$`) + partial unique index `(contract_id, ingredient_id, source_facility_id) WHERE status = 'PENDING'` + CHECK trạng thái quyết định.
   - Chèn quyền mới vào `foodprint.permissions` và `foodprint.role_permissions` (`ON CONFLICT DO NOTHING`).

## Phân chia module & kiểm thử

- **Shared**: `prisma/schema.prisma`, `prisma/migrations/20270110000*`, `src/utils/business-code.ts`, `src/constants/permission-catalog.ts`, `src/config/env.ts`, `src/utils/source-facility-guard.ts`, `src/utils/resource-access.ts`.
- **Track 1**: `food-safety-incident`, `food-safety-inspection`, `supplier-enforcement`, `school-alert`, `kitchen` + unit tests (`tests/food-safety-incident-v2.test.ts`, `tests/source-facility-suspension.test.ts`, cập nhật `tests/food-safety-incident.test.ts`, `tests/food-safety-inspection.test.ts`, `tests/supplier-enforcement.test.ts`).
- **Track 2**: `supplier-onboarding`, `contract-source-request`, `supply-week`, `delivery`, `supplier-order`, `warehouse` + unit tests (`tests/contract-source-approval.test.ts`, `tests/source-facility-guard.test.ts`).
- **Track 3**: `../fe/src/services/**`, `../fe/src/pages/COMMON/FoodSafetyIncidents/**`, `../fe/src/pages/COMMON/SupplierEnforcement/**`, màn hình hợp đồng & yêu cầu nguồn cung, màn hình nhận yêu cầu tuần & tạo phiếu giao.

## Complexity Tracking

Không có vi phạm nguyên tắc Hiến chương I–VII.
