import type { Prisma } from "../generated/prisma/client";

const MAX_SCHOOL_CODE_LENGTH = 80;

const LEVEL_PREFIXES: ReadonlyArray<readonly [RegExp, string]> = [
  [/^(?:trung\s+hoc\s+co\s+so|thcs)\b\s*/, "thcs"],
  [/^(?:trung\s+hoc\s+pho\s+thong|thpt)\b\s*/, "thpt"],
  [/^(?:tieu\s+hoc|th)\b\s*/, "th"],
  [/^(?:mau\s+giao|mg)\b\s*/, "mg"],
  [/^(?:mam\s+non|mn)\b\s*/, "mn"],
  [/^(?:lien\s+cap|lc)\b\s*/, "lc"],
];

function normalizeVietnameseAscii(value: string): string {
  return String(value || "")
    .replace(/[đĐ]/g, "d")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Sinh mã/slug chuẩn từ tên trường:
 * - "Trường Tiểu học Minh Khai" -> "thminhkhai"
 * - "Trường Tiểu học Minh Khai 1" -> "thminhkhai-01"
 * - "Trường Mẫu giáo Minh Khai" -> "mgminhkhai"
 * - "THPT Quốc Oai 3" -> "thptquocoai-03"
 */
export function generateBaseSchoolCode(schoolName: string): string {
  let normalized = normalizeVietnameseAscii(schoolName)
    .replace(/^(?:truong\s+hoc|truong)\b\s*/, "")
    .trim();

  let prefix = "";
  for (const [pattern, shortPrefix] of LEVEL_PREFIXES) {
    if (pattern.test(normalized)) {
      prefix = shortPrefix;
      normalized = normalized.replace(pattern, "").trim();
      break;
    }
  }

  let trailingSuffix = "";
  const trailingNumberMatch = normalized.match(/^(.*?)\s+(\d+)$/);
  if (trailingNumberMatch && trailingNumberMatch[1].trim()) {
    normalized = trailingNumberMatch[1].trim();
    const num = Number.parseInt(trailingNumberMatch[2], 10);
    trailingSuffix = `-${String(num).padStart(2, "0")}`;
  }

  const core = normalized.replace(/[^a-z0-9]/g, "");
  const stem = `${prefix}${core}` || "school";
  const maxStemLen = MAX_SCHOOL_CODE_LENGTH - trailingSuffix.length;
  return `${stem.slice(0, Math.max(1, maxStemLen))}${trailingSuffix}`;
}

/**
 * Chọn mã không trùng với `existingCodes` (không phân biệt hoa/thường):
 * nếu `baseCode` đã tồn tại thì tăng hậu tố `-01`, `-02`, ...
 */
export function pickUniqueSchoolCode(
  baseCode: string,
  existingCodes: Iterable<string>,
): string {
  const taken = new Set(
    Array.from(existingCodes, (c) =>
      String(c || "")
        .trim()
        .toLowerCase(),
    ).filter(Boolean),
  );
  const cleanBase =
    baseCode.trim().slice(0, MAX_SCHOOL_CODE_LENGTH) || "school";
  if (!taken.has(cleanBase.toLowerCase())) {
    return cleanBase;
  }

  const suffixMatch = cleanBase.match(/^(.*?)-(\d+)$/);
  const stem = suffixMatch ? suffixMatch[1] : cleanBase;
  let seq = suffixMatch ? Number.parseInt(suffixMatch[2], 10) + 1 : 1;

  while (true) {
    const suffix = `-${String(seq).padStart(2, "0")}`;
    const candidate = `${stem.slice(0, Math.max(1, MAX_SCHOOL_CODE_LENGTH - suffix.length))}${suffix}`;
    if (!taken.has(candidate.toLowerCase())) {
      return candidate;
    }
    seq += 1;
  }
}

type SchoolCodeReader = Pick<Prisma.TransactionClient, "school">;

/**
 * Cấp mã trường khi tạo trường mới:
 * - Nếu người dùng/hồ sơ chủ động truyền `requestedCode` thì giữ nguyên (để DB bắt trùng nếu có).
 * - Nếu không truyền `requestedCode` thì tự sinh từ `schoolName` và tránh trùng bằng hậu tố tuần tự.
 */
export async function resolveSchoolCodeForCreate(
  db: SchoolCodeReader,
  schoolName: string,
  requestedCode?: string | null,
): Promise<string> {
  const requested =
    typeof requestedCode === "string" ? requestedCode.trim() : "";
  if (requested) {
    return requested;
  }

  const baseCode = generateBaseSchoolCode(schoolName);
  const existing = await db.school.findMany({
    where: { code: { not: null } },
    select: { code: true },
  });
  return pickUniqueSchoolCode(
    baseCode,
    existing.map((row) => row.code).filter((c): c is string => Boolean(c)),
  );
}
