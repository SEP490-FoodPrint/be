# Spec: Lõi kiểm chứng blockchain dùng chung

## Bối cảnh

Hiện mỗi nơi tự định nghĩa "đã kiểm chứng" theo cách riêng: `POST …/verify`, trang chuỗi bằng chứng và `lookup` dùng ba đoạn logic khác nhau. Cột `verification_status` trong DB chỉ có 4 giá trị (`NOT_VERIFIED | VERIFIED | MISMATCH | FAILED`), không phân biệt được "RPC chết" với "dữ liệu bị sửa" — hai việc có ý nghĩa pháp lý hoàn toàn khác nhau.

Đợt 1 giải quyết phần kiểm chứng **dữ liệu của một bằng chứng**. Kiểm chứng liên kết và tổng hợp 4 chiều cho cả chuỗi thuộc đợt 2.

## Vấn đề phải sửa

### V1 — So sai đối tượng (dừng sớm)

`verifyRow` hiện so theo thứ tự:

1. `onChainHash === null` → MISMATCH
2. `onChainHash ≠ dataHash` (bản sao trong DB) → **MISMATCH, dừng tại đây**
3. `recomputed ≠ onChainHash` → MISMATCH
4. còn lại → VERIFIED

Bước 2 là lỗi. Nếu ai đó sửa **bản sao hash trong DB** mà không sửa dữ liệu nghiệp vụ, hệ thống báo MISMATCH — tức là tố cáo dữ liệu bị sửa, trong khi dữ liệu còn nguyên. Ngược lại nếu kẻ tấn công sửa cả dữ liệu lẫn bản sao hash cho khớp nhau, bước 2 vẫn so bản sao với chain nên vẫn phát hiện được — nhưng thông điệp trả về sai bản chất.

Blockchain là nguồn đáng tin duy nhất. Phải so **hash dựng lại từ dữ liệu hiện tại** với **hash trên chain**, không bao giờ so với bản sao trong DB. Bản sao lệch là một phát hiện riêng (`storedHashDiverged`), không phải kết luận dữ liệu bị sửa.

### V2 — Không kiểm giao dịch neo

`verifyRow` chỉ đọc `getHash(recordId)`. Nếu `transaction_hash` lưu trong DB bị đổi sang một giao dịch khác (giao dịch thật, đã mined, nhưng ghi bản ghi khác hoặc gửi tới hợp đồng khác), `verifyRow` vẫn trả VERIFIED vì hash trong contract vẫn đúng. Đường dẫn explorer khi đó dẫn người xem tới một giao dịch không liên quan.

`chain.lookup(txHash)` đã có sẵn (do BC-01 thêm) và trả về `toContract` + log `HashConfirmed` đã decode. Phải dùng nó.

### V3 — Lỗi hạ tầng bị đọc thành vi phạm

Khi RPC không kết nối được, outcome hiện tại là `FAILED` với câu "Không kết nối được blockchain" — đúng, nhưng `FAILED` cũng được dùng cho "không tải được tài liệu để đối chiếu". Phía đọc không tách được hai nhóm, và không có giá trị nào nói "chưa kiểm chứng được" một cách rõ ràng.

## Giải pháp

### 7 giá trị `DataResult` trong phản hồi API

| Giá trị         | Nghĩa                                                                     | Lưu vào DB |
| --------------- | ------------------------------------------------------------------------- | ---------- |
| `MATCH`         | Dữ liệu khớp bản ghi trên chain                                           | `VERIFIED` |
| `MISMATCH`      | Dữ liệu hiện tại khác dữ liệu đã neo                                      | `MISMATCH` |
| `INVALID_PROOF` | Bằng chứng trên chain không hợp lệ (không có bản ghi, hoặc giao dịch sai) | `MISMATCH` |
| `UNVERIFIABLE`  | Chưa kiểm chứng được (RPC chết, không dựng lại được dữ liệu)              | `FAILED`   |
| `PENDING`       | Đang chờ ghi lên chain                                                    | không lưu  |
| `MISSING_PROOF` | Thiếu bằng chứng cho công đoạn                                            | không lưu  |
| `NOT_ANCHORED`  | Công đoạn chưa tới mốc niêm phong                                         | không lưu  |

