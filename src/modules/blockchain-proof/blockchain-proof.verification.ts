/**
 * Shared verification core (specs/blockchain-verification).
 *
 * The module is pure: it takes what a verification pass read (recomputed hash,
 * on-chain hash, stored hash, transaction state) and says what that means. The
 * service does the I/O; this file owns the vocabulary, so `POST …/verify`, the
 * chain APIs and `lookup` can no longer disagree about what "verified" means.
 */

/**
 * The seven outcomes of verifying one proof's data. Wider than the four values
 * the database column holds: a stored enum cannot tell "the RPC was down" from
 * "the data was changed", and the first must never read as the second.
 */
export type DataResult =
  | "MATCH"
  | "MISMATCH"
  | "INVALID_PROOF"
  | "UNVERIFIABLE"
  | "PENDING"
  | "MISSING_PROOF"
  | "NOT_ANCHORED";

/** What the recomputed hash was built from. */
export type VerificationBasis = "LIVE_DATA" | "SNAPSHOT";

/** What reading the anchoring transaction showed, when there was one to read. */
export type TransactionCheck =
  | "CONFIRMED"
  | "PENDING"
  | "MISSING"
  | "WRONG_CONTRACT"
  | "WRONG_RECORD"
  | "NOT_CHECKED";

export interface DataVerification {
  dataResult: DataResult;
  /** Vietnamese sentence for the UI; always set. */
  reason: string;
  recomputedHash: string | null;
  onChainHash: string | null;
  /**
   * True when the chain and the recomputed data agree but the hash copy stored
   * in the database differs. The data is intact; the copy is wrong, and saying
   * so is the difference between "ai sửa dữ liệu" and "bản sao hash bị sửa".
   */
  storedHashDiverged: boolean;
  transactionCheck: TransactionCheck;
  basis: VerificationBasis;
  /** Fields that changed since the proof was anchored, for a MISMATCH. */
  changedFields: string[];
  /** True only for a pass that read the chain now, false for a stored result. */
  live: boolean;
}

const SAME = (a: string | null, b: string | null) =>
  Boolean(a) && Boolean(b) && a!.toLowerCase() === b!.toLowerCase();

const REASONS: Record<DataResult, string> = {
  MATCH: "Dữ liệu khớp với bản ghi trên blockchain",
  MISMATCH: "Dữ liệu hiện tại khác dữ liệu đã neo lên blockchain",
  INVALID_PROOF: "Bằng chứng trên blockchain không hợp lệ",
  UNVERIFIABLE: "Chưa kiểm chứng được với blockchain",
  PENDING: "Đang chờ ghi lên blockchain",
  MISSING_PROOF: "Thiếu bằng chứng blockchain cho công đoạn này",
  NOT_ANCHORED: "Công đoạn chưa tới mốc niêm phong",
};

/** How bad each outcome is; a chain takes the worst of its proofs. */
const SEVERITY: Record<DataResult, number> = {
  MISMATCH: 6,
  INVALID_PROOF: 6,
  MISSING_PROOF: 4,
  UNVERIFIABLE: 3,
  PENDING: 2,
  NOT_ANCHORED: 1,
  MATCH: 0,
};

export const worstDataResult = (results: DataResult[]): DataResult | null =>
  results.length === 0
    ? null
    : results.reduce((worst, item) =>
        SEVERITY[item] > SEVERITY[worst] ? item : worst,
      );

export const isViolation = (result: DataResult) =>
  result === "MISMATCH" || result === "INVALID_PROOF";

/**
 * The enum the database column holds. `PENDING`, `MISSING_PROOF` and
 * `NOT_ANCHORED` describe the absence of a usable proof, so there is no row to
 * write them on and nothing is stored.
 */
export function storedStatus(
  result: DataResult,
): "VERIFIED" | "MISMATCH" | "FAILED" | null {
  if (result === "MATCH") return "VERIFIED";
  if (isViolation(result)) return "MISMATCH";
  if (result === "UNVERIFIABLE") return "FAILED";
  return null;
}

/** What the anchoring transaction, read back from the chain, turned out to be. */
export function classifyTransaction(
  state:
    | {
        state: "mined";
        toContract: boolean;
        event: { recordId: string; dataHash: string } | null;
      }
    | { state: "pending" }
    | { state: "missing" },
  expected: { recordId: string; dataHash: string },
): TransactionCheck {
  if (state.state === "pending") return "PENDING";
  if (state.state === "missing") return "MISSING";
  if (!state.toContract) return "WRONG_CONTRACT";
  // A mined transaction with no decodable HashConfirmed log cannot be tied to
  // this proof; only a log naming this recordId and hash confirms it.
  if (!state.event) return "WRONG_RECORD";
  if (
    !SAME(state.event.recordId, expected.recordId) ||
    !SAME(state.event.dataHash, expected.dataHash)
  )
    return "WRONG_RECORD";
  return "CONFIRMED";
}

const TRANSACTION_REASONS: Partial<Record<TransactionCheck, string>> = {
  MISSING: "Giao dịch đã lưu không tồn tại trên blockchain hoặc đã bị hoàn tác",
  WRONG_CONTRACT: "Giao dịch đã lưu không gửi tới hợp đồng của hệ thống",
  WRONG_RECORD: "Giao dịch đã lưu không ghi đúng bằng chứng này lên blockchain",
};

