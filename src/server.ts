import { startAllocationDraftRuntime } from "./modules/meal-allocation/material-allocation-runtime";
import { createApp } from "./app";
import { connectDB, prisma } from "./config/prisma";
import {
  connectRedis,
  createRedisRateLimitStore,
  disconnectRedis,
  redis,
} from "./config/redis";
import { clearQueueStalledChecks } from "./utils/queue-stalled-check";
import { readPublicTraceOrigin, readRateLimitConfig } from "./config/env";
import { createApiRateLimiter } from "./middlewares/rate-limit.middleware";
import { startEmailRuntime } from "./utils/email-runtime";
import { startMenuReminderScheduler } from "./modules/menu-notification/menu-notification.service";
import { startComplaintAutoCloseRuntime } from "./utils/complaint-auto-close";
import { startProcessReminderRuntime } from "./modules/school-time-window/process-reminder.runtime";
import { startLotExpiryAlertRuntime } from "./modules/warehouse/lot-expiry-alert";
import { startBlockchainAnchorRuntime } from "./modules/blockchain-proof/blockchain-anchor.runtime";
import { startSupplyWeekDispatchRuntime } from "./modules/supply-week/supply-week-dispatch.runtime";
import { startBatch1AttendanceRuntime } from "./modules/meal-attendance/batch1-attendance.runtime";
import { startAutoSendRuntime } from "./modules/supply-order/auto-send.runtime";
import { startContractTerminationRuntime } from "./modules/contract-termination/contract-termination.runtime";
import { startWasteRateApplyRuntime } from "./modules/waste-rate-request/waste-rate-request.runtime";
import { startCloudinaryClock } from "./utils/cloudinary-clock";

const PORT = Number(process.env.PORT || 5000);
let emailRuntime: Awaited<ReturnType<typeof startEmailRuntime>> | undefined;
let autoCloseRuntime:
  ReturnType<typeof startComplaintAutoCloseRuntime> | undefined;
let processReminderRuntime:
  ReturnType<typeof startProcessReminderRuntime> | undefined;
let lotExpiryAlertRuntime:
  ReturnType<typeof startLotExpiryAlertRuntime> | undefined;
let autoSendRuntime: ReturnType<typeof startAutoSendRuntime> | undefined;
let contractTerminationRuntime:
  ReturnType<typeof startContractTerminationRuntime> | undefined;
let wasteRateApplyRuntime:
  ReturnType<typeof startWasteRateApplyRuntime> | undefined;
let batch1AttendanceRuntime:
  ReturnType<typeof startBatch1AttendanceRuntime> | undefined;
let supplyWeekDispatchRuntime:
  ReturnType<typeof startSupplyWeekDispatchRuntime> | undefined;
let anchorRuntime:
  Awaited<ReturnType<typeof startBlockchainAnchorRuntime>> | undefined;
let stopMenuReminders: (() => void) | undefined;
let stopAllocationDrafts: (() => Promise<void>) | undefined;
let closing: Promise<void> | undefined;

const closeConnections = (): Promise<void> => {
  closing ??= (async () => {
    stopMenuReminders?.();
    const workerResults = await Promise.allSettled([
      stopAllocationDrafts?.(),
      emailRuntime?.stop(),
      autoCloseRuntime?.stop(),
      processReminderRuntime?.stop(),
      lotExpiryAlertRuntime?.stop(),
      anchorRuntime?.stop(),
      supplyWeekDispatchRuntime?.stop(),
      batch1AttendanceRuntime?.stop(),
      contractTerminationRuntime?.stop(),
      wasteRateApplyRuntime?.stop(),
      autoSendRuntime?.stop(),
    ]);
    const results = await Promise.allSettled([
      prisma.$disconnect(),
      disconnectRedis(),
    ]);
    if (
      [...workerResults, ...results].some(
        (result) => result.status === "rejected",
      )
    ) {
      process.exitCode = 1;
    }
  })();
  return closing;
};

