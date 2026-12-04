import {
  supplyWeekService,
  type SupplyWeekService,
} from "./supply-week.service";

/** Chu kỳ kiểm tra phiếu giao của yêu cầu tuần đã tới ngày giao. */
export const SUPPLY_WEEK_DISPATCH_INTERVAL_MS = 5 * 60 * 1000;

export interface SupplyWeekDispatchRuntimeDependencies {
  run: () => Promise<unknown>;
  schedule: (tick: () => void) => () => void;
  logError: (message: string) => void;
}

function scheduleEveryInterval(tick: () => void): () => void {
  const timer = setInterval(tick, SUPPLY_WEEK_DISPATCH_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}

/**
 * Tới ngày giao, chuyển phiếu giao "đang chuẩn bị" của yêu cầu nhập hàng tuần sang "đang giao"
 * (specs/weekly-batch1-order FR-007). Không chạy chồng; `stop()` chờ lượt đang chạy.
 */
export function startSupplyWeekDispatchRuntime(
  service: Pick<SupplyWeekService, "dispatchDue"> = supplyWeekService,
  dependencies: Partial<SupplyWeekDispatchRuntimeDependencies> = {},
): { stop(): Promise<void> } {
  const logError = dependencies.logError ?? console.error;
  const run = dependencies.run ?? (() => service.dispatchDue());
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
        logError(
          "Job chuyển phiếu giao Đợt 1 theo tuần sang đang giao tạm thời không hoạt động.",
        ),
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
