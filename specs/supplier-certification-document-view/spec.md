# Feature Specification: BGH xem giấy chứng nhận của nhà cung cấp

**Feature Branch**: `fix/supplier-certification-document-view`

**Created**: 2026-12-18

**Status**: Implemented

**Input**: Ở hồ sơ nhà cung cấp, BGH bấm xem giấy chứng nhận (VietGAP…) nhưng đường dẫn tài liệu không mở được. Cần endpoint cấp URL tạm để trường xem đúng tệp của chứng nhận.

## Clarifications

### Session 2026-12-18

- Dùng cùng quyền với route xem hồ sơ NCC hiện có `GET /supplier-directory/:supplierId`.
- Chứng nhận phải thuộc đúng NCC trong đường dẫn; tệp phải thuộc đúng chứng nhận.
- Giữ `documentUrl` trong response để không vỡ client cũ.

## User Scenarios & Testing _(mandatory)_

### User Story 1 - Mở giấy chứng nhận từ hồ sơ NCC (Priority: P1)

**Acceptance Scenarios**:

1. **Given** chứng nhận có tệp, **When** gọi endpoint xem tài liệu, **Then** trả `{ url, expiresIn: 60 }` của đúng tệp.
2. **Given** chứng nhận thuộc NCC khác hoặc `documentId` không tồn tại, **When** gọi endpoint, **Then** 404.
3. **Given** dịch vụ lưu trữ lỗi, **When** gọi endpoint, **Then** 503.

## Requirements _(mandatory)_

### Functional Requirements

- **FR-001**: `GET /supplier-directory/:supplierId/certifications/:certificationId/documents/:documentId` trả URL ký tạm, kiểm tra 3 UUID bằng zod.
- **FR-002**: Hồ sơ NCC trả thêm `documents: [{ id, fileName, format }]` cho mỗi chứng nhận.
- **FR-003**: Phần tìm tệp và ký URL dùng chung với endpoint chứng nhận hiện có.

## Success Criteria

- **SC-001**: Test `directory-certifications` và `supplier-onboarding` đạt; ESLint, Prettier, `tsc --noEmit` đạt.
