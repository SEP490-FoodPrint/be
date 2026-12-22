# Plan: Trang truy xuất công khai hiện giá trị trước → sau

- `blockchain-proof.differences.ts`: `publicDifferences` chỉ đặt `field = null`, giữ `before`/`after`, không gộp dòng.
- `blockchain-proof.verification.ts`: cập nhật chú thích `publicVerification`; logic bỏ `changedFields`, câu lý do và `differencesSource` giữ nguyên.
- Test: sửa hai test trong `tests/blockchain-proof-differences.test.ts`.
