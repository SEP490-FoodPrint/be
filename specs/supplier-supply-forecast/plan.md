# Implementation Plan: Lịch cung cấp và dự trù nguyên liệu

**Spec** [spec.md](./spec.md)

## Technical Context

TypeScript strict, Express, Zod, PostgreSQL và Prisma của FoodPrintBE. Dùng Node test runner qua tsx. Nguồn dữ liệu gồm hợp đồng, liên kết NCC, hạn chế nhận đơn, mốc quy trình, thực đơn tuần/ngày, lớp có suất đăng ký, lịch nghỉ bán trú và đơn ngày.

## Constitution Check

- I, II và V. Giữ module phân lớp, DTO riêng, validate bằng Zod và dùng quyền giao hàng với phạm vi NCC từ phiên. Ánh xạ tường minh ngày, giờ và số lượng sang JSON trong envelope chuẩn.
- III, IV và VII. Endpoint chỉ đọc trên client dùng chung. Schema, cache, rate limit và mã nghiệp vụ giữ nguyên.
- VI. Bộ spec, plan và tasks đi cùng mã endpoint trên nhánh tính năng khi tích hợp.

## Implementation

1. Dùng lại phạm vi NCC, hợp đồng ACTIVE, trạng thái tạm dừng, mốc giờ, router và timeline `/schools` từ T37-2.
2. Repository tìm tuần APPROVED ưu tiên và đọc đơn DIRECT_USE, ngày thực đơn và lịch nghỉ trong tuần đã chọn. Lọc đơn theo NCC, trường, ngày, đợt và trạng thái. Lọc dòng hàng theo NCC.
3. Service ưu tiên đơn hàng, áp ngày hợp đồng và ngày nghỉ bán trú, sau đó dùng `loadForecastDemand` từ T37-1 cho ô đủ điều kiện. Khi không cần gọi phép tính, dùng thông tin duyệt theo ngày để xác định độ phủ thực đơn.
4. Bổ sung DTO, kiểm tra tham số, route chi tiết và dòng tương ứng trong `docs/AUTHORIZATION.md`.
5. Chạy spec gate, typecheck, lint, build và test dự trù theo phạm vi T37-3.
