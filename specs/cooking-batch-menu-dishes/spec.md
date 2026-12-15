# Feature Specification: Lô nấu phục vụ nhiều thực đơn (bảng nối lô ↔ thực đơn)

**Feature Branch**: `feat/cooking-batch-menu-dishes`

**Created**: 2026-12-15

**Status**: Draft (chờ duyệt)

**Input**: Bếp nấu chung một nồi cho các khối khi cùng món, cùng bữa và cùng bộ lô nguyên liệu. Hiện mỗi lô nấu gắn đúng một thực đơn khối (`cooking_batches.menu_day_id`), nên cùng một nồi bị ghi thành nhiều lô (ví dụ 15/12 bánh mì kẹp thịt Đợt 1: FP-CB-00043 khối A và FP-CB-00044 khối B dùng cùng lô LO-00099 + LO-00096), mỗi lô cắt mẫu và lưu mẫu riêng. Quan hệ lô ↔ thực đơn cần chuyển thành nhiều-nhiều.

## Clarifications

### Session 2026-12-15

- Bếp nấu chung một nồi cho các khối nếu cùng nguyên liệu (cùng bộ lô); khác bộ lô thì vẫn nấu riêng (chế độ nấu riêng theo lô giữ nguyên ý nghĩa).
- Làm theo 3 PR, mỗi PR một spec:
  1. **PR 1 (spec này)**: thêm bảng nối `cooking_batch_menu_dishes`, thêm `school_id` + `service_date` cho lô và nhóm lô, chuyển dữ liệu cũ, chuyển các chỗ đọc "lô phục vụ thực đơn nào" sang bảng nối. **Không đổi hành vi**: lô vẫn lập theo từng thực đơn (mỗi lô một dòng nối cho mỗi món).
  2. **PR 2** (spec riêng): lập lô gom các thực đơn cùng món + bữa thành một kế hoạch, chia lô nguyên liệu một lần theo món; một lô có nhiều dòng nối.
  3. **PR 3** (spec riêng): dọn `menu_day_id` cũ khi mọi chỗ đọc đã chuyển.
- `cooking_batches.menu_day_id` giữ lại, NOT NULL, mang nghĩa **thực đơn chính** của lô (thực đơn đầu tiên trong bảng nối) để không phải bỏ các khóa ngoại kép hiện có trong PR 1–2. Nguồn sự thật cho "lô phục vụ thực đơn nào, bao nhiêu suất" là bảng nối.
- Mẫu lưu, lô nguyên liệu dùng và phân bổ vẫn gắn theo `(cooking_batch_id, dish_id)`; không đổi.

## User Scenarios & Testing _(mandatory)_

### User Story 1 - Dữ liệu cũ đọc như trước (Priority: P1)

1. **Given** các lô đã có trước migration, **When** chạy migration, **Then** mỗi dòng `cooking_batch_dishes` sinh đúng một dòng nối với `menu_day_id`, `meal_type` và suất của dòng đó; `school_id`, `service_date` của lô và nhóm lô lấy từ thực đơn.
2. **Given** dữ liệu sau migration, **When** mở trang chế biến, phân bổ suất, truy xuất bữa ăn, mẫu lưu, sự cố, cảnh báo kho, **Then** kết quả giống hệt trước migration.

### User Story 2 - Lô mới ghi bảng nối (Priority: P1)

1. **Given** lập lô theo đợt giao (hoặc mọi đường tạo lô khác), **When** tạo lô con, **Then** cùng transaction ghi dòng nối cho từng món của lô với thực đơn và suất tương ứng; `school_id`, `service_date` được ghi.

### User Story 3 - Chỗ đọc dùng bảng nối (Priority: P1)

1. **Given** một lô có dòng nối tới thực đơn X, **When** các luồng cần biết lô phục vụ thực đơn/khối nào (phân bổ bước 1, kiểm tra sẵn sàng, kiểm tra lịch sử, truy xuất, sự cố), **Then** đọc từ bảng nối thay cho `cooking_batches.menu_day_id`.
2. **Given** lọc lô theo trường + ngày + bữa (danh sách bếp, tiến độ ngày, cảnh báo kho, phạm vi mẫu lưu), **Then** dùng `school_id`, `service_date`, `meal_type` của lô.

## Requirements _(mandatory)_

- **FR-001**: Bảng `cooking_batch_menu_dishes (cooking_batch_id, dish_id, menu_day_id, meal_type, planned_portions)`; khóa chính `(cooking_batch_id, dish_id, menu_day_id)`; khóa ngoại `(cooking_batch_id, dish_id)` → `cooking_batch_dishes` (CASCADE khi xóa) và `(menu_day_id, dish_id, meal_type)` → `menu_day_dishes` (RESTRICT); CHECK `planned_portions >= 0`; index theo `(menu_day_id, meal_type)`.
- **FR-002**: `cooking_batches` và `cooking_batch_groups` thêm `school_id` (FK `schools`) và `service_date` (date), backfill từ thực đơn rồi đặt NOT NULL; index `(school_id, service_date, meal_type)`.
- **FR-003**: Migration backfill bảng nối từ `cooking_batch_dishes` (suất = `cooking_batch_dishes.planned_portions`, nếu NULL thì `cooking_batches.planned_portions`, nếu vẫn NULL thì 0). Migration chạy trong một transaction, không xóa hay sửa dữ liệu hiện có.
- **FR-004**: Mọi đường tạo lô (lập theo đợt giao, đường tạo thủ công còn lại, script seed) ghi dòng nối, `school_id`, `service_date` trong cùng transaction.
- **FR-005**: Các chỗ đọc "lô ↔ thực đơn" trong phân bổ suất, bếp, truy xuất bữa ăn, mẫu lưu, sự cố, cảnh báo kho, điểm danh suất, phạm vi tài nguyên dùng bảng nối hoặc `school_id`/`service_date`. Danh sách cụ thể ở `plan.md`.
- **FR-006**: Không đổi API, quyền, thông báo lỗi hay kết quả tính toán; payload blockchain đã ký giữ nguyên định dạng.

## Success Criteria

- **SC-001**: `npm run test:migrations` trên PostgreSQL local: migration áp được, số dòng nối bằng số dòng `cooking_batch_dishes`, không dòng nào thiếu `school_id`/`service_date`.
- **SC-002**: Toàn bộ `npm run test:unit` và test tích hợp đạt mà không đổi kỳ vọng nghiệp vụ.
- **SC-003**: `tsc`, ESLint, Prettier, `prisma validate` đạt.