const startServer = async () => {
  const rateLimitConfig = readRateLimitConfig();
  const publicTraceOrigin = readPublicTraceOrigin();
  // 1. Kiểm tra kết nối PostgreSQL
  await connectDB();
  await connectRedis();
  // Giờ máy bị chỉnh lùi làm khoá kiểm tra job mồ côi của BullMQ sống quá lâu, hàng đợi đứng im: dọn khi khởi động.
  try {
    const cleared = await clearQueueStalledChecks(redis);
    if (cleared.length)
      console.log(`Đã dọn ${cleared.length} khoá kiểm tra hàng đợi.`);
  } catch {
    console.error("Chưa dọn được khoá kiểm tra hàng đợi.");
  }
  const app = createApp(
    createApiRateLimiter(createRedisRateLimitStore("api"), rateLimitConfig),
  );

  emailRuntime = await startEmailRuntime(prisma);
  stopAllocationDrafts = startAllocationDraftRuntime(prisma);
  autoCloseRuntime = startComplaintAutoCloseRuntime(prisma);
  // Cảnh báo trước mốc thời gian quy trình của trường và cảnh báo lô sắp hết hạn (specs/school-time-windows)
  processReminderRuntime = startProcessReminderRuntime(prisma);
  lotExpiryAlertRuntime = startLotExpiryAlertRuntime(prisma);
  // Tới ngày giao: phiếu giao Đợt 1 theo tuần tự chuyển "đang giao" (specs/weekly-batch1-order)
  supplyWeekDispatchRuntime = startSupplyWeekDispatchRuntime();
  batch1AttendanceRuntime = startBatch1AttendanceRuntime();
  autoSendRuntime = startAutoSendRuntime();
  // Đo độ lệch giờ với Cloudinary ngay khi chạy để link tải ảnh/tài liệu có hạn đúng.
  if (process.env.CLOUDINARY_CLOUD_NAME) void startCloudinaryClock();
  // Hết ngày hiệu lực: đóng hợp đồng, áp dụng bảng ghép nguyên liệu (specs/supplier-contract-termination)
  contractTerminationRuntime = startContractTerminationRuntime();
  // Áp dụng tỷ lệ hao hụt BGH đã duyệt khi nguyên liệu mở khoá (TASK-30)
  wasteRateApplyRuntime = startWasteRateApplyRuntime();
  // Gửi bằng chứng lên blockchain qua một hàng đợi duy nhất (specs/blockchain-anchor-worker)
  anchorRuntime = await startBlockchainAnchorRuntime();
  // Nhắc Ban Giám hiệu duyệt thực đơn tuần tới (T6-CN) và thực đơn chờ duyệt lâu (hằng ngày sau 8h sáng)
  stopMenuReminders = startMenuReminderScheduler();

  // 2. Khởi chạy HTTP Server
  const server = app.listen(PORT, () => {
    console.log(`🚀 FoodPrint Backend đang chạy tại: http://localhost:${PORT}`);
    console.log("✉️ Bộ xử lý email hồ sơ đã khởi động cùng API.");
    console.log(
      `📡 Health check endpoint: http://localhost:${PORT}/api/health`,
    );
    console.log(`🔗 Public trace origin: ${publicTraceOrigin}`);
  });

  server.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code === "EADDRINUSE") {
      console.error(
        `❌ Cổng ${PORT} đang bị chiếm bởi một tiến trình khác (EADDRINUSE). Hãy tắt tiến trình đang chiếm cổng hoặc đổi PORT trong file .env.`,
      );
    } else {
      console.error("Không thể mở HTTP server. Kiểm tra PORT:", err);
    }
    void closeConnections().finally(() => {
      process.exitCode = 1;
    });
  });

  const shutdown = () => {
    server.close(() => {
      void closeConnections().catch(() => {
        process.exitCode = 1;
      });
    });
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
};

void startServer().catch(async () => {
  console.error(
    "Không thể khởi động API. Kiểm tra cấu hình và PostgreSQL/Redis local.",
  );
  process.exitCode = 1;
  await closeConnections();
});