Ba giá trị cuối mô tả **sự thiếu vắng** một bằng chứng dùng được, nên không có dòng nào để ghi và không lưu gì.

### Thứ tự phân loại (`classifyData`)

1. `chainUnreachable` → `UNVERIFIABLE`
2. không dựng lại được dữ liệu → `UNVERIFIABLE`
3. không có bản ghi trên chain → `INVALID_PROOF`
4. giao dịch neo sai (`MISSING` / `WRONG_CONTRACT` / `WRONG_RECORD`) → `INVALID_PROOF`
5. `recomputed ≠ onChain` → `MISMATCH` kèm danh sách trường đã đổi
6. còn lại → `MATCH`, kèm `storedHashDiverged` nếu bản sao trong DB lệch

Thứ tự này là toàn bộ nội dung của V1 và V2: bước 5 so với chain chứ không so với DB, và bước 4 chặn trước bước 5.

### `basis`: đối chiếu trên dữ liệu sống hay trên ảnh chụp

Với hồ sơ đăng ký đã nộp lại, `rebuild` chỉ có thể băm lại ảnh chụp đã lưu, không có dữ liệu sống để dựng. Một lượt kiểm chứng như vậy chứng minh ít hơn, nên phải nói rõ là `SNAPSHOT` thay vì `LIVE_DATA`.

## Tiêu chí nghiệm thu

- **TC1** Bản sao hash trong DB bị sửa, dữ liệu nghiệp vụ còn nguyên → `MATCH`, `storedHashDiverged = true`, DB ghi `VERIFIED`, câu trả về nói rõ là bản sao bị sửa chứ không phải dữ liệu.
- **TC2** Dữ liệu nghiệp vụ bị sửa → `MISMATCH`, câu trả về liệt kê tên trường đã đổi.
- **TC3** RPC không kết nối được → `UNVERIFIABLE`, DB ghi `FAILED`, **không** phải `MISMATCH`.
- **TC4** Contract không có bản ghi cho `recordId` → `INVALID_PROOF`.
- **TC5** `transaction_hash` trỏ tới giao dịch gửi hợp đồng khác → `INVALID_PROOF`, dù hash trong contract vẫn khớp.
- **TC6** `transaction_hash` trỏ tới giao dịch ghi bản ghi khác → `INVALID_PROOF`.
- **TC7** Giao dịch chưa mined → `PENDING` ở mức giao dịch, không kết luận dữ liệu sai.
- **TC8** Một bằng chứng nguồn dùng cho nhiều mẻ chỉ đọc chain một lần trong cùng lượt (`ChainReadCache`).
- **TC9** `worstDataResult` lấy giá trị nặng nhất; `MISMATCH` và `INVALID_PROOF` nặng hơn `MISSING_PROOF`, nặng hơn `UNVERIFIABLE`, nặng hơn `PENDING`, nặng hơn `NOT_ANCHORED`, nặng hơn `MATCH`.
- **TC10** Tài liệu hồ sơ lệch làm `verificationStatus` thành `MISMATCH` thì `dataResult` cũng phải thành `MISMATCH`, không được để hai giá trị nói ngược nhau.

## Ngoài phạm vi đợt này

- Kiểm chứng liên kết đọc từ chain, so tập quan hệ (`MISSING_LINK` / `EXTRA_LINK`).
- Tổng hợp 4 chiều cho cả chuỗi (`dataIntegrity` / `linkIntegrity` / `coverage` / `corrections`) và `chainResult`.
- `lookup` và `publicView` chuyển sang dùng lõi chung.

## Hạn chế đã biết (không sửa ở đây)

