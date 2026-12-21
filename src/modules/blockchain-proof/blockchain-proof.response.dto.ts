import type {
  ChainSummary,
  DataVerification,
  LinkResult,
} from "./blockchain-proof.verification";

export interface BlockchainProofVersionResponseDTO {
  id: string;
  kind:
    | "deliveries"
    | "delivery-declarations"
    | "cooking-batches"
    | "retained-samples"
    | "registrations"
    | "meal-distributions";
  /** Business record id; for meal distributions `<schoolId>:<YYYY-MM-DD>`. */
  recordId: string;
  version: number;
  eventType:
    | "DELIVERY_DECLARED"
    | "DELIVERY_INSPECTED"
    | "COOKING_COMPLETED"
    | "SAMPLE_STORED"
    | "SAMPLE_DISPOSED"
    | "REGISTRATION_SUBMITTED"
    | "REGISTRATION_APPROVED"
    | "MEAL_DISTRIBUTED";
  dataHash: string;
  hashAlgorithm: string;
  previousVersionId: string | null;
  changeReason: string | null;
  transactionStatus: "PREPARED" | "SUBMITTED" | "CONFIRMED" | "FAILED";
  transactionHash: string | null;
  blockNumber: string | null;
  networkName: string;
  contractAddress: string | null;
  explorerUrl: string | null;
  recordedAt: string | null;
  lastError: string | null;
  verificationStatus: "NOT_VERIFIED" | "VERIFIED" | "MISMATCH" | "FAILED";
  verificationResult: string | null;
  verifiedAt: string | null;
  createdAt: string;
  /** Registrations only, on verify: each stored file against its anchored SHA-256. */
  documents?: RegistrationDocumentCheckDTO[];
  /**
   * Present only on a pass that actually ran a verification. Wider than
   * `verificationStatus`, which is the four-value database enum: a stored enum
   * cannot tell "the RPC was down" from "the data was changed".
   */
  verification?: DataVerification;
}

/**
 * Lock state of a record in detail views (specs/sealed-record-lock). `sealed` follows the
 * business milestone; the transaction fields are null when anchoring was off or no proof exists.
 */
export interface SealViewDTO {
  sealed: boolean;
  sealedAt: string | null;
  transactionStatus: "PREPARED" | "SUBMITTED" | "CONFIRMED" | "FAILED" | null;
  transactionHash: string | null;
  explorerUrl: string | null;
}

export interface RegistrationDocumentCheckDTO {
  id: string;
  field: string;
  fileName: string;
  /** MISMATCH: content changed; MISSING: file gone; NO_HASH: uploaded before proofs existed. */
  status: "MATCH" | "MISMATCH" | "MISSING" | "NO_HASH";
}

/** A reference hash in a proof compared with the proof it points to. */
export interface ProofLinkCheckDTO {
  field: string;
  /** NOT_LINKED: the reference is null (record older than anchoring). */
  status: "MATCH" | "MISMATCH" | "NOT_LINKED";
  /**
   * Where the referenced source proof itself stands: a MATCH no longer implies the source
   * is on-chain (specs/blockchain-hash-include). MISSING: no source row matches the
   * reference; NOT_LINKED mirrors `status`.
   */
  sourceState: "CONFIRMED" | "PENDING" | "FAILED" | "MISSING" | "NOT_LINKED";
  /**
   * The verdict to read (specs/blockchain-verification). Wider than `status`, and on a
   * verified pass it compares the pinned hash with the source proof's hash **in the
   * contract** rather than with the copy stored beside the source row.
   */
  result: LinkResult;
  /** Vietnamese sentence for the UI. */
  reason: string;
  sourceKind: string | null;
  /** The business record the reference points at; null on the public page. */
  sourceRecordId: string | null;
  sourceProofId: string | null;
  sourceVersion: number | null;
  /** The hash this proof pinned. */
  includedHash: string | null;
  /** The source proof's hash as the contract holds it; null until a pass reads it. */
  sourceOnChainHash: string | null;
  /**
   * Set when the source record has a newer version than the one pinned. The link stays
   * valid: pinning an older version is correct, and a correction is not a violation.
   */
  supersededBy: { proofId: string | null; version: number } | null;
  /** True only for a pass that read the chain now. */
  live: boolean;
}

