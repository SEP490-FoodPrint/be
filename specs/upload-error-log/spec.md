# Feature Specification: Ghi log lỗi gốc và ký Cloudinary theo giờ Cloudinary

**Feature Branch**: `fix/upload-error-log`

**Created**: 2026-12-22

**Status**: Approved (User duyệt 22/12/2026)

**Input**: Kiểm tra nguyên liệu báo "Chưa lưu được tệp. Vui lòng thử lại sau." trên bản local dù cấu hình Cloudinary đúng; lỗi gốc bị nuốt nên không biết nguyên nhân.

## Requirements _(mandatory)_

- **FR-001**: `documentStorage.upload` (ảnh hồ sơ, ảnh ghi nhận như kiểm tra nguyên liệu) giữ lỗi gốc của Cloudinary và ghi log `[upload] document upload failed` gồm tên lỗi, mã HTTP, thông điệp, trường, kích thước, loại tệp.
- **FR-002**: `cloudinaryTransport` ghi log khi thiếu cấu hình, lỗi tải lên và quá thời gian.
- **FR-003**: Log che `CLOUDINARY_API_SECRET`, `CLOUDINARY_API_KEY`; thông điệp tối đa 500 ký tự. Câu báo cho người dùng giữ nguyên.

- **FR-004**: Log cho thấy nguyên nhân là `400 Stale request` do giờ máy lệch (chỉnh lùi để thử mốc thời gian). Server đo độ lệch giờ với Cloudinary (header `Date`, khi khởi động và tối đa 10 phút một lần, chạy nền) và cho SDK ký mọi yêu cầu (tải lên, xóa, link tải có hạn) theo giờ Cloudinary; lệch dưới 1 phút coi như không lệch. Test không bật nên không gọi mạng.
- **FR-005**: `npm run test:local` dùng `.env` khi không có `.env.test.local`: chỉ đọc `DATABASE_URL`, `REDIS_URL` (loopback), không nạp khóa khác. Suite `unit` chạy thẳng `node --import tsx --test` thay vì spawn `npm` (không chạy trên Windows).

## Success Criteria _(mandatory)_

- **SC-001**: `tests/upload-error-log.test.ts`, `tests/cloudinary-clock.test.ts`, `tests/local-test-database.test.ts` qua; `npm run test:local` (unit, migrations, authorization, lifecycle, supplier-orders) qua; `tsc`, ESLint, Prettier sạch.
