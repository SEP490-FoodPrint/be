# Implementation Plan: Cập nhật FoodPrint (nhánh dùng chung)

**Spec**: [spec.md](./spec.md)

## 1. Gọi "chấm dứt thường" là "hủy liên kết"

- `contract-termination.service.ts`: đổi chữ nhánh không khẩn trong email yêu cầu (gửi bên kia, BGH/BQL NL), nhật ký liên kết (`reason`), `closeReason` của hợp đồng, tiêu đề cảnh báo đang chờ và email nhắc xác nhận.
- FE (repo riêng): đổi chữ trong hộp thoại gửi yêu cầu, chi tiết, danh sách, nhãn trạng thái; sắp lại vị trí mục "Chấm dứt hợp đồng" trên sidebar theo từng role.

## 2. Tài xế và số điện thoại tài xế cho đơn giao theo ngày

- `supply-week.validation.ts`: export `driverNameSchema`, `driverPhoneSchema` để dùng chung.
- `supplier-order.validation.ts`: `dispatchSupplierOrderBodySchema` thêm `driverName`, `driverPhone` tùy chọn.
- `supplier-order.repository.ts`: `supplierOrderSummarySelect` lấy `driverName`, `driverPhone` và tài xế của tuần; `dispatchDelivery` ghi tài xế khi có.
- `supplier-order.service.ts`, `supplier-order.response.dto.ts`: trả `driverName`, `driverPhone` (phiếu → tuần → null); `dispatch` truyền tài xế xuống repository. Bằng chứng blockchain không đổi.
- FE (repo riêng): ô tài xế/SĐT ở bước bắt đầu giao của NCC; hiển thị tài xế cạnh biển số ở màn kiểm tra nguyên liệu và chi tiết phiếu giao phía trường.

## 3. Đổi tên giờ của bữa: "giờ bắt đầu chế biến", "giờ hoàn thành phân bổ"

- Đổi chữ trong `school-meal.service.ts`, `utils/meal-timeline.ts`, `kitchen/meal-window.ts`; cập nhật chữ kỳ vọng trong các file test tương ứng.
- FE (repo riêng): nhãn form, ghi chú màn Khung giờ vận hành, Lịch nhắc việc và thông báo của `utils/mealTimeline.js`, chặn mẻ ở màn Chế biến (`utils/mealWindow.js`) và banner trễ bữa (`utils/mealOverdue.js`).

## 4. Giờ giao xong do BGH cấu hình, NCC không sửa

- `school-time-window/batch1-meal.ts`: `deliveryDueAt(deliveryDate, timeOfDay)`. `school-time-window/delivery-due.ts` (mới): `resolveDeliveryDueAt`, `standaloneDueAtBySchool`, `pickStandaloneDueAt`.
- `supplier-order.repository.ts`: `findDispatchDueAt(db, deliveryId, now)` và `listDispatchDueAtBySchool(db, schoolIds, now)`.
- `supplier-order.service.ts`: `detail` trả `dispatchDueAt` (chuyến PREPARING chưa bắt đầu giao); `listSchoolOptions` trả `dispatchDueAt` từng trường; `dispatch` thay `expectedArrivalAt` bằng giờ cấu hình và bỏ kiểm tra "sau hiện tại" khi có mốc.
- `supply-order.repository.ts` + `supply-order.service.ts`: chi tiết đơn trả `dispatchDueAt` cho Đợt 1/2.
- FE (repo riêng): ô "Giờ giao xong (BGH cấu hình)" chỉ đọc ở 4 nơi; gửi đúng giờ này khi bắt đầu giao.

## 5. Nhập tự động: món lưu mẫu tự duyệt, BQL nguyên liệu không phải bấm

- `supply-round.repository.ts`: `requests` lấy thêm `autoSent`.
- `supply-round.service.ts`: `isAutoSentDish(occurrence, requests)`; `planOne` bỏ nhánh chờ kho duyệt và dùng `approveDishPlan` khi món có lượng bổ sung lưu mẫu nhưng mọi đơn dùng hàng đều tự gửi. Bước chốt bữa sáng sau lập kế hoạch (`confirmFullMeals`) vẫn chạy như nhánh tự duyệt hiện có.

## 6. Giờ điểm danh phải trước mốc tạo yêu cầu nhập hàng Đợt 2

- `utils/meal-timeline.ts`: thêm `attendanceOrderIssue(attendance, sr2)`; `school-time-window.validation.ts` gọi nó trong `superRefine`, lỗi ở chỉ số của ô điểm danh.
- FE (repo riêng): `utils/mealTimeline.js` có cùng hàm, `timeWindowConfig.js` (`validateForm`) báo lỗi ngay trên ô điểm danh; mô tả trang Lịch nhắc việc ghi thêm quy tắc.

## 7. Email: link vào đúng cổng web và giao diện responsive

- `config/env.ts`: `readClientOrigin()` đọc `CLIENT_URL` (mặc định 3001, HTTP(S) origin, production HTTPS). `utils/branded-email.ts` (`readEmailAppUrl`), `menu-notification.service.ts` và `supply-round-notification.ts` (`appLink`) dùng nó thay cho `readPublicTraceOrigin`.
- `utils/branded-email.ts`: khung 600px co theo màn hình, media query ≤480px và ≥1024px, chữ và nút to hơn.

## 8 & 9. Quy chế điều chỉnh 4 quy trình niêm phong blockchain (hạn 2 ngày)

- **Prisma & Migration**: mở rộng `record_corrections` (`school_id` nullable, thêm `supplier_id`, `retained_food_sample_id`, `meal_type`, `subject_date`), nới `ck_record_corrections_kind` / `ck_record_corrections_four_eyes` (cho phép Admin NCC tự thông qua `DELIVERY_DECLARATION`), thêm unique index `PENDING` cho từng loại, và mở rộng `chk_blockchain_proofs_event` (`DELIVERY_DECLARATION` & `RETAINED_SAMPLE` `STORED` cho `version >= 1`). Thêm quyền `supplier_delivery_correction.request` / `approve`.
- **Blockchain Proof (`blockchain-proof.service.ts` / `repository.ts`)**: mở rộng `prepareCorrection` hỗ trợ cả 4 loại (`delivery-declarations`, `deliveries`, `retained-samples`, `meal-distributions`), `rebuild` trả `SNAPSHOT` cho bản cũ bị điều chỉnh thay thế, và `unapprovedCorrection` kiểm chứng đủ 4 loại.
- **Record Correction (`record-correction/`)**:
  - `CORRECTION_WINDOW_DAYS = 2`.
  - Hỗ trợ luồng trường học (`DELIVERY_INSPECTION`, `RETAINED_SAMPLE`, `MEAL_DISTRIBUTION`) và luồng NCC (`DELIVERY_DECLARATION` — liệt kê/duyệt/từ chối/rút phía NCC; Admin NCC gửi thì tự `APPROVED`).
  - Gỡ bỏ `prepareDeliveryRedeclared` tự động ở `supply-week.service.ts` khi đang `IN_TRANSIT` (chuyển sang đi qua `record-correction`).
- **Frontend (`fe/src`)**:
  - Bổ sung form/nút gửi yêu cầu điều chỉnh và màn duyệt phía NCC (`/supplier/record-corrections`) + trường học (`DELIVERY_INSPECTION` đổi quyết định, `RETAINED_SAMPLE` đổi tủ/ngăn/ảnh/số lượng, `MEAL_DISTRIBUTION` đổi phân bổ giữa các lớp) + BGH `/school/record-corrections` hiển thị & duyệt đủ 3 loại phía trường.