/** One grade's meal on a day, for picking one to trace. */
export interface BlockchainProofGradeMealDTO {
  /** `<gradeId|none>:<mealCode>`, unique within one school and day. */
  key: string;
  schoolId: string;
  schoolName: string;
  /** Null for classes not yet in a grade. */
  gradeId: string | null;
  gradeName: string | null;
  mealType: string;
  mealName: string | null;
  classCount: number;
  portions: number;
  /** FINALIZED, DISTRIBUTED, PARTIAL, CANCELLED or ALLOCATED across classes. */
  status: string;
  distributedAt: string | null;
}

/**
 * Readable facts of every step of the meal, including steps that have no
 * proof yet, so a missing proof shows instead of disappearing. A node belongs
 * to a step when its `recordId` is the step's `id` (`recordId` for the
 * distribution).
 */
export interface BlockchainProofChainStepsDTO {
  deliveries: {
    id: string;
    /** Null on the public page. */
    deliveryNo: string | null;
    supplierName: string;
    status: string;
    vehiclePlate: string | null;
    expectedArrivalAt: string | null;
    receivedAt: string | null;
  }[];
  cookingBatches: {
    id: string;
    /** Null on the public page. */
    batchCode: string | null;
    status: string;
    dishes: string[];
    plannedPortions: number | null;
    /** Portions of this batch given to the traced meal. */
    allocatedPortions: number | string;
    completedAt: string | null;
  }[];
  retainedSamples: {
    id: string;
    cookingBatchId: string;
    dishName: string;
    status: string;
    sampledAt: string | null;
    disposedAt: string | null;
  }[];
  distribution: { recordId: string; date: string };
}

export interface BlockchainProofChainResponseDTO {
  /** Set only when one class meal was asked for. */
  mealAllocationId: string | null;
  schoolId: string;
  date: string;
  /** The grade's meal: every class of the grade together. */
  meal: {
    gradeId: string | null;
    gradeName: string | null;
    mealType: string;
    mealName: string | null;
    portions: number;
    status: string;
    distributedAt: string | null;
    classes: {
      id: string;
      className: string;
      portions: number;
      status: string;
      distributedAt: string | null;
    }[];
  };
  steps: BlockchainProofChainStepsDTO;
  /**
   * No broken link and, when verified, every confirmed proof VERIFIED. Kept as it
   * was so the current screens do not change meaning; `chainResult` is the one to
   * read, and `intact` goes away once the screens have moved over.
   */
  intact: boolean;
  /**
   * Where the chain stands, with the four dimensions kept apart
   * (specs/blockchain-verification): a missing step is not a violation, and a
   * violation is not softened into a missing step.
   */
  verification: ChainSummary;
  nodes: (BlockchainProofVersionResponseDTO & { links: ProofLinkCheckDTO[] })[];
}

/** Entry points of the investigation trace (specs/reverse-trace-graph). */
export type TraceNodeType =
  "delivery" | "lot" | "cooking-batch" | "sample" | "allocation";

/** One candidate found for a business code; the board picks one to trace. */
export interface TraceSearchResultDTO {
  nodeType: TraceNodeType;
  id: string;
  title: string;
  subtitle: string | null;
  /** The day the record belongs to, when one is known. */
  date: string | null;
}

export interface TraceMealDTO {
  date: string;
  mealType: string;
  mealName: string | null;
}

/**
 * "Phạm vi cần kiểm tra": distinct counts over the traversal, portions per
 * dish (never summed across dishes). Not an incident conclusion.
 */
export interface TraceImpactDTO {
  suppliers: number;
  deliveries: number;
  lots: number;
  batches: number;
  dishes: number;
  samples: number;
  classes: number;
  allocations: number;
  portionsByDish: { dish: string; portions: number }[];
  meals: TraceMealDTO[];
  /** Shared-seasoning use of a lot: whole-school meals, listed apart on purpose. */
  seasoningMeals: TraceMealDTO[];
  truncated: boolean;
}

/** The two-direction tree around the traced record. */
export interface TraceResultTreeDTO {
  upstream: {
    suppliers: {
      id: string;
      name: string;
      deliveries: {
        id: string;
        deliveryNo: string;
        status: string;
        receivedAt: string | null;
        lots: { id: string; lotCode: string; ingredientName: string }[];
      }[];
    }[];
  };
  downstream: {
    batches: {
      id: string;
      batchCode: string;
      status: string;
      completedAt: string | null;
      serviceDate: string;
      mealType: string;
      mealName: string | null;
      dishes: string[];
      /** Lots of the traversal this batch used; keys into upstream lots. */
      lotIds: string[];
      samples: {
        id: string;
        dishName: string;
        status: string;
        sampledAt: string | null;
        disposedAt: string | null;
      }[];
      classes: {
        mealAllocationId?: string;
        classId: string;
        className: string;
        dishName: string;
        portions: number;
        status: string;
        distributedAt: string | null;
        date: string;
        mealType: string;
      }[];
    }[];
    /** Meals where a traced lot was shared seasoning: applies to the whole school. */
    seasoningMeals: TraceMealDTO[];
  };
}

