# Feature Specification: NCC yêu cầu chấm dứt hợp đồng với trường

**Feature Branch**: `feat/supplier-contract-termination`

**Created**: 2026-12-07

**Status**: Approved (User duyệt 07/12/2026, bổ sung chấm dứt khẩn cùng ngày)

**Input**: Phía NCC cũng hủy được hợp đồng với trường. Khi NCC hủy thì đề xuất các NCC khác để trường hợp tác. NCC cũ có thể đang có đơn trong tuần hoặc đang chuẩn bị đơn tuần tới, nên yêu cầu hủy chỉ có hiệu lực sau một tuần, để giao xong các đơn; trong thời gian đó trường liên kết NCC khác.

## Clarifications

### Session 2026-12-07 (bổ sung: chấm dứt khẩn, tự ghép, ẩn món)

- Hiệu lực (thay mục cũ "hết Chủ nhật tuần kế tiếp"): hợp đồng còn hiệu lực tới hết **ngày học cuối cùng của tuần hiện tại** (Thứ Hai–Thứ Sáu theo lịch năm học, bỏ ngày nghỉ), tính cả ngày gửi. Gửi Thứ Tư 09/12 → hết Thứ Sáu 11/12, từ Thứ Hai 14/12 không còn hợp đồng. Gửi vào ngày học cuối tuần hoặc khi tuần không còn ngày học → hết ngay ngày gửi. Hợp đồng vốn hết sớm hơn thì giữ ngày cũ.
- **Chấm dứt khẩn**: chỉ BGH (trường), bắt buộc lý do; ngày hiệu lực = hôm nay. NCC không có chấm dứt khẩn. Chấm dứt khẩn không cần NCC xác nhận (email báo NCC dừng chuẩn bị đơn sau hôm nay). Email nhắc chỉ gửi từ ngày sau ngày gửi yêu cầu.
- Chấm dứt (thường và khẩn) chỉ hoàn tất khi quy trình suất ăn của ngày hiệu lực đã xong: mọi bữa có thực đơn đã duyệt của ngày đó đã **phân bổ** (bữa cuối cùng). Ngày không có thực đơn đã duyệt thì hoàn tất ngay; qua ngày hiệu lực thì hoàn tất.
- Bên kia xác nhận "đã nhận thông báo"; không xác nhận vẫn có hiệu lực đúng ngày (liên kết cũng do trường xác nhận một chiều theo hợp đồng giấy).
- Khi hoàn tất:
  - Bảng ghép đã lưu được áp dụng; nguyên liệu chưa ghép được **tự ghép** sang nguyên liệu trùng tên (sau chuẩn hóa), cùng cách xử lý, đơn vị quy đổi được của NCC khác có hợp đồng (B, C… đều được). Nhân viên dinh dưỡng xem trước và sửa bảng ghép; BGH chỉ xem cảnh báo sau khi chấm dứt. Tên gần giống ("Tôm" – "Tôm xú": tên này là phần đầu của tên kia) chỉ được **gợi ý** trong bản xem trước, nhân viên dinh dưỡng xác nhận mới ghép; không tự ghép. Cảnh báo dị ứng bị ẩn và món bị ngừng nêu rõ lý do: hợp đồng với NCC cũ đã chấm dứt và không NCC nào đang hợp tác có nguyên liệu này; có trong email hoàn tất gửi BGH, BQL NL và trên màn hình.
  - Nguyên liệu không ghép được: món dùng nó bị **ngừng sử dụng** (giữ lịch sử); món đó bị bỏ khỏi thực đơn mọi ngày sau ngày hiệu lực; thực đơn bị bỏ món chuyển "Cần chỉnh sửa" để chọn lại món và BGH duyệt lại. Gia vị bữa, tránh dị ứng, suất dị ứng các ngày sau dùng nguyên liệu đó bị bỏ.
  - Dị ứng lớp gắn với nguyên liệu không ghép được bị **ẩn** (lưu lại bản ghi), các lớp khai báo lại theo nguyên liệu NCC mới. Dị ứng gắn với nguyên liệu đã ghép chuyển sang nguyên liệu mới.
  - Tồn kho của NCC cũ (lô còn số lượng) không xuất được nữa: ghi xuất "Trả lại NCC" theo số lượng còn, lô về 0; bỏ giữ chỗ gia vị chưa xuất trên các lô đó.
  - Đơn của NCC cũ giao sau ngày hiệu lực bị hủy (kể cả đã tiếp nhận), phiếu giao chưa xuất bị hủy; email NCC.
  - BGH và nhân viên dinh dưỡng thấy cảnh báo: món bị ngừng, nguyên liệu đã đổi, dị ứng cần khai báo lại, thực đơn cần chọn lại; mỗi người tắt được (nút X).

