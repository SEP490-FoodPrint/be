# Kế hoạch: danh sách và tổng hợp yêu cầu điều chỉnh

1. `record-correction.validation.ts`: `correctionListQuerySchema` thêm `kind`, `q`.
2. `record-correction.repository.ts`: `listWhere` dựng điều kiện (phạm vi, trạng thái, loại, từ khoá); thêm `count` và `summarize` (groupBy loại và trạng thái, kèm thời điểm gửi sớm nhất). Mọi truy vấn Prisma nằm ở repository.
3. `record-correction.summary.ts`: `summaryOf` gộp kết quả groupBy thành `byStatus`, `pendingByKind`, `oldestPendingAt` (hàm thuần, dùng chung với trang tổng quan).
4. `record-correction.service.ts`: `list` đếm tổng song song với lấy dữ liệu, trả `total`, `totalPages`, `hasNext`; thêm `summary`.
5. Controller và routes: `GET /summary` đặt trước `/:id`.
6. `school-overview.service.ts`: thêm `corrections` vào transaction đọc sẵn có; `null` khi thiếu quyền `record_correction.approve`.
7. Test trong `tests/record-correction.test.ts` (đã nằm trong `test:unit`).
