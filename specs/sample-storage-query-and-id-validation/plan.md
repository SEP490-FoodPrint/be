# Implementation Plan: Validate query và UUID cho sample-storage

## Kiến trúc & thay đổi

1. `src/modules/sample-storage/sample-storage.validation.ts`:
   - Chuyển `sampleStorageQuerySchema` sang `z.strictObject` với `page`, `limit` tùy chọn (`limit <= 100`), dùng `parseRequest`.
   - Bổ sung `validateSampleStorageParams` tái sử dụng `idParamsSchema` từ `src/utils/directory-validation.ts`.
2. `src/modules/sample-storage/sample-storage.controller.ts`:
   - Gọi `validateSampleStorageParams(req.params)` ở `getById`, `update`, `remove`.
3. `tests/sample-storage.test.ts`:
   - Bổ sung test HTTP cho `GET /v1/sample-storage-units?page=1&limit=101` (`400`), `limit=20` (`200`) và `GET/PUT/DELETE /v1/sample-storage-units/not-a-uuid` (`400`).
