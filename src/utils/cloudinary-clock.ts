import { v2 as cloudinary } from "cloudinary";

/**
 * Ký yêu cầu Cloudinary theo giờ của Cloudinary (specs/supply-round-qa-fixes FR-D004). Cloudinary từ chối yêu cầu
 * ký lệch quá 1 giờ ("Stale request") và link tải có hạn tính theo giờ thật; khi giờ máy lệch (vd. chỉnh lùi
 * để thử mốc thời gian) thì tải ảnh, xem tài liệu đều hỏng. Lấy giờ từ header `Date` của Cloudinary,
 * tối đa 10 phút một lần; lệch dưới 1 phút coi như không lệch.
 */
const REFRESH_MS = 10 * 60 * 1000;
const TOLERANCE_MS = 60 * 1000;
const PROBE_URL = "https://api.cloudinary.com/";

type SdkClock = { timestamp: () => number };
type Clock = { offsetMs: number; checkedAt: number | null };
const clock: Clock = { offsetMs: 0, checkedAt: null };
let pending: Promise<void> | null = null;
let installed = false;
let started = false;

export interface ClockDependencies {
  fetchImpl: (url: string, init: RequestInit) => Promise<Response>;
  now: () => number;
  log: (message: string) => void;
}

const defaults: ClockDependencies = {
  fetchImpl: (url, init) => fetch(url, init),
  now: () => Date.now(),
  log: (message) => console.warn(message),
};

/** Giây Unix theo giờ Cloudinary (giờ máy + độ lệch đã đo). */
export function cloudinaryNowSeconds(now: () => number = Date.now): number {
  return Math.floor((now() + clock.offsetMs) / 1000);
}

/** Cho SDK Cloudinary ký mọi yêu cầu (tải lên, xóa, link tải) theo `cloudinaryNowSeconds`. */
export function installCloudinaryClock(sdk: typeof cloudinary = cloudinary) {
  if (installed && sdk === cloudinary) return;
  // Kiểu của SDK không khai báo `utils.timestamp` nhưng mọi chữ ký của SDK đều gọi hàm này.
  (sdk.utils as unknown as SdkClock).timestamp = () => cloudinaryNowSeconds();
  if (sdk === cloudinary) installed = true;
}

/** Đo lại độ lệch giờ nếu quá 10 phút chưa đo (giờ máy đổi ngược cũng đo lại). Lỗi mạng giữ độ lệch cũ. */
export function syncCloudinaryClock(
  overrides: Partial<ClockDependencies> = {},
): Promise<void> {
  const deps = { ...defaults, ...overrides };
  installCloudinaryClock();
  const started = deps.now();
  if (
    clock.checkedAt !== null &&
    Math.abs(started - clock.checkedAt) < REFRESH_MS
  )
    return Promise.resolve();
  pending ??= (async () => {
    try {
      const response = await deps.fetchImpl(PROBE_URL, {
        method: "HEAD",
        signal: AbortSignal.timeout(3000),
      });
      const header = response.headers.get("date");
      const server = header ? Date.parse(header) : Number.NaN;
      if (!Number.isFinite(server)) return;
      const ended = deps.now();
      const diff = server - (started + ended) / 2;
      const offset = Math.abs(diff) > TOLERANCE_MS ? Math.round(diff) : 0;
      if (Math.abs(offset - clock.offsetMs) > TOLERANCE_MS)
        deps.log(
          offset
            ? `[upload] Giờ máy lệch ${Math.round(offset / 60000)} phút so với Cloudinary; ký yêu cầu theo giờ Cloudinary.`
            : "[upload] Giờ máy đã khớp Cloudinary.",
        );
      clock.offsetMs = offset;
      clock.checkedAt = ended;
    } catch {
      // Không đo được (mất mạng...): giữ độ lệch cũ, lần sau đo lại.
    } finally {
      pending = null;
    }
  })();
  return pending;
}

/** Server bật đồng hồ Cloudinary lúc khởi động và đo ngay một lần (test không bật nên không gọi mạng). */
export function startCloudinaryClock(
  overrides: Partial<ClockDependencies> = {},
): Promise<void> {
  started = true;
  return syncCloudinaryClock(overrides);
}

/** Đo lại chạy nền (không chặn việc tải tệp); chỉ khi server đã bật đồng hồ. */
export function refreshCloudinaryClock(): void {
  if (started) void syncCloudinaryClock();
}

/** Chỉ dùng trong test. */
export function resetCloudinaryClock() {
  clock.offsetMs = 0;
  clock.checkedAt = null;
  pending = null;
  started = false;
}
