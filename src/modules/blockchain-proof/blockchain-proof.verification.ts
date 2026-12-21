/**
 * Shared verification core (specs/blockchain-verification).
 *
 * The module is pure: it takes what a verification pass read (recomputed hash,
 * on-chain hash, stored hash, transaction state) and says what that means. The
 * service does the I/O; this file owns the vocabulary, so `POST …/verify`, the
 * chain APIs and `lookup` can no longer disagree about what "verified" means.
 */
import {
  publicDifferences,
  type DataDifference,
} from "./blockchain-proof.differences";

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
  /**
   * For a MISMATCH only (specs/verification-differences): what changed since sealing, in
   * words. `null` when the stored snapshot no longer matches the chain either, so the sealed
   * values cannot be told. Absent on every other result.
   */
  differences?: DataDifference[] | null;
  /** Set when more changes exist than `differences` lists. */
  differencesTruncated?: boolean;
  /**
   * Where the sealed values in `differences` came from (specs/blockchain-sealed-snapshot):
   * the stored snapshot, or the encrypted copy on the vault when the stored one was
   * changed too. Internal only; never in a public response.
   */
  differencesSource?: "SNAPSHOT" | "SEALED";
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
  /**
   * True when no copy of the sealed data the chain vouches for is left (the stored
   * snapshot was changed too and no sealed copy opens): a MISMATCH then says so
   * instead of naming fields (specs/blockchain-sealed-snapshot FR-008).
   */
  beforeUnknown?: boolean;
  transactionCheck?: TransactionCheck;
  /** Set when reading the chain failed: the pass proves nothing either way. */
  chainUnreachable?: boolean;
  /**
   * A later version of a kiểm nhận or mẻ nấu with no approved correction behind it
   * (specs/blockchain-correction-workflow FR-010): only an approved request may add one.
   */
  unapprovedCorrection?: boolean;
}

export const SNAPSHOT_TAMPERED_REASON =
  "Dữ liệu hiện tại khác dữ liệu đã neo lên blockchain. Bản lưu gốc trong hệ thống cũng đã bị sửa, không xác định được nội dung thay đổi";

