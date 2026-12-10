import {
  wasteRateRequestService,
  type WasteRateRequestService,
} from "./waste-rate-request.service";

/** Chu kỳ áp dụng tỷ lệ hao hụt đã duyệt khi nguyên liệu mở khoá (TASK-30 Q2). */
export const WASTE_RATE_APPLY_INTERVAL_MS = 5 * 60 * 1000;

export interface WasteRateApplyRuntimeDependencies {
  run: () => Promise<unknown>;
  schedule: (tick: () => void) => () => void;
  logError: (message: string) => void;
}

function scheduleEveryInterval(tick: () => void): () => void {
  const timer = setInterval(tick, WASTE_RATE_APPLY_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}

/** Không chạy chồng; `stop()` chờ lượt đang chạy. */
export function startWasteRateApplyRuntime(
  service: Pick<WasteRateRequestService, "applyDue"> = wasteRateRequestService,
  dependencies: Partial<WasteRateApplyRuntimeDependencies> = {},
): { stop(): Promise<void> } {
  const logError = dependencies.logError ?? console.error;
  const run = dependencies.run ?? (() => service.applyDue());
  const schedule = dependencies.schedule ?? scheduleEveryInterval;
  let closing = false;
  let active: Promise<void> | undefined;
  let stopping: Promise<void> | undefined;
  const tick = () => {
    if (closing || active) return;
    active = Promise.resolve()
      .then(run)
      .then(() => undefined)
      .catch(() =>
        logError("Job áp dụng tỷ lệ hao hụt tạm thời không hoạt động."),
      )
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
