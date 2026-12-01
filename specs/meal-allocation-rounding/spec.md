# Feature Specification: Phân bổ suất chấp nhận làm tròn lượng lô và dùng chung nguyên liệu giữa các mẻ

**Feature Branch**: `fix/meal-allocation-rounding`

**Created**: 2026-12-18

**Status**: Approved (User duyệt 18/12/2026)

**Input**: Phân bổ suất 18/12 (TH Minh Khai) báo "Nguyên liệu hoặc phạm vi lô không đáp ứng đủ nhu cầu" (bữa xế) và "Chưa chia được suất. Vui lòng tính lại." (bữa trưa) dù tổng nguyên liệu đủ. Nguyên nhân: lượng lô lưu kg 3 chữ số (thịt 4,798 kg < 398×8,333 g + 254×5,833 g = 4.798,116 g); phần chia lô nấu chung theo thực đơn làm tròn xuống 9 chữ số (thiếu 1e-9 quả); bộ giải đòi khớp tuyệt đối.

## Clarifications

### Session 2026-12-18

- Mức làm tròn cho phép mỗi nguyên liệu trong một phần (món × thực đơn): g/ml 0,5 mỗi lô (kg/lít 3 chữ số làm tròn tới 1 g/ml); đếm (cái/quả) 0,5 đơn vị.
- Lượng cấp không bao giờ vượt lượng lô. Phần hụt do làm tròn trừ vào suất lý thuyết của lớp; số suất hiển thị (`allocatedPortions`) vẫn tròn theo nhu cầu.
- Thiếu thật (vượt mức trên) vẫn báo lỗi như cũ.
- Bữa xế 18/12 còn lệch tỉ lệ giữa mẻ: mẻ Đợt 1 có thịt cho 619,6 suất nhưng bánh mì 617; mẻ Đợt 2 thịt 32,3 suất, bánh mì 35. Ghép từng suất trong một mẻ chỉ được ~649,3/652 suất. User chọn: các mẻ cùng món, cùng thực đơn dùng chung nguyên liệu khi phân bổ (bếp thực tế gộp chung).
- Không đổi DB: mỗi dòng (lớp × mẻ) vẫn chỉ lấy lô của mẻ đó (khóa ngoại `meal_allocation_materials`); chỉ bỏ yêu cầu mọi nguyên liệu của một dòng cùng số suất. Kiểm tra khi lưu theo lớp × món.
- Cách ghép theo mẻ hiện tại vẫn là mặc định; dùng chung chỉ khi cách đó (kể cả nới làm tròn) không khả thi.

## User Scenarios & Testing _(mandatory)_

### User Story 1 - Lô làm tròn vẫn phân bổ được (Priority: P1)

1. **Given** lượng lô thiếu so với định lượng trong mức làm tròn, **When** tính phân bổ, **Then** mọi lớp được phân đủ số suất; tổng nguyên liệu cấp ≤ lượng lô.
2. **Given** phần chia lô nấu chung thiếu 1e-9, **Then** không báo "Chưa chia được suất".
3. **Given** thiếu vượt mức (vd. 3,3 kg cho 398 × 8,333 g, 253 cái cho 254 suất), **Then** 409 như cũ.
4. **Given** chỉnh tay số suất, **Then** cùng quy tắc; thiếu thật vẫn "Lô không đủ nguyên liệu cho số suất đã chỉnh".

### User Story 2 - Mẻ lệch tỉ lệ nguyên liệu (Priority: P1)

1. **Given** hai mẻ cùng món, tổng đủ nhưng mỗi mẻ lệch (mẻ này thiếu bánh mì, mẻ kia thiếu thịt), **When** tính phân bổ, **Then** mọi lớp đủ suất; mỗi dòng chỉ lấy lô của mẻ mình; tổng từng nguyên liệu của lớp = định lượng × suất lý thuyết; không lô nào cấp quá.
2. **Given** tổng hai mẻ vẫn thiếu thật, **Then** 409.

## Requirements _(mandatory)_

- **FR-001**: `planMaterialAllocation` giải lại với biến hụt suất khi không khả thi; hụt từng nguyên liệu ≤ mức làm tròn; ưu tiên tổng hụt nhỏ nhất rồi mới ít liên kết lô.
- **FR-002**: Suất lý thuyết mỗi dòng không vượt lượng còn của lô; lượng cấp = định lượng × suất lý thuyết (giữ điều kiện `verifyStoredMaterialAllocations`).
- **FR-003**: `allocateEditedRows` áp dụng cùng mức làm tròn.
- **FR-004**: `planPooledAllocation`: biến suất quy đổi theo (lớp, mẻ, nguyên liệu); mỗi nguyên liệu của lớp đủ suất (trừ hụt làm tròn); ưu tiên hụt ít nhất rồi ít liên kết lớp × mẻ.
- **FR-005**: `verifyStoredMaterialAllocations` kiểm tra định lượng theo lớp × món (sai số 1e-9 mỗi dòng); vẫn kiểm lô thuộc mẻ và không cấp quá lô.

## Success Criteria _(mandatory)_

- **SC-001**: Test: lô làm tròn tới gam vẫn phân bổ đủ; phần chia thiếu 1e-9 không lỗi; thiếu thật vẫn 409.
- **SC-002**: `tsc`, ESLint, Prettier, `test:unit` đạt. Dữ liệu thật 18/12 (trưa, xế) phân bổ được: đủ suất từng lớp, không cấp quá lô, lệch định lượng ≤ 1e-9.
