# Feature Specification: Bếp bấm "Nấu" mới chuyển mẻ sang Đang nấu

**Feature Branch**: `feat/kitchen-start-cooking`

**Created**: 2026-12-18

**Status**: Approved (User duyệt 18/12/2026)

**Input**: Theo `specs/supply-round-sample-planning` (D19, mục 8.1), mẻ tự lên `CONFIRMED` ("Chính thức – sẵn sàng nấu") khi chuyến cuối trong ngày được kiểm nhận. Màn Chế biến coi `CONFIRMED` là "Đang nấu", nên mẻ tự nhảy sang Đang nấu dù bếp chưa bấm "Nấu"; nút "Nấu" chỉ tải lại dữ liệu. Không có trạng thái riêng cho "bếp đã bắt đầu nấu".

## Clarifications

### Session 2026-12-18

- `CONFIRMED` giữ nghĩa "Chính thức – sẵn sàng nấu". Giờ bắt đầu nấu ghi riêng ở `cooking_started_at` / `cooking_started_by_user_id`.
- Dùng lại `POST /:id/confirm` (quyền `cooking_batch.confirm`) làm thao tác "Nấu"; không thêm route hay quyền mới.
- Dữ liệu cũ: mẻ `COMPLETED` và mẻ `CONFIRMED` do người bấm xác nhận (luồng thủ công cũ) được coi là đã bắt đầu từ `confirmed_at`. Mẻ `CONFIRMED` tự động (không có người xác nhận) để trống, bếp bấm "Nấu".

## User Scenarios & Testing _(mandatory)_

### User Story 1 - Bếp bấm Nấu (Priority: P1)

1. **Given** mẻ `CONFIRMED` chưa bắt đầu, **When** bếp gọi confirm trong khung giờ bữa của hôm nay, **Then** ghi `cookingStartedAt`, `cookingStartedByUserId`; trạng thái và `confirmedAt` giữ nguyên.
2. **Given** mẻ đã bắt đầu, **When** gọi confirm lại, **Then** trả mẻ, không ghi đè.
3. **Given** quá khung giờ bữa, **Then** từ chối như luồng xác nhận / nấu xong hiện có.
4. **Given** mẻ `UNCONFIRMED` (luồng cũ), **When** confirm, **Then** lên `CONFIRMED` và bắt đầu nấu cùng lúc.
5. **Given** mẻ chưa chính thức (`PENDING_APPROVAL`, `ROUND1_APPROVED`, `ROUND2_APPROVED`, `CANCELLED`), **Then** 409 "Mẻ chưa chính thức, chưa thể bắt đầu nấu."

### User Story 2 - Nấu xong cần đã bắt đầu (Priority: P1)

1. **Given** mẻ `CONFIRMED` chưa bắt đầu, **When** complete, **Then** 409 "Mẻ chưa bắt đầu nấu. Bấm "Nấu" trước khi ghi nhận nấu xong.", không trừ kho.

### User Story 3 - FE biết mẻ đã bắt đầu (Priority: P1)

1. API mẻ của bếp (chi tiết, danh sách, getAll) trả `cookingStartedAt` (ISO hoặc null).

## Requirements _(mandatory)_

- **FR-001**: Migration thêm `cooking_started_at timestamptz(6)`, `cooking_started_by_user_id uuid` (FK `users`, RESTRICT), backfill như mục Clarifications, CHECK `chk_cooking_batch_started`: hai cột cùng null/cùng có; chỉ có khi `CONFIRMED`/`COMPLETED`.
- **FR-002**: confirm xử lý như User Story 1; lập mẻ thủ công cũ (tạo thẳng `CONFIRMED`) ghi luôn giờ bắt đầu.
- **FR-003**: complete từ chối mẻ chưa bắt đầu (User Story 2).
- **FR-004**: DTO chi tiết / tóm tắt có `cookingStartedAt`.

## Success Criteria _(mandatory)_

- **SC-001**: Test vòng đời mẻ: bắt đầu nấu mẻ chính thức, bấm lại không ghi đè, quá giờ bị từ chối, nấu xong khi chưa bắt đầu bị từ chối.
- **SC-002**: `tsc`, ESLint, Prettier, `prisma validate`, `test:unit` đạt; `test:migrations` (drift) đạt trên CI.
