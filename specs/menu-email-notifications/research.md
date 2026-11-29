# Research

## Durable event identity

Decision: nullable unique `menuEventKey`, deterministic hash của event/version/người nhận; `createMany(skipDuplicates)` trong transaction. Rationale: CHECK hiện chỉ cho nguồn hồ sơ hoặc khiếu nại, cần migration mở rộng. Không bắt P2002 để tiếp tục transaction đã lỗi. Rejected: gửi ngay hoặc khóa chỉ trong bộ nhớ vì mất/trùng khi crash.

## Delivery

Decision: dùng worker và CLI hiện có, namespace `menu-email/<outbox UUID>`. Giữ nguyên namespace hồ sơ/khiếu nại, 5 attempts, khóa 60 giây, cửa sổ 24 giờ. ACCEPTED chỉ là provider tiếp nhận. Rationale: không thêm queue độc lập hoặc thay đổi semantics cũ.

## Grouping and schedule

Decision: nhóm các thực đơn cùng tuần trong một thao tác gửi; khóa theo tập phiên bản đã persist. Lặp pending bỏ qua. Reminder theo trường/tuần/ngày VN/audience/người nhận, không phụ thuộc create/complete; giữ T6–CN sau 8 giờ.

## Recipient selection

Decision: BGH đúng role và menu.view + (menu.review hoặc menu.approve); bếp đúng role + menu.view; dinh dưỡng menu.create hoặc creator còn menu.view. Tất cả đúng trường, ACTIVE, trừ denial. Rationale: quyền từ role không đủ nếu đã bị tắt riêng.

Nghiên cứu read-only bằng agent theo speckit-plan đã xác nhận CHECK nguồn, atomic enqueue, key theo phiên bản và các ca hồi quy.
