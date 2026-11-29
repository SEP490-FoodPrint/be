# Feature Specification: Khóa sửa dữ liệu sau khi niêm phong blockchain

**Feature Branch**: `feat/sealed-record-lock`

**Created**: 2026-11-30

**Status**: Draft — chờ nhóm duyệt

**Input**: Quyết định của nhóm (30/11/2026): bước nghiệp vụ nào đã niêm phong blockchain thì dữ liệu của bước đó không được sửa nữa, giao diện khóa ô nhập. Vì dữ liệu không sửa được, bỏ bước "Kiểm tra toàn vẹn" (đối chiếu hash) trên giao diện truy xuất. Smart contract `FoodPrintHashRegistry` giữ nguyên.

## Bối cảnh

`specs/unified-blockchain-proofs` niêm phong 6 loại bước nghiệp vụ vào bảng `blockchain_proofs`, sau đó gửi hash lên contract. Contract chỉ cho ghi mỗi `recordId` một lần (`AlreadyConfirmed`), nên phần trên chain vốn đã bất biến.

Phần dữ liệu gốc trong DB chưa có quy tắc chung "đã niêm phong thì không sửa":

- Phần lớn đường ghi đã bị máy trạng thái chặn sẵn. Ví dụ: phân bổ chỉ ghi khi suất ăn còn `ALLOCATED`; nhận lô chỉ khi lô `BLOCKED`; mẫu lưu ghi lại khác dữ liệu cũ thì trả 409; bổ sung lượng mẫu của NCC chỉ khi phiếu ở `TOP_UP_PENDING`, tức trước lúc xác nhận giao. Nhưng các quy tắc này nằm rải rác, không ghi rõ là để bảo vệ niêm phong, và API mới sau này có thể bỏ sót.
- API chi tiết không cho FE biết bản ghi đã niêm phong hay chưa. FE không có căn cứ để khóa ô nhập hay hiện nhãn "Đã niêm phong".
- Trang truy xuất (`specs/traceability-chain-view`) có nút "Kiểm tra toàn vẹn" và các trạng thái "nguyên vẹn / phát hiện thay đổi". Với quyết định mới, các trạng thái này không còn cần trên giao diện.

### Thời điểm niêm phong (giữ nguyên theo `unified-blockchain-proofs`)

| Bước                                        | Thời điểm khóa                                                              | Dữ liệu bị khóa (đúng các trường có trong payload)                                                                                   |
| ------------------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Khai báo giao hàng (`DELIVERY_DECLARATION`) | NCC xác nhận giao (phiếu sang `IN_TRANSIT`)                                 | Giờ dự kiến tới, biển số xe; mặt hàng: số lượng, đơn vị; lô: mã lô, NSX, HSD, số lượng, cơ sở nguồn                                  |
| Kiểm nhận (`DELIVERY_INSPECTION`)           | Hoàn thành kiểm nhận (chấp nhận hoặc từ chối)                               | Kết quả, giờ tới, giờ nhận, người nhận, biển số; các phiếu duyệt (vai trò, quyết định, lý do, ảnh); số lượng thực nhận; thông tin lô |
| Mẻ nấu (`COOKING_BATCH`)                    | Mẻ chuyển `COMPLETED`                                                       | Món, số suất kế hoạch, lô và lượng dùng, giờ hoàn thành, người hoàn thành                                                            |
| Mẫu lưu (`RETAINED_SAMPLE`)                 | Ghi mẫu (`STORED`); hủy mẫu (`DISPOSED`)                                    | Lượng, đơn vị, tủ và vị trí, giờ lấy mẫu, ảnh; sau khi hủy: thêm giờ hủy, ghi chú hủy                                                |
| Phát suất (`MEAL_DISTRIBUTED`)              | Xác nhận phân phối trong ngày                                               | Các suất đã phát, số suất, phân bổ theo mẻ                                                                                           |
| Hồ sơ đăng ký (`REGISTRATION`)              | Ngoài phạm vi: luồng đăng ký đã chủ ý tạo phiên bản mới cho mỗi lần nộp lại | —                                                                                                                                    |

Trường **không** có trong payload vẫn đổi được theo nghiệp vụ, ví dụ tồn kho còn lại (`available_quantity`) và trạng thái lô do tiêu hao, hay ghi chú nội bộ không băm.

## Clarifications

### Session 2026-11-30

