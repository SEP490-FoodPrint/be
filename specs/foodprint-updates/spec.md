# Feature Specification: Cập nhật FoodPrint (nhánh dùng chung)

**Feature Branch**: `feat/foodprint-updates`
**Status**: Approved

Nhánh dùng chung cho mọi thay đổi BE từ 09/12/2026; mỗi thay đổi là một mục đánh số bên dưới (bối cảnh, yêu cầu FR, tiêu chí SC).

## 1. Gọi "chấm dứt thường" là "hủy liên kết"

### Bối cảnh

Yêu cầu chấm dứt hợp đồng có hai loại: chấm dứt khẩn (BGH, kết thúc trong ngày) và loại thường (kết thúc hết tuần). Người dùng muốn loại thường được gọi là "hủy liên kết". Liên quan [specs/supplier-contract-termination](../supplier-contract-termination/spec.md).

### Yêu cầu

- **FR-001**: Email, cảnh báo và nhật ký của yêu cầu không khẩn dùng chữ "hủy liên kết" thay cho "đề nghị chấm dứt hợp đồng" / "chấm dứt hợp đồng" / "Hợp đồng … sắp kết thúc" (tiêu đề cảnh báo đang chờ: "Đang hủy liên kết với <NCC>"). Chấm dứt khẩn giữ nguyên chữ "chấm dứt khẩn".
- **FR-002**: Không đổi logic, API, dữ liệu; tên mục "Chấm dứt hợp đồng" giữ nguyên.

### Tiêu chí thành công

- **SC-001**: typecheck, lint, test `contract-termination` qua.

## 2. Tài xế và số điện thoại tài xế cho đơn giao theo ngày

### Bối cảnh

Luồng đặt theo tuần đã lưu tài xế (`supply_weeks.driver_name/phone`, sửa theo chuyến ở `deliveries.driver_name/phone`). Đơn giao theo ngày (Đợt 2, Đợt 1 đặt theo ngày) NCC chỉ nhập biển số khi bắt đầu giao nên không có tài xế; phía trường không biết ai giao.

### Yêu cầu

- **FR-001**: `POST /deliveries/management/:id/dispatch` nhận thêm `driverName`, `driverPhone` (không bắt buộc; cùng quy tắc với yêu cầu tuần: tên 2–100 ký tự chữ, SĐT di động Việt Nam chuẩn hóa về `0xxxxxxxxx`) và lưu vào phiếu giao.
- **FR-002**: Danh sách và chi tiết phiếu giao phía NCC (`/deliveries/management`) trả `driverName`, `driverPhone`; phiếu không có thì lấy theo yêu cầu tuần.
- **FR-003**: Không đổi dữ liệu niêm phong blockchain (khai báo giao hàng giữ nguyên nội dung); không migration (cột đã có).

### Tiêu chí thành công

- **SC-001**: Test `supplier-order-creation`: bắt đầu giao kèm tài xế trả đúng tên/SĐT đã chuẩn hóa; SĐT/tên sai bị 400; không nhập tài xế vẫn hợp lệ.

## 3. Đổi tên giờ của bữa: "giờ bắt đầu chế biến", "giờ hoàn thành phân bổ"

### Bối cảnh

Trên màn Khung giờ vận hành, `servingStart` là giờ bếp bắt đầu chế biến, `servingEnd` là giờ phải phân bổ xong. Chữ "giờ bắt đầu", "giờ kết thúc" dễ hiểu nhầm thành giờ phát suất ăn.

### Yêu cầu

- **FR-001**: Thông báo lỗi khi lưu bữa ăn và khi kiểm tra mốc giờ nhận hàng (`school-meal.service.ts`, `utils/meal-timeline.ts`) và lỗi chặn tạo/bắt đầu mẻ của bếp (`kitchen/meal-window.ts`: "Đã qua giờ hoàn thành phân bổ …", "… mở sau … (giờ hoàn thành phân bổ …)", "BGH cần cấu hình giờ bắt đầu chế biến và giờ hoàn thành phân bổ của … trước") dùng "giờ bắt đầu chế biến" thay cho "giờ bắt đầu" và "giờ hoàn thành phân bổ" thay cho "giờ kết thúc".
- **FR-002**: Không đổi logic, API, dữ liệu.

### Tiêu chí thành công

- **SC-001**: Test unit cập nhật chữ (`meal-timeline`, `school-meals`, `school-time-windows`, `meal-window`, `kitchen-batch-lifecycle`, `cooking-batch-groups`) qua.

## 4. Giờ giao xong do BGH cấu hình, NCC không sửa

### Bối cảnh

