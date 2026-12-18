import GLPK, { type LP } from "glpk.js";
import { Prisma } from "../../generated/prisma/client";
import { HttpError } from "../../utils/http-error";
import { convertQuantity } from "../kitchen/kitchen.service";

const D = Prisma.Decimal;
let solver: ReturnType<typeof GLPK> | undefined;
export interface MaterialLine {
  ingredientId: string;
  quantityPerPortion: string;
  unit: string;
}
export interface MaterialSource {
  ingredientName?: string;
  batchId: string;
  dishId: string;
  ingredientLotId: string;
  ingredientId: string;
  quantity: string;
  unit: string;
}
export interface MaterialDemand {
  id: string;
  className: string;
  gradeId: string;
  gradeName: string;
  dishId: string;
  mealType: string;
  portions: number;
  recipes: { batchId: string; lines: MaterialLine[] }[];
}
export interface MaterialEntry {
  demandId: string;
  batchId: string;
  dishId: string;
  theoreticalPortions: string;
  allocatedPortions: string;
  materials: {
    ingredientName?: string;
    ingredientLotId: string;
    ingredientId: string;
    quantity: string;
    quantityPerPortion: string;
    unit: string;
  }[];
}

/** Keep amount and dimension together; unknown count units only match themselves. */
export function canonicalAmount(quantity: string, unit: string) {
  for (const target of ["g", "ml"]) {
    try {
      return {
        quantity: convertQuantity(new D(quantity), unit, target),
        unit: target,
      };
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
    }
  }
  const normalized = unit.trim().normalize("NFC").toLowerCase();
  if (!normalized || new D(quantity).lt(0))
    throw new HttpError(409, "Đơn vị hoặc lượng nguyên liệu không hợp lệ");
  return { quantity: new D(quantity), unit: normalized };
}

export function balanceHundredths(values: string[], target: number): string[] {
  const rows = values.map((value, index) => {
    const scaled = new D(value).mul(100);
    const whole = scaled.floor();
    return { index, value: new D(value), whole, fraction: scaled.sub(whole) };
  });
  const exact = values.reduce((sum, value) => sum.add(value), new D(0));
  if (exact.sub(target).abs().gt("0.000000001"))
    throw new HttpError(409, "Phương án chưa đáp ứng đủ nhu cầu lớp");
  const missing = new D(target)
    .mul(100)
    .sub(rows.reduce((sum, row) => sum.add(row.whole), new D(0)))
    .toNumber();
  if (!Number.isInteger(missing) || missing < 0 || missing > rows.length)
    throw new HttpError(409, "Không đủ để chia đều suất.");
  const order = [...rows].sort(
    (a, b) =>
      b.fraction.cmp(a.fraction) || a.value.cmp(b.value) || a.index - b.index,
  );
  for (const row of order.slice(0, missing)) row.whole = row.whole.add(1);
  return rows.map((row) => row.whole.div(100).toFixed(2));
}

/** Đếm theo cái/quả: chấp nhận thiếu dưới 1 đơn vị do chia lô nấu chung theo tỉ lệ. */
const COUNT_ROUNDING = new D("0.5");
/** Lô lưu kg/lít 3 chữ số thập phân (làm tròn tới 1 g/ml): mỗi lô lệch tối đa 0,5 g/ml. */
const MEASURED_ROUNDING_PER_LOT = new D("0.5");
const NUMERIC_SLACK = new D("0.000001");

/**
 * Lượng mỗi nguyên liệu (đơn vị chuẩn) được phép cấp thiếu so với định lượng chỉ vì làm tròn
 * lượng lô hoặc phần chia lô nấu chung. Thiếu thật (vượt mức này) vẫn báo không đủ.
 */