- **Khóa từ lúc nào?** Từ thời điểm của bước nghiệp vụ, tức là cùng transaction tạo bằng chứng `PREPARED`, **không đợi** giao dịch `CONFIRMED`. Hash đã được tính lúc đó. Nếu cho sửa trong lúc chờ gửi hoặc gửi lỗi thì hash trên chain sẽ không còn khớp với dữ liệu. Gửi lại vẫn dùng đúng hash cũ.
- **Blockchain tắt thì sao?** Khóa vẫn áp dụng theo mốc nghiệp vụ. Hành vi của hệ thống không phụ thuộc vào việc có bằng chứng hay không; chỉ nhãn trên giao diện khác ("Đã chốt" thay cho "Đã niêm phong").
- **Khóa ở đâu?** Ở **backend**: mọi API ghi lên dữ liệu đã khóa trả 409. Giao diện khóa ô nhập dựa trên cờ `sealed` do API trả về. Khóa chỉ ở giao diện là không đủ vì vẫn gọi API trực tiếp được.
- **Nhập sai sau khi đã khóa?** Không có chức năng sửa hay đính chính trong spec này. Sai sót xử lý bằng các luồng nghiệp vụ đã có: từ chối phiếu và NCC giao phiếu thay thế (`replaces_delivery_id`); hủy suất trước khi phát; hủy mẫu lưu (tạo bằng chứng `DISPOSED`). Chức năng "bản đính chính" (bản ghi mới có niêm phong riêng, trỏ về bản cũ) để spec sau nếu nhóm thấy cần.
- **Kiểm tra toàn vẹn**: bỏ khỏi **giao diện** (trang trường và trang công khai). API `verify=true` và `POST …/verify` ở backend **giữ nguyên**, không xóa, để không vỡ client và để dùng khi cần chứng minh với hội đồng hoặc ATTP. Spec này không đổi contract, bảng hay cách tạo bằng chứng.

## Phạm vi

- Trong phạm vi:
  - Quy tắc khóa chung ở backend.
  - Rà toàn bộ đường ghi lên các bảng ở bảng trên.
  - Cờ `sealed` trong các API chi tiết.
  - Bỏ kiểm tra toàn vẹn trên trang truy xuất.
  - Hướng dẫn khóa ô nhập cho FE các màn hình liên quan.
- Ngoài phạm vi:
  - Đổi smart contract.
  - Migration hoặc trigger DB chặn UPDATE.
  - Chức năng đính chính.
  - Hồ sơ đăng ký.
  - Xóa API verify ở backend.

### Thay thế spec cũ

- `specs/traceability-chain-view`:
  - FR-10 và FR-11 về trạng thái "nguyên vẹn / phát hiện thay đổi" và nút kiểm tra bị thay bằng FR-007 của spec này.
  - Tiêu chí nghiệm thu "Sửa biển số xe sau niêm phong → phát hiện thay đổi" thay bằng "Không sửa được biển số xe sau khi NCC xác nhận giao (409)".

## User Scenarios & Testing _(mandatory)_

### User Story 1 - Không sửa được dữ liệu đã niêm phong (Priority: P1)

NCC đã xác nhận giao, bếp đã hoàn thành mẻ nấu, nhân viên đã lưu mẫu. Sau các mốc này, không ai sửa được dữ liệu của bước đó, kể cả khi gọi thẳng API.

**Why this priority**: Đây là bảo đảm cốt lõi thay cho bước kiểm tra toàn vẹn. Thiếu bảo đảm này thì niêm phong không còn ý nghĩa.

**Independent Test**: Với mỗi loại bước, đưa bản ghi tới mốc niêm phong, rồi gọi mọi API ghi có thể chạm vào các trường bị khóa. Tất cả phải trả 409, và dữ liệu trong DB không đổi.

**Acceptance Scenarios**:

1. **Given** phiếu giao đã `IN_TRANSIT`, **When** NCC gửi lại xác nhận giao với biển số khác, **Then** 409 "Dữ liệu đã niêm phong, không thể sửa"; biển số trong DB không đổi.
2. **Given** phiếu đã hoàn thành kiểm nhận, **When** có người gọi API ghi phiếu duyệt hoặc số lượng thực nhận, **Then** 409.
3. **Given** mẻ nấu `COMPLETED`, **When** có người gọi API đổi lô, lượng dùng, món, hoặc xóa mẻ, **Then** 409.
4. **Given** mẫu lưu đã ghi, **When** ghi lại với lượng, tủ hoặc ảnh khác, **Then** 409. Hủy mẫu vẫn làm được một lần. Sau khi hủy, mọi thao tác ghi đều 409.
5. **Given** suất ăn đã phát, **When** gọi API phân bổ lại, **Then** 409.
6. **Given** gửi giao dịch lỗi (`FAILED`), **When** sửa dữ liệu, **Then** vẫn 409. Gửi lại vẫn dùng hash cũ.
7. **Given** gọi lại đúng yêu cầu cũ với dữ liệu y hệt (replay hoặc idempotent), **Then** hành vi như hiện tại (trả kết quả cũ, không lỗi).