### Session 2026-12-07

- Hiệu lực: hợp đồng còn hiệu lực tới **hết Chủ nhật của tuần kế tiếp** tính từ lúc NCC gửi yêu cầu (giờ Việt Nam). Ví dụ gửi Thứ Tư 09/12 → hết 20/12, từ 21/12 không còn hợp đồng. Thời gian chờ 7–13 ngày. Hợp đồng vốn hết hạn sớm hơn thì giữ ngày hết hạn cũ.
- Cơ chế: đặt ngày kết thúc hợp đồng (`endsOn`) bằng ngày hiệu lực; các kiểm tra hiện có đã chặn tạo/gửi đơn và nhập tự động cho ngày giao sau `endsOn`. Job đóng hợp đồng (`CLOSED`) sau ngày hiệu lực.
- Bên gửi được rút yêu cầu tới hết ngày hiệu lực (khôi phục ngày kết thúc cũ, bỏ bảng ghép chưa áp dụng).
- Trường kết thúc hợp đồng đi **cùng luồng** với NCC (không còn đóng ngay). Trường hợp khẩn (vi phạm ATTP) dùng "Tạm dừng liên kết" có sẵn.
- Không cần bên kia đồng ý: bên kia bấm **"Đã nhận thông báo"** trong 2 ngày; quá hạn vẫn giữ ngày hiệu lực, mỗi sáng nhắc tới khi xác nhận.
- Đồ khô/gia vị còn tồn kho của NCC cũ: thay ngay vào ngày hiệu lực như đồ tươi, email báo phần tồn không còn được xuất theo thực đơn.
- Món (hoặc gia vị bữa, bản chụp nguyên liệu thực đơn) đã có nguyên liệu đích: gộp một dòng, cộng định lượng sau quy đổi (tổng lượng của món không đổi); khác vai trò hoặc đơn vị không quy đổi được thì không ghép được.
- Nguyên liệu thuộc về NCC (`Ingredient.supplierId`); món, dị ứng, gia vị bữa, tránh dị ứng trỏ vào nguyên liệu của trường (`IngredientEntry`) của NCC cũ. Trường ghép từng nguyên liệu cũ → nguyên liệu của NCC mới (**bảng ghép**); hết ngày hiệu lực hệ thống tự thay ở mọi nơi dùng cho các ngày sau (kể cả món đang khóa vì thực đơn đã duyệt: chỉ đổi nguồn, không đổi công thức). Bảng ghép vẫn dùng được sau ngày hiệu lực (ghép muộn áp dụng ngay).
- Đề xuất NCC: xếp NCC có nhiều nguyên liệu trùng (theo tên, rồi danh mục) lên trước, kèm số nguyên liệu có/thiếu; tiêu chí phụ cùng tỉnh, chứng nhận ATTP còn hạn; không hiện NCC đang chấm dứt và NCC ngừng hoạt động. Không lọc bỏ NCC chỉ có một phần.
- Nhắc: email BGH và BQL NL khi NCC gửi yêu cầu; từ 3 ngày trước ngày hiệu lực, mỗi sáng nhắc nếu còn nguyên liệu chưa ghép; ghép đủ thì dừng.

## User Scenarios & Testing _(mandatory)_

Hôm nay Thứ Tư 09/12/2026. Hợp đồng HĐ-01 giữa trường X và NCC A (12 nguyên liệu) hết hạn 31/12/2026.

### User Story 1 - NCC gửi yêu cầu chấm dứt (Priority: P1)

