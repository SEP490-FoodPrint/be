# Feature Specification: Niêm phong bản chụp đã mã hoá lên blockchain để khôi phục giá trị gốc

**Feature Branch**: `feat/blockchain-sealed-snapshot`

**Created**: 2026-12-20

**Status**: Đã chốt D1–D6 (20/12/2026)

**Input**: Chủ dự án hỏi: khi kẻ sửa DB sửa luôn cột `snapshot` thì trang truy xuất vẫn báo "Phát hiện sai lệch", nhưng không còn biết đổi gì (giá trị gốc bao nhiêu). Muốn hệ thống vẫn nêu được "15 kg → 16 kg" trong trường hợp này, bằng cách đưa bản chụp lên blockchain ở dạng mã hoá (phương án 1). Phương án kho lưu bất biến (WORM) không chọn vì buổi bảo vệ demo trên máy local.

## Bối cảnh

- Mỗi bằng chứng lưu ba thứ trong `blockchain_proofs`: `snapshot` (JSON đã băm), `data_hash` (bản sao mã băm), `transaction_hash`. Trên chain, `FoodPrintHashRegistry` chỉ giữ `recordId → dataHash`, ghi một lần.
- Kiểm chứng so mã băm dựng lại từ dữ liệu hiện tại với mã băm trên chain, không dùng `snapshot` để kết luận khớp/lệch (`specs/blockchain-verification`).
- `specs/verification-differences` FR-003: giá trị lúc niêm phong chỉ đưa ra khi mã băm của `snapshot` còn khớp chain. Nếu `snapshot` cũng bị sửa thì `differences` là `null`. Đây là khoảng trống spec này lấp.
- Lỗi đi kèm: dòng lý do `MISMATCH` ("Dữ liệu hiện tại khác dữ liệu đã neo lên blockchain: <trường>") tính `changedFields` từ `snapshot` **chưa được đối chiếu với chain** (`blockchain-proof.service.ts`, đoạn gọi `classifyData` trong `dataVerificationOf`). Kẻ sửa `snapshot` có thể khiến dòng lý do chỉ sai trường. Trạng thái vẫn đúng là lệch.
- Blockchain công khai: dữ liệu ghi lên là vĩnh viễn, ai cũng đọc được. Bản chụp chứa khối lượng nguyên liệu, mã người thao tác, nhà cung cấp, nên chỉ được đưa lên ở dạng mã hoá.

## Quyết định (đã chốt 20/12/2026)

- **D1. Hợp đồng riêng, không đổi `FoodPrintHashRegistry`.** Thêm hợp đồng `FoodPrintSnapshotVault`. Lý do: deploy lại registry làm mọi bằng chứng cũ trên Sepolia thành "hợp đồng khác với cấu hình" (UNVERIFIABLE). Vault chỉ nhận bản mã cho `recordId` đã có mã băm trên registry.
- **D2. Ghi hai giao dịch, bản mã ghi sau.** Ghi mã băm như hiện nay. Sau khi `CONFIRMED`, gửi thêm `seal(recordId, blob)` lên vault. Ghi bản mã lỗi không làm hỏng bằng chứng. Không đổi luồng kiểm tra giao dịch hiện có (`lookup`, `WRONG_CONTRACT`).
- **D3. Một khoá hệ thống.** AES-256-GCM, khoá trong `.env`, có `keyId` để đổi khoá về sau. Khoá mỗi trường (xoá bằng huỷ khoá, NĐ 13/2023) để ngoài phạm vi.
- **D4. Bản mã tự chứng thực.** Giải mã xong phải băm ra đúng mã băm trên registry mới được dùng. Bản mã sai khoá, hỏng, hoặc bị giả đều bị bỏ qua như khi không có bản mã.
- **D5. Niêm phong bù cho bằng chứng cũ.** Có script ghi bản mã cho bằng chứng `CONFIRMED` chưa có bản mã. Script chỉ ghi khi mã băm của `snapshot` hiện tại khớp chain, nên không niêm phong một bản đã bị sửa.
- **D6. Tắt khi chưa cấu hình.** Thiếu vault hoặc khoá thì hệ thống chạy y như hiện nay. Azure và Sepolia không đổi gì cho đến khi được cấp quyền deploy vault.

