# Spec: Kết luận toàn phạm vi cho lượt truy xuất ngược

BC-06 đợt 2, phần đã hết chặn sau khi BC-02 và BC-03 vào `dev`.

## Vấn đề

`GET /api/blockchain-proofs/trace/:nodeType/:id?verify=true` hiện trả:

```
verification: { verifiedCount: number, truncated: boolean }
```

Hai con số đó nói **đã kiểm bao nhiêu**, không nói **kết quả là gì**. Người điều tra phải tự đọc hết danh sách `proofs[]` rồi tự kết luận — đúng việc mà `summariseChain` đã làm cho API chuỗi ở BC-03.

Hai thiếu sót cụ thể:

1. **Không có kết luận cho cả phạm vi.** Câu hỏi của một lượt điều tra là "trong phạm vi này có gì bị sửa không". Danh sách từng bằng chứng không trả lời câu đó: một `MISMATCH` lẫn trong 40 dòng `MATCH` rất dễ bị bỏ qua.
2. **Liên kết không được kiểm lại với chain.** `linkChecks` chỉ cho kết quả cấu trúc; `verifyLinks` (BC-03) không được gọi trong `trace`, nên hash Include vẫn chỉ so với bản sao hash của nguồn trong cơ sở dữ liệu. Đây là lỗi V4 của BC-03 còn sót lại ở đường `trace`.

## Giải pháp

- `verification.scope: ChainSummary | null` — cùng cấu trúc bốn chiều và `chainResult` mà API chuỗi dùng. Null khi lượt xem không `verify=true`.
- `verifyLinks` chạy cho từng bằng chứng được kiểm, trong cùng `ChainReadCache` của lượt đó.
- So tập quan hệ hoạt động cả ở `trace`: quan hệ (mẻ → lô) dựng từ `batchLinks` mà quá trình duyệt đã đọc, nên không thêm truy vấn nào.

## Không thay đổi

Trần 60 bằng chứng mỗi lượt và `truncated` giữ nguyên. Thứ tự và nội dung `proofs[]`, `impact`, `truncated` theo tầng giữ nguyên. Không thêm route, không thêm permission.

## Tiêu chí nghiệm thu

- **TC1** `verify=true` trả `scope` với bốn chiều và một `chainResult`.
- **TC2** `verify=false` để `verification = null`, nên không có gì nhận là đã kiểm chứng.
- **TC3** Liên kết của bằng chứng được kiểm có `live = true` và `sourceOnChainHash` đã đọc từ contract.
- **TC4** Một bằng chứng lệch trong phạm vi đưa `scope.chainResult` về `INTEGRITY_VIOLATION`.
- **TC5** Tham chiếu rỗng (`NOT_LINKED`) giữ phạm vi ở `PARTIALLY_VERIFIED`, không phải vi phạm.

## Còn lại của BC-06

Đợt 3 (lịch sử điều chỉnh, giá trị trước/sau, người yêu cầu và duyệt) cần BC-04, hiện chưa có plan.

Phần giao diện của đợt 2 — ba hash cạnh nhau, bảy trạng thái, phiên bản nguồn được tham chiếu — làm ở repo `fe` sau khi PR này vào `dev`.
