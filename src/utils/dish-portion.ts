import { Prisma } from "../generated/prisma/client";

const Decimal = Prisma.Decimal;
type DecimalInput = Prisma.Decimal | string | number;

const SCALED_UNITS = new Set(["g", "mg", "kg", "ml", "l", "lít", "lit"]);

const normalizeUnit = (unit: string) =>
  unit.normalize("NFC").trim().toLowerCase();

/** Nhận diện các đơn vị khối lượng/thể tích dùng trong tính mẫu và lập mẻ. */
export function isScaledUnit(unit: string) {
  return SCALED_UNITS.has(normalizeUnit(unit));
}

/**
 * Kiểm tra mốc chuẩn so với công thức (FR-004). Không quy đổi đơn vị.
 * S = tổng `requiredQuantity` của mọi dòng (nguyên liệu chính và gia vị) có đơn vị trùng mốc chuẩn.
 * - Không dòng nào cùng đơn vị: mốc chuẩn > 0.
 * - Mốc dùng đơn vị đếm và có dòng cùng đơn vị: mốc chuẩn = S.
 * - Mốc thuộc nhóm khác: mốc chuẩn ≥ S nếu mọi dòng cùng đơn vị, > S nếu có dòng khác đơn vị.
 * Trả về thông báo lỗi, hoặc null nếu hợp lệ.
 */
export function standardQuantityIssue(
  lines: readonly { requiredQuantity: DecimalInput; unit: string }[],
  standardQuantity: DecimalInput,
  standardUnit: string,
  standardGroup?: "MASS" | "VOLUME" | "COUNT" | "OTHER",
): string | null {
  const standard = new Decimal(standardQuantity);
  if (!standard.isFinite() || !standard.gt(0))
    return "Mốc chuẩn phải lớn hơn 0";
  const unit = normalizeUnit(standardUnit);
  const same = lines.filter((line) => normalizeUnit(line.unit) === unit);
  if (!same.length) return null;
  const total = same.reduce(
    (sum, line) => sum.add(new Decimal(line.requiredQuantity)),
    new Decimal(0),
  );
  if (standardGroup === "COUNT") {
    return standard.eq(total)
      ? null
      : `Mốc chuẩn phải bằng ${total.toString()} ${unit} (tổng nguyên liệu và gia vị cùng đơn vị)`;
  }
  const strict = same.length !== lines.length;
  if (strict ? standard.gt(total) : standard.gte(total)) return null;
  return strict
    ? `Mốc chuẩn phải lớn hơn ${total.toString()} ${unit} (tổng nguyên liệu và gia vị cùng đơn vị, món còn nguyên liệu dùng đơn vị khác)`
    : `Mốc chuẩn phải lớn hơn hoặc bằng ${total.toString()} ${unit} (tổng nguyên liệu và gia vị cùng đơn vị)`;
}

/**
 * Định lượng 1 suất chưa làm tròn = required × portion / standard.
 * Dùng khi cần nhân với số suất rồi mới làm tròn ở tổng (vd. lượng đặt hàng).
 */
export function exactDishQuantity(
  requiredQuantity: DecimalInput,
  portionQuantity: DecimalInput,
  standardQuantity: DecimalInput,
): Prisma.Decimal {
  const standard = new Decimal(standardQuantity);
  if (!standard.gt(0)) throw new RangeError("Mốc chuẩn phải lớn hơn 0");
  return new Decimal(requiredQuantity)
    .mul(new Decimal(portionQuantity))
    .div(standard);
}

/**
 * Định lượng 1 suất = required × portion / standard, làm tròn 3 chữ số thập phân ROUND_HALF_UP (FR-003).
 */
export function scaleDishQuantity(
  requiredQuantity: DecimalInput,
  portionQuantity: DecimalInput,
  standardQuantity: DecimalInput,
): Prisma.Decimal {
  return exactDishQuantity(
    requiredQuantity,
    portionQuantity,
    standardQuantity,
  ).toDecimalPlaces(3, Decimal.ROUND_HALF_UP);
}

/**
 * Tính định lượng 1 suất cho từng dòng công thức mốc chuẩn.
 * Nhân tỉ lệ khẩu phần cho tất cả các đơn vị.
 * `portionQuantity` null/undefined nghĩa là dùng đúng mốc chuẩn (tỉ lệ 1, thực đơn toàn trường).
 * `exact`: không làm tròn định lượng 1 suất (người gọi tự làm tròn ở tổng).
 */
export function scaleDishLines<
  L extends { requiredQuantity: DecimalInput; unit: string },
>(
  standardQuantity: DecimalInput,
  portionQuantity: DecimalInput | null | undefined,
  lines: readonly L[],
  { exact = false }: { exact?: boolean } = {},
): (Omit<L, "requiredQuantity"> & { requiredQuantity: Prisma.Decimal })[] {
  const portion = portionQuantity ?? standardQuantity;
  const scale = exact ? exactDishQuantity : scaleDishQuantity;
  return lines.map((line) => ({
    ...line,
    requiredQuantity: scale(line.requiredQuantity, portion, standardQuantity),
  }));
}

/**
 * Định lượng 1 suất của món cho một khối: tìm khẩu phần của khối rồi tính theo `scaleDishLines`.
 * Trả về null nếu món chưa khai báo khẩu phần cho khối này.
 */
export function gradeDishLines<
  L extends { requiredQuantity: DecimalInput; unit: string },
>(
  dish: {
    standardQuantity: DecimalInput;
    gradeRecipes: readonly { gradeId: string; portionQuantity: DecimalInput }[];
  },
  gradeId: string,
  lines: readonly L[],
) {
  const portion = dish.gradeRecipes.find(
    (recipe) => recipe.gradeId === gradeId,
  )?.portionQuantity;
  if (portion === undefined) return null;
  return scaleDishLines(dish.standardQuantity, portion, lines);
}
