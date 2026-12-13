# Tasks: Validate query và UUID cho sample-storage

- [x] Chuyển `sampleStorageQuerySchema` sang `z.strictObject` kèm validate `page`, `limit` (tối đa `100`) và `validateSampleStorageParams` (`idParamsSchema`).
- [x] Áp dụng `validateSampleStorageParams(req.params)` trong `sampleStorageController` (`getById`, `update`, `remove`).
- [x] Bổ sung unit test trong `tests/sample-storage.test.ts` và chạy `lint`, `format:check`, `typecheck`, `test:unit`, `spec:check`.
