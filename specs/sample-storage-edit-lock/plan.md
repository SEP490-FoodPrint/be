# Implementation Plan: Chỉ sửa tủ lưu mẫu khi đã hủy hết mẫu

**Branch**: `feat/sample-storage-edit-lock` | **Spec**: [spec.md](./spec.md)

## Technical Context

TypeScript, Express, Prisma. Dùng `RetainedFoodSample.status` có sẵn; không đổi schema hay migration.

## Thiết kế

1. `sample-storage.service.ts` `update`: đếm mẫu `STORED` bằng `countActiveStoredSamples` (đang dùng cho xóa tủ), còn mẫu thì trả 409 trước khi ghi (FR-001).
2. `list` và `getById` trả thêm `storedSamples` (FR-002).
3. `tests/sample-storage.test.ts`: chặn khi còn mẫu, cho sửa khi đã hủy hết (SC-001).

## Constitution Check

Kiểm tra nghiệp vụ nằm ở service, truy vấn ở repository, lỗi tiếng Việt qua `HttpError`. Không seed, reset, migration hay `db push`.
