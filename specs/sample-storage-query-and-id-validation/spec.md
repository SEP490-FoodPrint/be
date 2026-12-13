# Feature Specification: Validate query phân trang và tham số UUID cho tủ lưu mẫu

**Feature Branch**: `fix/sample-storage-query-and-id-validation`
**Status**: Approved

## Bối cảnh

Hai API trong module tủ lưu mẫu phát sinh lỗi khi kiểm thử tích hợp (`FP - RFS17` và `FP - MSSU02`):

1. `GET /api/sample-storage-units?page=1&limit=101` vẫn trả HTTP `200` do `sampleStorageQuerySchema` bỏ qua tham số lạ và chưa kiểm tra `limit <= 100`.
2. `GET /api/sample-storage-units/not-a-uuid` (cùng `PUT`, `DELETE`) trả HTTP `500` do controller truyền thẳng `req.params.id` xuống Prisma mà chưa kiểm tra định dạng UUID.

## Yêu cầu

- **FR-001**: `validateSampleStorageQuery` sử dụng `z.strictObject` và `parseRequest`, kiểm tra tùy chọn `page` (số nguyên dương) và `limit` (số nguyên dương, tối đa `100`), trả HTTP `400` khi vượt giới hạn hoặc có tham số không hợp lệ.
- **FR-002**: `getById`, `update`, `remove` trong `sampleStorageController` kiểm tra `req.params` qua `idParamsSchema` (`requestUuidSchema`), trả HTTP `400` khi `:id` không phải UUID.

## Tiêu chí thành công

- **SC-001**: `npx tsx --test tests/sample-storage.test.ts`, `npm run test:unit`, `npm run lint`, `npm run format:check`, `npm run typecheck` và `npm run spec:check` đạt.
