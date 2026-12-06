import {
  mealAttendanceService,
  type MealAttendanceService,
} from "./meal-attendance.service";

/** Chu kỳ kiểm tra hạn điểm danh bữa giữa Đợt 1 và Đợt 2. */
export const BATCH1_ATTENDANCE_INTERVAL_MS = 5 * 60 * 1000;

export interface Batch1AttendanceRuntimeDependencies {
  run: () => Promise<unknown>;
  schedule: (tick: () => void) => () => void;
  logError: (message: string) => void;
}

function scheduleEveryInterval(tick: () => void): () => void {
  const timer = setInterval(tick, BATCH1_ATTENDANCE_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}

/**
 * Quá hạn điểm danh bữa sáng hôm sau: lớp chưa chốt thì tự chốt đủ sĩ số bán trú
 * (specs/batch1-meal-attendance). Không chạy chồng; `stop()` chờ lượt đang chạy.
 */
export function startBatch1AttendanceRuntime(
  service: Pick<
    MealAttendanceService,
    "autoFinalizeBatch1Meals"
  > = mealAttendanceService,
  dependencies: Partial<Batch1AttendanceRuntimeDependencies> = {},
): { stop(): Promise<void> } {
  const logError = dependencies.logError ?? console.error;
  const run =
    dependencies.run ?? (() => service.autoFinalizeBatch1Meals(logError));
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
          "Job tự chốt điểm danh bữa sáng hôm sau tạm thời không hoạt động.",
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
