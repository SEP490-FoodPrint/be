import { autoSendService, type AutoSendService } from "./auto-send.service";

/** Chu kỳ kiểm tra mốc tự gửi đơn đồ tươi. */
export const AUTO_SEND_INTERVAL_MS = 5 * 60 * 1000;

export interface AutoSendRuntimeDependencies {
  run: () => Promise<unknown>;
  schedule: (tick: () => void) => () => void;
  logError: (message: string) => void;
}

function scheduleEveryInterval(tick: () => void): () => void {
  const timer = setInterval(tick, AUTO_SEND_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}

/**
 * Nhập tự động (specs/batch1-auto-send-run): tới mốc của BGH, tự tạo và gửi đơn đồ tươi.
 * Không chạy chồng; `stop()` chờ lượt đang chạy.
 */
export function startAutoSendRuntime(
  service: Pick<AutoSendService, "runDue"> = autoSendService,
  dependencies: Partial<AutoSendRuntimeDependencies> = {},
): { stop(): Promise<void> } {
  const logError = dependencies.logError ?? console.error;
  const run = dependencies.run ?? (() => service.runDue());
  const schedule = dependencies.schedule ?? scheduleEveryInterval;
  let closing = false;
  let active: Promise<void> | undefined;
  let stopping: Promise<void> | undefined;
  const tick = () => {
    if (closing || active) return;
    active = Promise.resolve()
      .then(run)
      .then(() => undefined)
      .catch(() => logError("Job nhập tự động tạm thời không hoạt động."))
      .finally(() => {
        active = undefined;
      });
  };
  const cancel = schedule(tick);
  tick();
  return {
    stop(): Promise<void> {
      stopping ??= (async () => {
        closing = true;
        cancel();
        await active;
      })();
      return stopping;
    },
  };
}
