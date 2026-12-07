# Tasks: Truy xuất ngược phục vụ điều tra (Reverse Trace Graph)

**Branch**: `feat/reverse-trace-graph` — tất cả đã hoàn thành trong PR này.

- [x] T001 Viết module thuần `src/modules/blockchain-proof/blockchain-proof.trace.ts`:
      kiểu dòng từng tầng, `assembleTraceTree`, `traceImpactOf`, `traceRootLabel`.
- [x] T002 Thêm DTO phản hồi (`TraceNodeType`, `TraceSearchResultDTO`,
      `TraceMealDTO`, `TraceImpactDTO`, `TraceResultTreeDTO`,
      `BlockchainProofTraceResponseDTO`) vào `blockchain-proof.response.dto.ts`.
- [x] T003 Thêm schema Zod (`traceSearchQuerySchema`, `traceParamsSchema`,
      `traceQuerySchema`) + validator vào `blockchain-proof.validation.ts`
      và DTO request vào `blockchain-proof.request.dto.ts`.
- [x] T004 Repository: `TRACE_TIER_CAP`, `searchTraceEntries` và các hàm tầng
      `traceDeliveries` / `traceLots` / `traceBatchLinks` / `traceBatches` /
      `traceSamples` / `traceSampleRoot` / `traceAllocations` (trả
      `{rows, total}`), `traceAllocationKeysByLots`, `traceSeasonings`,
      `traceProofs` — lọc schoolId ngay trong `where`.
- [x] T005 Service: `traceSearch`, `trace` (duyệt tập id từng tầng, materials
      trước — (mẻ, món) fallback, `truncated[]`, `verify=true` qua `verifyRow`
      tối đa 60, `linkChecks` gắn `links[]`); đổi `lookup` sang quyền
      `traceability.investigate`.
- [x] T006 Controller + routes: `requireInvestigatePermission`, siết
      `GET /lookup`, thêm `GET /trace/search`, `GET /trace/:nodeType/:id`.
- [x] T007 Quyền: thêm `traceability.investigate` vào
      `src/constants/permission-catalog.ts` (grant SCHOOL_MANAGEMENT_BOARD) + migration dữ liệu
      `prisma/migrations/20261231000100_traceability_investigate_permission/`.
- [x] T008 Test: `tests/blockchain-proof-trace.test.ts` (thuần, 3 test);
      mở rộng harness + 3 test trace trong `tests/blockchain-proof.test.ts`;
      cập nhật principal `verifier`; đăng ký file test mới vào `test:unit`.
- [x] T009 Tài liệu: cập nhật `docs/AUTHORIZATION.md` (quyền mới, 3 route,
      việc lookup đổi quyền).
- [x] T010 Chạy `npm run validate`, `npm run test:unit`, `npm run prisma:validate`.

## Ngoài phạm vi đợt này (đợt sau của BC-06)

- Trạng thái 7 mức và 3 hash cạnh nhau trên từng nút (chờ BC-03).
- Xác định bằng chứng trực tiếp từ chain khi DB bất nhất (chờ BC-04).
- Tìm theo mã QR của lô (Q4), lịch sử điều chỉnh (adjustment timeline).
