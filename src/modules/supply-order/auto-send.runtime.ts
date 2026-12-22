import { autoSendService, type AutoSendService } from "./auto-send.service";

/**
 * Hẹn giờ tối đa trước khi đọc lại lịch: BGH có thể đổi mốc hoặc bật/tắt nhập tự động, nên dù chưa tới mốc
 * job vẫn đọc lại lịch sau khoảng này (chỉ đọc mốc, không gửi đơn nếu chưa tới mốc − 2 phút).
 */
export const AUTO_SEND_REFRESH_MS = 30 * 60 * 1000;

/**
 * Nhịp so giờ (specs/supply-round-qa-fixes phần C): setTimeout đếm thời gian trôi thật, nên khi giờ máy bị chỉnh (vd. lùi
 * để thử mốc) lượt hẹn cũ không còn đúng mốc. Mỗi phút so thời gian trôi theo đồng hồ với thời gian trôi thật;
 * lệch quá ngưỡng thì chạy lại ngay (chỉ gửi nếu đang trong khoảng mốc) và hẹn lại theo giờ mới. Không đọc DB.
 */
export const CLOCK_CHECK_MS = 60 * 1000;
export const CLOCK_JUMP_TOLERANCE_MS = 60 * 1000;

export interface AutoSendRuntimeDependencies {
  run: () => Promise<unknown>;
  nextRunAt: () => Promise<Date | null>;
  now: () => Date;
  /** Hẹn `tick` sau `delayMs`; trả hàm hủy. */
  setTimer: (tick: () => void, delayMs: number) => () => void;
  /** Gọi `tick` lặp lại mỗi `intervalMs`; trả hàm hủy. */
  setInterval: (tick: () => void, intervalMs: number) => () => void;
  /** Thời gian trôi thật (ms), không đổi theo giờ máy. */
  monotonic: () => number;
  logError: (message: string) => void;
}

function nodeTimer(tick: () => void, delayMs: number): () => void {
  const timer = setTimeout(tick, delayMs);
  timer.unref();
  return () => clearTimeout(timer);
}

function nodeInterval(tick: () => void, intervalMs: number): () => void {
  const timer = setInterval(tick, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}

/** Giờ máy bị chỉnh: thời gian trôi theo đồng hồ lệch thời gian trôi thật quá ngưỡng. */
export function clockJumped(
  wallElapsedMs: number,
  realElapsedMs: number,
): boolean {
  return Math.abs(wallElapsedMs - realElapsedMs) > CLOCK_JUMP_TOLERANCE_MS;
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
  const every = dependencies.setInterval ?? nodeInterval;
  const monotonic = dependencies.monotonic ?? (() => performance.now());
  let closing = false;
  let cancel: (() => void) | undefined;
  // Mốc đối chiếu của nhịp so giờ: giờ máy và thời gian thật lúc đo gần nhất.
  let wallMark = now().getTime();
  let realMark = monotonic();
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
  const stopWatch = every(() => {
    if (closing) return;
    const wall = now().getTime();
    const real = monotonic();
    const jumped = clockJumped(wall - wallMark, real - realMark);
    wallMark = wall;
    realMark = real;
    if (!jumped || active) return;
    // Giờ máy vừa đổi: bỏ lượt hẹn theo giờ cũ, chạy lại ngay và hẹn theo giờ mới.
    cancel?.();
    cancel = undefined;
    cycle();
  }, CLOCK_CHECK_MS);
  cycle();
  return {
    stop(): Promise<void> {
      stopping ??= (async () => {
        closing = true;
        cancel?.();
        stopWatch();
        await active;
      })();
      return stopping;
    },
  };
}