export function roundingTolerances(sources: MaterialSource[]) {
  const lots = new Map<string, { unit: string; lots: Set<string> }>();
  for (const source of sources) {
    const amount = canonicalAmount(source.quantity, source.unit);
    const row = lots.get(source.ingredientId) ?? {
      unit: amount.unit,
      lots: new Set<string>(),
    };
    row.lots.add(source.ingredientLotId);
    lots.set(source.ingredientId, row);
  }
  return new Map(
    [...lots].map(([ingredientId, row]) => [
      ingredientId,
      row.unit === "g" || row.unit === "ml"
        ? MEASURED_ROUNDING_PER_LOT.mul(row.lots.size)
        : COUNT_ROUNDING,
    ]),
  );
}

/** Số suất tối đa một lô đáp ứng được từ lượng còn lại (giới hạn bởi nguyên liệu ít nhất). */
function supportablePortions(
  lines: MaterialLine[],
  remaining: {
    batchId: string;
    ingredientId: string;
    quantity: Prisma.Decimal;
  }[],
  batchId: string,
) {
  return lines.reduce<Prisma.Decimal | null>((min, line) => {
    const standard = canonicalAmount(line.quantityPerPortion, line.unit);
    if (!standard.quantity.gt(0)) return min;
    const available = remaining
      .filter(
        (s) => s.batchId === batchId && s.ingredientId === line.ingredientId,
      )
      .reduce((sum, s) => sum.add(s.quantity), new D(0));
    const portions = available.div(standard.quantity);
    return min === null || portions.lt(min) ? portions : min;
  }, null);
}

/** Lấy lượng nguyên liệu cho số suất lý thuyết; không vượt lượng còn trong lô. */
function takeMaterials(
  lines: MaterialLine[],
  remaining: {
    batchId: string;
    ingredientId: string;
    ingredientLotId: string;
    unit: string;
    quantity: Prisma.Decimal;
  }[],
  batchId: string,
  portions: Prisma.Decimal,
) {
  const materials: MaterialEntry["materials"] = [];
  for (const line of lines) {
    const standard = canonicalAmount(line.quantityPerPortion, line.unit);
    const sources = remaining.filter(
      (source) =>
        source.batchId === batchId && source.ingredientId === line.ingredientId,
    );
    const available = sources.reduce((sum, s) => sum.add(s.quantity), new D(0));
    const exact = standard.quantity.mul(portions).toDecimalPlaces(9);
    if (exact.sub(available).gt(NUMERIC_SLACK))
      throw new HttpError(409, "Chưa chia được suất. Vui lòng tính lại.");
    // Làm tròn 9 chữ số có thể nhích hơn lượng còn 1e-9: lấy đúng lượng còn (vẫn trong sai số kiểm tra).
    let required = D.min(exact, available);
    for (const source of sources) {
      if (source.unit !== standard.unit)
        throw new HttpError(409, "Đơn vị không tương thích");
      const used = D.min(required, source.quantity);
      if (used.gt(0)) {
        materials.push({
          ingredientLotId: source.ingredientLotId,
          ingredientId: source.ingredientId,
          quantity: used.toFixed(9),
          quantityPerPortion: standard.quantity.toFixed(9),
          unit: standard.unit,
        });
        source.quantity = source.quantity.sub(used);
        required = required.sub(used);
      }
    }
  }
  return materials;
}

/** Ghi nhận phần nguyên liệu cấp thiếu do làm tròn; vượt mức cho phép thì báo không đủ. */
export function chargeRoundingShortfall(
  budget: Map<string, Prisma.Decimal>,
  lines: MaterialLine[],
  missingPortions: Prisma.Decimal,
) {
  if (!missingPortions.gt(0)) return;
  for (const line of lines) {
    const standard = canonicalAmount(line.quantityPerPortion, line.unit);
    const left = (budget.get(line.ingredientId) ?? new D(0)).sub(
      standard.quantity.mul(missingPortions),
    );
    if (left.lt(NUMERIC_SLACK.neg()))
      throw new HttpError(
        409,
        "Nguyên liệu hoặc phạm vi lô không đáp ứng đủ nhu cầu",
      );
    budget.set(line.ingredientId, left);
  }
}

