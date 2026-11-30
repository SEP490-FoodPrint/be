# File deployment của contract

Thư mục này chứa `FoodPrintHashRegistry.json` do repo `blockchain` sinh ra khi deploy. File không được commit sẵn; mỗi người tự copy sau khi deploy:

```bash
# từ repo blockchain
cp deployments/localhost/FoodPrintHashRegistry.json ../be/blockchain/   # Hardhat node
cp deployments/sepolia/FoodPrintHashRegistry.json ../be/blockchain/     # Sepolia
```

Đặt `BLOCKCHAIN_DEPLOYMENT_PATH=./blockchain/FoodPrintHashRegistry.json` và `BLOCKCHAIN_NETWORK` trùng mạng của file. Deploy lại thì copy lại file và cấp lại quyền Writer.

## Gửi giao dịch

- API chỉ tạo bằng chứng `PREPARED`. Việc ký và gửi chạy trong hàng đợi BullMQ `blockchain-anchor` (cần Redis), chỉ một giao dịch tại một thời điểm trên mọi tiến trình dùng chung Redis, nên không trùng nonce.
- Hàng đợi chạy sẵn trong API. `npm run worker:blockchain` chạy nó trong tiến trình riêng nếu muốn.
- Bằng chứng `FAILED` tự gửi lại sau 1, 2, 4, 8, 16, 30 phút, tối đa 6 lần. Sau đó bấm "Gửi lại lên blockchain".
- **Mỗi môi trường một ví writer riêng.** Hàng đợi chỉ chặn trùng nonce trong cùng một Redis. Máy dev cá nhân nên để `BLOCKCHAIN_ENABLED=false` hoặc dùng Hardhat local; nếu cần Sepolia thì dùng ví riêng đã được cấp quyền Writer.