Khi bắt đầu giao, NCC tự nhập "giờ dự kiến đến trường". Giờ phải giao xong là mốc BGH cấu hình ("Nhận đơn hàng đợt N" trong Khung giờ vận hành) nên NCC không được tự đặt. Áp dụng cho bước 4 của đơn có lưu mẫu, bước 3 của đơn thường, form "Tạo đơn thủ công" và nút bắt đầu giao ở chi tiết phiếu giao.

### Yêu cầu

- **FR-001**: Giờ giao xong của một chuyến:
  - chuyến của yêu cầu Đợt 1/2: ngày giao của yêu cầu + giờ mốc `DELIVERY_RECEIPT_BATCH_1` hoặc `DELIVERY_RECEIPT_BATCH_2` theo đợt, giờ Việt Nam;
  - đơn thủ công (không thuộc yêu cầu): mốc chưa qua gần nhất hôm nay (Đợt 1 rồi Đợt 2); đã qua cả hai thì mốc muộn nhất;
  - yêu cầu không thuộc Đợt 1/2 (đồ lưu kho tự hẹn ngày giờ) hoặc trường chưa cấu hình mốc: không áp dụng, NCC tự khai như cũ.
- **FR-002**: `GET /deliveries/management/:id` (chuyến chưa bắt đầu giao), `GET /supply-orders/:id` và `GET /deliveries/management/options/schools` trả `dispatchDueAt` theo FR-001 (với danh sách trường: giờ của đơn thủ công hôm nay) để FE hiện giờ chỉ đọc.
- **FR-003**: `POST /deliveries/management/:id/dispatch` dùng giờ ở FR-001 làm `expectedArrivalAt`, bỏ qua giờ NCC gửi lên và không kiểm tra giờ phải sau hiện tại (trễ mốc thì trường tự không nhận hàng).

### Tiêu chí thành công

- **SC-001**: Test `supplier-order-creation`: `findDispatchDueAt` đúng cho Đợt 1, Đợt 2, đơn thủ công (trước, giữa, sau các mốc) và trả null khi không áp dụng; danh sách trường trả `dispatchDueAt`.

## 5. Nhập tự động: món lưu mẫu tự duyệt, BQL nguyên liệu không phải bấm

### Bối cảnh

Với trường nấu riêng, món cần NCC giao thêm để lưu mẫu chuyển sang "chờ kho duyệt"; BQL nguyên liệu phải bấm duyệt từng món ở màn "Bổ sung nguyên liệu lưu mẫu". Đơn do hệ thống tự gửi (nhập tự động) thì không cần thao tác tay này.

### Yêu cầu

- **FR-001**: Khi lập kế hoạch món ở Đợt 1 hoặc Đợt 2 nấu riêng, nếu mọi đơn dùng hàng của món đều do hệ thống tự gửi (`supply_requests.auto_sent`), món được tự duyệt như trường hợp không cần bổ sung lưu mẫu: không đặt trạng thái chờ kho duyệt và không gửi thông báo nhờ kho duyệt.
- **FR-002**: Món có ít nhất một đơn tạo tay giữ nguyên: chờ BQL nguyên liệu duyệt. Món đã ở trạng thái chờ duyệt trước khi áp dụng không bị đổi.

### Tiêu chí thành công

- **SC-001**: Test `supply-round`: `isAutoSentDish` đúng cho đơn tự gửi, đơn tay, lẫn đơn, đơn không liên quan và không có đơn.

## 6. Giờ điểm danh phải trước mốc tạo yêu cầu nhập hàng Đợt 2

### Bối cảnh

Đợt 2 lấy sĩ số theo điểm danh nên mốc điểm danh (`MEAL_ATTENDANCE`) phải đến trước mốc tạo yêu cầu nhập hàng Đợt 2 (`SUPPLY_REQUEST_BATCH_2`) trong Khung giờ vận hành.

### Yêu cầu

- **FR-001**: Khi lưu mốc thời gian quy trình (`PUT /school-time-windows/me`), nếu cả hai mốc đều có giờ thì giờ điểm danh phải nhỏ hơn giờ tạo yêu cầu Đợt 2 (bằng nhau cũng không hợp lệ); lỗi gắn vào ô điểm danh: "Giờ điểm danh phải trước Tạo yêu cầu nhập hàng đợt 2 (HH:mm)." Thiếu một trong hai mốc thì không kiểm tra.
- **FR-002**: Các quy tắc thứ tự mốc Đợt 1, Đợt 2 hiện có giữ nguyên.

### Tiêu chí thành công

- **SC-001**: Test `school-time-windows`: điểm danh trước thì hợp lệ; bằng hoặc sau thì lỗi đúng ô; thiếu mốc không lỗi.

## 7. Email: link vào đúng cổng web và giao diện responsive

### Bối cảnh