---

### User Story 2 - Giao diện khóa ô nhập (Priority: P1)

Nhân viên mở chi tiết phiếu giao, mẻ nấu hoặc mẫu lưu đã niêm phong. Các ô nhập ở chế độ chỉ đọc, các nút sửa và xóa bị ẩn, và có nhãn "Đã niêm phong" kèm mã giao dịch.

**Why this priority**: Người dùng cần biết ngay vì sao không sửa được, thay vì bấm lưu rồi mới nhận lỗi.

**Independent Test**: Mở chi tiết các bản ghi trước và sau mốc niêm phong. Trước mốc thì sửa được. Sau mốc thì chỉ xem, và nhãn hiện đúng trạng thái gửi.

**Acceptance Scenarios**:

1. **Given** API chi tiết trả `seal.sealed = true`, **Then** mọi ô của các trường bị khóa ở chế độ chỉ đọc; nút "Sửa", "Xóa", "Lưu" của phần đó bị ẩn.
2. **Given** `seal.transactionStatus = CONFIRMED`, **Then** nhãn "Đã niêm phong" kèm mã giao dịch rút gọn, có link Etherscan và nút sao chép.
3. **Given** `PREPARED`, `SUBMITTED` hoặc `FAILED`, **Then** nhãn "Đã chốt — đang ghi lên blockchain" (hoặc "ghi chưa thành công"), ô nhập vẫn khóa.
4. **Given** blockchain tắt (`seal.sealed = true`, không có bằng chứng), **Then** nhãn "Đã chốt", ô nhập khóa.

---

### User Story 3 - Trang truy xuất không còn kiểm tra toàn vẹn (Priority: P2)

BGH và phụ huynh xem hành trình bữa ăn. Mỗi bước chỉ hiện đã ghi lên blockchain hay chưa, kèm mã giao dịch. Không còn nút "Kiểm tra toàn vẹn", không còn nhãn "nguyên vẹn / phát hiện thay đổi".

**Why this priority**: Đơn giản hóa giao diện sau khi đã có bảo đảm ở US1.

**Independent Test**: Mở trang truy xuất nội bộ và công khai. Không có nút kiểm tra và không có lời gọi `verify=true`. Mỗi bước hiện đúng trạng thái gửi.

**Acceptance Scenarios**:

1. **Given** trang truy xuất nội bộ hoặc công khai, **Then** không có nút "Kiểm tra toàn vẹn"; FE không gọi API với `verify=true`.
2. **Given** một bước, **Then** nhãn là một trong các giá trị: "Đã ghi lên blockchain", "Đang ghi", "Ghi chưa thành công", "Chưa có bằng chứng". Khi đã ghi thì kèm mã giao dịch (link Etherscan, nút sao chép).
3. **Given** bước chưa có bằng chứng, **Then** vẫn hiện trên hành trình với nhãn "Chưa có bằng chứng" (giữ hành vi FR-2 của `traceability-chain-view`).

### Edge Cases

- Mốc niêm phong và lệnh sửa xảy ra đồng thời: lệnh sửa phải khóa dòng và đọc lại trạng thái trong cùng transaction. Nếu bản ghi đã qua mốc thì 409.
- Tiêu hao lô sau kiểm nhận (giảm `available_quantity`, đổi trạng thái `DEPLETED`/`EXPIRED`) **không** bị chặn vì không thuộc payload.
- Đổi tên tủ lưu mẫu (`sample_storage_units`) không bị chặn. Mẫu đã lưu giữ chuỗi vị trí đã chụp lúc niêm phong.
- Xóa mẻ nấu đã có bằng chứng vẫn bị chặn như hiện tại (`kitchen.service` đếm `blockchain_proofs`).
- Từ chối phiếu sau khi khai báo: kiểm nhận là bước niêm phong riêng, không phải sửa khai báo, nên được phép.

## Requirements _(mandatory)_

### Functional Requirements

