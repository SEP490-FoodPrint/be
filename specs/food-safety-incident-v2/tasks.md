# Tasks: Sự cố ATTP v2 (4 Giai đoạn)

**Input**: `specs/food-safety-incident-v2/{spec.md,plan.md}`

## Phase 0: Nền tảng dùng chung (Schema, Migration, Constants, Shared Guard)

- [x] T001 Tạo 2 migration SQL (`20270110000100_food_safety_incident_v2_enums` và `20270110000200_food_safety_incident_v2_schema`) và cập nhật `prisma/schema.prisma`
- [x] T002 Chạy `npm run prisma:validate` và `npm run prisma:generate`
- [x] T003 Đăng ký mã nghiệp vụ `CS` và `SA` trong `src/utils/business-code.ts`
- [x] T004 Bổ sung quyền mới vào `src/constants/permission-catalog.ts`, thêm `isContractApprovedSourcesEnforced` trong `src/config/env.ts`, thêm scope `contract-source-request` trong `src/utils/resource-access.ts`
- [x] T005 Xây dựng helper dùng chung `src/utils/source-facility-guard.ts` kiểm tra đình chỉ nguồn cung toàn hệ thống & nguồn đã duyệt trong hợp đồng

## Phase 1–3 (Backend Track 1): Tiếp nhận phiếu, Cây truy xuất, Cảnh báo & Chế tài 3 nấc

- [x] T006 Cập nhật `src/modules/food-safety-incident/` cho GĐ1: `GET /meal-options`, chọn nhiều lớp + `occurredAt` bắt buộc + tự gán `MealAllocation` + dựng snapshot v1 lúc tạo, JSON-only `/forward`, xóa `/allocations` & supplementary forwarding, bổ sung `classes`, `exposedPortionCount`, `actorName`/`actorOrgType` trong detail
- [x] T007 Cập nhật `src/modules/food-safety-incident/` cho GĐ2: `GET /:id/trace-tree`, `PUT /:id/culprits`, `GET /:id/related-schools`, `POST /:id/school-alerts` (cấp `FP-SA-NNNNN` + email outbox ẩn danh trường nguồn), gắn cờ `suspended`
- [x] T008 Cập nhật `src/modules/food-safety-inspection/`: nhận `culprits[]` khi ghi kết quả kiểm tra, xác thực theo snapshot, lưu `FoodSafetyIncidentCulprit`, gửi email outbox thông báo kết quả cho BGH & người báo
- [x] T009 Cập nhật `src/modules/school-alert/`: trả `code`, `matchLevel`, `contextSummary` an toàn (không lộ tên trường nguồn cho trường nhận)
- [x] T010 Cập nhật `src/modules/supplier-enforcement/`: hỗ trợ `SUSPEND_SOURCE` / `RESTORE_SOURCE` hiệu lực ngay bởi ATTP, kiểm tra đích thuộc `FoodSafetyIncidentCulprit` (D15), gửi email quyết định chế tài cho NCC (D17), trả `affectedSchoolsWithStock`
- [x] T011 Cập nhật `src/modules/kitchen/`: chặn tạo mẻ nấu sử dụng `IngredientLot` thuộc nguồn cung đang bị đình chỉ (`SOURCE_SUSPENDED`) trả 409
- [x] T012 Viết và cập nhật unit tests cho GĐ1–GĐ3

## Phase 4 + Supply Guards (Backend Track 2): Nguồn cung hợp đồng & Điểm chặn cung ứng

- [x] T013 Cập nhật `src/modules/supplier-onboarding/`: nhận `sourceFacilityIds[]` khi tạo/sửa hợp đồng, thêm `POST /supplier-contracts/:id/items/:ingredientId/sources` & `DELETE /supplier-contracts/:id/items/:ingredientId/sources/:sourceFacilityId`, trả `approvedSources` & `missingApprovedSources`
- [x] T014 Tạo module mới `src/modules/contract-source-request/` đủ 7 file (`routes`, `controller`, `validation`, `service`, `repository`, `request.dto`, `response.dto`) với mã `FP-CS-NNNNN` và các endpoint tạo, xem, duyệt, từ chối, hủy
- [x] T015 Tích hợp `source-facility-guard.ts` vào `supply-week` (accept), `delivery` / `supplier-order` (tạo/sửa phiếu giao & nhận lô), `warehouse` (nhập lô), và trả `missingApprovedSources` trong tùy chọn đơn hàng
- [x] T016 Viết unit tests cho `contract-source-request`, `supplier-onboarding` sources và `source-facility-guard`

## Frontend (Track 3 — dùng skill `ui-ux-pro-max`)

- [x] T017 Cập nhật services và giao diện GĐ1 (tạo phiếu nhiều lớp + chọn bữa trong 24h, bỏ file ở forward, bỏ gán suất ăn, nhãn trạng thái mới kèm người thực hiện & thời điểm)
- [x] T018 Xây dựng giao diện GĐ2 (cây truy xuất trực quan có tô đỏ đồng bộ `flagged`/`suspended`, hiển thị rõ số có triệu chứng vs số suất phơi nhiễm, chọn thủ phạm khi ghi/sửa kết quả, bảng trường liên đới 3 mức & modal gửi cảnh báo)
- [x] T019 Cập nhật giao diện GĐ3 (chế tài 3 nấc chỉ chọn từ thủ phạm đã đánh dấu, đình chỉ/gỡ đình chỉ nguồn cung trực tiếp cho ATTP, gợi ý gửi cảnh báo các trường đang giữ lô tồn)
- [x] T020 Xây dựng giao diện GĐ4 (chọn/thêm/gỡ nguồn cung trong hợp đồng, cảnh báo `missingApprovedSources`, màn gửi/duyệt yêu cầu thêm nguồn `FP-CS-NNNNN`, lọc nguồn hợp lệ khi nhận yêu cầu tuần & tạo phiếu giao)

## Tích hợp, Tài liệu & Kiểm thử cuối

- [x] T021 Đăng ký router `/contract-source-requests` trong `src/routes/index.ts`, thêm test mới vào `package.json` (`test:unit`), cập nhật `src/modules/README.md` và `docs/AUTHORIZATION.md`
- [x] T022 Chạy `npm run spec:check`, `npm run validate`, `npm run test:unit`, kiểm thử migration/local (nếu có DB local), và build FE (`../fe`)