Nút và link trong email trỏ tới `PUBLIC_TRACE_ORIGIN` (cổng backend, ví dụ 5000) nên bấm vào không mở được web; khung thư chỉ rộng 343px, chữ nhỏ, không phù hợp laptop và máy tính.

### Yêu cầu

- **FR-001**: Nút và link trong mọi email (nút "Mở FoodPrint", "Đăng nhập ngay", link duyệt thực đơn, link đơn hàng…) dùng origin web của `CLIENT_URL` (mặc định `http://localhost:3001`, production bắt buộc HTTPS). `PUBLIC_TRACE_ORIGIN` chỉ còn dùng cho link tem QR. `CLIENT_URL` sai thì email bỏ nút thay vì gửi link hỏng.
- **FR-002**: Giao diện email co theo màn hình: khung rộng tối đa 600px (680px từ 1024px trở lên), chữ thân thư 16px (17px trên màn hình lớn), logo 48px; điện thoại (≤480px) thu lề, chữ 15px, nút đầy khung; nút căn giữa trên màn hình rộng; có `viewport` và media query, vẫn dùng bảng + CSS inline cho Gmail/Outlook.

### Tiêu chí thành công

- **SC-001**: Test `complaint-email`: `readEmailAppUrl` theo `CLIENT_URL`, mặc định cổng 3001, bỏ nút khi sai hoặc HTTP ở production; HTML có media query điện thoại, màn hình lớn và khung co theo màn hình.

## 8. Sửa lỗi sau đợt kiểm thử E2E (danh sách lỗi L1-L16)

### Bối cảnh

Đợt chạy kịch bản E2E phát hiện các lỗi ở phía backend; nhóm lỗi giao diện sửa ở repo FE.

### Yêu cầu

- **FR-001**: `GET /registrations` nhận thêm `status`, `requestType`, `fromDate`, `toDate` (ngày nộp theo giờ Việt Nam, gồm hai đầu); giá trị sai trả 400.
- **FR-002**: Gửi thư xác minh email không thành công thì mở lại thời gian chờ của đúng lượt đó (ngân sách theo giờ giữ nguyên) để gửi lại ngay, không bị 429.
- **FR-003**: Niên khóa của một trường không được chồng khoảng ngày (tạo và sửa), lỗi 409 nêu niên khóa bị chồng.
- **FR-004**: Tủ lưu mẫu không trùng tên (không phân biệt hoa thường) trong một trường (tạo và sửa), lỗi 409.
- **FR-005**: Đơn vị tính đang được dùng (nguyên liệu, món, công thức, lô, phiếu giao, đơn đặt) không ngừng sử dụng được; thêm `DELETE /measurement-units/:id` chỉ xóa đơn vị chưa dùng.
- **FR-006**: Danh sách lô kho xếp theo hạn sử dụng gần nhất trước (lô không có hạn xuống cuối).
- **FR-007**: Tìm phiếu kiểm nhận theo mã yêu cầu nhập hàng gốc; tồn kho trong bảng thay thế nguyên liệu làm tròn 3 chữ số.

### Tiêu chí thành công

- **SC-001**: Test `modules` (bộ lọc đăng ký), `school-academic-year` (chồng ngày), `sample-storage` (trùng tên) qua; `tsc`, ESLint, Prettier sạch.

## 9. Quy chế điều chỉnh 4 quy trình niêm phong blockchain (hạn 2 ngày)

### Bối cảnh

Quy chế cũ mới chỉ mở điều chỉnh cho `DELIVERY_INSPECTION` (sửa số lượng/NSX/HSD lô) và `COOKING_BATCH` (sửa lượng dùng) trong 7 ngày, trong khi luồng giao hàng theo tuần tự cho sửa khi `IN_TRANSIT` không cần duyệt, và mẫu lưu / phân bổ suất chưa có đường điều chỉnh có duyệt. Chủ dự án chốt chuẩn hóa lại 4 quy trình được điều chỉnh với thời hạn 2 ngày, đều nối bằng chứng phiên bản mới (`v(n+1)`) trỏ `previous_proof_id` về phiên bản trước (`v(n)`).

### Yêu cầu

- **FR-001 (Quy chế chung)**:
  - Thời hạn gửi/duyệt yêu cầu điều chỉnh là **2 ngày** (`CORRECTION_WINDOW_DAYS = 2`) kể từ lúc niêm phong.
  - Bỏ điều chỉnh mẻ nấu (`COOKING_BATCH`); API từ chối tạo yêu cầu mới cho `COOKING_BATCH`.
  - Khi tắt chính sách blockchain, vẫn bắt buộc đi qua quy trình gửi & duyệt (chỉ bỏ qua bước sinh dòng `blockchain_proofs`).