- `recordId = keccak256("foodprint:blockchain_proofs:" + proofId)` gắn với id hàng trong DB, không gắn với nội dung nghiệp vụ. Nếu hàng bị xoá và tạo lại với id mới thì bằng chứng cũ thành mồ côi. Thiết kế lại `recordId` là việc riêng (BC-01 R3/B1).
- Chưa cảnh báo khi thời điểm neo lệch xa thời điểm nghiệp vụ (block time). Ghi vào phần rủi ro còn lại.

---

# Đợt 2a — Tổng hợp chuỗi

## Vấn đề

`BlockchainProofChainResponseDTO` hiện chỉ có một cờ `intact`. Cờ đó gộp ba thứ khác nhau vào một giá trị boolean: liên kết có đứt hay không, bằng chứng có khớp hay không, và chuỗi có đủ công đoạn hay không. Hệ quả:

- Một chuỗi thiếu công đoạn (mẫu chưa neo) và một chuỗi bị sửa dữ liệu đều ra `intact = false`. Người đọc không biết nên đi kiểm tra hay chỉ cần chờ.
- Gọi API không kèm `verify=true` trả `intact = true` dù chưa đọc blockchain lần nào.

## Giải pháp

Bốn chiều tách riêng, gộp lại thành một `chainResult`.

| Chiều           | Nội dung                                                                                       |
| --------------- | ---------------------------------------------------------------------------------------------- |
| `dataIntegrity` | đếm theo `MATCH` / `MISMATCH` / `INVALID_PROOF` / `UNVERIFIABLE` / `PENDING` / `MISSING_PROOF` |
| `linkIntegrity` | đếm liên kết `ok` / `broken` / `notLinked`                                                     |
| `coverage`      | số bằng chứng, số đã neo, danh sách công đoạn đang chờ và công đoạn thiếu                      |
| `corrections`   | bản ghi có phiên bản > 1                                                                       |

| `chainResult`         | Khi nào                                                                                 |
| --------------------- | --------------------------------------------------------------------------------------- |
| `INTEGRITY_VIOLATION` | có `MISMATCH`, `INVALID_PROOF`, hoặc liên kết đứt                                       |
| `UNVERIFIABLE`        | không vi phạm, và không có công đoạn nào `MATCH` (chưa kiểm trực tiếp, hoặc chuỗi rỗng) |
| `PARTIALLY_VERIFIED`  | không vi phạm, có phần đã khớp, còn phần chưa kiểm được                                 |
| `VERIFIED`            | mọi công đoạn `MATCH` và mọi liên kết `MATCH`                                           |

Phiên bản điều chỉnh được nêu ra nhưng **không** hạ trạng thái chuỗi: điều chỉnh là việc hợp lệ, không phải vi phạm.

## Khác với kế hoạch BC-03 mục 5.5: `intact` giữ nguyên

Kế hoạch đề nghị tính lại `intact = (chainResult === "VERIFIED")`. Tôi **không** làm vậy, và đây là một sai lệch có ý thức.

Lý do: giao diện hiện tại đọc `intact`, và `intact` hiện là `true` cho lượt gọi không kèm `verify=true`. Tính lại sẽ làm mọi màn hình không bấm "Kiểm chứng" mất trạng thái xanh — một thay đổi hành vi thấy được, trong khi `chainResult` chưa được giao diện nào đọc. Thứ tự an toàn là: thêm `chainResult` trước, giao diện chuyển sang dùng nó ở BC-05 đợt 2, rồi mới bỏ `intact`.

Hệ quả phải ghi nhận: trong giai đoạn chuyển tiếp, một lượt gọi không `verify=true` trả `intact = true` cùng với `chainResult = UNVERIFIABLE`. Hai giá trị **nói khác nhau một cách có chủ ý**; `chainResult` là giá trị đúng.

## Route công khai

