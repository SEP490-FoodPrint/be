# Tasks: Lô nấu phục vụ nhiều thực đơn (PR 1)

**Input**: [spec.md](./spec.md), [plan.md](./plan.md)

- [x] T001 Schema Prisma + migration `20261215000100_cooking_batch_menu_dishes` (bảng nối, `school_id`, `service_date`, backfill) (FR-001, FR-002, FR-003).
- [x] T002 Test migration trong `tests/migrations.test.ts` (SC-001); chạy bằng `npm run test:migrations` trên PostgreSQL local.
- [x] T003 Ghi dòng nối ở mọi đường tạo lô: `kitchenRepository.createPlannedChild` (dùng chung cho lập lô theo đợt giao và lập lô thủ công), `createPlanGroup` (FR-004).
- [x] T004 Phân bổ suất đọc qua bảng nối: `batch-menus.ts` (`servedMenuDayIds`, `servesMenu`, `menuDishPortions`), lô nhận lớp, nhãn phạm vi, kiểm tra lô thuộc thực đơn đã duyệt, suất theo thực đơn, bước 1 chọn lô, kiểm tra lịch sử; lọc lô theo `schoolId` + `serviceDate` (FR-005).
- [x] T005 Bếp (phạm vi trường, lọc ngày, lọc thực đơn, tiến độ ngày), phạm vi tài nguyên, mẫu lưu, truy xuất bữa ăn, khóa sửa thực đơn/điểm danh (`batchesServingMeal`) (FR-005).
- [x] T006 Cập nhật fixture/fake DB và kỳ vọng truy vấn; test lập lô ghi dòng nối (SC-002).
- [x] T007 `tsc`, ESLint, Prettier, `prisma validate`, `test:unit` (SC-002, SC-003).
- [ ] T008 `npm run test:migrations` local, test tích hợp, spec gate và CI đạt trên PR.

## Để lại cho PR 2 (chỉ khác biệt khi một lô phục vụ nhiều thực đơn)

PR 1 mỗi lô chỉ có một dòng nối trùng `menu_day_id`, nên các chỗ dưới đây vẫn đúng; PR 2 phải chuyển trước khi gom lô:

- `warehouse.repository` / `warehouse.stock-alerts`: lượng lô đã giữ gán theo `CookingBatch.menuDayId`; cần chia theo `planned_portions` của dòng nối.
- `menu.repository.batchAssignments`: cộng nguyên lượng lô cho mỗi thực đơn; cần chia theo suất.
- `material-allocation.service` (bước 1): công thức dự phòng lấy từ `batch.MenuDay`; cần lấy theo thực đơn của lớp.
- `kitchen.service`: gia vị dùng chung và khung giờ/suất bữa theo `batch.menuDayId`; cần lặp theo các thực đơn trong dòng nối.
- `supply-round` (phần dư, bù mẫu, pipeline-lock) và `kitchen.repository.findBatchRoundInfo`: khóa theo thực đơn.
- `food-safety-incident`, `blockchain-proof`: giữ trả `menuDayId` (thực đơn chính) để không đổi API/payload.
