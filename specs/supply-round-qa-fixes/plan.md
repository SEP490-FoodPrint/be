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

## Phần E - Đợt 1 theo tuần quá giờ giao vẫn nhận

1. `src/modules/delivery/delivery.service.ts`: bỏ `deliveryDeadlineMissed` và bước chặn trong `arrive`.
2. Test: `tests/delivery-inspection-tiers.test.ts`, `tests/ut-confirm-delivery-arrival.test.ts`.

## Phần G - Điều chỉnh khai báo giao hàng tới khi mẻ vào nấu

1. `src/utils/delivery-cooking.ts`: `deliveryCookingStarted`, `DELIVERY_COOKING_STARTED_MESSAGE`.
2. `src/modules/record-correction/record-correction.service.ts`: bỏ `assertWithinWindow` và `stepThreeStarted` cho khai báo; kiểm tra đã vào nấu khi tạo và duyệt.
3. `src/modules/supplier-order/supplier-order.service.ts`, `.response.dto.ts`: trả `cookingStarted` ở chi tiết chuyến.
4. FE `DeliveryDetailView.jsx`: điều kiện nút theo `cookingStarted`, nhãn khóa khi đã vào nấu.
5. Test: `tests/record-correction.test.ts`, `tests/delivery-cooking.test.ts` (thêm vào `test:unit`).
6. `src/modules/record-correction/record-correction.repository.ts`: khi đổi nguồn, cập nhật tên/mã nguồn lưu sẵn của dòng hàng; không chạm mẻ nấu.
7. `src/modules/supply-round/round-dish-planning.ts` (`applyBatchSample`): gom lô theo nguồn, mỗi nguồn một mẫu.
8. `record-correction.service.ts`: `assertNoSourceSplit`; `supplier-order.service.ts`: `assertRedeliveryMatches` (repository trả dòng hàng của chuyến bị từ chối).
9. `src/modules/supply-round/batch-source-merge.ts`: `mergeSameSourceBatches`, gọi cuối `applyDeclaration` khi đổi nguồn.
10. Test: `tests/source-change-rules.test.ts`, cập nhật `tests/supply-round.test.ts`.