- `corrections[].recordId` thành `null` — đếm được số lần điều chỉnh mà không lộ id nội bộ.
- `verification.changedFields` của từng node thành `[]`, và câu lý do có liệt kê tên cột được thay bằng câu chung (`publicVerification`). Hash, kết quả và trạng thái giao dịch vẫn giữ: chúng đã công khai trên blockchain.

## Tiêu chí nghiệm thu

- **TC11** Chuỗi rỗng → `UNVERIFIABLE`, không bao giờ `VERIFIED`.
- **TC12** Một công đoạn lệch → `INTEGRITY_VIOLATION`; liên kết đứt cũng vậy, và câu trả về nói rõ là do liên kết.
- **TC13** Chưa kiểm trực tiếp → `UNVERIFIABLE`. Thiếu công đoạn → `PARTIALLY_VERIFIED`, không phải vi phạm.
- **TC14** Phiên bản điều chỉnh được liệt kê, chuỗi vẫn `VERIFIED`.
- **TC15** Route công khai không trả `recordId` trong `corrections`, không trả tên cột đã đổi.

---

# Đợt 2b — Kiểm chứng liên kết

## Vấn đề

### V4 — Lỗi V1 lặp lại ở tầng liên kết

`linkChecks` so hash mà bản ghi đích đã Include với `source.dataHash` — **bản sao hash của nguồn trong cơ sở dữ liệu**. Đây đúng là lỗi V1, chỉ ở một tầng cao hơn:

- Nếu bản sao hash của nguồn bị sửa, một liên kết hợp lệ đọc thành `MISMATCH`.
- Nghiêm trọng hơn: nếu cả hash Include **và** bản sao hash của nguồn bị sửa cho trùng nhau, liên kết đọc thành `MATCH` trong khi blockchain nói khác. Hai bản sao tự khẳng định lẫn nhau, không ai hỏi contract.

### V5 — Không kiểm bằng chứng nguồn có thuộc đúng bản ghi

`sourceOf` khi gặp `...ProofId` thì tìm đúng hàng theo id, nhưng **không** kiểm hàng đó có thuộc bản ghi nguồn kỳ vọng hay không. Một proof id trỏ sang bằng chứng của một bản ghi khác vẫn qua được, miễn hash trùng.

### V6 — Một giá trị boolean cho nhiều tình huống khác nhau

`status` chỉ có `MATCH` / `MISMATCH` / `NOT_LINKED`. "Nguồn chưa neo lên chain" và "hash Include khác hash trên chain" đều không phân biệt được, dù một cái là chờ và một cái là vi phạm.

## Giải pháp

`classifyLink` trả bảy giá trị:

| `result`         | Nghĩa                                                    | Có phải vi phạm |
| ---------------- | -------------------------------------------------------- | --------------- |
| `MATCH`          | Hash Include khớp hash của nguồn **trên contract**       | không           |
| `MISMATCH`       | Hash Include khác hash của nguồn trên contract           | **có**          |
| `WRONG_SOURCE`   | Tham chiếu trỏ tới bằng chứng của bản ghi khác           | **có**          |
| `SOURCE_MISSING` | Không tìm thấy bằng chứng nguồn, hoặc ghi nguồn thất bại | không           |
| `SOURCE_PENDING` | Bằng chứng nguồn chưa lên chain                          | không           |
| `NOT_LINKED`     | Tham chiếu rỗng (bản ghi có trước khi có liên kết)       | không           |
| `UNVERIFIABLE`   | Chưa kiểm chứng được liên kết                            | không           |

Thứ tự: tham chiếu rỗng → không tìm thấy nguồn → sai bản ghi nguồn → nguồn chưa neo → không đọc được chain → contract không có bản ghi nguồn → so hash.

### Nguồn báo đã neo nhưng contract không có bản ghi → `UNVERIFIABLE`, không phải vi phạm

