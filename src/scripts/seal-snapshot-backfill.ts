import "../config/env";
import { blockchainProofService } from "../modules/blockchain-proof/blockchain-proof.service";
import { getPrisma } from "../utils/database";

/**
 * Thao tác vận hành (specs/blockchain-sealed-snapshot FR-010): niêm phong bản chụp mã hoá
 * cho các bằng chứng đã xác nhận nhưng chưa có bản mã trên kho. Mặc định chỉ chạy khi
 * BLOCKCHAIN_NETWORK=localhost; mạng khác cần `--allow-remote` (tốn phí gas thật).
 */
async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== "--allow-remote"))
    throw new Error("Chỉ hỗ trợ tùy chọn --allow-remote");
  const network = process.env.BLOCKCHAIN_NETWORK?.trim() || "localhost";
  if (network !== "localhost" && !args.includes("--allow-remote"))
    throw new Error(
      `Mạng ${network} không phải localhost; thêm --allow-remote nếu thật sự muốn chạy.`,
    );
  try {
    const tally = await blockchainProofService.sealBackfill();
    console.log(
      `Niêm phong bù (${network}): ${tally.SEALED} mới, ${tally.ALREADY} đã có, ${tally.DRIFTED} bỏ qua vì bản chụp lệch mã băm, ${tally.FAILED} lỗi.`,
    );
    if (tally.FAILED) process.exitCode = 1;
  } finally {
    await (await getPrisma()).$disconnect();
  }
}

void main().catch((error: unknown) => {
  console.error(
    `Niêm phong bù chưa hoàn tất: ${error instanceof Error ? error.message : "lỗi không rõ"}`,
  );
  process.exitCode = 1;
});
