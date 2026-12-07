# Feature Specification: Truy xuất ngược phục vụ điều tra (Reverse Trace Graph)

**Branch**: `feat/reverse-trace-graph`
**Nguồn**: `docs/BC_06_PHASE_A_PLAN.md` (đợt 1 — phần không phụ thuộc BC-02/BC-03/BC-04)

## Bối cảnh

Màn "Truy xuất ngược" của BGH hiện chỉ nhận Transaction Hash, trả danh sách phẳng
3 nhóm, không đi được tới lớp, không có phạm vi ảnh hưởng, và API
`GET /blockchain-proofs/lookup` đang mở cho cả cán bộ dinh dưỡng lẫn nhân viên bếp
(`traceability.view`). Khi điều tra sự cố, BGH cần bắt đầu từ mã nghiệp vụ
(số phiếu giao, mã lô, mã mẻ) và thấy được cả hai hướng: nguồn gốc ở trên,
nơi đã dùng ở dưới, tới tận lớp và số suất.

## User Stories

- **US1** — BGH nhập một mã nghiệp vụ (số phiếu giao / mã lô / mã mẻ nấu) và nhận
  danh sách điểm vào (0, 1 hoặc nhiều) trong phạm vi trường mình để chọn.
- **US2** — Từ một bản ghi (phiếu giao, lô, mẻ, mẫu lưu, lượt phân bổ), BGH xem
  cây hai hướng: NCC → phiếu giao → lô ở trên; mẻ → mẫu lưu / lớp nhận suất ở dưới.
- **US3** — BGH xem "Phạm vi cần kiểm tra": số NCC, phiếu, lô, mẻ, món, mẫu, lớp,
  lượt phân bổ, suất theo từng món, các (ngày, bữa) liên quan; kèm ghi chú đây
  không phải kết luận sự cố.
- **US4** — Với `verify=true`, mọi bằng chứng `CONFIRMED` trong phạm vi được băm
  lại từ **dữ liệu nghiệp vụ hiện tại** và đối chiếu blockchain (không chỉ băm
  snapshot như lookup cũ — R6 của BC-01).
- **US5** — Chỉ BGH dùng được bộ công cụ điều tra; cán bộ dinh dưỡng và nhân viên
  bếp mất quyền gọi `GET /blockchain-proofs/lookup` (Q2, Q3 của plan).

## Functional Requirements

- **FR-001**: `GET /api/blockchain-proofs/trace/search?type=delivery|lot|cooking-batch&q=`
  phân giải mã nghiệp vụ thành danh sách điểm vào, lọc theo trường của người gọi
  **trong câu truy vấn**, tối đa 20 kết quả, không tạo mã nghiệp vụ mới.
- **FR-002**: `GET /api/blockchain-proofs/trace/:nodeType/:id?verify=` với
  `nodeType ∈ {delivery, lot, cooking-batch, sample, allocation}` trả: bản ghi
  gốc (nhãn đọc được), nhánh nguồn, nhánh đích, phạm vi ảnh hưởng, và mọi bằng
  chứng blockchain trong phạm vi (kèm `links[]` như API chuỗi).
- **FR-003**: Duyệt quan hệ theo **tập id từng tầng** (không đệ quy từng nút):
  số truy vấn cố định theo số tầng, không thể lặp vòng. Mỗi tầng tối đa 500 dòng;
  vượt trần thì phản hồi ghi `truncated[{layer, total}]` với **tổng số thật**,
  không cắt im lặng (12.3 của đề bài).
- **FR-004**: Lô → lớp dùng `meal_allocation_materials` khi có (căn cứ chính xác
  nhất); mẻ/lô cũ không có dòng materials rơi về mức (mẻ, món).
- **FR-005**: Lô gia vị dùng chung (`menu_meal_seasoning_lots`) chỉ nêu
  (ngày, bữa) áp dụng toàn trường ở nhánh riêng, không phồng số lớp (Q5).
- **FR-006**: `verify=true` chạy `verifyRow` (băm lại dữ liệu nghiệp vụ, đối chiếu
  chain, lưu kết quả như `POST /verify`) cho tối đa 60 bằng chứng `CONFIRMED`
  mỗi lượt; quá trần trả `verification.truncated = true`. Blockchain tắt → 409.
- **FR-007**: Quyền mới `traceability.investigate`, chỉ cấp `SCHOOL_MANAGEMENT_BOARD`
  (catalog + migration dữ liệu `20261231000100`, theo mẫu `20261119000200`).
  `GET /lookup`, `GET /trace/search`, `GET /trace/:nodeType/:id` đều yêu cầu quyền này.
- **FR-008**: Ngoài phạm vi trường hoặc không tồn tại đều trả 404 với cùng một
  thông điệp, không lộ thông tin trường khác. Toàn bộ chỉ đọc (trừ việc lưu kết
  quả kiểm chứng của FR-006).

## Success Criteria

- **SC-001**: Tìm mã trong trường ra kết quả; cùng mã ở trường khác trả rỗng
  (lọc trong truy vấn) — test đơn vị trên fake repo.
- **SC-002**: Trace từ lô đi lên đúng phiếu giao + NCC và đi xuống đúng mẻ, mẫu,
  lớp, suất; impact đếm distinct, suất theo món không cộng chéo món.
- **SC-003**: Thiếu `traceability.investigate` → 403 kể cả khi có
  `traceability.view`; khác trường → 404.
- **SC-004**: `verify=true` kiểm và lưu kết quả cho mọi bằng chứng `CONFIRMED`
  trong phạm vi (harness chain giả: 2/2 VERIFIED); blockchain tắt → 409.
- **SC-005**: `npm run validate` và `npm run test:unit` xanh (trừ 5 lỗi có sẵn
  của `sample-storage.test.ts` trên `dev`).

## Decisions (từ BC-06 Phase A)

- Q1: làm đợt 1 ngay — các phần phụ thuộc BC-02/03/04 (xác định bằng chứng từ
  chain, 7 trạng thái, 3 hash cạnh nhau, lịch sử điều chỉnh) để đợt sau.
- Q2: siết quyền bằng **quyền mới + migration dữ liệu** (cách A) — đúng mẫu đã
  có của repo (`20261119000200_traceability_verify_permission`), CI có job
  PostgreSQL dùng một lần chạy migration.
- Q3: chấp nhận cán bộ dinh dưỡng và nhân viên bếp mất quyền gọi lookup; FE chỉ
  gọi API này từ màn của BGH.
- Q4: chưa hỗ trợ tìm theo mã QR của lô.
- Q5: gia vị dùng chung chỉ nêu (ngày, bữa) kèm ghi chú toàn trường.
- Q6: không chạy `test:local` (chưa có PostgreSQL local); migration được CI kiểm.
