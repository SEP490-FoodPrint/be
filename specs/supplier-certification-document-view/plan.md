# Implementation Plan: BGH xem giấy chứng nhận của nhà cung cấp

**Branch**: `fix/supplier-certification-document-view` | **Spec**: [spec.md](./spec.md)

## Technical Context

TypeScript, Express, Prisma, zod. Không đổi schema hay migration.

## Thiết kế

1. `supplier-certification.service.ts`: tách hàm dùng chung tìm tệp chứng nhận và ký URL qua `storage.download`; lỗi storage trả 503 (FR-003).
2. `supplier-onboarding`: route, controller, validation `certificationDocumentParamsSchema` và service tìm chứng nhận theo `id` và `supplierId`, sai cặp trả 404 (FR-001).
3. Hồ sơ NCC trả `documents` cho từng chứng nhận (FR-002).
4. `tests/directory-certifications.test.ts`: trả URL đúng tệp, 404 khi sai NCC hoặc sai tệp, 503 khi storage lỗi (SC-001).

## Constitution Check

Kiểm tra quyền ở route theo route hồ sơ NCC hiện có; nghiệp vụ ở service, lỗi tiếng Việt qua `HttpError`.
