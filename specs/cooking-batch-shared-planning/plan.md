# Implementation Plan: Lập lô dùng chung cho các thực đơn khối (PR 2)

**Spec**: [spec.md](./spec.md) · **Trước đó**: [PR 1](../cooking-batch-menu-dishes/plan.md)

## Lập lô (`supply-round/round-dish-planning.ts`)

- Khóa người dùng `consumerKey(mealType, dishId, signature)`; `signature` = tập gia vị dùng chung giao với công thức món (sắp xếp). `demandContext` cộng nhu cầu các thực đơn cùng khóa; phần thiếu sau Đợt 1 tính một lần cho nhóm từ tổng cần và tổng đã nhận.
- `planRoundDish`: kiểm tra từng thực đơn như cũ, rồi gom thành `MealPlan` có `members`. Thực đơn chính = `id` nhỏ nhất. Định lượng bình quân theo suất. Giữ/kéo dài gia vị theo từng thành viên; phần dư Đợt 1 và lô Đợt 1 tìm theo mọi thành viên.
- Dòng nối: `splitPortionsMatrix` chia suất các lô (và phần gộp Đợt 2) cho các thành viên sao cho mỗi lô cộng đúng suất lô và mỗi thực đơn cộng đúng suất thực đơn.
- `kitchenRepository.createPlannedChild` nhận danh sách dòng nối tùy chọn (mặc định như PR 1).

## Gộp Đợt 2 (`supply-round.repository.mergePart`, `supply-round.service`)

- Trước khi gộp, tính suất Đợt 2 của từng thực đơn (`round2MenuPortions`); `mergePart` cộng suất phần gộp vào dòng nối theo tỉ lệ đó (thiếu trọng số thì theo tỉ lệ dòng nối hiện có).
- Lấy mẫu gia vị khi gộp gom theo thực đơn chính của lô.

## Đọc theo bảng nối

| Chỗ                                                                         | Đổi                                                                |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `kitchen.repository.listMealBatches`, `findMealDishPlans`                   | lô phục vụ bữa qua dòng nối; suất theo dòng nối                    |
| `kitchen.service` hoàn thành lô                                             | `consumeMealSeasonings` cho mọi thực đơn của lô                    |
| `kitchen.service` chi tiết lô                                               | gia vị dùng chung của mọi thực đơn của lô                          |
| `kitchen.repository.findBatchRoundInfo`                                     | phần dư theo mọi thực đơn của lô                                   |
| `warehouse.repository` / `stock-alerts`, `menu.repository.batchAssignments` | lượng lô chia theo suất dòng nối                                   |
| `material-allocation.service`                                               | nguồn chia theo thực đơn; công thức dự phòng theo thực đơn của lớp |
| `blockchain-proof`                                                          | payload v2 có `menus` khi lô phục vụ nhiều thực đơn                |

## Kiểm thử

Test unit với fake DB: lập lô hai thực đơn (TC1–TC5), Đợt 2 (TC6–TC7), phân bổ giới hạn theo khối (TC8), lô cũ một thực đơn (TC9), payload blockchain.

## Constitution Check

Truy vấn Prisma trong repository; không đổi schema/migration, API, quyền. Không seed/reset/`db push`.

## Rủi ro

- Làm tròn suất dòng nối (2 chữ số): chia theo ma trận để tổng theo lô và theo thực đơn khớp.
- Lô cũ một thực đơn: mọi đường đọc rơi về một dòng nối như PR 1.
