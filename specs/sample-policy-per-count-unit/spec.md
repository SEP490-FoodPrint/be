# Feature Specification: Mức lưu mẫu riêng cho từng đơn vị đếm

**Feature Branch**: `feat/sample-policy-per-count-unit`

**Created**: 2026-12-18

**Status**: Implemented

**Input**: Trường cấu hình lượng mẫu lưu riêng cho từng đơn vị đếm (quả, hộp, cái…) thay vì một mức chung cho mọi đơn vị đếm.

## Clarifications

### Session 2026-12-18

- Lưu theo cặp trường × đơn vị đếm trong bảng con của cấu hình lưu mẫu.
- Đơn vị đếm chưa có dòng riêng dùng mức 1.
- Trường đang đặt mức chung khác 1: chép mức đó sang mọi đơn vị đếm khi migrate, sau đó xóa cột cũ.
- Mẻ và mẫu đã lập giữ nguyên lượng mẫu cũ.
- Cho phép số thập phân; dưới 1 chỉ cảnh báo, vẫn lưu được.

## User Scenarios & Testing _(mandatory)_

### User Story 1 - Đặt mức mẫu cho từng đơn vị đếm (Priority: P1)

BGH đặt lượng mẫu riêng cho từng đơn vị đếm; bếp lập mẻ và ghi mẫu theo đúng mức của đơn vị đó.

**Acceptance Scenarios**:

1. **Given** trường chưa cấu hình, **When** xem cấu hình lưu mẫu, **Then** API trả mọi đơn vị đếm đang dùng với mức 1.
2. **Given** hộp đặt 2, quả chưa cấu hình, **When** ghi mẫu 1 quả, **Then** lưu được; **When** ghi mẫu 1 hộp, **Then** 400 "Mẫu theo đơn vị đếm tối thiểu 2 hộp theo cấu hình lưu mẫu của trường".
3. **Given** gửi đơn vị không thuộc nhóm đếm, **When** lưu cấu hình, **Then** 400 "Đơn vị không thuộc nhóm đơn vị đếm".
4. **Given** cấu hình bữa đã khóa, **When** đổi mức của một đơn vị đếm, **Then** bị chặn như khi đổi g/ml.

## Requirements _(mandatory)_

### Functional Requirements

- **FR-001**: Bảng `school_sample_count_unit_policies` (khóa `school_id`, `measurement_unit_id`; `sample_quantity` > 0).
- **FR-002**: Migration chép mức chung khác 1 sang mọi đơn vị đếm rồi xóa cột `sample_count_units`.
- **FR-003**: `GET/PATCH /schools/me/sample-policy` dùng `countUnits: [{ unitId, symbol, name, quantity }]` thay cho `sampleCountUnits`; body `countUnits: [{ unitId, quantity }]`, không trùng `unitId`.
- **FR-004**: Tính lượng mẫu khi lập mẻ và mức tối thiểu khi ghi mẫu lấy theo đúng đơn vị đếm, mặc định 1.
- **FR-005**: Cảnh báo liệt kê các đơn vị đếm có mức dưới 1.

## Success Criteria

- **SC-001**: Test sample-planner, sample-policy, sample-storage, supply-round, organization, authorization integration và migrations đạt; ESLint, Prettier, `tsc --noEmit` đạt.
