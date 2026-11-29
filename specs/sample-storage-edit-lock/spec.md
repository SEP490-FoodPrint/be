# Feature Specification: Chỉ sửa tủ lưu mẫu khi đã hủy hết mẫu

**Feature Branch**: `feat/sample-storage-edit-lock`

**Created**: 2026-11-27

**Status**: Implemented

**Input**: Chỉ cho sửa tủ lưu mẫu khi mọi mẫu trong tủ đã đủ 24 giờ và được hủy; còn mẫu thì chặn và cảnh báo khi bấm sửa.

## Clarifications

### Session 2026-11-27

- Mẫu chưa hủy là mẫu có trạng thái `STORED`; mẫu đã hủy là `DISPOSED`.
- Chặn mọi thay đổi thông tin tủ (kể cả trạng thái) khi tủ còn mẫu `STORED`.
- FE cảnh báo ngay khi bấm "Chỉnh sửa"; BE là nơi chặn chính thức.

## User Scenarios & Testing _(mandatory)_

### User Story 1 - Không sửa tủ đang giữ mẫu (Priority: P1)

Nhân viên bếp chỉ sửa được tủ khi tủ không còn mẫu đang lưu.

**Acceptance Scenarios**:

1. **Given** tủ còn 2 mẫu chưa hủy, **When** gửi yêu cầu sửa tủ, **Then** API trả 409 "Tủ còn 2 mẫu chưa hủy. Hủy hết mẫu rồi mới sửa tủ." và không ghi gì.
2. **Given** mọi mẫu trong tủ đã hủy, **When** gửi yêu cầu sửa tủ, **Then** lưu thành công.

## Requirements _(mandatory)_

### Functional Requirements

- **FR-001**: `PUT /sample-storage-units/:id` MUST từ chối (409) khi tủ còn mẫu `STORED`.
- **FR-002**: Danh sách và chi tiết tủ MUST trả `storedSamples` (số mẫu `STORED`) để FE khóa nút sửa.

## Success Criteria

- **SC-001**: Unit test chặn sửa đạt; ESLint, `tsc --noEmit`, Prettier và `npm run test:unit` đạt.
