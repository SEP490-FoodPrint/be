# Tasks: NCC/trường yêu cầu chấm dứt hợp đồng

- [x] T001 Migration bảng yêu cầu chấm dứt, bảng ghép, quyền `supplier_contract.terminate`; schema Prisma — FR-001, FR-013
- [x] T002 Quy tắc ngày hiệu lực, hạn xác nhận, nhắc, đề xuất NCC (`contract-termination.rules.ts`) — FR-001, FR-006, FR-009
- [x] T003 Gửi, rút, xác nhận yêu cầu; đặt/khôi phục `endsOn`; sự kiện liên kết; email — FR-001..FR-003, FR-011
- [x] T004 Chi tiết yêu cầu: đơn còn giao, nguyên liệu bị ảnh hưởng, ứng viên ghép, đề xuất NCC — FR-004..FR-006, FR-010
- [x] T005 Bảng ghép: kiểm tra cách xử lý, đơn vị, vai trò; gộp dòng; ghép muộn áp dụng ngay (`contract-termination.apply.ts`) — FR-007, FR-014
- [x] T006 Job: áp dụng bảng ghép, đóng hợp đồng, hủy liên kết; nhắc xác nhận và nhắc ghép — FR-008, FR-009
- [x] T007 Trường "kết thúc hợp đồng" đi luồng yêu cầu chấm dứt — FR-012
- [x] T008 Test `tests/contract-termination.test.ts` — SC-001
- [x] T010 Migration `urgent`, `outcome`, tắt cảnh báo, lưu dị ứng bị ẩn — FR-016, FR-018, FR-019
- [x] T011 Ngày hiệu lực theo ngày học cuối tuần; chấm dứt khẩn của BGH; chỉ hoàn tất khi ngày hiệu lực đã phân bổ xong — FR-015..FR-017
- [x] T012 Hoàn tất: tự ghép, ngừng món, mở lại thực đơn, ẩn dị ứng, trả tồn kho, hủy đơn NCC cũ, lưu kết quả, email — FR-018
- [x] T013 Cảnh báo và tắt cảnh báo; quyền sửa bảng ghép của nhân viên dinh dưỡng — FR-019, FR-020
- [x] T014 Test bổ sung — SC-001
- [x] T015 Ghép muộn khôi phục món, dị ứng; email nhân viên dinh dưỡng — FR-021, FR-022
- [x] T009 FE (repo `fe`): màn "Chấm dứt hợp đồng" cho trường và NCC (gửi, rút, "Đã nhận thông báo"); trường xem đơn còn mở, nhà cung cấp có thể thay thế, chọn nguyên liệu thay thế; cảnh báo có nút X cho BGH và nhân viên dinh dưỡng
