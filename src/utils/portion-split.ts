import { Prisma } from "../generated/prisma/client";

const Decimal = Prisma.Decimal;
type D = Prisma.Decimal;

/**
 * Chia suất của các lô cho các thực đơn (cooking-batch-shared-planning): mỗi lô cộng đúng suất lô,
 * mỗi thực đơn cộng đúng phần của mình theo tỉ lệ `menus`. Làm tròn 2 chữ số như `planned_portions`.
 * Không có trọng số dương thì dồn cho thực đơn đầu tiên.
 */
export function splitPortionsMatrix(
  batches: readonly D[],
  menus: readonly number[],
): D[][] {
  if (!menus.length) return batches.map(() => []);
  const total = batches.reduce((sum, value) => sum.add(value), new Decimal(0));
  const weight = menus.reduce((sum, value) => sum + Math.max(0, value), 0);
  const targets = menus.map((value, index) =>
    weight > 0
      ? total.mul(Math.max(0, value)).div(weight).toDecimalPlaces(2)
      : index === 0
        ? total
        : new Decimal(0),
  );
  targets[targets.length - 1] = total.sub(
    targets.slice(0, -1).reduce((sum, value) => sum.add(value), new Decimal(0)),
  );
  const used = menus.map(() => new Decimal(0));
  return batches.map((portions, row) => {
    const last = row === batches.length - 1;
    const shares = targets.map((target, column) =>
      last
        ? target.sub(used[column])
        : total.isZero()
          ? new Decimal(0)
          : target.mul(portions).div(total).toDecimalPlaces(2),
    );
    if (!last)
      shares[shares.length - 1] = portions.sub(
        shares
          .slice(0, -1)
          .reduce((sum, value) => sum.add(value), new Decimal(0)),
      );
    shares.forEach((value, column) => {
      used[column] = used[column].add(value);
    });
    return shares.map((value) => Decimal.max(0, value));
  });
}
