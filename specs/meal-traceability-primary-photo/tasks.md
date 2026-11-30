# Tasks

- [x] T001 Xác nhận yêu cầu, nguồn snapshot và cấu hình BGH.
- [x] T002 Bổ sung projection repository và chọn ảnh `PRIMARY` tại service.
- [x] T003 Đồng bộ hiển thị ảnh với phản hồi API, giữ lịch sử quyết định.
- [x] T004 Kiểm thử snapshot, cấu hình trường, không thay ảnh phụ, mặc định và đơn lưu kho.
- [x] T005 Chạy kiểm tra chất lượng phù hợp và ghi kết quả thực tế.

## Kết quả kiểm tra

- Kiểm thử truy xuất: 8 bài đạt, gồm 6 bài chọn ảnh người kiểm tra chính.
- Typecheck toàn backend: `tsc --noEmit` đạt.
- Biên dịch backend: `tsc -p tsconfig.build.json` đạt; không đổi Prisma schema hoặc client.
- ESLint các file backend thay đổi đạt; Prettier các file và spec thay đổi đạt.
- Kiểm tra spec gate với branch và nội dung spec của thay đổi hiện tại đạt.
- API chạy thực tế ngày 18/11/2026: cả hai khối, bữa trưa và bữa xế chỉ trả ảnh vai trò `INGREDIENT_MANAGEMENT_DEPARTMENT`, phù hợp cấu hình hiện hành; adapter giao diện chỉ dựng ảnh của vai trò này.
- Frontend: kiểm tra cú pháp JSX, `git diff --check` và Impeccable detector đạt. Build toàn frontend đã bị chặn từ trước bởi môi trường thiếu `moment`.
- Toàn bộ 1.291 kiểm thử unit backend đạt, không lỗi hoặc bỏ qua; chạy bằng Node/tsx trực tiếp với concurrency 2 vì npm wrapper bị chặn bởi chữ ký PowerShell của `tsx.ps1`. Log: `tmp/primary-photo-unit.log` tại workspace.
