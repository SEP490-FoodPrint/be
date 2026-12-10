# Kế hoạch: khâu không có bằng chứng trên chuỗi truy xuất (BC-08, đợt B)

1. `blockchain-proof.verification`:
   - Thêm kiểu `ChainGap` và `GAP_MESSAGES`.
   - `summariseChain(nodes, gaps = [])`: đưa `gaps` vào `coverage`; chuỗi có khâu thiếu thì không thành `VERIFIED`; nêu câu riêng khi mọi khâu đều tắt.
2. `school-blockchain-policy`:
   - `ProofPolicyGate.stateAt(db, school, day)` trả `ON`, `OFF` hoặc `UNKNOWN`.
   - `repository.at` đọc thêm `effectiveFrom`.
3. `blockchain-proof.service`: hàm `coverageGaps` trong `buildChain`.
   - Lọc các khâu đã niêm phong trong `subjects.steps` mà không có dòng bằng chứng.
   - Tra chính sách theo ngày, mỗi ngày tra một lần.
4. Test:
   - `blockchain-proof-verification.test.ts`: kết quả chuỗi khi có khâu thiếu.
   - `blockchain-proof.test.ts`: phân loại theo ngày nghiệp vụ; khâu chưa niêm phong không bị tính.
   - `school-blockchain-policy.test.ts`: `stateAt`.