export interface BlockchainProofTraceResponseDTO extends TraceResultTreeDTO {
  root: {
    nodeType: TraceNodeType;
    id: string;
    label: string;
  };
  /** Every proof of a record inside the traversal, newest version last. */
  proofs: (BlockchainProofVersionResponseDTO & {
    links: ProofLinkCheckDTO[];
  })[];
  impact: TraceImpactDTO;
  /** Tiers cut at their cap, with the real total; nothing is dropped silently. */
  truncated: { layer: string; total: number }[];
  /** Present when `verify=true`: how many confirmed proofs were re-checked now. */
  verification: {
    verifiedCount: number;
    /** True when more confirmed proofs existed than the per-request cap. */
    truncated: boolean;
    /**
     * One verdict for the whole traversal. An investigation asks "was anything in
     * this scope tampered with", and a per-proof list does not answer that; null
     * when the pass did not verify.
     */
    scope: ChainSummary | null;
  } | null;
}

/** Result of looking a transaction hash or record id up (specs/blockchain-hash-lookup). */
export type BlockchainProofLookupVerdict =
  "MATCH" | "MISMATCH" | "NOT_ON_CHAIN" | "UNCHECKED";

export interface BlockchainProofLookupCheckDTO {
  key: "snapshot" | "chain" | "transaction" | "sealed";
  status: "PASS" | "FAIL" | "SKIPPED";
  message: string;
}

export interface BlockchainProofLookupFactDTO {
  label: string;
  value: string;
  /** `datetime` values are ISO strings the client formats. */
  format: "text" | "datetime";
}

export interface BlockchainProofLookupSectionDTO {
  title: string;
  rows: {
    primary: string;
    secondary: string | null;
    /** Lines shown when the row is opened: a delivery item's lots, or a dish's ingredients. */
    children?: { primary: string; secondary: string | null }[];
    /**
     * Delivery items only: where the item's lots went (dish, batch, meal, date).
     * An empty list means not used yet; omitted when usage does not apply.
     */
    usedBy?: string[];
  }[];
}

export interface BlockchainProofLookupSummaryDTO {
  title: string;
  subtitle: string | null;
  /** Delivery proofs only: how many items were used, e.g. "7 mặt hàng · 5 đã dùng · 2 chưa dùng". */
  overview?: string | null;
  facts: BlockchainProofLookupFactDTO[];
  sections: BlockchainProofLookupSectionDTO[];
}

export interface BlockchainProofLookupRelatedDTO {
  relation: "UPSTREAM" | "SAME_RECORD" | "DOWNSTREAM";
  kind: BlockchainProofVersionResponseDTO["kind"];
  eventType: BlockchainProofVersionResponseDTO["eventType"];
  version: number;
  title: string;
  transactionStatus: BlockchainProofVersionResponseDTO["transactionStatus"];
  transactionHash: string | null;
  recordedAt: string | null;
}

export interface BlockchainProofLookupResponseDTO {
  proof: Pick<
    BlockchainProofVersionResponseDTO,
    | "id"
    | "kind"
    | "version"
    | "eventType"
    | "dataHash"
    | "transactionStatus"
    | "transactionHash"
    | "blockNumber"
    | "networkName"
    | "contractAddress"
    | "explorerUrl"
    | "recordedAt"
    | "createdAt"
  >;
  /** Key of this proof on the contract (`getHash` argument). */
  chainRecordId: string;
  matchedBy: "TRANSACTION_HASH" | "RECORD_ID";
  verdict: BlockchainProofLookupVerdict;
  checks: BlockchainProofLookupCheckDTO[];
  /**
   * The same verdict `POST …/verify` produces, from the same shared core
   * (specs/blockchain-verification). The three `checks` above compare copies held
   * inside the system; this one rebuilds the business data and compares it with the
   * contract, which is the only check that can see data changed after anchoring.
   */
  verification: DataVerification;
  summary: BlockchainProofLookupSummaryDTO;
  related: BlockchainProofLookupRelatedDTO[];
}