## Yêu cầu

- **FR-001 (hợp đồng, repo `blockchain`)**: `FoodPrintSnapshotVault` gồm:
  - `constructor(registry)`: lưu địa chỉ registry, người deploy là owner và writer;
  - `setWriter(address, bool)`: chỉ owner;
  - `seal(bytes32 recordId, bytes blob)`: chỉ writer; revert nếu `registry.getHash(recordId)` không có, nếu `recordId` đã được niêm phong, nếu `blob` rỗng hoặc dài quá 24 576 byte; lưu `sealedBlock[recordId] = block.number` và phát `SnapshotSealed(bytes32 indexed recordId, bytes blob)`;
  - `sealedBlock(bytes32) view`: 0 khi chưa niêm phong.
  - Mỗi `recordId` chỉ niêm phong một lần, không sửa, không xoá.
- **FR-002 (định dạng bản mã)**: `blob` = `0x01` (phiên bản) ‖ độ dài `keyId` (1 byte) ‖ `keyId` (ASCII) ‖ IV (12 byte) ‖ tag GCM (16 byte) ‖ bản mã. Bản rõ là `canonicalizeJson(snapshot)` dạng UTF-8, nén deflate trước khi mã hoá. `recordId` được đưa vào AAD để bản mã không chép được sang bản ghi khác.
- **FR-003 (cấu hình)**: Biến môi trường mới, ghi vào `.env.example`:
  - `BLOCKCHAIN_SNAPSHOT_VAULT_DEPLOYMENT_PATH`;
  - `BLOCKCHAIN_SNAPSHOT_KEY` (32 byte, base64);
  - `BLOCKCHAIN_SNAPSHOT_KEY_ID`;
  - `BLOCKCHAIN_SNAPSHOT_KEYS_OLD` (tuỳ chọn, `keyId:base64` cách nhau bởi dấu phẩy, chỉ để giải mã).

  Thiếu bất kỳ biến bắt buộc nào thì tính năng tắt (D6). Khoá sai độ dài thì tắt và ghi cảnh báo, không làm hỏng server.

- **FR-004 (niêm phong)**: Sau khi một bằng chứng chuyển `CONFIRMED` trong `anchorVersion`:
  - kiểm tra lại `hashPayload(snapshot) === dataHash`; không khớp thì không niêm phong;
  - mã hoá rồi gọi `seal`;
  - lỗi (RPC, revert, hết gas) chỉ ghi cảnh báo, không đổi `transactionStatus`.
  - `seal` revert vì đã niêm phong thì coi là xong.
- **FR-005 (đọc lại)**: `ProofChain` thêm `readSealed(recordId)`:
  - đọc `sealedBlock(recordId)`;
  - nếu khác 0, lấy log `SnapshotSealed` của đúng `recordId` trong đúng khối đó;
  - trả `blob` hoặc `null`.

  Khoá RPC chưa sẵn sàng hay vault chưa cấu hình đều trả `null`, không ném lỗi ra lượt kiểm chứng.

- **FR-006 (dùng khi kiểm chứng)**: Trong `differencesOf`, khi kết quả là `MISMATCH` và mã băm của `snapshot` **không** khớp chain:
  - gọi `readSealed`, giải mã, băm bản rõ;
  - chỉ khi bằng đúng mã băm trên chain mới dùng bản rõ làm "trước", và đặt `differencesSource: "SEALED"`;
  - mọi trường hợp khác giữ như hiện nay: `differences: null`.

  Khi `snapshot` còn khớp chain thì không đọc vault (`differencesSource: "SNAPSHOT"`).

- **FR-007 (bằng chứng cũ so bằng snapshot)**: Bằng chứng được kiểm theo `SNAPSHOT` (đã bị thay bằng điều chỉnh có duyệt, khai báo của chuyến đã điều chỉnh, đăng ký cũ) mà `snapshot` bị sửa thì vẫn là `MISMATCH`. Nếu có bản mã hợp lệ, `differences` so bản rõ từ chain với `snapshot` hiện tại để nêu đúng phần bị sửa.
- **FR-008 (dòng lý do)**: `changedFields` truyền vào `classifyData` lấy từ cùng nguồn "trước" đã được đối chiếu chain:
  - `snapshot` khớp chain: dùng `snapshot`;
  - không khớp nhưng có bản mã hợp lệ: dùng bản rõ;
  - không có gì đáng tin: danh sách rỗng, và lý do là "Dữ liệu hiện tại khác dữ liệu đã neo lên blockchain. Bản lưu gốc trong hệ thống cũng đã bị sửa, không xác định được nội dung thay đổi".

  Không bao giờ liệt kê trường từ một `snapshot` chưa đối chiếu.

