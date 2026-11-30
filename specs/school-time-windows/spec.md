# Feature Specification: Mốc thời gian quy trình của trường và cảnh báo

**Feature Branch**: `feat/school-time-windows`

**Created**: 2026-11-30

**Status**: In progress

**Input**: Ban Giám hiệu (BGH) cấu hình mốc thời gian cho các quy trình hằng ngày/tuần của trường; hệ thống gửi email cảnh báo trước mốc cho vai trò liên quan; System Admin cấu hình thời điểm, số lượng cảnh báo và vai trò nhận. BGH cấu hình thêm hạn dùng tối thiểu khi nhập kho. Hệ thống cảnh báo đồ kho sắp hết hạn trước 1 ngày.

## Clarifications

### Session 2026-11-30

- Mốc thời gian chỉ là dữ liệu cấu hình để cảnh báo; không mốc nào mở hay chặn luồng nghiệp vụ.
- Kênh cảnh báo chỉ là email qua `EmailOutbox`; không có thông báo trong ứng dụng.
- Mỗi quy trình chỉ có một mốc (giờ bắt đầu); không cấu hình giờ kết thúc.
- Thực đơn có hai mốc: mốc 1 là hạn BGH mong muốn dinh dưỡng nộp (thứ + giờ, cấu hình được, chỉ cảnh báo, sau mốc vẫn tạo/sửa được); mốc 2 là hạn khoá hết Chủ nhật hiện có (`menuWeekLock`), giữ nguyên, không cấu hình.
- Giờ ăn trưa và bữa xế dùng lại `School.lunchTime` và `School.afternoonMealTime`.
- Cảnh báo luôn tính lùi từ mốc ("X phút trước mốc").
- Nhận hàng đợt 1, đợt 2: người nhận cảnh báo là nhà cung cấp, cố định trong code. Sáu quy trình còn lại: System Admin chọn trong các vai trò nhà trường.
- Hạn dùng tối thiểu khi nhập kho: một con số chung cho mọi đồ lưu kho của trường, 1–365 ngày, mặc định 7 khi chưa cấu hình.
- Cảnh báo đồ kho sắp hết hạn: cố định trong code, trước 1 ngày, 07:00 giờ Việt Nam, gửi mọi ngày kể cả cuối tuần, người nhận là Bộ phận Quản lý Kho & Nguyên liệu, mỗi lô báo một lần.
- Cảnh báo đồ kho sắp hết hạn chỉ áp dụng cho đồ lưu kho (`DRY_STOCK`: gia vị, đồ khô); đồ tươi dùng trong ngày không được báo.
- Ngưỡng hạn dùng của trường cũng áp dụng khi nhà cung cấp khai báo lô lúc tạo chuyến giao cho trường đó.
- Nhắc dinh dưỡng tạo/hoàn thành thực đơn chỉ còn theo mốc 1 mới; email nhắc cố định Thứ Sáu–Chủ nhật trong `runMenuDeadlineReminders` bị bỏ. Phần nhắc BGH duyệt thực đơn chờ xử lý của hàm đó giữ nguyên.
- Người vận hành tự cấp 3 quyền mới bằng `npm run auth:bootstrap`; không thêm migration cấp quyền.

## Quy trình