export interface ClassifyInput {
  /** Hash rebuilt from the data now; null when rebuilding failed. */
  recomputedHash: string | null;
  /** Hash the contract holds for this proof's recordId; null = no record. */
  onChainHash: string | null;
  /** The hash copy stored beside the proof in the database. */
  storedHash: string;
  basis: VerificationBasis;
  /** Fields that differ between the anchored snapshot and the data now. */
  changedFields?: string[];
  transactionCheck?: TransactionCheck;
  /** Set when reading the chain failed: the pass proves nothing either way. */
  chainUnreachable?: boolean;
}

/**
 * The order below is the whole point of the core. Reading the chain is the only
 * authority: the recomputed hash is compared with the chain, never with the
 * database copy, so a tampered copy can no longer make intact data look changed
 * (scenario 06), and an invalid transaction is called out instead of passing
 * because the hash happened to match (scenario 08).
 */
export function classifyData(input: ClassifyInput): DataVerification {
  const base = {
    recomputedHash: input.recomputedHash,
    onChainHash: input.onChainHash,
    storedHashDiverged: false,
    transactionCheck: input.transactionCheck ?? "NOT_CHECKED",
    basis: input.basis,
    changedFields: [] as string[],
    live: true,
  };
  const of = (dataResult: DataResult, reason?: string): DataVerification => ({
    ...base,
    dataResult,
    reason: reason ?? REASONS[dataResult],
  });

  if (input.chainUnreachable)
    return of("UNVERIFIABLE", "Không kết nối được blockchain");
  if (input.recomputedHash === null)
    return of(
      "UNVERIFIABLE",
      "Không dựng lại được dữ liệu nghiệp vụ để đối chiếu",
    );
  if (input.onChainHash === null)
    return of("INVALID_PROOF", "Không tìm thấy bằng chứng này trên blockchain");

  const transaction = base.transactionCheck;
  if (TRANSACTION_REASONS[transaction])
    return of("INVALID_PROOF", TRANSACTION_REASONS[transaction]);

  if (!SAME(input.recomputedHash, input.onChainHash))
    return {
      ...of("MISMATCH"),
      changedFields: input.changedFields ?? [],
      reason: input.changedFields?.length
        ? `${REASONS.MISMATCH}: ${input.changedFields.join(", ")}`.slice(0, 500)
        : REASONS.MISMATCH,
    };

  // Data is intact. A wrong stored copy is reported, not hidden, but it does not
  // make the data a mismatch.
  const diverged = !SAME(input.storedHash, input.onChainHash);
  return {
    ...of("MATCH"),
    storedHashDiverged: diverged,
    reason: diverged
      ? "Dữ liệu khớp blockchain, nhưng bản sao hash lưu trong hệ thống đã bị sửa"
      : REASONS.MATCH,
  };
}

/** The outcome of a proof nobody could read the chain for, by its row state. */
export function unreadableResult(
  transactionStatus: "PREPARED" | "SUBMITTED" | "CONFIRMED" | "FAILED",
): DataVerification {
  const result: DataResult =
    transactionStatus === "FAILED"
      ? "MISSING_PROOF"
      : transactionStatus === "CONFIRMED"
        ? "UNVERIFIABLE"
        : "PENDING";
  return {
    dataResult: result,
    reason:
      transactionStatus === "FAILED"
        ? "Ghi bằng chứng lên blockchain thất bại"
        : REASONS[result],
    recomputedHash: null,
    onChainHash: null,
    storedHashDiverged: false,
    transactionCheck: "NOT_CHECKED",
    basis: "LIVE_DATA",
    changedFields: [],
    live: false,
  };
}

/**
 * Per-pass memo for chain reads. A source proof used by several batches is read
 * once, and nothing is cached across requests: a verification must always read
 * the chain itself at least once per pass.
 */
export class ChainReadCache {
  private hashes = new Map<string, Promise<{ onChainHash: string | null }>>();
  private transactions = new Map<string, Promise<unknown>>();

  hash<T extends { onChainHash: string | null }>(
    recordId: string,
    read: () => Promise<T>,
  ): Promise<{ onChainHash: string | null }> {
    const hit = this.hashes.get(recordId);
    if (hit) return hit;
    const pending = read();
    this.hashes.set(recordId, pending);
    return pending;
  }

  transaction<T>(txHash: string, read: () => Promise<T>): Promise<T> {
    const hit = this.transactions.get(txHash) as Promise<T> | undefined;
    if (hit) return hit;
    const pending = read();
    this.transactions.set(txHash, pending);
    return pending;
  }
}

/**
 * A pass that could not reach a verdict, with the reason it could not. Used for
 * a proof whose network or contract does not belong to this deployment: nothing
 * about the data was proved either way, so it must not read as a mismatch.
 */
export function unverifiable(reason: string): DataVerification {
  return {
    dataResult: "UNVERIFIABLE",
    reason,
    recomputedHash: null,
    onChainHash: null,
    storedHashDiverged: false,
    transactionCheck: "NOT_CHECKED",
    basis: "LIVE_DATA",
    changedFields: [],
    live: false,
  };
}
