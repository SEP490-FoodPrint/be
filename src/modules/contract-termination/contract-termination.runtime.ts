import {
  contractTerminationService,
  type ContractTerminationService,
} from "./contract-termination.service";

/** Chu kỳ đóng hợp đồng tới hạn và gửi nhắc (nhắc mỗi ngày một lần nhờ khóa email theo ngày). */
export const CONTRACT_TERMINATION_INTERVAL_MS = 15 * 60 * 1000;

export interface ContractTerminationRuntimeDependencies {
  run: () => Promise<unknown>;
  schedule: (tick: () => void) => () => void;
  logError: (message: string) => void;
}

function scheduleEveryInterval(tick: () => void): () => void {
  const timer = setInterval(tick, CONTRACT_TERMINATION_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}

/**
 * specs/supplier-contract-termination FR-008, FR-009: hết ngày hiệu lực thì áp dụng bảng ghép và đóng hợp đồng;
 * từ 07:00 nhắc xác nhận và nhắc ghép nguyên liệu. Không chạy chồng; `stop()` chờ lượt đang chạy.
 */
export function startContractTerminationRuntime(
  service: Pick<
    ContractTerminationService,
    "runDue"
  > = contractTerminationService,
  dependencies: Partial<ContractTerminationRuntimeDependencies> = {},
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
      .catch(() => logError("Job chấm dứt hợp đồng tạm thời không hoạt động."))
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
