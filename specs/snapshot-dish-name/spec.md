# Spec: Niêm phong tên món trong bằng chứng nấu (COOKING_COMPLETED v4)

## Bối cảnh

Bản chụp `COOKING_COMPLETED` chỉ ghi `dishId` của từng món, không ghi tên. Ngày 22/12/2026, khi thử sửa lén dữ liệu phục vụ truy vết ngộ độc trên DB local, đổi `dishes.name` của một món đã nấu không làm bằng chứng nào báo sai lệch: trang truy xuất hiện tên mới mà vẫn xanh. Chủ dự án yêu cầu đưa tên món vào bản chụp.

Đổi tên món hợp lệ không ghi đè dòng đã nấu: món đã dùng ngoài thực đơn (có mẻ nấu) luôn sửa theo chế độ `NEW_VERSION` (`decideDishEditMode`), tạo dòng món mới và chỉ chuyển dòng cũ sang `INACTIVE`. Vì vậy tên trên dòng món mà một mẻ đã nấu không đổi hợp lệ, niêm phong nó không gây báo sai oan.

## Yêu cầu

- FR-001: Bằng chứng `COOKING_COMPLETED` tạo mới dùng định dạng `v: 4`: mỗi phần tử `dishes[]` có thêm `name` là tên món (`dishes.name`) lúc niêm phong. Các trường khác giữ nguyên như v3.
- FR-002: Tính lại hash khi kiểm chứng theo định dạng đã neo: snapshot `v >= 4` dựng lại kèm `name` từ dữ liệu hiện tại; snapshot `v <= 3` dựng lại không có `name`, cho ra đúng byte đã neo.
- FR-003: Đổi `dishes.name` của món trong một mẻ đã neo v4 làm bằng chứng đó `MISMATCH`; danh sách khác biệt ghi nhãn "Tên món" với giá trị cũ và mới.
- FR-004: Bằng chứng đã neo trước thay đổi này (v1–v3) không bị niêm phong lại hay đổi trạng thái.

## Ngoài phạm vi

- Không niêm phong tên ở `SAMPLE_STORED`, `MEAL_DISTRIBUTED` hay tên nguyên liệu, tên nhà cung cấp.
- Không neo lại bằng chứng cũ; dữ liệu demo đã neo v3 vẫn không phát hiện đổi tên món.
- Không migration, không đổi schema Prisma, không đổi API.

## Tiêu chí chấp nhận

- SC-001: Test `blockchain-proof`: mẻ nấu mới có snapshot `v: 4` và `dishes[].name`; neo xong kiểm chứng `VERIFIED`; đổi tên món thì `MISMATCH` với khác biệt "Tên món: Thịt rim → Thịt rim (đã sửa)"; một bằng chứng v3 vẫn `VERIFIED` khi đổi tên món.
- SC-002: `npm run test:unit`, `npm run validate` đạt.