/**
 * Các mẻ cùng món, cùng thực đơn lệch tỉ lệ nguyên liệu (vd. mẻ Đợt 1 thiếu bánh mì, mẻ Đợt 2 thừa):
 * bếp thực tế gộp chung nên lớp được lấy từng nguyên liệu từ mẻ còn hàng. Mỗi dòng (lớp × mẻ) vẫn chỉ
 * lấy lô của mẻ đó; tổng từng nguyên liệu của lớp = định lượng × suất lý thuyết của lớp.
 */
function planPooledAllocation(
  demands: MaterialDemand[],
  sources: MaterialSource[],
  deadline: number,
) {
  const glpk = (solver ??= GLPK());
  const lp: LP = {
    name: "meal-materials-pooled",
    objective: { direction: glpk.GLP_MIN, name: "slack", vars: [] },
    subjectTo: [],
    bounds: [],
    binaries: [],
  };
  const capacities = new Map<
    string,
    { amount: Prisma.Decimal; unit: string }
  >();
  const key = (batchId: string, ingredientId: string) =>
    batchId + ":" + ingredientId;
  for (const source of sources) {
    const amount = canonicalAmount(source.quantity, source.unit);
    const id = key(source.batchId, source.ingredientId);
    const previous = capacities.get(id);
    if (previous && previous.unit !== amount.unit)
      throw new HttpError(409, "Đơn vị nguồn không tương thích");
    capacities.set(id, {
      amount: amount.quantity.add(previous?.amount ?? 0),
      unit: amount.unit,
    });
  }
  const tolerances = roundingTolerances(sources);
  const shares: {
    name: string;
    demand: number;
    batchId: string;
    line: MaterialLine;
    standard: Prisma.Decimal;
  }[] = [];
  const links: { name: string; demand: number; batchId: string }[] = [];
  const usage = new Map<string, { name: string; coef: number }[]>();
  for (const [index, demand] of demands.entries()) {
    if (Date.now() >= deadline)
      throw new HttpError(409, "Tính quá lâu. Vui lòng thử lại.");
    const lines = demand.recipes[0]?.lines ?? [];
    if (!lines.length)
      throw new HttpError(
        409,
        "Chưa có định lượng nguyên liệu hợp lệ cho món và khối",
      );
    const slack = "s" + index;
    lp.bounds!.push({
      name: slack,
      type: glpk.GLP_DB,
      lb: 0,
      ub: demand.portions,
    });
    lp.objective.vars.push({ name: slack, coef: 1 });
    for (const line of lines) {
      const standard = canonicalAmount(line.quantityPerPortion, line.unit);
      const vars = [{ name: slack, coef: 1 }];
      for (const recipe of demand.recipes) {
        const capacity = capacities.get(key(recipe.batchId, line.ingredientId));
        if (!capacity || capacity.unit !== standard.unit) continue;
        let link = links.find(
          (item) => item.demand === index && item.batchId === recipe.batchId,
        );
        if (!link) {
          link = {
            name: "y" + links.length,
            demand: index,
            batchId: recipe.batchId,
          };
          links.push(link);
          lp.binaries!.push(link.name);
        }
        const name = "z" + shares.length;
        shares.push({
          name,
          demand: index,
          batchId: recipe.batchId,
          line,
          standard: standard.quantity,
        });
        lp.bounds!.push({ name, type: glpk.GLP_LO, lb: 0, ub: 0 });
        vars.push({ name, coef: 1 });
        lp.subjectTo.push({
          name: "link" + name,
          vars: [
            { name, coef: 1 },
            { name: link.name, coef: -demand.portions },
          ],
          bnds: { type: glpk.GLP_UP, lb: 0, ub: 0 },
        });
        const id = key(recipe.batchId, line.ingredientId);
        usage.set(id, [
          ...(usage.get(id) ?? []),
          { name, coef: standard.quantity.toNumber() },
        ]);
      }
      lp.subjectTo.push({
        name: "d" + index + "_" + line.ingredientId,
        vars,
        bnds: { type: glpk.GLP_FX, lb: demand.portions, ub: demand.portions },
      });
    }
  }
  for (const [id, vars] of usage)
    lp.subjectTo.push({
      name: "c" + lp.subjectTo.length,
      vars,
      bnds: {
        type: glpk.GLP_UP,
        lb: 0,
        ub: capacities.get(id)!.amount.toNumber(),
      },
    });
  for (const [ingredientId, tolerance] of tolerances)
    lp.subjectTo.push({
      name: "rounding" + lp.subjectTo.length,
      vars: demands.flatMap((demand, index) => {
        const line = demand.recipes[0]?.lines.find(
          (item) => item.ingredientId === ingredientId,
        );
        return line
          ? [
              {
                name: "s" + index,
                coef: canonicalAmount(
                  line.quantityPerPortion,
                  line.unit,
                ).quantity.toNumber(),
              },
            ]
          : [];
      }),
      bnds: { type: glpk.GLP_UP, lb: 0, ub: tolerance.toNumber() },
    });
  const solve = () =>
    glpk.solve(lp, {
      tmlim: Math.max(0.001, (deadline - Date.now()) / 1000),
      msglev: glpk.GLP_MSG_OFF,
      presol: true,
    });
  const feasible = (status: number) =>
    [glpk.GLP_OPT, glpk.GLP_FEAS].includes(status);
  let result = solve();
  if (!feasible(result.result.status))
    throw new HttpError(
      409,
      "Nguyên liệu hoặc phạm vi lô không đáp ứng đủ nhu cầu",
    );
  // Hụt (chỉ do làm tròn) ít nhất trước, rồi ít liên kết lớp × mẻ nhất.
  if (Date.now() < deadline - 2000) {
    lp.subjectTo.push({
      name: "minimum_slack",
      vars: [...lp.objective.vars],
      bnds: { type: glpk.GLP_UP, lb: 0, ub: result.result.z + 1e-9 },
    });
    lp.objective.vars = links.map((link) => ({ name: link.name, coef: 1 }));
    const linked = solve();
    if (feasible(linked.result.status)) result = linked;
  }

  const remaining = sources.map((source) => ({
    ...source,
    ...canonicalAmount(source.quantity, source.unit),
  }));
  const available = (batchId: string, ingredientId: string) =>
    remaining
      .filter((s) => s.batchId === batchId && s.ingredientId === ingredientId)
      .reduce((sum, s) => sum.add(s.quantity), new D(0));
  const entries: MaterialEntry[] = [];
  for (const [index, demand] of demands.entries()) {
    const lines = demand.recipes[0].lines;
    const batchIds = demand.recipes.map((recipe) => recipe.batchId);
    // Suất quy đổi của từng nguyên liệu lấy ở từng mẻ, không vượt lượng còn của mẻ.
    const amounts = lines.map((line) => {
      const standard = canonicalAmount(
        line.quantityPerPortion,
        line.unit,
      ).quantity;
      return batchIds.map((batchId) => {
        const share = shares.find(
          (item) =>
            item.demand === index &&
            item.batchId === batchId &&
            item.line.ingredientId === line.ingredientId,
        );
        const value = new D(share ? (result.result.vars[share.name] ?? 0) : 0);
        if (value.lt("0.0000001")) return new D(0);
        return D.min(
          value.toDecimalPlaces(12, D.ROUND_DOWN),
          available(batchId, line.ingredientId)
            .div(standard)
            .toDecimalPlaces(12, D.ROUND_DOWN),
        );
      });
    });
    const totals = amounts.map((row) =>
      row.reduce((sum, v) => sum.add(v), new D(0)),
    );
    const served = D.min(new D(demand.portions), ...totals);
    if (!served.gt(0))
      throw new HttpError(409, "Chưa chia được suất. Vui lòng tính lại.");
    chargeRoundingShortfall(
      tolerances,
      lines,
      new D(demand.portions).sub(served),
    );
    // Mọi nguyên liệu của lớp cùng đúng số suất lý thuyết: bớt phần dư từ mẻ sau cùng.
    for (const [lineIndex, row] of amounts.entries()) {
      let excess = totals[lineIndex].sub(served);
      for (let b = row.length - 1; b >= 0 && excess.gt(0); b--) {
        const cut = D.min(excess, row[b]);
        row[b] = row[b].sub(cut);
        excess = excess.sub(cut);
      }
    }
    const rows = batchIds
      .map((batchId, b) => ({
        batchId,
        theoretical: amounts
          .reduce((sum, row) => sum.add(row[b]), new D(0))
          .div(lines.length)
          .toDecimalPlaces(12),
        materials: lines.flatMap((line, lineIndex) =>
          amounts[lineIndex][b].gt(0)
            ? takeMaterials([line], remaining, batchId, amounts[lineIndex][b])
            : [],
        ),
      }))
      .filter((row) => row.theoretical.gt(0) && row.materials.length);
    const total = rows.reduce((sum, row) => sum.add(row.theoretical), new D(0));
    const rounded = balanceHundredths(
      rows.map((row) =>
        row.theoretical.mul(demand.portions).div(total).toString(),
      ),
      demand.portions,
    );
    for (const [rowIndex, row] of rows.entries())
      entries.push({
        demandId: demand.id,
        batchId: row.batchId,
        dishId: demand.dishId,
        theoreticalPortions: row.theoretical.toFixed(12),
        allocatedPortions: rounded[rowIndex],
        materials: row.materials,
      });
  }
  return {
    entries,
    optimal: false,
    remaining: remaining.map((source) => ({
      ...source,
      quantity: source.quantity.toFixed(9),
    })),
  };
}

