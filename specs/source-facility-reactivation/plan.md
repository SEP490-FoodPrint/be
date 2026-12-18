# Implementation Plan — Kích hoạt lại cơ sở nguồn cung

**Branch**: `fix/source-facility-reactivation` | **Spec**: [spec.md](./spec.md)

## Technical Context

TypeScript, Express, Zod và Prisma ở BE. React, MUI và SCSS module ở FE. Dùng cột trạng thái, hạn chế và khóa giao dịch hiện có.

## Thiết kế

1. Đăng ký `POST /api/source-facilities/:sourceFacilityId/activate` cạnh `deactivate`, dùng cùng quyền và kiểu body strict.
2. Dùng transaction ghi hiện có, khóa NCC rồi cơ sở và đọc theo phạm vi sở hữu. Kiểm tra `SOURCE_SUSPENDED` trong transaction trước nhánh gọi lặp và trước truy vấn ghi. Repository cập nhật theo ID, NCC và trạng thái nguồn.
3. Repository dùng lại guard hạn chế. Service ánh xạ cờ vào DTO, truy vấn theo tập ID của trang và đọc theo ID cho chi tiết. Kết quả ghi hợp lệ trả cờ `false`.
4. FE thêm phương thức gọi API, hộp xác nhận dùng chung cho hai thao tác và hiển thị cờ trên danh sách, chi tiết. Tải lại danh sách để cập nhật thẻ đếm.
5. Kiểm thử qua fixture HTTP hiện có. Chạy từng file liên quan riêng, cùng các kiểm tra tĩnh và build.

## Constitution Check

- **I–II**: Giữ phân lớp, middleware và điều kiện sở hữu tại repository. Transaction ghi xác thực lại quyền hiện tại.
- **III–IV**: Dùng mô hình dữ liệu, khóa và client transaction hiện có. Giữ nguyên cache và rate limiter.
- **V–VII**: Mở rộng DTO, giữ envelope và mã cơ sở. Spec, plan và tasks đi cùng mã nguồn.