| Mã (`SchoolProcess`)       | Quy trình                   | Mốc BGH cấu hình                                                       | Người nhận                                                   |
| -------------------------- | --------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------ |
| `MENU_SUBMISSION`          | Tạo thực đơn                | Thứ (1=Thứ Hai … 7=Chủ nhật) + giờ, thuộc tuần liền trước tuần áp dụng | Vai trò trường (mặc định `SCHOOL_NUTRITION_OFFICER`)         |
| `SUPPLY_REQUEST_BATCH_1`   | Tạo yêu cầu nhập hàng đợt 1 | Giờ bắt đầu                                                            | Vai trò trường (mặc định `INGREDIENT_MANAGEMENT_DEPARTMENT`) |
| `DELIVERY_RECEIPT_BATCH_1` | Nhận đơn hàng đợt 1         | Giờ bắt đầu                                                            | Nhà cung cấp (cố định)                                       |
| `MEAL_ATTENDANCE`          | Điểm danh                   | Giờ bắt đầu                                                            | Vai trò trường (mặc định `HOMEROOM_TEACHER`)                 |
| `SUPPLY_REQUEST_BATCH_2`   | Tạo yêu cầu nhập hàng đợt 2 | Giờ bắt đầu                                                            | Vai trò trường (mặc định `INGREDIENT_MANAGEMENT_DEPARTMENT`) |
| `DELIVERY_RECEIPT_BATCH_2` | Nhận đơn hàng đợt 2         | Giờ bắt đầu                                                            | Nhà cung cấp (cố định)                                       |
| `LUNCH`                    | Ăn trưa                     | `School.lunchTime`                                                     | Vai trò trường (mặc định `SCHOOL_KITCHEN_STAFF`)             |
| `AFTERNOON_MEAL`           | Ăn bữa xế                   | `School.afternoonMealTime`                                             | Vai trò trường (mặc định `SCHOOL_KITCHEN_STAFF`)             |

## User Scenarios & Testing _(mandatory)_

### User Story 1 - BGH cấu hình mốc thời gian (Priority: P1)

BGH xem và lưu 8 mốc thời gian cùng hạn dùng tối thiểu khi nhập kho của trường mình.

**Acceptance Scenarios**:

1. **Given** tài khoản BGH, **When** `PUT` cấu hình hợp lệ, **Then** lưu và trả lại đủ 8 mốc cùng `dryStockMinShelfDays`.
2. **Given** tài khoản trường không phải BGH, **When** `PUT`, **Then** 403; `GET` vẫn xem được nếu có quyền xem.
3. **Given** BGH trường A, **When** đọc/ghi, **Then** chỉ tác động trường A; không nhận `schoolId` từ body/query.
4. **Given** mốc thực đơn Chủ nhật 23:59 hoặc giờ sai định dạng, **When** `PUT`, **Then** 400 với thông báo tiếng Việt theo field.

### User Story 2 - System Admin cấu hình cảnh báo (Priority: P1)

System Admin cấu hình, cho từng quy trình, danh sách cảnh báo (số phút trước mốc, bật/tắt) và vai trò nhận.

**Acceptance Scenarios**:

1. **Given** System Admin, **When** `PUT` tối đa 5 cảnh báo cho một quy trình, **Then** lưu thay thế toàn bộ cấu hình của quy trình đó.
2. **Given** 6 cảnh báo, số phút trùng nhau, hoặc vai trò không thuộc nhóm trường, **When** `PUT`, **Then** 400.
3. **Given** quy trình nhận hàng, **When** gửi `roleCodes` khác rỗng, **Then** 400.
4. **Given** tài khoản không phải System Admin, **When** gọi API, **Then** 403.

### User Story 3 - Cảnh báo trước mốc (Priority: P2)

Người liên quan nhận email "X phút trước mốc" vào ngày học.

**Acceptance Scenarios**:

1. **Given** điểm danh 07:30 và rule 15 phút, **When** job chạy lúc 07:15 ngày học, **Then** giáo viên chủ nhiệm đang hoạt động của trường nhận một email; job chạy lại không gửi trùng.
2. **Given** ngày nghỉ, cuối tuần hoặc ngoài năm học, **When** job chạy, **Then** không gửi cảnh báo hằng ngày.
3. **Given** nhận hàng đợt 1 lúc 06:00, **When** đến thời điểm cảnh báo, **Then** chỉ nhà cung cấp có đơn tươi đợt 1 giao cho trường hôm đó nhận email; không có đơn thì không gửi.
4. **Given** server ngừng quá 10 phút sau thời điểm phải gửi, **When** chạy lại, **Then** bỏ qua cảnh báo đó.
5. **Given** trường chưa cấu hình mốc hoặc quy trình chưa có rule bật, **When** job chạy, **Then** không gửi.