- **FR-001**: Backend MUST có một quy tắc dùng chung xác định bản ghi đã khóa theo mốc nghiệp vụ ở bảng "Thời điểm niêm phong", độc lập với việc blockchain bật hay tắt.
- **FR-002**: Mọi API ghi có thể thay đổi trường bị khóa MUST kiểm tra quy tắc FR-001 trên dòng đã khóa (`FOR UPDATE` hoặc tương đương) trong cùng transaction, và trả 409 với thông điệp "Dữ liệu đã niêm phong, không thể sửa." khi bản ghi đã khóa. Các lời gọi replay hoặc idempotent với dữ liệu y hệt giữ hành vi hiện tại.
- **FR-003**: Kế hoạch (`plan.md`) MUST có bảng rà soát mọi đường ghi lên `deliveries`, `delivery_items`, `ingredient_lots` (chỉ các trường trong payload), `delivery_approvals`, `cooking_batches`, `cooking_batch_dishes`, `cooking_batch_lots`, `retained_food_samples`, `meal_allocations`, `meal_allocation_batches`. Mỗi đường ghi ghi rõ: đã bị trạng thái chặn sẵn, hoặc cần thêm kiểm tra FR-002. Mỗi đường ghi cần sửa phải có test.
- **FR-004**: Các API chi tiết MUST trả thêm `seal`:
  ```
  seal: {
    sealed: boolean,
    sealedAt: string | null,
    transactionStatus: "PREPARED" | "SUBMITTED" | "CONFIRMED" | "FAILED" | null,
    transactionHash: string | null,
    explorerUrl: string | null
  }
  ```
  Các API áp dụng: chi tiết phiếu giao phía trường và phía NCC (khai báo, kiểm nhận), chi tiết mẻ nấu, mẫu lưu, phân bổ suất ăn trong ngày. Phiếu giao có hai bước niêm phong nên trả `declarationSeal` và `inspectionSeal`. `transactionStatus = null` khi blockchain tắt.
- **FR-005**: Không có API nào được sửa hoặc xóa dòng `blockchain_proofs` ngoài các cột gửi giao dịch và xác minh như hiện tại.
- **FR-006**: FE các màn hình ở FR-004 MUST khóa ô nhập và ẩn nút sửa hoặc xóa của phần đã niêm phong theo `seal.sealed`, đồng thời hiện nhãn theo US2. Khi nhận 409 niêm phong, FE hiện thông báo và tải lại chi tiết.
- **FR-007**: Trang truy xuất nội bộ và công khai MUST bỏ nút "Kiểm tra toàn vẹn", không gọi `verify=true`, và hiện trạng thái từng bước theo US3, kèm mã giao dịch có link và nút sao chép.
- **FR-008**: API kiểm chứng ở backend (`verify=true`, `POST …/verify`) MUST giữ nguyên hành vi và quyền.

### Key Entities

Không có thực thể mới, không có migration.

- **BlockchainProof**: nguồn của `seal.transactionStatus`, `transactionHash`, `explorerUrl`.
- **Delivery, DeliveryItem, IngredientLot, DeliveryApproval, CookingBatch (+ dishes, lots), RetainedFoodSample, MealAllocation (+ batches)**: các bản ghi bị khóa theo mốc.

## Success Criteria _(mandatory)_

- **SC-001**: Với cả 5 loại bước, mọi API ghi lên trường bị khóa sau mốc niêm phong đều trả 409, và dữ liệu DB không đổi (test tự động cho từng đường ghi ở bảng FR-003).
- **SC-002**: Hash tính lại từ dữ liệu hiện tại luôn bằng `data_hash` đã niêm phong sau mọi thao tác hợp lệ trong bộ test (tiêu hao lô, hủy mẫu, từ chối phiếu).
- **SC-003**: Trên các màn hình ở FR-004, người dùng không thể bắt đầu sửa một phần đã niêm phong: không có ô nhập nào sửa được và không có nút sửa.
- **SC-004**: Trang truy xuất không còn nút kiểm tra và không phát sinh lời gọi `verify=true`.
- **SC-005**: `npm run validate`, `test:unit` và các nhóm `test:local` liên quan pass. Không có migration. Contract không đổi.

## Assumptions

- Màn hình NCC (khai báo giao) và bếp (mẻ nấu, mẫu lưu, phân bổ) do các thành viên phụ trách tương ứng cập nhật theo FR-006. Spec này chỉ định nghĩa hành vi chung và cờ `seal`.
- Chặn ở mức DB (trigger từ chối UPDATE trên cột đã băm) mạnh hơn nhưng cần migration lên `azure-dev`. Để làm sau nếu nhóm muốn chặn cả thao tác sửa trực tiếp trong DB.
- Không thêm quyền mới.
