# Feature Specification: Lịch cung cấp và dự trù nguyên liệu

**Feature Branch** `feat/supplier-supply-forecast`

**Status** Approved (20/12/2026)

**Input** TASK-37, plan PR1 và hợp đồng thực thi T37-3.

## User Scenarios & Testing

### User Story 1 - Xem lịch cung cấp của các trường (P1)

NCC xem các trường có hợp đồng ACTIVE, giờ gửi đơn và giờ giao của hai đợt, tình trạng liên kết, ngày hết hạn trong tuần và thống kê tuần. Danh sách mặc định xếp theo giờ gửi đơn Đợt 1 tăng dần, trường thiếu giờ gửi đơn xếp cuối, sau đó theo tên trường.

**Independent Test** Gọi `GET /api/supplier-supply-forecast/schools` với quyền giao hàng và kiểm tra phạm vi, thứ tự, mốc giờ và tóm tắt tuần.

### User Story 2 - Xem dự trù và đơn đã đặt theo trường (P1)

NCC chọn một trường để xem hai đợt mỗi ngày, biết lượng cần chuẩn bị, mở các đơn đã đặt.

**Independent Test** Gọi `GET /api/supplier-supply-forecast/schools/:schoolId/week`, kiểm tra ô dự trù, ô có đơn, trạng thái tạm dừng và tuần mặc định.

## Requirements

- **FR-001** Hai endpoint chỉ đọc, dùng quyền `delivery.view`, `delivery.manage` hoặc `delivery.receive` của tài khoản NCC. Phạm vi NCC lấy từ phiên. Endpoint chi tiết kiểm tra UUID của trường và trả 404 khi trường không có hợp đồng ACTIVE với NCC.
- **FR-002** `GET /schools` trả `weekStart`, `intakePaused` và `schools`. Mỗi trường gồm `schoolId`, `schoolName`, `relationshipStatus`, `contractEndsOn` trong tuần, `batch1` và `batch2` với giờ gửi đơn `start` và giờ giao `end` (mỗi mốc là HH:mm hoặc null, cả đợt là null nếu thiếu cả hai mốc), và `week` gồm `menuStatus`, `orderedCells`, `totalCells`. Tổng ô là hai ô cho mỗi ngày có thực đơn duyệt, trong hợp đồng và không nghỉ bán trú. Tuần mặc định là tuần sau theo giờ Việt Nam.
- **FR-003** Chi tiết nhận `weekStart` tùy chọn theo dạng YYYY-MM-DD, là Thứ Hai; giá trị sai trả 400. Khi bỏ tham số, chọn tuần có thực đơn APPROVED theo thứ tự tuần sau (`NEXT`), tuần hiện tại (`CURRENT`), tuần gần nhất trước hiện tại (`LATEST`); nếu không có, trả tuần sau (`NONE`). Tuần chỉ định trả `defaultWeekReason: null`.
- **FR-004** Chi tiết trả `weekStart`, `defaultWeekReason`, `intakePaused`, `school { schoolId, schoolName, relationshipStatus }`, `days`. Luôn trả Thứ Hai–Thứ Sáu; Thứ Bảy/Chủ nhật chỉ khi có dòng thực đơn hoặc đơn đủ điều kiện.
- **FR-005** Mỗi ngày trả `date`, `menuStatus`, `approvedGrades`, `totalGrades` và hai `batches`. Mỗi đợt trả `batchNo`, `status` (FORECAST, ORDERED, NONE), `deliveryTime` (HH:mm từ DELIVERY_RECEIPT_BATCH_n hoặc null), `items [{ ingredientEntryId, name, unit, quantity }]` và `orders [{ requestId, requestNo }]`.
- **FR-006** Ưu tiên ORDERED nếu có đơn DIRECT_USE cùng trường, ngày, đợt và NCC, loại DRAFT/CANCELLED. Các đơn tuần được đọc qua đơn ngày. Cộng `requestedQuantity` theo nguyên liệu của NCC, trả mọi đơn hợp lệ. Ngày đã qua dùng cùng quy tắc.
- **FR-007** Chỉ gọi `loadForecastDemand` cho đợt cần dự trù khi chưa đặt, còn trong khoảng hợp đồng và không tạm dừng. Đợt 2 giả định đủ sĩ số. Lấy `roundedOrderQuantity ?? orderQuantity` làm tròn ba chữ số như luồng đơn thật, chỉ lấy dòng của NCC có lượng dương. Đợt không có lượng dự trù dùng NONE.
- **FR-008** Ngoài khoảng hợp đồng (bao gồm cả ngày `startsOn` và `endsOn` trong hiệu lực) dùng OUT_OF_CONTRACT. Trong hợp đồng, ngày nghỉ bán trú ACTIVE dùng MEAL_PAUSED. Liên kết SUSPENDED và NCC PAUSE_INTAKE chặn dự trù. Đơn đủ điều kiện vẫn ORDERED ở mọi trường hợp trên.
- **FR-009** Trạng thái thực đơn gồm OK, NO_MENU, PARTIAL_MENU và DATA_INCOMPLETE ngoài hai trạng thái ở FR-008. Ngày thiếu dữ liệu bỏ dự trù và giữ đơn. Chỉ PARTIAL_MENU trả số khối đã duyệt và số khối có học sinh đăng ký ăn; các trạng thái khác trả null ở hai trường này. DATA_INCOMPLETE dùng mã trạng thái chung.

## Success Criteria

- **SC-001** NCC xem đúng trường và nguyên liệu của mình. Số dự trù khớp cách ghi lượng của đơn thật.
- **SC-002** Đơn hợp lệ chuyển ô sang ORDERED và mở được từng đơn qua `requestId`. Hủy đơn cuối cùng trả ô về dự trù nếu còn đủ điều kiện.
- **SC-003** Test không cần hạ tầng bao phủ phạm vi truy cập, hai nguồn lượng, thiếu thực đơn, tạm dừng, ranh giới hợp đồng và bốn lý do chọn tuần mặc định.
