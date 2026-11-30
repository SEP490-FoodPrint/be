# Feature Specification: Ảnh kiểm nhận nguyên liệu theo nhóm duyệt

**Feature Branch**: `feat/inspection-photo-by-tier`

**Created**: 2026-12-07

**Status**: Implemented

**Input**: Người duyệt chính (BGH cấu hình) và người chọn Không đạt bắt buộc chụp hoặc tải ảnh; bộ phận khác chọn Đạt thì ảnh tùy chọn.

## Bối cảnh

Trước đây mọi quyết định kiểm nhận đều bắt buộc ảnh (`specs/inspection-sample-photos`). Ảnh lưu mẫu không đổi.

## Clarifications

### Session 2026-12-07

- Nhóm Bắt buộc (REQUIRED) chọn Đạt: ảnh tùy chọn, giống nhóm Tùy chọn (OPTIONAL).

## User Scenarios & Testing _(mandatory)_

### User Story 1 - Ảnh bắt buộc theo nhóm và quyết định (Priority: P1)

**Acceptance Scenarios**:

1. **Given** Bếp là PRIMARY, **When** Bếp chọn Đạt không kèm ảnh, **Then** 400 "Người duyệt chính phải kèm ảnh nguyên liệu.".
2. **Given** bất kỳ bộ phận, **When** chọn Không đạt không kèm ảnh, **Then** 400 "Chọn Không đạt phải kèm ảnh nguyên liệu.".
3. **Given** Kho là REQUIRED hoặc Phụ huynh là OPTIONAL, **When** chọn Đạt không kèm ảnh, **Then** chữ ký được ghi nhận.

## Requirements _(mandatory)_

### Functional Requirements

- **FR-001**: `POST /deliveries/:id/inspection` nhận ảnh tùy chọn; chỉ upload khi có tệp.
- **FR-002**: Service bắt buộc ảnh khi nhóm của người ký là PRIMARY (theo snapshot/cấu hình đang áp dụng cho đợt giao, kể cả đồ lưu kho) hoặc quyết định là REJECT.
- **FR-003**: Lưu mẫu vẫn bắt buộc ảnh.

## Success Criteria

- **SC-001**: `tests/delivery-inspection-tiers.test.ts` có ca ảnh theo nhóm; `tsc`, ESLint, Prettier, `npm run test:unit` đạt.