export function planMaterialAllocation(
  demands: MaterialDemand[],
  sources: MaterialSource[],
  deadline = Date.now() + 10000,
) {
  if (!demands.length) throw new HttpError(409, "Chưa có nhu cầu để phân bổ");
  // GLPK registers process listeners when instantiated. Reuse its synchronous solver.
  const glpk = (solver ??= GLPK());
  const lp: LP = {
    name: "meal-materials",
    objective: { direction: glpk.GLP_MIN, name: "links", vars: [] },
    subjectTo: [],
    bounds: [],
    binaries: [],
  };
  const pairs: {
    name: string;
    demand: MaterialDemand;
    batchId: string;
    lines: MaterialLine[];
  }[] = [];
  const capacities = new Map<
    string,
    { amount: Prisma.Decimal; unit: string }
  >();
  const key = (batchId: string, ingredientId: string) =>
    batchId + ":" + ingredientId;
  const demandRows: LP["subjectTo"] = [];
  for (const source of sources) {
    const amount = canonicalAmount(source.quantity, source.unit);
    const id = key(source.batchId, source.ingredientId);
    const previous = capacities.get(id);
    if (previous && previous.unit !== amount.unit)
      throw new HttpError(409, "Đơn vị nguồn không tương thích");
    capacities.set(id, {
      amount: amount.quantity.add(previous?.amount ?? 0),
      unit: amount.unit,
    });
  }
  for (const demand of demands) {
    if (Date.now() >= deadline)
      throw new HttpError(
        409,
        "Chưa tính xong phương án trong giới hạn thời gian; vui lòng thử lại",
      );
    for (const recipe of demand.recipes) {
      const usable =
        recipe.lines.length > 0 &&
        recipe.lines.every((line) => {
          const capacity = capacities.get(
            key(recipe.batchId, line.ingredientId),
          );
          return (
            capacity &&
            canonicalAmount(line.quantityPerPortion, line.unit).unit ===
              capacity.unit
          );
        });
      if (!usable) continue;
      const name = "x" + pairs.length,
        binary = "y" + pairs.length;
      pairs.push({
        name,
        demand,
        batchId: recipe.batchId,
        lines: recipe.lines,
      });
      lp.binaries!.push(binary);
      lp.bounds!.push({ name, type: glpk.GLP_LO, lb: 0, ub: 0 });
      lp.subjectTo.push({
        name: "link" + name,
        vars: [
          { name, coef: 1 },
          { name: binary, coef: -demand.portions },
        ],
        bnds: { type: glpk.GLP_UP, ub: 0, lb: 0 },
      });
      lp.objective.vars.push({ name: binary, coef: 1 });
    }
    const row = {
      name: "d" + lp.subjectTo.length,
      vars: pairs
        .filter((pair) => pair.demand === demand)
        .map((pair) => ({ name: pair.name, coef: 1 })),
      bnds: { type: glpk.GLP_FX, lb: demand.portions, ub: demand.portions },
    };
    demandRows.push(row);
    lp.subjectTo.push(row);
  }
  for (const [id, capacity] of capacities) {
    const vars = pairs.flatMap((pair) =>
      pair.lines
        .filter((line) => key(pair.batchId, line.ingredientId) === id)
        .map((line) => ({
          name: pair.name,
          coef: canonicalAmount(
            line.quantityPerPortion,
            line.unit,
          ).quantity.toNumber(),
        })),
    );
    lp.subjectTo.push({
      name: "c" + lp.subjectTo.length,
      vars,
      bnds: { type: glpk.GLP_UP, lb: 0, ub: capacity.amount.toNumber() },
    });
  }
  const solve = () =>
    glpk.solve(lp, {
      tmlim: Math.max(0.001, (deadline - Date.now()) / 1000),
      msglev: glpk.GLP_MSG_OFF,
      presol: true,
    });
  const feasible = (status: number) =>
    [glpk.GLP_OPT, glpk.GLP_FEAS].includes(status);
  const tolerances = roundingTolerances(sources);
  let result = solve();
  let linksSolved = true;
  if (!feasible(result.result.status)) {
    // Thiếu chỉ do làm tròn lượng lô / phần chia lô nấu chung: cho mỗi lớp thiếu một phần suất,
    // nhưng lượng thiếu của từng nguyên liệu không vượt mức làm tròn. Ưu tiên thiếu ít nhất.
    const linkObjective = lp.objective.vars;
    const slackVars = demands.map((demand, index) => {
      const name = "s" + index;
      lp.bounds!.push({ name, type: glpk.GLP_DB, lb: 0, ub: demand.portions });
      demandRows[index].vars.push({ name, coef: 1 });
      return name;
    });
    for (const [ingredientId, tolerance] of tolerances)
      lp.subjectTo.push({
        name: "rounding" + lp.subjectTo.length,
        vars: demands.flatMap((demand, index) => {
          const line = demand.recipes[0]?.lines.find(
            (item) => item.ingredientId === ingredientId,
          );
          return line
            ? [
                {
                  name: slackVars[index],
                  coef: canonicalAmount(
                    line.quantityPerPortion,
                    line.unit,
                  ).quantity.toNumber(),
                },
              ]
            : [];
        }),
        bnds: { type: glpk.GLP_UP, lb: 0, ub: tolerance.toNumber() },
      });
    lp.objective.vars = slackVars.map((name) => ({ name, coef: 1 }));
    const minimal = solve();
    if (!feasible(minimal.result.status))
      return planPooledAllocation(demands, sources, deadline);
    lp.subjectTo.push({
      name: "minimum_slack",
      vars: slackVars.map((name) => ({ name, coef: 1 })),
      bnds: { type: glpk.GLP_UP, lb: 0, ub: minimal.result.z + 1e-9 },
    });
    lp.objective.vars = linkObjective;
    const linked = solve();
    linksSolved = feasible(linked.result.status);
    result = linksSolved ? linked : minimal;
  }
  const optimalLinks = linksSolved && result.result.status === glpk.GLP_OPT;
  if (optimalLinks && Date.now() < deadline - 2000) {
    lp.subjectTo.push({
      name: "minimum_links",
      vars: [...lp.objective.vars],
      bnds: { type: glpk.GLP_FX, lb: result.result.z, ub: result.result.z },
    });
    const groups = new Map<string, string>();
    const objective: { name: string; coef: number }[] = [];
    for (const [index, pair] of pairs.entries()) {
      const id = pair.batchId + ":" + pair.demand.gradeId;
      let binary = groups.get(id);
      if (!binary) {
        binary = "g" + groups.size;
        groups.set(id, binary);
        lp.binaries!.push(binary);
        objective.push({ name: binary, coef: 1 });
      }
      lp.subjectTo.push({
        name: "grade" + index,
        vars: [
          { name: "y" + index, coef: 1 },
          { name: binary, coef: -1 },
        ],
        bnds: { type: glpk.GLP_UP, lb: 0, ub: 0 },
      });
    }
    lp.objective.vars = objective;
    const second = solve();
    if ([glpk.GLP_OPT, glpk.GLP_FEAS].includes(second.result.status))
      result = second;
    if (second.result.status === glpk.GLP_OPT && Date.now() < deadline - 2000) {
      lp.subjectTo.push({
        name: "minimum_grade_links",
        vars: objective,
        bnds: { type: glpk.GLP_FX, lb: second.result.z, ub: second.result.z },
      });
      const batchOrder = [...new Set(sources.map((source) => source.batchId))];
      lp.objective.vars = pairs.map((pair) => ({
        name: pair.name,
        coef:
          (batchOrder.indexOf(pair.batchId) + 1) *
          (demands.length - demands.indexOf(pair.demand)),
      }));
      const third = solve();
      if ([glpk.GLP_OPT, glpk.GLP_FEAS].includes(third.result.status))
        result = third;
    }
  }
  const remaining = sources.map((source) => ({
    ...source,
    ...canonicalAmount(source.quantity, source.unit),
  }));
  const entries: MaterialEntry[] = [];
  for (const demand of demands) {
    const selected = pairs.filter(
      (pair) =>
        pair.demand === demand && (result.result.vars[pair.name] ?? 0) > 1e-10,
    );
    const values = selected.map((pair) =>
      new D(result.result.vars[pair.name]).toDecimalPlaces(12),
    );
    const slack = new D(result.result.vars["s" + demands.indexOf(demand)] ?? 0);
    const difference = new D(demand.portions).sub(
      values.reduce((sum, v) => sum.add(v), new D(0)),
    );
    if (
      !values.length ||
      difference.lt(NUMERIC_SLACK.neg()) ||
      difference.gt(slack.add(NUMERIC_SLACK))
    )
      throw new HttpError(409, "Chưa chia được suất. Vui lòng tính lại.");
    values[values.length - 1] = values[values.length - 1].add(difference);
    // Suất lý thuyết không vượt lượng còn trong lô; phần hụt (chỉ do làm tròn) tính vào mức cho phép.
    const theoretical = selected.map((pair, index) => {
      const supportable = supportablePortions(
        pair.lines,
        remaining,
        pair.batchId,
      );
      const value =
        supportable && supportable.lt(values[index])
          ? supportable.toDecimalPlaces(12, D.ROUND_DOWN)
          : values[index];
      chargeRoundingShortfall(tolerances, pair.lines, values[index].sub(value));
      return value;
    });
    const total = theoretical.reduce((sum, v) => sum.add(v), new D(0));
    if (!total.gt(0))
      throw new HttpError(409, "Chưa chia được suất. Vui lòng tính lại.");
    // Số suất hiển thị của lớp vẫn đúng nhu cầu; chia theo tỉ lệ suất lý thuyết.
    const rounded = balanceHundredths(
      theoretical.map((value) =>
        total.eq(demand.portions)
          ? value.toString()
          : value.mul(demand.portions).div(total).toString(),
      ),
      demand.portions,
    );
    for (const [index, pair] of selected.entries()) {
      const materials = takeMaterials(
        pair.lines,
        remaining,
        pair.batchId,
        theoretical[index],
      );
      if (!materials.length)
        throw new HttpError(409, "Lượng cấp quá nhỏ. Kiểm tra lại.");
      entries.push({
        demandId: demand.id,
        batchId: pair.batchId,
        dishId: demand.dishId,
        theoreticalPortions: theoretical[index].toFixed(12),
        allocatedPortions: rounded[index],
        materials,
      });
    }
  }
  return {
    entries,
    optimal: optimalLinks && result.result.status === glpk.GLP_OPT,
    remaining: remaining.map((source) => ({
      ...source,
      quantity: source.quantity.toFixed(9),
    })),
  };
}

