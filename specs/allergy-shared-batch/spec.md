# Feature Specification: Đối soát dị ứng trên mẻ dùng chung giữa các khối

**Feature Branch**: `fix/allergy-shared-batch`

**Created**: 2026-12-07

**Status**: Implemented

**Input**: Mẻ nấu không tách theo khối; đối soát dị ứng khi phân bổ vẫn tìm mẻ theo thực đơn của lớp nên lớp ở khối khác không thấy lô của mẻ chung.

## Bối cảnh

Mẻ dùng chung gắn `menuDayId` của một thực đơn đại diện. `allergyDishDemand` (thực đơn không chia nhóm suất) chỉ lấy mẻ có `menuDayId` trùng thực đơn của lớp, nên lớp thuộc thực đơn khác chỉ được đối soát theo công thức, không theo lô thực nấu. Cách tìm mẻ ở phân bổ (`batchAcceptsDemand`), tiến độ chế biến và truy xuất đã khớp theo bữa + món.

## Clarifications

### Session 2026-12-07

- Hiện lô thực nấu chỉ gồm nguyên liệu trong công thức nên kết quả chưa sai; sửa để nhất quán với mẻ dùng chung và an toàn khi lô có nguyên liệu ngoài công thức.

## User Scenarios & Testing _(mandatory)_

### User Story 1 - Lớp khối khác được đối soát theo lô của mẻ chung (Priority: P1)

**Acceptance Scenarios**:

1. **Given** mẻ Canh chua dùng chung gắn thực đơn khối 1–3 có lô chứa tôm, lớp 4B (khối 4–5, 30 suất, 2 em dị ứng tôm), **When** tính suất Canh chua của lớp 4B, **Then** cần 28 suất và chất dị ứng là "Tôm".
2. **Given** mẻ chung thuộc bữa khác, **When** tính suất bữa trưa, **Then** mẻ đó không được dùng để đối soát.

## Requirements _(mandatory)_

### Functional Requirements

- **FR-001**: `allergyDishDemand` MUST dùng mẻ cùng bữa có món đang tính, không phụ thuộc mẻ gắn thực đơn nào; mẻ đầu vào đã giới hạn theo trường + ngày + bữa.

## Success Criteria

- **SC-001**: `tests/allergy-shared-batch.test.ts` đạt (và không đạt với cách lọc cũ); `tsc --noEmit`, Prettier và `npm run test:unit` đạt.