1. **When** quản trị NCC A gửi yêu cầu chấm dứt HĐ-01 kèm lý do, **Then** hợp đồng ghi ngày kết thúc 20/12/2026, trạng thái hiển thị "Đang chấm dứt — hiệu lực tới 20/12/2026"; BGH, BQL NL trường X nhận email có danh sách nguyên liệu bị ảnh hưởng và NCC đề xuất.
2. **When** trường tạo đơn giao 21/12 với NCC A, **Then** 409 (hợp đồng không còn hiệu lực ngày giao).
3. **When** đơn giao 18/12 đã gửi, **Then** NCC A vẫn phải tiếp nhận và giao như cũ.
4. **Given** hợp đồng đã có yêu cầu đang chờ, **When** gửi lại, **Then** 409.
5. **Given** hợp đồng HĐ-02 hết hạn 15/12, **When** gửi yêu cầu, **Then** ngày hiệu lực 15/12 (không kéo dài).

### User Story 2 - NCC rút yêu cầu (Priority: P2)

1. **When** 15/12 NCC A rút yêu cầu, **Then** ngày kết thúc trở lại 31/12, bảng ghép chưa áp dụng bị hủy, trường nhận email.
2. **When** 21/12 rút, **Then** 409 (đã hiệu lực).

### User Story 3 - Trường ghép nguyên liệu sang NCC mới (Priority: P1)

1. **Given** trường đã kích hoạt hợp đồng với NCC B, **When** BQL NL ghép "Cá basa – A" → "Cá basa phi lê – B", **Then** lưu được; hệ thống gợi ý sẵn theo tên.
2. **When** ghép đồ tươi → đồ khô, hoặc đơn vị không quy đổi được (kg → quả), **Then** 422.
3. **When** ghép sang nguyên liệu của NCC không có hợp đồng còn hiệu lực ngày sau ngày hiệu lực, **Then** 422.
4. **Given** món "Lẩu cá" có "Cá basa – A" 2 kg và "Cá basa phi lê – B" 500 g, **When** ghép A → B, **Then** lưu được; hết ngày hiệu lực món còn một dòng "Cá basa phi lê – B" 2,5 kg. Hai dòng khác vai trò thì 422 nêu tên món.
5. **When** hết 20/12, **Then** mọi món, dị ứng lớp, gia vị bữa và tránh dị ứng của các ngày từ 21/12 trỏ sang nguyên liệu B; dữ liệu đến 20/12 giữ nguyên.

### User Story 4 - Nhắc ghép (Priority: P2)

1. **Given** còn 2 nguyên liệu chưa ghép, **When** sáng 17/12, 18/12, 19/12, 20/12, **Then** BGH, BQL NL nhận email nhắc (mỗi ngày một lần).
2. **Given** đã ghép đủ, **Then** không nhắc.

## Requirements _(mandatory)_

