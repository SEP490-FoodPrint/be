# Implementation Plan: Bếp bấm "Nấu" mới chuyển mẻ sang Đang nấu

**Spec**: [spec.md](./spec.md)

## Thay đổi

- `prisma/schema.prisma`: `CookingBatch.cookingStartedAt`, `cookingStartedByUserId`, quan hệ `cookingStartedByUser`; `User.cookingBatchesAsCookingStartedByUser`.
- `prisma/migrations/20261218000100_cooking_batch_started/migration.sql`: thêm cột, FK `cooking_batches_cooking_started_by_user_id_fkey`, backfill, CHECK `chk_cooking_batch_started`.
- `src/modules/kitchen/kitchen.repository.ts`: select `cookingStartedAt` trong `kitchenDetailSelect`, `kitchenSummarySelect`.
- `src/modules/kitchen/kitchen.service.ts`: `confirm` ghi giờ bắt đầu cho mẻ `CONFIRMED` (kiểm khung giờ bữa), mẻ `UNCONFIRMED` xác nhận + bắt đầu; `complete` từ chối mẻ chưa bắt đầu; lập mẻ thủ công ghi giờ bắt đầu; map `cookingStartedAt`.
- `src/modules/kitchen/kitchen.response.dto.ts`: `cookingStartedAt`.
- Test: `tests/kitchen-batch-lifecycle.test.ts` (3 test mới, fixture có `notStarted`), `tests/cooking-batch-groups.test.ts` (fake ghi `cookingStartedAt`).

## FE

PR FE riêng: mẻ `CONFIRMED` chưa có `cookingStartedAt` ở cột Danh sách món ("Sẵn sàng nấu"); nút "Nấu" gọi confirm; mốc "Bắt đầu nấu" dùng `cookingStartedAt`.
