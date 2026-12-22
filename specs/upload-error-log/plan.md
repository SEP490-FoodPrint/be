# Implementation Plan: Ghi log lỗi gốc khi tải tệp lên Cloudinary

**Branch**: `fix/upload-error-log` | **Spec**: [spec.md](./spec.md)

1. `src/utils/upload-error-log.ts`: `describeUploadError`, `logUploadError` (che khóa bí mật).
2. `src/utils/onboarding-documents.ts`: giữ lỗi Cloudinary khi reject, ghi log trước khi trả 503.
3. `src/utils/cloudinary-client.ts`: ghi log khi thiếu cấu hình, lỗi và quá thời gian.
4. `src/utils/cloudinary-clock.ts`: đo độ lệch giờ, ghi đè `cloudinary.utils.timestamp`; `server.ts` bật lúc khởi động; tải lên và link tải gọi đo lại chạy nền.
5. `tests/helpers/run-local-tests.ts`: đọc `.env` khi thiếu `.env.test.local`; suite unit chạy bằng node.
