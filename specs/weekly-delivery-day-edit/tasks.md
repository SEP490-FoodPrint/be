# Tasks: weekly-delivery-day-edit

- [x] T001 Migration cột tài xế/SĐT + nới ràng buộc phiên bản khai báo (FR-007).
- [x] T002 API sửa chuyến tuần, kiểm tra quyền/trạng thái (FR-001, FR-002) + test.
- [x] T003 Đổi nguồn dòng giao và lô (FR-003) + test.
- [x] T004 Job đầu ngày dùng thông tin chuyến (FR-004) + test.
- [x] T005 Khai báo lại sau niêm phong, đọc bản mới nhất (FR-005, FR-006) + test.
- [x] T006 FE NCC sửa chuyến, FE trường hiện tài xế theo chuyến (FR-008).
- [x] T007 E2E trên `foodprint_e2e` (SC-001).
- [x] T008 Migration nới ràng buộc phiên bản `MEAL_DISTRIBUTION` (FR-009, FR-010), kiểm tra trên DB local (SC-002).
- [x] T009 Câu lỗi khóa đặt theo tuần khi có bữa sáng (FR-011, SC-003).

## Phần C

- [x] TC001 Helper `dish-portion-split.ts` (FR-C001, FR-C002, FR-C003).
- [x] TC002 Đặt hàng đồ tươi theo suất từng món (FR-C001).
- [x] TC003 Lập mẻ theo suất từng món, kiểm tra dị ứng theo nhóm suất (FR-C002, FR-C003).
- [x] TC004 `specialPortionGroups` trong API duyệt tuần (FR-C004).
- [x] TC005 Cảnh báo đồ lưu kho bỏ lô hết hạn (FR-C005).
- [x] TC008 Chốt lô của ngày sau khi lập lại/duyệt/đồng bộ Đợt 2 (FR-C006).
- [x] TC009 Phân bổ suất ăn với lớp có suất nhóm riêng (FR-C007).
- [x] TC010 BGH điền giờ phục vụ còn trống của bữa đang dùng (FR-C008).
- [x] TC011 So thời điểm lấy mẫu theo phút (FR-C009).
- [x] TC012 Lấy mẫu mẻ nhỏ từ phần dư Đợt 1 / tồn trống (FR-C010).
- [x] TC013 Đặt thêm phần mẫu cho mẻ nhỏ ở Đợt 1, trừ khi xét Đợt 2; test trong `tests/fresh-demand.test.ts` (FR-C011).
- [x] TC014 Lượng mẫu không lệch do làm tròn tỉ lệ; test trong `tests/sample-planner.test.ts` (FR-C012).
- [x] TC015 Giữ trước suất + mẫu của mẻ nhỏ khi chia lô, không bù mẫu đó ở Đợt 2; test trong `tests/round-lot-reserve.test.ts` (FR-C013).
- [x] TC016 Đợt 2 bỏ qua món đã đủ suất ở Đợt 1 (FR-C014).
- [x] TC017 `roundLots` trừ phần TOP_UP của lô đã nhận chưa tiêu hao; test trong `tests/round-lot-reserve.test.ts` (FR-C015).
- [x] TC018 Phân bổ bỏ qua khối 0 suất không có mẻ (FR-C016).
- [x] TC006 Test `tests/dish-portion-split.test.ts`; chạy lại test lập mẻ, đặt hàng, duyệt thực đơn (SC-C003).
- [x] TC007 E2E local: SC-C001, SC-C002.

## Phần E

- [x] TE001 Thêm `isRoundPast` (FR-E002).
- [x] TE002 `get` bỏ qua `ensureRound1Planned` cho ngày đã qua (FR-E001).
- [x] TE003 Test `isRoundPast` trong `tests/supply-round.test.ts` (SC-E002).
- [x] TE004 Đo lại trên dữ liệu thật: 15–17 giây xuống khoảng 2 giây (SC-E001).
- [x] TE005 ESLint, Prettier, test `supply-round` đạt (SC-E002).
- [ ] TE006 Spec gate và CI đạt trên PR.