- **FR-001**: Quản trị NCC gửi yêu cầu chấm dứt hợp đồng `ACTIVE` của mình với lý do; ngày hiệu lực = min(`endsOn`, Chủ nhật của tuần kế tiếp). Mỗi hợp đồng một yêu cầu đang chờ.
- **FR-002**: Khi gửi yêu cầu, `endsOn` = ngày hiệu lực (lưu ngày kết thúc cũ); ghi sự kiện liên kết; email BGH, BQL NL.
- **FR-003**: Bên gửi rút yêu cầu tới hết ngày hiệu lực: khôi phục `endsOn`, hủy bảng ghép chưa áp dụng, ghi sự kiện, email trường.
- **FR-004**: Trường xem yêu cầu: ngày hiệu lực, lý do, nguyên liệu bị ảnh hưởng (kèm số món dùng), đơn còn phải giao, NCC đề xuất.
- **FR-005**: Nguyên liệu bị ảnh hưởng = nguyên liệu của hợp đồng không thuộc hợp đồng `ACTIVE` khác của cùng NCC với trường còn hiệu lực sau ngày hiệu lực.
- **FR-006**: Đề xuất NCC theo Clarifications.
- **FR-007**: Bảng ghép: BQL NL/BGH ghép mỗi nguyên liệu bị ảnh hưởng sang một nguyên liệu `ACTIVE` của trường thuộc NCC khác có hợp đồng còn hiệu lực ngày sau ngày hiệu lực; cùng loại xử lý (và loại đồ khô), đơn vị quy đổi được; không trùng nguyên liệu trong cùng món/cùng dị ứng.
- **FR-008**: Hết ngày hiệu lực (job): áp dụng bảng ghép cho món, dị ứng lớp, gia vị bữa và tránh dị ứng của ngày ăn sau ngày hiệu lực, suất dị ứng theo ngày sau ngày hiệu lực; đóng hợp đồng (`CLOSED`, lý do NCC chấm dứt); không còn hợp đồng hiệu lực với NCC thì hủy liên kết. Ghép muộn áp dụng ngay khi lưu.
- **FR-009**: Nhắc theo Clarifications.
- **FR-010**: NCC xem được trạng thái yêu cầu; vẫn xem đơn, phiếu giao cũ sau khi chấm dứt.
- **FR-011**: Bên nhận xác nhận đã nhận thông báo (`POST /contract-terminations/:id/acknowledge`); hạn 2 ngày, không ảnh hưởng hiệu lực.
- **FR-012**: `POST /supplier-contracts/:id/close` của trường gửi yêu cầu chấm dứt theo FR-001 thay vì đóng ngay.
- **FR-013**: Quản trị NCC có quyền mới `supplier_contract.terminate` (migration).
- **FR-015**: Ngày hiệu lực theo Clarifications (bổ sung): hết ngày học cuối của tuần hiện tại; thay FR-001 phần "Chủ nhật của tuần kế tiếp".
- **FR-016**: `POST /contract-terminations` nhận `urgent: true` — chỉ BGH, hiệu lực hôm nay.
- **FR-017**: Job chỉ hoàn tất khi ngày hiệu lực đã phân bổ xong mọi bữa (hoặc không có thực đơn đã duyệt, hoặc đã qua ngày hiệu lực).
- **FR-018**: Hoàn tất: tự ghép trùng tên; ngừng món, bỏ món khỏi thực đơn sau ngày hiệu lực và chuyển thực đơn "Cần chỉnh sửa"; ẩn dị ứng lớp của nguyên liệu không ghép được; trả lại tồn kho NCC cũ; hủy đơn NCC cũ sau ngày hiệu lực; lưu kết quả.
- **FR-019**: `GET /contract-terminations/notices` (BGH, nhân viên dinh dưỡng): cảnh báo yêu cầu đang chờ (ngày kết thúc, số nguyên liệu chưa có nguyên liệu thay thế) và kết quả sau khi chấm dứt trong 30 ngày (thực đơn bị bỏ bớt món, món ngừng, dị ứng tạm ẩn, nguyên liệu đã đổi). `POST /contract-terminations/:id/dismiss` tắt cho người dùng hiện tại; tắt lúc đang chờ thì khi chấm dứt xong vẫn hiện cảnh báo kết quả. Email và cảnh báo dùng từ ngữ thường ngày ("chọn nguyên liệu thay thế", "dùng được trở lại"), không dùng "ghép", "khôi phục", "hiệu lực".
- **FR-020**: Bảng ghép: BGH, Hành chính, nhân viên dinh dưỡng sửa được; chi tiết hiện trước món sẽ bị ngừng nếu không ghép.
- **FR-021**: Ghép muộn sau khi đã chấm dứt: áp dụng ngay; dị ứng lớp đã ẩn của nguyên liệu đó hiện lại theo nguyên liệu mới; món đã ngừng dùng lại khi không còn nguyên liệu nào chưa ghép; món đã bỏ khỏi thực đơn không tự thêm lại (nhân viên dinh dưỡng chọn lại); cảnh báo cập nhật theo.
- **FR-022**: Email nhân viên dinh dưỡng: khi có yêu cầu chấm dứt (xem trước, xác nhận gợi ý), nhắc ghép, và khi hoàn tất (thực đơn cần chọn lại, món ngừng, dị ứng ẩn, nguyên liệu đã đổi; có thể ghép muộn).
- **FR-014**: Áp dụng bảng ghép cũng đổi bản chụp nguyên liệu món của thực đơn (`menu_day_dish_ingredients`) và gia vị bữa các ngày sau ngày hiệu lực; bỏ lô gia vị đã giữ chỗ chưa xuất của nguyên liệu cũ.

## Success Criteria _(mandatory)_

- **SC-001**: `tests/contract-termination.test.ts` qua (ngày hiệu lực, nhắc, đề xuất, gợi ý ghép, quyền, áp dụng/gộp/chặn ghép); `tsc`, ESLint, Prettier sạch.