export const UNAPPROVED_CORRECTION_REASON =
  "Phiên bản điều chỉnh không có hồ sơ duyệt của Ban Giám hiệu";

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
  if (input.unapprovedCorrection)
    return of("INVALID_PROOF", UNAPPROVED_CORRECTION_REASON);

  if (!SAME(input.recomputedHash, input.onChainHash))
    return {
      ...of("MISMATCH"),
      changedFields: input.changedFields ?? [],
      reason: input.changedFields?.length
        ? `${REASONS.MISMATCH}: ${input.changedFields.join(", ")}`.slice(0, 500)
        : input.beforeUnknown
          ? SNAPSHOT_TAMPERED_REASON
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
  private seals = new Map<string, Promise<string | null>>();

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

  sealed(
    recordId: string,
    read: () => Promise<string | null>,
  ): Promise<string | null> {
    const hit = this.seals.get(recordId);
    if (hit) return hit;
    const pending = read();
    this.seals.set(recordId, pending);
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

/**
 * Why a sealed step of a chain has no proof (specs/blockchain-policy-coverage, BC-08):
 * the school had blockchain off for that business day, it was on and the proof is
 * simply missing, or there is no policy history for that day (before BC-08).
 */
export type ChainGapReason = "POLICY_OFF" | "MISSING" | "UNKNOWN";

export interface ChainGap {
  kind: "deliveries" | "cooking-batches" | "retained-samples";
  recordId: string;
  reason: ChainGapReason;
  /** Vietnamese sentence for the UI. */
  message: string;
}

export const GAP_MESSAGES: Record<ChainGapReason, string> = {
  POLICY_OFF:
    "Trường không ghi blockchain giai đoạn này theo chính sách của trường",
  MISSING: "Trường đang bật blockchain nhưng công đoạn này chưa có bằng chứng",
  UNKNOWN:
    "Không có bằng chứng; chưa đủ thông tin chính sách của giai đoạn này",
};

/** Where a whole chain stands, once every proof on it has been judged. */
export type ChainResult =
  "VERIFIED" | "PARTIALLY_VERIFIED" | "UNVERIFIABLE" | "INTEGRITY_VIOLATION";

/** The link vocabulary as it stands today; the chain reader only needs the verdict. */
export type LinkStatus = "MATCH" | "MISMATCH" | "NOT_LINKED";

/** What `summariseChain` needs from one node; a subset of the response DTO. */
export interface ChainNodeView {
  kind: string;
  recordId: string;
  eventType: string;
  version: number;
  transactionStatus: "PREPARED" | "SUBMITTED" | "CONFIRMED" | "FAILED";
  /** Absent when the pass did not verify; the row state then decides. */
  verification?: DataVerification;
  links: { status: LinkStatus; result?: LinkResult }[];
}

export interface ChainSummary {
  chainResult: ChainResult;
  /** Vietnamese sentence for the UI; always set. */
  reason: string;
  dataIntegrity: Record<
    | "match"
    | "mismatch"
    | "invalidProof"
    | "unverifiable"
    | "pending"
    | "missingProof",
    number
  >;
  linkIntegrity: {
    ok: number;
    broken: number;
    notLinked: number;
    unverifiable: number;
    /** Links whose source step the school chose not to record (BC-08). */
    policyOff: number;
  };
  coverage: {
    /** Proof rows the chain holds. */
    proofs: number;
    /** Rows whose anchoring transaction is confirmed. */
    anchored: number;
    /** Steps still waiting to reach the chain, by event type. */
    pending: string[];
    /** Steps whose proof will never arrive, by event type. */
    missing: string[];
    /** Sealed steps with no proof at all, and why (BC-08). */
    gaps: ChainGap[];
  };
  /** Records carrying a corrected version; this never lowers the chain's result. */
  corrections: { kind: string; recordId: string | null; version: number }[];
}

const COUNTER_OF: Partial<
  Record<DataResult, keyof ChainSummary["dataIntegrity"]>
> = {
  MATCH: "match",
  MISMATCH: "mismatch",
  INVALID_PROOF: "invalidProof",
  UNVERIFIABLE: "unverifiable",
  PENDING: "pending",
  MISSING_PROOF: "missingProof",
};

/**
 * Folds a chain's nodes into one verdict, keeping the four dimensions separate so a
 * missing step is never reported as a violation and a violation is never softened
 * into a missing step.
 *
 * An empty chain is `UNVERIFIABLE`, never `VERIFIED`: `every` over no nodes is
 * vacuously true, which is how a fully deleted chain once read as intact (BC-01 R2).
 */
export function summariseChain(
  nodes: ChainNodeView[],
  gaps: ChainGap[] = [],
): ChainSummary {
  const dataIntegrity = {
    match: 0,
    mismatch: 0,
    invalidProof: 0,
    unverifiable: 0,
    pending: 0,
    missingProof: 0,
  };
  const linkIntegrity = {
    ok: 0,
    broken: 0,
    notLinked: 0,
    unverifiable: 0,
    policyOff: 0,
  };
  const coverage: ChainSummary["coverage"] = {
    proofs: nodes.length,
    anchored: 0,
    pending: [],
    missing: [],
    gaps,
  };
  const corrections: ChainSummary["corrections"] = [];

  for (const node of nodes) {
    const result =
      node.verification?.dataResult ??
      unreadableResult(node.transactionStatus).dataResult;
    dataIntegrity[COUNTER_OF[result] ?? "unverifiable"] += 1;
    if (node.transactionStatus === "CONFIRMED") coverage.anchored += 1;
    if (result === "PENDING") coverage.pending.push(node.eventType);
    if (result === "MISSING_PROOF") coverage.missing.push(node.eventType);
    if (node.version > 1)
      corrections.push({
        kind: node.kind,
        recordId: node.recordId,
        version: node.version,
      });
    for (const link of node.links) {
      // `result` is the verdict once a pass has produced one; `status` is the older,
      // narrower field and is all an unverified pass has.
      const verdict: LinkResult =
        link.result ?? (link.status === "MATCH" ? "MATCH" : link.status);
      if (isLinkViolation(verdict)) linkIntegrity.broken += 1;
      else if (verdict === "NOT_LINKED") linkIntegrity.notLinked += 1;
      // Already reported as a POLICY_OFF gap, which keeps the chain from VERIFIED; it
      // is not one more thing left unproven.
      else if (verdict === "SOURCE_POLICY_OFF") linkIntegrity.policyOff += 1;
      else if (verdict === "MATCH") linkIntegrity.ok += 1;
      else linkIntegrity.unverifiable += 1;
    }
  }

  const violations =
    dataIntegrity.mismatch + dataIntegrity.invalidProof + linkIntegrity.broken;
  const of = (chainResult: ChainResult, reason: string): ChainSummary => ({
    chainResult,
    reason,
    dataIntegrity,
    linkIntegrity,
    coverage,
    corrections,
  });

  if (violations > 0)
    return of(
      "INTEGRITY_VIOLATION",
      linkIntegrity.broken > 0 &&
        dataIntegrity.mismatch === 0 &&
        dataIntegrity.invalidProof === 0
        ? "Liên kết giữa các công đoạn không khớp blockchain"
        : "Có công đoạn không khớp bản ghi trên blockchain",
    );
  const policyOff = gaps.some((gap) => gap.reason === "POLICY_OFF");
  if (nodes.length === 0)
    return of(
      "UNVERIFIABLE",
      gaps.length > 0 && gaps.every((gap) => gap.reason === "POLICY_OFF")
        ? "Trường không ghi blockchain cho bữa ăn này theo chính sách của trường"
        : "Chuỗi không có bằng chứng nào để kiểm chứng",
    );
  if (dataIntegrity.match === 0)
    return of("UNVERIFIABLE", "Chưa kiểm chứng trực tiếp với blockchain");
  // No violation and something proved; what is left decides how far it got.
  const allMatched =
    dataIntegrity.match === nodes.length &&
    linkIntegrity.broken === 0 &&
    linkIntegrity.notLinked === 0 &&
    linkIntegrity.unverifiable === 0;
  // A step with no proof never lets the chain read as fully verified (BC-08, AC21).
  if (allMatched && gaps.length === 0)
    return of("VERIFIED", "Mọi công đoạn khớp bản ghi trên blockchain");
  if (allMatched)
    return of(
      "PARTIALLY_VERIFIED",
      policyOff
        ? "Các công đoạn có bằng chứng đều khớp blockchain; một số công đoạn không ghi blockchain theo chính sách của trường"
        : "Các công đoạn có bằng chứng đều khớp blockchain; một số công đoạn chưa có bằng chứng",
    );
  return of(
    "PARTIALLY_VERIFIED",
    "Một phần công đoạn đã khớp blockchain, phần còn lại chưa kiểm chứng được",
  );
}

/**
 * The same verdict, with what only belongs inside the organisation taken out: the
 * names of changed columns, the reason sentence that lists them, and the values of a
 * change. Which part changed stays, in words (specs/verification-differences): parents
 * see "Số lượng giao của Gạo tẻ" changed, not the numbers. The result, the hashes and
 * the transaction verdict stay — they are on a public ledger anyway.
 */
export function publicVerification(
  verification: DataVerification,
): DataVerification {
  const rest = { ...verification };
  delete rest.differencesSource;
  return {
    ...rest,
    changedFields: [],
    reason:
      verification.changedFields.length ||
      verification.reason === SNAPSHOT_TAMPERED_REASON
        ? REASONS[verification.dataResult]
        : verification.reason,
    ...(verification.differences === undefined
      ? {}
      : {
          differences:
            verification.differences === null
              ? null
              : publicDifferences(verification.differences),
        }),
  };
}

/**
 * Where one source reference stands.
 *
 * `MISSING_LINK` and `EXTRA_LINK` come from comparing the set of relations the
 * snapshot anchored with the set the business data holds now, rather than from
 * following one reference.
 */
export type LinkResult =
  | "MATCH"
  | "MISMATCH"
  | "WRONG_SOURCE"
  | "MISSING_LINK"
  | "EXTRA_LINK"
  | "SOURCE_MISSING"
  | "SOURCE_PENDING"
  | "NOT_LINKED"
  /** The source step was not recorded because the school had blockchain off (BC-08). */
  | "SOURCE_POLICY_OFF"
  | "UNVERIFIABLE";

export interface LinkInput {
  /** The hash the downstream snapshot pinned; null when it pinned nothing. */
  includedHash: string | null;
  /** A proof row was found for the reference. */
  sourceFound: boolean;
  /**
   * The found proof belongs to the business record the reference should point at.
   * False means a proof id pinned a proof of some other record.
   */
  sourceRecordMatches: boolean;
  sourceTransactionStatus:
    "PREPARED" | "SUBMITTED" | "CONFIRMED" | "FAILED" | null;
  /** The hash the contract holds for the source proof; null = no record there. */
  sourceOnChainHash: string | null;
  /** Set when reading the chain for the source failed. */
  chainUnreachable?: boolean;
}

export const LINK_REASONS: Record<LinkResult, string> = {
  MATCH: "Liên kết khớp bằng chứng nguồn trên blockchain",
  MISMATCH: "Hash nguồn đã ghi khác hash của bằng chứng nguồn trên blockchain",
  WRONG_SOURCE: "Tham chiếu trỏ tới bằng chứng của một bản ghi khác",
  MISSING_LINK:
    "Quan hệ này có trong dữ liệu nghiệp vụ nhưng không có trong bằng chứng đã neo",
  EXTRA_LINK:
    "Bằng chứng đã neo có quan hệ này nhưng dữ liệu nghiệp vụ thì không",
  SOURCE_MISSING: "Không tìm thấy bằng chứng nguồn cho tham chiếu này",
  SOURCE_PENDING: "Bằng chứng nguồn chưa được ghi lên blockchain",
  NOT_LINKED: "Bản ghi được tạo trước khi có liên kết bằng chứng",
  SOURCE_POLICY_OFF:
    "Công đoạn nguồn không ghi blockchain theo chính sách của trường",
  UNVERIFIABLE: "Chưa kiểm chứng được liên kết với blockchain",
};

/**
 * A reference that pinned nothing because its source step was never recorded, by the
 * school's choice, reads as that choice instead of "created before links existed"
 * (BC-08). Only an unpinned reference with no source row qualifies: a pinned hash whose
 * source is gone stays `SOURCE_MISSING`, which is worth looking into.
 */
export function markPolicyOffLinks<
  T extends {
    result: LinkResult;
    reason: string;
    sourceProofId: string | null;
    sourceRecordId: string | null;
  },
>(links: T[], policyOffRecordIds: ReadonlySet<string>): T[] {
  if (policyOffRecordIds.size === 0) return links;
  return links.map((link) =>
    link.result === "NOT_LINKED" &&
    link.sourceProofId === null &&
    link.sourceRecordId !== null &&
    policyOffRecordIds.has(link.sourceRecordId)
      ? {
          ...link,
          result: "SOURCE_POLICY_OFF",
          reason: LINK_REASONS.SOURCE_POLICY_OFF,
        }
      : link,
  );
}

/** Links that say the data was tampered with, as opposed to merely unproven. */
export const isLinkViolation = (result: LinkResult) =>
  result === "MISMATCH" ||
  result === "WRONG_SOURCE" ||
  result === "MISSING_LINK" ||
  result === "EXTRA_LINK";

/**
 * The verdict for one reference.
 *
 * The hash a downstream proof pinned is compared with the hash the **contract** holds
 * for the source proof, not with the copy stored beside the source row. Comparing the
 * stored copies is the same mistake as `classifyData` used to make, one level up: two
 * copies tampered to agree with each other would read as a valid link.
 *
 * A source that claims to be confirmed but has no record in the contract comes back
 * `UNVERIFIABLE` here, not as a violation: the source's own data verification reports
 * that as `INVALID_PROOF`, and counting it twice would say two things went wrong.
 */
export function classifyLink(input: LinkInput): {
  result: LinkResult;
  reason: string;
} {
  const of = (result: LinkResult, reason?: string) => ({
    result,
    reason: reason ?? LINK_REASONS[result],
  });
  if (input.includedHash === null) return of("NOT_LINKED");
  if (!input.sourceFound) return of("SOURCE_MISSING");
  if (!input.sourceRecordMatches) return of("WRONG_SOURCE");
  if (input.sourceTransactionStatus === "FAILED")
    return of("SOURCE_MISSING", "Ghi bằng chứng nguồn lên blockchain thất bại");
  if (input.sourceTransactionStatus !== "CONFIRMED")
    return of("SOURCE_PENDING");
  if (input.chainUnreachable)
    return of("UNVERIFIABLE", "Không kết nối được blockchain");
  if (input.sourceOnChainHash === null)
    return of(
      "UNVERIFIABLE",
      "Không tìm thấy bằng chứng nguồn trên blockchain để đối chiếu",
    );
  return SAME(input.includedHash, input.sourceOnChainHash)
    ? of("MATCH")
    : of("MISMATCH");
}

/**
 * The relations the snapshot anchored, against the relations the business data holds
 * now. Following each reference one by one cannot see this: a lot added to a batch
 * after anchoring leaves every existing reference intact, and only the **set** is
 * short.
 *
 * This names what changed. It does not detect more than the data check does — a
 * changed set also changes the rebuilt payload, so the node is already `MISMATCH` —
 * but "lô X được thêm vào mẻ sau khi neo" is what someone can act on, and that is
 * the point of reporting it separately.
 */
export function compareRelationSet(options: {
  /** What the anchored snapshot listed. */
  anchored: Iterable<string>;
  /** What the business data holds now; null when it was not read. */
  actual: ReadonlySet<string> | null;
  /** Builds the `field` of each reported link, e.g. `lots.<id>`. */
  field: (id: string) => string;
}): { field: string; id: string; result: "MISSING_LINK" | "EXTRA_LINK" }[] {
  // Nothing was read, so nothing can be said; silence beats calling every
  // anchored relation an extra one.
  if (options.actual === null) return [];
  const anchored = new Set(options.anchored);
  const found: {
    field: string;
    id: string;
    result: "MISSING_LINK" | "EXTRA_LINK";
  }[] = [];
  for (const id of options.actual)
    if (!anchored.has(id))
      found.push({ field: options.field(id), id, result: "MISSING_LINK" });
  for (const id of anchored)
    if (!options.actual.has(id))
      found.push({ field: options.field(id), id, result: "EXTRA_LINK" });
  return found;
}