Đây là một quyết định cần nói rõ. Trường hợp đó **là** một vấn đề toàn vẹn, nhưng nó là vấn đề của **chính bằng chứng nguồn**, và kiểm chứng dữ liệu của nguồn đã báo `INVALID_PROOF` cho nó. Đếm thêm một lần ở tầng liên kết sẽ làm báo cáo nói thành hai lỗi khác nhau trong khi chỉ có một. Chuỗi vẫn ra `INTEGRITY_VIOLATION` nhờ phía dữ liệu.

### `supersededBy`

Nếu bản ghi nguồn có phiên bản mới hơn phiên bản được pin, liên kết **vẫn hợp lệ** và trả thêm `{ proofId, version }`. Pin một phiên bản cũ là đúng — bản ghi đích đã neo vào dữ liệu nguồn ở thời điểm đó — và điều chỉnh không phải vi phạm.

### Giữ `status` và `sourceState`

Hai trường cũ giữ nguyên nghĩa để giao diện hiện tại không vỡ; `result` là giá trị nên đọc. Hệ quả có thể thấy: một nguồn chưa neo cho `status = "MATCH"` (hash trùng bản sao trong DB) cùng với `result = "SOURCE_PENDING"` (chưa chứng minh được gì). Hai giá trị nói khác nhau có chủ ý, như `intact` và `chainResult` ở đợt 2a.

## Tiêu chí nghiệm thu

- **TC16** Hash Include được so với hash của nguồn trên contract; khác nhau → `MISMATCH`.
- **TC17** Proof id trỏ sang bằng chứng của bản ghi khác → `WRONG_SOURCE`, tính là vi phạm.
- **TC18** Nguồn chưa neo → `SOURCE_PENDING`; ghi nguồn thất bại hoặc không tìm thấy → `SOURCE_MISSING`; tham chiếu rỗng → `NOT_LINKED`. Không trường hợp nào là vi phạm.
- **TC19** Không đọc được chain → `UNVERIFIABLE`. Contract không có bản ghi nguồn → `UNVERIFIABLE`, không phải vi phạm.
- **TC20** `summariseChain` đọc `result`; `VERIFIED` đòi `linkIntegrity.unverifiable === 0`.
- **TC21** Ở tầng service: contract giữ hash nguồn khác trong khi hai bản sao trong DB vẫn trùng nhau → liên kết `MISMATCH` và chuỗi `INTEGRITY_VIOLATION`. Đây là tình huống mà cách so cũ không thể phát hiện.
- **TC22** Lượt không `verify=true`: mọi liên kết có `live = false` và `sourceOnChainHash = null`.

## Một test cũ đổi kỳ vọng

`"links pin the referenced source version and report its state"` kiểm một liên kết tới nguồn **chưa neo** và kỳ vọng `MATCH`. Giá trị `status` của nó vẫn là `MATCH`, nhưng `result` là `SOURCE_PENDING`: hash chỉ trùng bản sao trong cơ sở dữ liệu, chưa có gì trên chain để đối chiếu. Chính comment trong test cũ đã nói điều này ("an unanchored source reads MATCH but its state says PENDING, never on-chain") — nay nó thành một giá trị đọc được thay vì một ghi chú.

## Hoàn tất ở đợt 2c

So tập quan hệ và `lookup` dùng lõi chung — xem phần dưới.

---

# Đợt 2c — So tập quan hệ và một lõi cho mọi đường

## V7 — Đi theo từng tham chiếu không thấy được quan hệ bị thêm

`linkChecks` kiểm từng tham chiếu có trong snapshot. Nếu một lô được **thêm vào mẻ sau khi neo**, mọi tham chiếu đang có vẫn nguyên vẹn và vẫn khớp; chỉ có **tập** là thiếu. Không có kiểm nào nhìn vào tập.

`compareRelationSet` so tập quan hệ snapshot đã neo với tập trong dữ liệu nghiệp vụ hiện tại:

- có trong nghiệp vụ, không có trong bằng chứng → `MISSING_LINK`
- có trong bằng chứng, không còn trong nghiệp vụ → `EXTRA_LINK`

