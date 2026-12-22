# Plan: Xem ảnh thật khi duyệt điều chỉnh ảnh

- `record-correction.service.ts`:
  - Hai chỗ tạo thay đổi `photoHash` (kiểm nhận, mẫu lưu) lưu thêm `meta.previousPhotoPublicId`.
  - `withPhotoUrls` gắn `fromPhotoUrl`/`toPhotoUrl` cho thay đổi ảnh trong `toDTO`; `photoUrl` bọc `recordPhotoUrl`, lỗi trả `null`.
  - `toDTOs` gom thay đổi ảnh thiếu `previousPhotoPublicId` và tra một lần qua repository.
- `record-correction.repository.ts`: `findPhotoPublicIds(db, refs)` đọc `photoPublicId` của `delivery_approvals` / `retained_food_samples` theo (bản ghi, mã băm).
- `record-correction.response.dto.ts`: thêm `fromPhotoUrl`, `toPhotoUrl` vào thay đổi.
- Test: thêm một test vào `tests/record-correction.test.ts`.
