# Tasks

## T1 — `publicProofDetail` — xong

Hàm mới, lọc theo trục "chi tiết bằng chứng". Chú thích nói rõ vì sao nó tách khỏi trục mã phiếu/mã mẻ.

## T2 — `publicView` dùng lại T1 — xong

Giữ nguyên hành vi cũ của `publicView`, cộng thêm phần lọc `links` mà trước đây nó thiếu.

## T3 — Hai đường không đăng nhập — xong

`publicGradeMealChain` và nhánh `showOperational` của `publicMealAllocationChain`.

## T4 — Test — xong

2 test trong `tests/blockchain-proof.test.ts` (tổng 56):

- Chuỗi của nhân viên **có** `sourceRecordId` / `sourceProofId` khác null; sau `publicProofDetail` thì không còn, `changedFields` rỗng, `corrections[].recordId` null, `lastError` null — và `chainResult` vẫn còn (P2).
- Mã phiếu giao sống sót qua `publicProofDetail` nhưng bị xoá bởi `publicView`, và `publicView` vẫn làm đủ việc của `publicProofDetail` (P3).

## T5 — Tài liệu — xong

`docs/AUTHORIZATION.md`: hai trục lọc và đường nào dùng hàm nào.
