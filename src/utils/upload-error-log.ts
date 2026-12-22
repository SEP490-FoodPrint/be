/**
 * Ghi log lỗi gốc khi tải tệp lên Cloudinary thất bại (specs/supply-round-qa-fixes phần D). Người dùng vẫn thấy câu chung;
 * log chỉ gồm tên lỗi, mã HTTP và thông điệp của Cloudinary, không có khóa bí mật.
 */
const SECRET_KEYS = ["CLOUDINARY_API_SECRET", "CLOUDINARY_API_KEY"] as const;

function redact(text: string): string {
  let result = text;
  for (const key of SECRET_KEYS) {
    const value = process.env[key];
    if (value && value.trim().length >= 4)
      result = result.split(value).join("[redacted]");
  }
  return result.slice(0, 500);
}

export function describeUploadError(error: unknown): {
  name: string;
  httpCode: number | null;
  message: string;
} {
  const source =
    error && typeof error === "object"
      ? (error as {
          name?: unknown;
          message?: unknown;
          http_code?: unknown;
          error?: { message?: unknown; http_code?: unknown };
        })
      : null;
  const nested = source?.error;
  const httpCode = source?.http_code ?? nested?.http_code;
  const text = [source?.message, nested?.message].find(
    (value): value is string => typeof value === "string",
  );
  const message =
    text ?? (error instanceof Error ? error.name : "Lỗi không rõ khi tải tệp");
  return {
    name: typeof source?.name === "string" ? source.name : typeof error,
    httpCode: typeof httpCode === "number" ? httpCode : null,
    message: redact(message),
  };
}

export function logUploadError(
  scope: string,
  error: unknown,
  context: Record<string, string | number | undefined> = {},
  log: (message: string, detail: unknown) => void = console.error,
): void {
  log(`[upload] ${scope} failed`, {
    ...context,
    ...describeUploadError(error),
  });
}