### User Story 4 - Hạn dùng tối thiểu khi nhập kho (Priority: P2)

Kho tiếp nhận đồ lưu kho theo ngưỡng BGH đã đặt.

**Acceptance Scenarios**:

1. **Given** trường đặt 30 ngày, **When** tiếp nhận lô đồ lưu kho còn hạn 20 ngày, **Then** 409 "…hạn dùng còn dưới 30 ngày.".
2. **Given** trường chưa cấu hình, **When** tiếp nhận, **Then** áp dụng 7 ngày như hiện tại.
3. **Given** đồ tươi dùng trong ngày, **When** tiếp nhận, **Then** quy tắc không đổi.

### User Story 5 - Cảnh báo đồ kho sắp hết hạn (Priority: P3)

Bộ phận kho nhận email tổng hợp các lô còn tồn sẽ hết hạn vào ngày mai.

**Acceptance Scenarios**:

1. **Given** lô còn tồn có hạn dùng là ngày mai, **When** job chạy từ 07:00 giờ Việt Nam, **Then** kho của trường nhận một email tổng hợp; lô đó không bị báo lại.
2. **Given** lô đã hết hàng hoặc hạn dùng không phải ngày mai, **When** job chạy, **Then** không báo.

## Requirements _(mandatory)_

### Functional Requirements

- **FR-001**: `GET /api/school-time-windows/me` (quyền `school_time_windows.view` hoặc `school_time_windows.manage`) MUST trả 8 mốc và `dryStockMinShelfDays` của trường lấy từ `AuthPrincipal`.
- **FR-002**: `PUT /api/school-time-windows/me` (quyền `school_time_windows.manage`) MUST thay thế toàn bộ cấu hình trong một transaction; giá trị `null` xoá mốc. `LUNCH`/`AFTERNOON_MEAL` ghi vào `School.lunchTime`/`afternoonMealTime` và giữ ràng buộc giờ trưa trước giờ xế.
- **FR-003**: Validation MUST: giờ dạng `HH:mm`; `MENU_SUBMISSION` cần `dayOfWeek` 1–7 và không được là Chủ nhật 23:59; `dryStockMinShelfDays` nguyên 1–365 hoặc `null`; body dùng `z.strictObject`.
- **FR-004**: `GET /api/process-reminders` và `PUT /api/process-reminders` (quyền `process_reminder.manage`) MUST đọc/thay thế cấu hình cảnh báo theo quy trình: `reminders[{ minutesBefore, isActive }]` (tối đa 5, `minutesBefore` nguyên 1–10080, không trùng) và `roleCodes` (vai trò có `type = SCHOOL`; phải rỗng với hai quy trình nhận hàng).
- **FR-005**: Quyền mới: `school_time_windows.manage` chỉ cấp cho `SCHOOL_MANAGEMENT_BOARD`; `school_time_windows.view` cấp cho mọi vai trò nhóm SCHOOL; `process_reminder.manage` chỉ cấp cho `SYSTEM_ADMIN`.
- **FR-006**: Job cảnh báo theo giờ MUST chạy mỗi phút, tính theo giờ Việt Nam (UTC+7); một cảnh báo đến hạn khi `mốc − minutesBefore ≤ now < mốc − minutesBefore + 10 phút`.
- **FR-007**: Mỗi cảnh báo MUST gửi tối đa một lần cho mỗi (trường, quy trình, ngày của mốc, `minutesBefore`), bảo đảm bằng UNIQUE trên `process_reminder_dispatches`; ghi nhật ký và ghi `EmailOutbox` trong cùng transaction.
- **FR-008**: Cảnh báo hằng ngày MUST chỉ gửi khi ngày của mốc là Thứ Hai–Thứ Sáu, nằm trong một năm học của trường và không phải ngày nghỉ. `MENU_SUBMISSION` gửi hằng tuần theo thứ đã cấu hình khi ngày của mốc nằm trong một năm học.
- **FR-009**: Người nhận vai trò trường MUST là tài khoản `ACTIVE` của trường, có email, thuộc `roleCodes` đã cấu hình; nếu chưa cấu hình thì dùng mặc định trong bảng Quy trình. Không seed DB.
- **FR-010**: Người nhận quy trình nhận hàng MUST là tài khoản `ACTIVE` có email, vai trò `INGREDIENT_SUPPLIER_ADMIN`/`INGREDIENT_SUPPLIER_STAFF`, của nhà cung cấp có đơn tươi (`DIRECT_USE`) còn hiệu lực cho trường đó, đúng ngày giao và đúng `batchNo`.
- **FR-011**: Tiếp nhận lô đồ lưu kho MUST dùng `School.dryStockMinShelfDays ?? 7` làm số ngày hạn dùng tối thiểu; thông báo lỗi ghi đúng số ngày áp dụng. Khi nhà cung cấp tạo chuyến giao, kiểm tra hạn dùng của lô đồ lưu kho MUST dùng cùng ngưỡng của trường nhận hàng thay cho hằng số 7.
- **FR-012**: Job sắp hết hạn MUST, từ 07:00 giờ Việt Nam mỗi ngày, gửi cho tài khoản `ACTIVE` vai trò `INGREDIENT_MANAGEMENT_DEPARTMENT` của trường một email tổng hợp các lô đồ lưu kho (`handlingType = DRY_STOCK`) `AVAILABLE` còn tồn (`availableQuantity > 0`) có `expiryDate` là ngày mai và chưa có nhật ký; ghi `lot_expiry_alert_dispatches` (UNIQUE theo lô) cùng transaction với `EmailOutbox`. Trường không có người nhận thì không ghi nhật ký.
- **FR-013**: Không API nghiệp vụ nào (thực đơn, nhập hàng, giao hàng, điểm danh, bếp) được đọc mốc thời gian để cho phép hay từ chối thao tác; `menuWeekLock` và `assertMealWindow` không đổi.
- **FR-015**: `runMenuDeadlineReminders` MUST không còn gửi email nhắc dinh dưỡng tạo/hoàn thành thực đơn tuần tới vào Thứ Sáu–Chủ nhật; việc nhắc BGH duyệt thực đơn chờ xử lý (tuần tới và chờ lâu) giữ nguyên hành vi.
- **FR-014**: Lỗi gửi cảnh báo MUST chỉ ghi log (không ghi địa chỉ email) và không ảnh hưởng API.

