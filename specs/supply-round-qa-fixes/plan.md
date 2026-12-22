# Implementation Plan: Sửa lỗi đặt hàng, lập mẻ, nhập tự động và tải tệp (đợt QA 21–22/12)

**Branch**: `fix/supply-round-qa-fixes` | **Spec**: [spec.md](./spec.md)

## Phần A - Tự cộng lưu mẫu ghi cả người xác nhận (Đợt 2 kẹt lập mẻ)

1. `src/modules/supplier-order/auto-top-up.ts`: thêm `actorId`, ghi `topUpConfirmedByUserId`.
2. `src/modules/supply-round/supply-round.service.ts`: `refreshStages` nhận `actorId` (planOne, duyệt món).
3. `tests/supplier-order-creation.test.ts`: kiểm tra dữ liệu ghi có người xác nhận.

## Phần B - Đợt 1 tối thiểu 1 đơn vị và lập mẻ khi dị ứng chỉ ở Đợt 2

1. `src/modules/supply-order/fresh-demand.service.ts`: tối thiểu 1 đơn vị ở Đợt 1 (`batch1ExcessQuantity`); `applyBatch1Excess`, `batch1ExcessByEntry`, `batch1OrderedByEntry`; Đợt 2 và dự trù trừ phần dư; `batch2SampleExtras` (nấu chung) đặt thêm mẫu cho món chỉ có mẻ Đợt 2.
2. `src/modules/supply-round/round-dish-planning.ts`: `deferredToBatch2` khi món 0 suất ở Đợt 1; `onlyBatch2` + giữ trước mẫu Đợt 2 nấu chung.
3. Test: `tests/fresh-demand.test.ts`, `tests/batch1-meal-sample.test.ts`.

## Phần C - Nhập tự động hẹn lại khi giờ máy bị chỉnh

1. `src/modules/supply-order/auto-send.runtime.ts`: `CLOCK_CHECK_MS`, `CLOCK_JUMP_TOLERANCE_MS`, `clockJumped`; dependency `setInterval`, `monotonic`; nhịp so giờ trong `startAutoSendRuntime`.
2. `tests/auto-send.test.ts`: test runtime khi giờ máy bị chỉnh và `clockJumped`.

## Phần D - Log lỗi tải tệp và ký Cloudinary theo giờ Cloudinary

1. `src/utils/upload-error-log.ts`: `describeUploadError`, `logUploadError` (che khóa bí mật).
2. `src/utils/onboarding-documents.ts`: giữ lỗi Cloudinary khi reject, ghi log trước khi trả 503.
3. `src/utils/cloudinary-client.ts`: ghi log khi thiếu cấu hình, lỗi và quá thời gian.
4. `src/utils/cloudinary-clock.ts`: đo độ lệch giờ, ghi đè `cloudinary.utils.timestamp`; `server.ts` bật lúc khởi động; tải lên và link tải gọi đo lại chạy nền.
5. `tests/helpers/run-local-tests.ts`: đọc `.env` khi thiếu `.env.test.local`; suite unit chạy bằng node.
