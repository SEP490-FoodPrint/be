# Feature Specification: Dị ứng chỉ tính ở Đợt 2 và lưu mẫu theo từng lô

**Feature Branch**: `fix/allergy-batch2-only`

**Created**: 2026-12-19

**Status**: Approved (User duyệt 19/12/2026)

**Input**: Dị ứng chỉ có sau điểm danh nên Đợt 1 không liên quan đến dị ứng; dị ứng quy về Đợt 2. Bữa sáng giữ ngoại lệ. Phần mẫu phải tính theo lô nguyên liệu: nhà cung cấp tách hai lô (hai nguồn) thì lưu hai mẫu, không tính sẵn một mẫu cho một lô.

## Clarifications

### Session 2026-12-19

- Đợt 1 (đặt hàng và lập mẻ) không dùng dị ứng khai theo lớp: món thường đủ suất Đợt 1, món riêng cho nhóm dị ứng 0 suất.
- Đợt 2 đặt và lập mẻ món riêng theo số dị ứng điểm danh; món thường = thực tế (đã trừ suất riêng) − suất Đợt 1.
- Bữa sáng (đặt đủ ở Đợt 1, không có Đợt 2) giữ ngoại lệ: tính dị ứng theo điểm danh; dự trù khi chưa điểm danh dùng số khai.
- Mỗi lô của nguyên liệu trong mẻ lưu một mẫu (CUT cắt trên từng lô, TOP_UP NCC lấy thêm trên từng lô).
- Bữa giữa Đợt 1 và Đợt 2 lấy mẫu từ hàng Đợt 1: nấu riêng do NCC lấy thêm trên từng lô nên đơn Đợt 1 không đặt thêm mẫu; nấu chung cắt trong mẻ, giữ phần đặt thêm.
- Đợt 1 vẫn đặt thêm một phần mẫu cho món có mẻ quá nhỏ (chưa biết NCC tách mấy lô); phần mẫu của các lô thêm được bù ở Đợt 2.

## User Scenarios & Testing _(mandatory)_

### User Story 1 - Đợt 1 không tính dị ứng (Priority: P1)

1. **Given** khối 100 suất, lớp khai 2 em dị ứng tôm, thực đơn có món thay thế, **When** đặt Đợt 1 (50 suất), **Then** món tôm 50 suất, món thay thế 0 suất.
2. **When** điểm danh 99 suất có 1 em dị ứng rồi đặt Đợt 2, **Then** món tôm 98 − 50 = 48 suất, món thay thế 1 suất.
3. **Given** bữa đó là Bữa sáng, **When** đặt Đợt 1, **Then** món thay thế theo số điểm danh (1), món tôm 98 suất.

### User Story 2 - Mỗi lô một mẫu (Priority: P1)

1. **Given** mẻ dùng thịt lợn từ hai lô (trại A, trại B), **When** cắt mẫu, **Then** mỗi lô bị cắt một phần mẫu và phần bù Đợt 2 gồm cả hai.
2. **Given** mẻ TOP_UP có hai lô chờ giao, **Then** NCC lấy thêm phần mẫu trên cả hai lô.
3. **Given** món có mẻ quá nhỏ đã đặt thêm một mẫu ở Đợt 1 và NCC tách hai lô, **Then** Đợt 2 bù phần mẫu của lô thứ hai.

## Requirements _(mandatory)_

- **FR-001**: `computeFreshDemand` (Đợt 1) và `dishMealPortions` (lập mẻ Đợt 1) chia suất món theo nhóm với số dị ứng rỗng; phần trừ Đợt 1 khi tính Đợt 2 cũng dùng số rỗng.
- **FR-002**: Bữa đặt đủ ở Đợt 1 (Bữa sáng) dùng số dị ứng điểm danh (`split.actual`), thiếu thì số khai.
- **FR-003**: `applyBatchSample` lấy một phần mẫu trên từng lô của nguyên liệu (CUT/TOP_UP); lô không lấy được thì lấy dự phòng từ phần dư Đợt 1 (ưu tiên chính lô) rồi tồn kho; chỉ báo lỗi khi nguyên liệu chưa có mẫu nào.
- **FR-004**: `refreshCompensations` chỉ bỏ một phần mẫu đã đặt thêm ở Đợt 1 cho món × bữa × nguyên liệu mẻ quá nhỏ; các phần mẫu khác vẫn bù.
- **FR-006**: Trường nấu riêng theo lô: bữa giữa Đợt 1 và Đợt 2 (bữa đặt đủ Đợt 1) không đặt thêm mẫu cho mẻ nhỏ trong đơn Đợt 1 (`noSampleExtraMeals`) và không giữ trước phần mẫu khi chia lô, vì NCC lấy thêm mẫu trên từng lô (TOP_UP). Nấu chung giữ phần đặt thêm.
- **FR-005**: FE: chú thích "Phần mẫu" ghi rõ mỗi lô một mẫu.

## Ngoài phạm vi

- Màn GVCN khai dị ứng của lớp giữ nguyên (cảnh báo khi lập thực đơn, điền sẵn khi điểm danh).

## Success Criteria _(mandatory)_

- **SC-001**: `tests/fresh-demand.test.ts`, `tests/supply-round.test.ts` và các test lập mẻ, lưu mẫu qua; `tsc`, ESLint, Prettier sạch.
