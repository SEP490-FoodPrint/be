# Implementation Plan: Truy xuất ngược phục vụ điều tra (Reverse Trace Graph)

**Branch**: `feat/reverse-trace-graph` (stack trên `feat/blockchain-hash-include`, PR #265)
**Spec**: `specs/reverse-trace-graph/spec.md`

## Kiến trúc

Toàn bộ nằm trong module `src/modules/blockchain-proof/` hiện có, giữ nguyên
phân tầng routes → controller → validation → service → repository:

- **`blockchain-proof.trace.ts` (mới, thuần)**: kiểu dòng dữ liệu từng tầng
  (`TraceDeliveryRow`, `TraceLotRow`, `TraceBatchLink`, `TraceBatchRow`,
  `TraceSampleRow`, `TraceAllocationRow`, `TraceSeasoningRow`, `TraceRows`),
  `assembleTraceTree` (NCC→phiếu→lô ở trên; mẻ→món/mẫu/lớp + nhánh gia vị ở
  dưới, sắp theo collator vi), `traceImpactOf` (đếm distinct, suất theo từng
  món, (ngày, bữa) duy nhất), `traceRootLabel`. Không import Prisma — test
  được không cần hạ tầng.
- **Repository**: `TRACE_TIER_CAP = 500`; `searchTraceEntries` (contains,
  insensitive, take 21, lọc schoolId trong where); các hàm tầng
  `traceDeliveries`, `traceLots`, `traceBatchLinks`, `traceBatches`,
  `traceSamples`, `traceSampleRoot`, `traceAllocations` trả `{rows, total}`
  (findMany take CAP + count chạy song song) để tổng thật luôn có;
  `traceAllocationKeysByLots` (meal_allocation_materials),
  `traceSeasonings`, `traceProofs` (OR theo deliveryIds/batchIds/sampleIds/
  (schoolId, ngày) phân phối).
- **Service**: `traceSearch` và `trace` — assert `traceability.investigate`,
  lấy scope qua `blockchainProofScope(principal)` (schoolId hoặc null với
  SYSTEM), duyệt tập id từng tầng:
  gốc → (lots ⇄ deliveries) → batchLinks → batches (+dishPairs) → samples /
  allocations (materials trước, (mẻ, món) fallback) → seasonings → proofs.
  `verify=true`: `requireEnabled()`, tối đa `VERIFY_CAP = 60` bản ghi
  `CONFIRMED` qua `verifyRow` (dùng lại nguyên verify của BC-01, có lưu kết
  quả), từng dòng try/catch để một lỗi không phá cả phản hồi.
  `linkChecks` (BC-02) gắn `links[]` cho từng proof.
- **Routes**: `requireInvestigatePermission`; đổi `GET /lookup`;
  thêm `GET /trace/search`, `GET /trace/:nodeType/:id`.
- **Quyền**: catalog `src/constants/permission-catalog.ts` + migration dữ liệu
  `prisma/migrations/20261231000100_traceability_investigate_permission/`
  (theo đúng mẫu `20261119000200_traceability_verify_permission`).

## Quyết định kỹ thuật

1. **Tập id từng tầng, không đệ quy**: số truy vấn là hằng số (~10–12 mỗi
   request), không thể lặp vòng, không N+1. Trần 500/tầng; mọi tầng trả
   `total` thật nên "cắt" luôn được khai báo trong `truncated[]`.
2. **Suất ăn không cộng chéo món**: `portionsByDish` giữ từng món; một lượt
   phân bổ có nhiều dòng (mỗi món một dòng) chỉ đếm 1 trong `allocations`.
3. **Scope trong truy vấn**: mọi hàm repository nhận `schoolId | null` và
   lọc ngay trong `where` (Delivery.schoolId; IngredientLot qua
   DeliveryItem.Delivery; CookingBatch.schoolId; MealAllocation qua
   DailyMealPortion.Class.schoolId) — không lọc sau khi tải.
4. **404 đồng nhất**: "Không tìm thấy bản ghi trong phạm vi trường" cho cả
   không-tồn-tại lẫn khác-trường.
5. **Không migration schema** — chỉ một data migration quyền; không đổi
   `prisma/schema.prisma`.

## Kiểm thử

- `tests/blockchain-proof-trace.test.ts` (mới): test thuần
  `assembleTraceTree` / `traceImpactOf` / `traceRootLabel`.
- `tests/blockchain-proof.test.ts`: mở rộng `proofHarness` với fake các hàm
  trace (thế giới nhỏ: 1 phiếu giao, 2 lô, 1 mẻ, 1 mẫu, 1 lượt phân bổ);
  3 test mới cho search/scope/403, trace từ lô + impact + 404, verify=true
  (2/2 VERIFIED, có lưu) + 409 khi blockchain tắt. `verifier` chuyển thành
  principal BGH có thêm `traceability.investigate` (lookup giờ cần quyền này).
- Không chạy được `test:local` (chưa có PostgreSQL local — Q6); migration do
  job PostgreSQL dùng một lần của CI kiểm.
