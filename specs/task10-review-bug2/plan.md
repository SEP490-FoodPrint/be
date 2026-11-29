# Implementation Plan: Rà soát luồng Task 10 (BUG-2)

**Branch**: `fix/task10-review-bug2` | **Spec**: [spec.md](./spec.md) | **Nguồn quyết định**: `.task_specs/BUG-2-task10-review.md`, `.task_specs/BUG-2-task10-review.plan.md`

## Technical Context

TypeScript, Express, Prisma. Không đổi schema, không migration. Mail dùng `utils/mailer.ts` (Resend) và `utils/branded-email.ts`.

## Thiết kế

1. **Khóa món** — `dish.repository.editLocks` (ngày ăn cuối còn khóa theo lô món), `dish.service.assertDishEditable` trong `save`, `editLock` trong `recipeDTO`; `utils/date-time.vietnamToday`.
2. **Tiến độ duyệt** — `constants/delivery-inspection.resolveInspectionTiers` + `DRY_STOCK_INSPECTION_TIERS`, dùng trong `inspectionDTO`, `arrive`, `decide`.
3. **Khóa số suất lớp** — `class/class-meal-lock.ts` (`readRunningMealDay`, `isMealDayDone`), tiêm vào `createClassService` (tham số `mealDayLock`); route `GET /classes/meal-portion-lock`.
4. **Lấy thêm dùng chung** — `supply-round/top-up.ts` (`topUpLineWhere`, `incomingLotWhere`), `supplyRoundRepository.topUpLines`, `supplierTopUpRepository.lots`; `nextPreparationStage` sửa ca chuyến không gắn món.
5. **Tự duyệt** — `planOne` nhánh nấu riêng: không có dòng lấy thêm thì `approveDishPlan` (dùng chung với `approve`).
6. **Tiến độ chờ, chỉ đợt hôm nay, sync** — `requestWaitingStage`, `dishWaiting`, `isRoundActionable`; `supplyRoundService.sync` + route `POST /supply-rounds/sync`.
7. **Mail** — `round-events.ts` thu sự kiện trong transaction; `supply-round-notification.ts` (`createRoundNotifier`, `recipientsWithPermission`, `supplierStageNotices`) gửi sau commit từ `onLotsDeclared`, `approve`, `retry`, `sync`.

## Constitution Check

Nghiệp vụ ở service, truy vấn ở repository, lỗi tiếng Việt qua `HttpError`, ghi trong `withSchoolTransaction`. Không seed, reset, migration hay `db push`. Mail không ghi địa chỉ email vào log.

## Ghi chú lệch so với task

- Cờ `sampleTopUp` cho màn đơn của kho trả trong `GET /supply-rounds` (theo ngày) thay vì `/supply-requests`.
- Thông báo "lượng bổ sung thay đổi sau khi NCC xem trước" chưa làm; NCC chỉ thấy thông báo không cần bổ sung ở bước 4.