export function verifyStoredMaterialAllocations(
  data: import("./meal-allocation.repository").AllocationDay,
): boolean {
  const used = new Map<string, Prisma.Decimal>();
  for (const demand of data.demands) {
    // Theo món của lớp: tổng nguyên liệu = định lượng × tổng suất lý thuyết các dòng (mẻ) của món.
    const byIngredient = new Map<
      string,
      { amount: Prisma.Decimal; standard: Prisma.Decimal; unit: string }
    >();
    const portionsByDish = new Map<string, Prisma.Decimal>();
    const rowsByDish = new Map<string, number>();
    for (const row of demand.MealAllocation?.mealAllocationBatches ?? []) {
      if (row.allocationVersion !== 2) continue;
      if (!row.materials?.length || !row.theoreticalPortions?.gt(0))
        return false;
      const batch = data.batches.find((b) => b.id === row.cookingBatchId);
      if (!batch) return false;
      portionsByDish.set(
        row.dishId,
        (portionsByDish.get(row.dishId) ?? new D(0)).add(
          row.theoreticalPortions,
        ),
      );
      rowsByDish.set(row.dishId, (rowsByDish.get(row.dishId) ?? 0) + 1);
      for (const material of row.materials) {
        const source = batch.cookingBatchLots?.find(
          (l) =>
            l.dishId === row.dishId &&
            l.ingredientLotId === material.ingredientLotId,
        );
        if (
          !source ||
          !material.quantity.gt(0) ||
          !material.quantityPerPortion.gt(0)
        )
          return false;
        // Lượng lô là lượng sống; thành phẩm đã cấp luôn ≤ lượng sống nên dùng làm cận trên
        // (không phụ thuộc tỷ lệ hao hụt có thể đã đổi sau khi phân bổ).
        const sourceAmount = canonicalAmount(
          source.quantityUsed.toString(),
          source.unit,
        );
        if (sourceAmount.unit !== material.unit) return false;
        const id = [batch.id, row.dishId, material.ingredientLotId].join(":");
        const total = (used.get(id) ?? new D(0)).add(material.quantity);
        if (total.gt(sourceAmount.quantity)) return false;
        used.set(id, total);
        const ingredientKey = row.dishId + ":" + material.ingredientId;
        const previous = byIngredient.get(ingredientKey);
        if (
          previous &&
          (!previous.standard.eq(material.quantityPerPortion) ||
            previous.unit !== material.unit)
        )
          return false;
        byIngredient.set(ingredientKey, {
          amount: (previous?.amount ?? new D(0)).add(material.quantity),
          standard: material.quantityPerPortion,
          unit: material.unit,
        });
      }
    }
    for (const [ingredientKey, value] of byIngredient) {
      const dishId = ingredientKey.split(":")[0];
      // Mỗi dòng làm tròn tối đa 1e-9.
      const tolerance = new D("0.000000001").mul(rowsByDish.get(dishId) ?? 1);
      if (
        value.amount
          .sub(value.standard.mul(portionsByDish.get(dishId) ?? 0))
          .abs()
          .gt(tolerance)
      )
        return false;
    }
  }
  return true;
}