- **FR-009 (công khai)**: `publicVerification` giữ nguyên quy tắc của `specs/verification-differences` FR-006: phụ huynh thấy phần bị sửa, không thấy giá trị, kể cả khi "trước" lấy từ bản mã. `differencesSource` có trong phản hồi nội bộ, không có trong phản hồi công khai.
- **FR-010 (niêm phong bù)**: Script `npm run blockchain:seal-backfill`:
  - duyệt bằng chứng `CONFIRMED` của mạng đang cấu hình;
  - bỏ qua bằng chứng đã có `sealedBlock`;
  - chỉ niêm phong khi `hashPayload(snapshot)` khớp mã băm trên chain;
  - in số đã niêm phong, đã có, bị bỏ qua vì lệch.

  Script từ chối chạy khi `BLOCKCHAIN_NETWORK` khác `localhost`, trừ khi có `--allow-remote`.

- **FR-011 (tra cứu bằng chứng)**: Màn tra cứu (`lookup`) thêm một dòng kiểm tra `sealed`:
  - `PASS`: có bản mã và giải mã khớp chain;
  - `FAIL`: có bản mã nhưng không khớp;
  - `SKIPPED`: chưa có bản mã, hoặc không kết nối được blockchain.

  Khi tính năng tắt thì không có dòng này, để màn tra cứu giữ nguyên như trước (D6).

## Ngoài phạm vi

- Không migration, không thêm cột DB: khối niêm phong đọc từ vault.
- Không deploy vault lên Sepolia, không đổi cấu hình Azure. Việc đó cần cấp quyền riêng.
- Không khoá theo từng trường, không xoá bằng huỷ khoá (D3).
- Không đổi `FoodPrintHashRegistry`, không đổi cách tính mã băm và payload.
- Giao diện FE chỉ thêm chú thích nguồn "Giá trị gốc khôi phục từ blockchain" khi `differencesSource = "SEALED"` (PR riêng ở `fe`).

## Rủi ro đã biết

- Lộ khoá là lộ mọi bản chụp đã niêm phong, vĩnh viễn. Khoá phải tách khỏi khoá ví ghi.
- Mất khoá thì không khôi phục được giá trị gốc, nhưng phát hiện sửa vẫn chạy vì chỉ dựa vào mã băm.
- Người có cả khoá ví ghi lẫn quyền DB có thể niêm phong trước một bản mã giả cho bằng chứng chưa niêm phong. D4 khiến bản giả không dùng được, nhưng bản thật cũng không ghi được nữa.
- Mỗi bằng chứng thêm một giao dịch: khoảng 21 000 + 25 gas/byte + 20 000 gas lưu `sealedBlock`. Local miễn phí.

## Tiêu chí nghiệm thu

- Trên DB local, chuyến giao 23/11 chưa điều chỉnh, sau khi niêm phong bù:
  - sửa `vehicle_plate` trong `deliveries`: BGH thấy "Biển số xe: (trống) → 99Z-999.99", nguồn `SNAPSHOT`;
  - sửa thêm `snapshot.vehiclePlate` của bằng chứng kiểm nhận thành giá trị khác: BGH vẫn thấy "(trống) → 99Z-999.99", nguồn `SEALED`; dòng lý do chỉ nêu `vehiclePlate`;
  - đổi khoá trong `.env` sang khoá khác (không còn khoá cũ): `differences` là `null`; lý do nói bản lưu gốc đã bị sửa; trạng thái vẫn `MISMATCH`.
- Trang công khai không bao giờ có giá trị trước/sau.
- Tắt cấu hình vault: mọi kết quả kiểm chứng giống hệt trước khi có tính năng.
- Test hợp đồng: `seal` từ chối người không phải writer, `recordId` chưa có trên registry, niêm phong lần hai, blob rỗng hoặc quá dài.