- **FR-002 (Quy trình 1 – Giao hàng `DELIVERY_DECLARATION`)**:
  - Áp dụng thống nhất mọi luồng (theo tuần hay theo ngày, tự động hay thủ công); bỏ cơ chế tự sửa không cần duyệt ở luồng tuần.
  - Chỉ cho sửa khi chuyến đang `IN_TRANSIT` và chưa xác nhận xe đến (`ARRIVED`) / kiểm nhận; cho phép sửa toàn bộ thông tin khai báo giao hàng (cơ sở nguồn, biển số xe, tài xế, SĐT, thông tin lô/số lượng/NSX/HSD của các dòng giao).
  - Nhân viên NCC (`INGREDIENT_SUPPLIER_STAFF`) gửi yêu cầu → Admin NCC (`INGREDIENT_SUPPLIER_ADMIN`) duyệt; chính Admin NCC sửa → tự thông qua ngay (tạo hồ sơ `APPROVED` và sinh `DELIVERY_DECLARATION` phiên bản kế tiếp nối `v1`) kèm lý do bắt buộc.
  - Bổ sung quyền `supplier_delivery_correction.request` (cho Admin + Staff NCC) và `supplier_delivery_correction.approve` (chỉ Admin NCC).
- **FR-003 (Quy trình 2 – Duyệt hàng / Kiểm nhận `DELIVERY_INSPECTION`)**:
  - Bỏ logic cũ sửa số lượng/NSX/HSD của lô; chỉ cho **người duyệt chính (`PRIMARY`)** gửi yêu cầu **duyệt lại** lên `BGH` để đổi quyết định (`APPROVE` ↔ `REJECT`) và đổi ảnh / ghi chú kiểm nhận.
  - Chặn hoàn toàn nếu phiếu `RECEIVED` đã có lô xuất nấu (`cooking_batch_lots`) hoặc phiếu `REJECTED` đã có chuyến giao lại thay thế (`replacesDeliveryId`).
  - Khi duyệt đổi `Đạt → Không đạt`, đồng bộ hoàn trả/khóa lại trạng thái lô và tồn kho nhập từ phiếu đó trong cùng transaction; khi duyệt đổi `Không đạt → Đạt`, kiểm tra điều kiện tiếp nhận và mở khóa lô + nhập kho như khi kiểm nhận Đạt, rồi sinh `DELIVERY_INSPECTION` phiên bản kế tiếp.
- **FR-004 (Quy trình 3 – Lưu mẫu `RETAINED_SAMPLE`)**:
  - Chỉ cho phép sửa bản ghi **mẫu lưu (`retained_food_samples`, trạng thái `STORED`)** — đổi tủ/ngăn lưu, số lượng mẫu, ảnh, thời điểm lấy mẫu → `BGH` duyệt → cập nhật tồn chứa tủ cũ/mới và sinh `RETAINED_SAMPLE` (`STORED`) phiên bản kế tiếp.
  - Tủ lưu mẫu (`sample_storage_units`) vẫn bị chặn sửa khi còn mẫu `STORED` (chỉ sửa được khi hết mẫu đã hủy đủ 24h).
- **FR-005 (Quy trình 4 – Phân bổ suất ăn `MEAL_DISTRIBUTION`)**:
  - Sau khi đã bàn giao (`DISTRIBUTED`), cho phép `BEP` gửi yêu cầu điều chỉnh phân bổ suất ăn giữa các lớp/mẻ trong cùng bữa và ngày → `BGH` duyệt.
  - Chặn nếu có lớp bị ảnh hưởng đã xác nhận nhận suất (`FINALIZED`) hoặc đã phát sinh khiếu nại suất ăn (`C03`). Kiểm tra dị ứng, tổng suất chốt và công suất mẻ nấu; khi duyệt cập nhật lại `meal_allocations`, `meal_allocation_batches`, `meal_allocation_materials` và sinh `MEAL_DISTRIBUTION` phiên bản kế tiếp.
- **FR-006 (Kiểm chứng `verify`)**:
  - Bản ghi cũ bị thay thế bởi điều chỉnh hợp lệ kiểm chứng theo `SNAPSHOT`; mọi phiên bản điều chỉnh (`version > 1`) của 4 quy trình (trừ `MEAL_DISTRIBUTION` chuyển bữa tiếp theo trong ngày) phải có hồ sơ điều chỉnh `APPROVED` tương ứng, nếu không báo `INVALID_PROOF`.

### Tiêu chí thành công

- **SC-001**: Migration chạy sạch trên DB local và sẵn sàng deploy lên Azure PostgreSQL (`chk_blockchain_proofs_event`, `record_corrections`, permissions); `npm run validate`, `npm run spec:check`, `npm run test:unit`, `npm run test:migrations` đều qua.
