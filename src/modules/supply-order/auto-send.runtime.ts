import { autoSendService, type AutoSendService } from "./auto-send.service";

/**
 * Hẹn giờ tối đa trước khi đọc lại lịch: BGH có thể đổi mốc hoặc bật/tắt nhập tự động, nên dù chưa tới mốc
 * job vẫn đọc lại lịch sau khoảng này (chỉ đọc mốc, không gửi đơn nếu chưa tới mốc − 2 phút).
 */
export const AUTO_SEND_REFRESH_MS = 30 * 60 * 1000;

export interface AutoSendRuntimeDependencies {
  run: () => Promise<unknown>;
  nextRunAt: () => Promise<Date | null>;
  now: () => Date;
  /** Hẹn `tick` sau `delayMs`; trả hàm hủy. */
  setTimer: (tick: () => void, delayMs: number) => () => void;
  logError: (message: string) => void;
}

function nodeTimer(tick: () => void, delayMs: number): () => void {
  const timer = setTimeout(tick, delayMs);
  timer.unref();
  return () => clearTimeout(timer);
}

/** Khoảng chờ tới lần chạy kế tiếp: tới đúng `next`, không quá `AUTO_SEND_REFRESH_MS`. */
export function autoSendDelay(next: Date | null, now: Date): number {
  if (!next) return AUTO_SEND_REFRESH_MS;
  return Math.min(
    Math.max(next.getTime() - now.getTime(), 0),
    AUTO_SEND_REFRESH_MS,
  );
}

/**
 * Nhập tự động (specs/batch1-auto-send-run, specs/next-day-attendance FR-012): không chạy định kỳ; mỗi lượt
 * gửi các đơn tới hạn rồi hẹn giờ đúng mốc BGH − 2 phút gần nhất. Không chạy chồng; `stop()` chờ lượt đang chạy.
 */
export function startAutoSendRuntime(
  service: Pick<AutoSendService, "runDue" | "nextRunAt"> = autoSendService,
  dependencies: Partial<AutoSendRuntimeDependencies> = {},
): { stop(): Promise<void> } {
  const logError = dependencies.logError ?? console.error;
  const run = dependencies.run ?? (() => service.runDue());
  const nextRunAt = dependencies.nextRunAt ?? (() => service.nextRunAt());
  const now = dependencies.now ?? (() => new Date());
  const setTimer = dependencies.setTimer ?? nodeTimer;
  let closing = false;
  let cancel: (() => void) | undefined;
  let active: Promise<void> | undefined;
  let stopping: Promise<void> | undefined;
  const cycle = () => {
    if (closing || active) return;
    active = (async () => {
      try {
        await run();
      } catch {
        logError("Job nhập tự động tạm thời không hoạt động.");
      }
      let next: Date | null = null;
      try {
        next = await nextRunAt();
      } catch {
        logError("Chưa đọc được lịch nhập tự động; thử lại sau.");
      }
      if (!closing) cancel = setTimer(cycle, autoSendDelay(next, now()));
    })().finally(() => {
      active = undefined;
    });
  };
  cycle();
  return {
    stop(): Promise<void> {
      stopping ??= (async () => {
        closing = true;
        cancel?.();
        await active;
      })();
      return stopping;
    },
  };
}