Áp dụng cho (mẻ → lô) và (bữa → mẻ). Repository trả thêm `batchLots` vì `lotDeliveries` làm phẳng quan hệ và mất thông tin lô thuộc mẻ nào.

### Phần này chẩn đoán, không phát hiện thêm

Phải nói rõ để không ai hiểu sai giá trị của nó. Một tập quan hệ bị đổi cũng làm payload dựng lại khác đi, nên bản ghi đó **đã** là `MISMATCH` ở kiểm chứng dữ liệu. `MISSING_LINK` / `EXTRA_LINK` không phát hiện thêm trường hợp nào mà kiểm chứng dữ liệu bỏ sót.

Giá trị của nó là **nói ra cái gì đã đổi**: "lô X được thêm vào mẻ sau khi neo" là thứ người ta hành động được, còn "hash không khớp" thì không. Hai giá trị này sẽ xuất hiện cùng lúc với một `MISMATCH` ở cùng node — đó là điều bình thường, không phải hai lỗi khác nhau.

### Tập chưa đọc khác tập rỗng

`actual: null` (chưa đọc được quan hệ nghiệp vụ) trả về rỗng — im lặng. Nếu coi `null` như tập rỗng thì mọi quan hệ đã neo sẽ thành `EXTRA_LINK`, tức là báo một loạt vi phạm chỉ vì không đọc được dữ liệu. Trường hợp này có thật: nhánh `gradeChain` dựng subjects thủ công khi không tìm thấy allocation.

## V8 — `lookup` không có kiểm nào dựng lại dữ liệu

Ba `checks` của `lookup` đều so các bản sao **bên trong hệ thống**:

| check         | So gì                                           |
| ------------- | ----------------------------------------------- |
| `snapshot`    | hash của snapshot đã lưu với `data_hash` đã lưu |
| `chain`       | hash trên contract với `data_hash` **đã lưu**   |
| `transaction` | log giao dịch với `data_hash` **đã lưu**        |

Không có kiểm nào dựng lại dữ liệu nghiệp vụ hiện tại. Nghĩa là `lookup` không thể phát hiện dữ liệu bị sửa sau khi neo — đúng việc mà người tra cứu một mã giao dịch muốn biết.

`dataVerificationOf` tách ra khỏi `verifyRow` thành đường chung, không ghi và không ném lỗi, rồi `lookup` gọi nó. Ba `checks` cũ giữ nguyên; `verification` là trường nên đọc.

`lookup` vẫn chỉ đọc: `dataVerificationOf` không ghi gì, nên tra cứu một bằng chứng không làm thay đổi kết quả kiểm chứng đã lưu của nó.

## Tiêu chí nghiệm thu

- **TC23** Lô thêm vào mẻ sau khi neo → `MISSING_LINK`; lô không còn trong nghiệp vụ → `EXTRA_LINK`; hai tập trùng → không báo gì.
- **TC24** `actual: null` → im lặng. Tập nghiệp vụ **rỗng** thì vẫn báo `EXTRA_LINK` — rỗng khác với chưa đọc.
- **TC25** Lệch tập quan hệ đưa chuỗi về `INTEGRITY_VIOLATION`.
- **TC26** `lookup` trả `verification` từ lõi chung; dữ liệu bị sửa sau khi neo → `MISMATCH` kèm tên trường, dù ba `checks` cũ vẫn `PASS`.
- **TC27** `lookup` không ghi gì: `verification_status` của hàng giữ nguyên `NOT_VERIFIED`.
- **TC28** `lookup` một bằng chứng chưa neo → `PENDING`, `live = false`, không phải `MISMATCH`.

## Test fake phải sửa

Ba fake `chainSubjects` trong `tests/blockchain-proof.test.ts` thiếu `batchLots`. Type đã bắt buộc trường này nên tôi bổ sung vào fake chứ không nới code sản phẩm — fake phải mô tả đúng cái nó thay thế.
