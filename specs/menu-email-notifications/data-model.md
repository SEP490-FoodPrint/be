# Data Model

EmailOutbox thêm `menuEventKey` nullable varchar(255), unique. Dòng cũ NULL giữ nguyên. CHECK đúng một nguồn trong registrationId, complaintId, menuEventKey; giữ CHECK complaintEvent. Không tạo quan hệ business mới hoặc thay đổi WeeklyMenu.

Sự kiện submit chứa tập menu ID + submittedAt đã persist, group theo school/week. Decision dùng menu ID + reviewedAt + status. Reminder dùng school/week/ngày VN/audience. Ghép hash email chuẩn hóa để định danh thông báo riêng của người nhận.

PENDING → PROCESSING → ACCEPTED; lỗi → PENDING với nextAttemptAt; hết 5 lần/24h → FAILED. Không có trạng thái DELIVERED vì chưa nhận webhook. Metadata trạng thái theo dõi qua CLI hiện có.