### Key Entities

- `school_process_windows`: (`school_id`, `process`) UNIQUE; `day_of_week` (chỉ và bắt buộc với `MENU_SUBMISSION`), `time_of_day`, `updated_by_user_id`. Không chứa `LUNCH`/`AFTERNOON_MEAL`.
- `process_reminder_rules`: (`process`, `minutes_before`) UNIQUE; `is_active`.
- `process_reminder_roles`: (`process`, `role_code`) UNIQUE; không chứa hai quy trình nhận hàng.
- `process_reminder_dispatches`: (`school_id`, `process`, `occurrence_date`, `minutes_before`) UNIQUE.
- `lot_expiry_alert_dispatches`: `ingredient_lot_id` UNIQUE.
- `schools.dry_stock_min_shelf_days`: SMALLINT NULL, CHECK 1–365.

## Success Criteria

- **SC-001**: Unit test cho validation, tính thời điểm đến hạn, ngày học, chọn người nhận, ngưỡng hạn dùng và chọn lô sắp hết hạn đạt trong `npm run test:unit`.
- **SC-002**: `npm run validate` và `npm run spec:check` đạt.
- **SC-003**: Test migration và test tích hợp phân quyền đạt trên CI.

## Out of Scope

Thông báo trong ứng dụng; giờ kết thúc; đổi hạn khoá thực đơn; đổi phần nhắc BGH duyệt thực đơn; migration cấp quyền; cấu hình cảnh báo sắp hết hạn; tách ngưỡng hạn dùng theo gia vị/đồ khô; chặn thao tác theo mốc giờ.
