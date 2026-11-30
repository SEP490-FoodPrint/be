import { startBlockchainAnchorRuntime } from "../modules/blockchain-proof/blockchain-anchor.runtime";
import { getPrisma } from "../utils/database";

/**
 * Optional separate process for blockchain sends. The API already runs the same runtime;
 * the queue's global concurrency keeps one transaction in flight either way.
 */
async function main() {
  const db = await getPrisma();
  await db.$connect();
  let runtime: Awaited<ReturnType<typeof startBlockchainAnchorRuntime>>;
  try {
    runtime = await startBlockchainAnchorRuntime();
  } catch (error) {
    await db.$disconnect();
    throw error;
  }
  let closing: Promise<void> | undefined;
  const stop = async () => {
    closing ??= (async () => {
      try {
        await runtime.stop();
      } finally {
        await db.$disconnect();
      }
    })();
    try {
      await closing;
    } catch {
      console.error("Không thể đóng đầy đủ blockchain worker.");
      process.exitCode = 1;
    }
  };
  process.once("SIGINT", () => void stop());
  process.once("SIGTERM", () => void stop());
}

void main().catch(() => {
  console.error(
    "Không thể chạy blockchain worker. Kiểm tra PostgreSQL, Redis và cấu hình blockchain.",
  );
  process.exitCode = 1;
});
