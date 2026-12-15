# Implementation Plan: Ảnh kiểm nhận nguyên liệu theo nhóm duyệt

**Branch**: `feat/inspection-photo-by-tier` | **Spec**: [spec.md](./spec.md)

## Technical Context

TypeScript, Express. Không đổi schema: `delivery_approvals.photo_public_id`/`photo_hash` đã cho phép NULL (CHECK cặp giữ nguyên).

## Thiết kế

1. `delivery.controller.ts`: chỉ gọi `uploadRecordPhoto` khi có `req.file` (FR-001).
2. `delivery.service.ts`: `assertInspectionPhoto(actorTier, decision, photo)` sau kiểm tra quyền, trước khi ghi (FR-002). Replay idempotent xử lý trước nên không đổi.
3. Test cũ gọi `decide` không kèm ảnh dùng `tests/helpers/inspection-photo.ts` để gắn ảnh mẫu; `tests/record-photo.test.ts` mô phỏng service trả 400 khi thiếu ảnh.

## Constitution Check

Không migration, không seed, không đổi quyền.
