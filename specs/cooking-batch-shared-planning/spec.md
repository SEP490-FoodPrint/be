# Feature Specification: Lập lô dùng chung cho các thực đơn khối (PR 2)

**Feature Branch**: `feat/cooking-batch-shared-planning`

**Created**: 2026-12-01

**Status**: Approved (User duyệt 01/12/2026)

**Input**: PR 1 (`specs/cooking-batch-menu-dishes`) đã thêm bảng nối `cooking_batch_menu_dishes` nhưng vẫn lập lô theo từng thực đơn. Cùng món, cùng bữa, mỗi lô nguyên liệu bị chia cho từng thực đơn khối nên một nồi bị ghi thành nhiều lô và lấy mẫu nhiều lần (ví dụ bánh mì 1 cái/mốc 12 g, mẫu 100 g: mỗi lô cần 9 cái nhưng 2 khối thành 18 cái). PR này lập lô theo (bữa, món): một lô phục vụ mọi thực đơn có món đó qua bảng nối.

## Clarifications

### Session 2026-12-01

- Gộp theo (trường, ngày, bữa, món). Chế độ nấu riêng vẫn tách lô theo nguồn nguyên liệu; chỉ không tách theo khối.
- Phân bổ suất giới hạn theo khối: lớp của thực đơn X chỉ dùng phần lô tương ứng với suất của dòng nối thực đơn X (ví dụ lô 100 suất, K1–3 = 60, K4–5 = 40: K1–3 tối đa 60).
- Các thực đơn cùng món luôn cùng tập gia vị dùng chung. Phòng hờ: nếu khác, các thực đơn khác tập gia vị lập lô riêng.
- `cooking_batches.menu_day_id` giữ làm thực đơn chính (thực đơn có `id` nhỏ nhất của nhóm); không đọc cột này để biết lô phục vụ thực đơn nào.
- Lô đã lập trước PR này không tự gộp lại.

## User Scenarios & Testing _(mandatory)_

### User Story 1 - Lập lô chung theo món (Priority: P1)

1. **Given** hai thực đơn khối cùng có món X bữa trưa và X dùng 2 lô nguyên liệu (nấu riêng), **When** lập lô theo đợt giao, **Then** có 2 lô (không phải 4), mỗi lô có 2 dòng nối, tổng lượng theo nguyên liệu bằng nhu cầu của cả hai khối.
2. **Given** món có dòng đơn vị đếm (bánh mì 1 cái/mốc 12 g, mẫu 100 g), **When** lập lô, **Then** mỗi lô lấy mẫu 9 cái; tổng mẫu của một lô nguyên liệu không nhân theo số khối.
3. **Given** định lượng/suất khác nhau giữa các khối, **When** lập lô, **Then** lượng lô = Σ suất × định lượng từng khối và suất các dòng nối cộng lại bằng suất lô.
4. **Given** món chỉ có ở một thực đơn, hoặc khác bữa, hoặc khác món, **Then** hành vi như cũ (lô riêng, một dòng nối).

### User Story 2 - Đợt 2 và các bước sau dùng lô chung (Priority: P1)

1. **Given** Đợt 2 nấu riêng có lô cùng nguồn với lô chung Đợt 1, **Then** phần Đợt 2 gộp vào lô chung; lô mới của Đợt 2 có dòng nối cho mọi thực đơn của nhóm; mẫu bổ sung không nhân đôi.
2. **Given** lô chung đã gộp phần Đợt 2, **Then** suất dòng nối tăng tương ứng theo suất Đợt 2 của từng thực đơn.
3. **Given** lô chung hoàn thành, **Then** gia vị dùng chung của mọi thực đơn được lô phục vụ được xét trừ kho.

### User Story 3 - Phân bổ giới hạn theo khối (Priority: P1)

1. **Given** lô chung 100 suất (K1–3 = 60, K4–5 = 40), **When** phân bổ, **Then** lớp K1–3 chỉ dùng tối đa phần nguyên liệu tương ứng 60 suất, lớp K4–5 tối đa 40 suất.

## Requirements _(mandatory)_

- **FR-001**: `planRoundDish` gom các dòng `MenuDayDish` của món theo (bữa, tập gia vị dùng chung của món) thành một kế hoạch; suất = tổng suất; định lượng/suất từng nguyên liệu = bình quân theo suất.
- **FR-002**: Chia lô nguyên liệu tươi theo người dùng (bữa × món × tập gia vị), không theo thực đơn; phần thiếu sau Đợt 1 tính theo nhóm.
- **FR-003**: Mỗi lô tạo ra ghi một dòng nối cho mỗi thực đơn của nhóm; suất dòng nối chia theo suất của thực đơn, tổng bằng suất lô.
- **FR-004**: `allocationRecipeSnapshot` gồm định lượng của mọi khối của mọi thực đơn trong nhóm.
- **FR-005**: Giữ/kéo dài gia vị dùng chung theo từng thực đơn; phần mẫu gia vị của lô chung lấy một lần từ thực đơn chính.
- **FR-006**: Đợt 2: lô Đợt 1 để gộp, phần dư Đợt 1 tìm theo mọi thực đơn của nhóm; gộp phần Đợt 2 cập nhật suất dòng nối theo suất Đợt 2 từng thực đơn.
- **FR-007**: Các chỗ còn đọc lô theo `menu_day_id` khi cần biết lô phục vụ thực đơn nào (kiểm tra lô đã có trong bữa, trừ gia vị khi hoàn thành, trạng thái gia vị, phần dư theo lô, cảnh báo kho, gán lô theo thực đơn) dùng bảng nối.
- **FR-008**: Phân bổ theo nguyên liệu chia nguồn của lô phục vụ nhiều thực đơn theo suất dòng nối × định lượng/suất của thực đơn (thiếu định lượng thì theo tỉ lệ suất); lớp chỉ dùng phần của thực đơn mình. Công thức dự phòng lấy theo thực đơn của lớp.
- **FR-009**: Payload `COOKING_COMPLETED` của lô phục vụ nhiều thực đơn có `v = 2` và danh sách thực đơn; lô một thực đơn giữ nguyên định dạng v1.
- **FR-010**: Không đổi schema, API, quyền, thông báo lỗi.

## Success Criteria

- **SC-001**: Test unit cho các ca ở User Story 1–3 đạt; test hiện có đạt không đổi kỳ vọng nghiệp vụ.
- **SC-002**: `tsc`, ESLint, Prettier đạt.
