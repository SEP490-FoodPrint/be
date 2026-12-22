import { randomUUID } from "node:crypto";
import { vietnamToday } from "../../utils/date-time";
import {
  proofPolicyGate,
  type PolicySubject,
  type ProofPolicyGate,
} from "../school-blockchain-policy/school-blockchain-policy.service";
import {
  id as keccakId,
  isError,
  type ContractTransactionResponse,
} from "ethers";
import type { PrismaClient, Prisma } from "../../generated/prisma/client";
import type { AuthPrincipal } from "../../types/auth";
import {
  assertPermission,
  assertSystemManager,
} from "../../utils/authorization";
import {
  createBlockchainProvider,
  getContractInstance,
  loadDeployment,
  loadVaultDeployment,
  readHashFromChain,
} from "../../utils/blockchain";
import {
  loadSealConfig,
  openSealed,
  sealSnapshot,
  type SealConfig,
} from "../../utils/snapshot-seal";
import { getPrisma } from "../../utils/database";
import { HttpError } from "../../utils/http-error";
import {
  documentSha256,
  documentStorage,
  readDocuments,
  type OnboardingDocument,
} from "../../utils/onboarding-documents";
import {
  blockchainProofScope,
  supplierOrderManagementScope,
} from "../../utils/resource-access";
import {
  describeDifferences,
  materialLotIds,
  payloadDifferences,
} from "./blockchain-proof.differences";
import {
  collectNameIds,
  emptyNames,
  lotIdsOf,
  NAME_KEYS,
  relatedRefs,
  relatedTitle,
  summarize,
  verdictOf,
  type NameIds,
} from "./blockchain-proof.lookup";
import {
  buildCookingCompletedPayload,
  DISH_NAME_VERSIONS,
  buildDeliveryDeclaredPayload,
  buildDeliveryInspectedPayload,
  buildMealDistributedPayload,
  buildRegistrationApprovedPayload,
  buildRegistrationSubmittedPayload,
  buildSampleDisposedPayload,
  buildSampleStoredPayload,
  changedFields,
  hashPayload,
  HASH_ALGORITHM,
  iso,
  SOURCE_REF_VERSIONS,
  type MealDistributedInput,
  type ProofPayload,
} from "./blockchain-proof.payload";
import {
  createBlockchainProofRepository,
  type BlockchainProofRepository,
  type ChainSubjects,
  type NewVersion,
  type ProofKind,
  type ProofScope,
  type SealProofRow,
  type SealQuery,
  type VersionRow,
} from "./blockchain-proof.repository";
import type {
  BlockchainProofChainParamsDTO,
  BlockchainProofChainQueryDTO,
  BlockchainProofGradeChainQueryDTO,
  BlockchainProofGradeMealsQueryDTO,
  BlockchainProofGradeParamsDTO,
  BlockchainProofLookupQueryDTO,
  BlockchainProofPublicGradeChainQueryDTO,
  BlockchainProofPublicGradeMealsQueryDTO,
  BlockchainProofPublicGradeParamsDTO,
  BlockchainProofPublicSchoolParamsDTO,
  BlockchainProofRecordParamsDTO,
  BlockchainProofTraceParamsDTO,
  BlockchainProofTraceQueryDTO,
  BlockchainProofTraceSearchQueryDTO,
  BlockchainProofVersionParamsDTO,
} from "./blockchain-proof.request.dto";
import {
  assembleTraceTree,
  traceImpactOf,
  traceRootLabel,
  type TraceAllocationRow,
  type TraceBatchLink,
  type TraceDeliveryRow,
  type TraceLotRow,
  type TraceRows,
  type TraceSeasoningRow,
} from "./blockchain-proof.trace";
import type {
  BlockchainProofGradeMealDTO,
  BlockchainProofChainResponseDTO,
  BlockchainProofLookupCheckDTO,
  BlockchainProofLookupRelatedDTO,
  BlockchainProofLookupResponseDTO,
  BlockchainProofTraceResponseDTO,
  BlockchainProofVersionResponseDTO,
  ProofLinkCheckDTO,
  RegistrationDocumentCheckDTO,
  SealViewDTO,
  TraceSearchResultDTO,
} from "./blockchain-proof.response.dto";
import {
  ChainReadCache,
  classifyData,
  classifyLink,
  classifyTransaction,
  compareRelationSet,
  isViolation,
  LINK_REASONS,
  publicVerification,
  storedStatus,
  summariseChain,
  GAP_MESSAGES,
  markPolicyOffLinks,
  type ChainGap,
  unreadableResult,
  unverifiable,
} from "./blockchain-proof.verification";
import type {
  DataVerification,
  TransactionCheck,
  VerificationBasis,
} from "./blockchain-proof.verification";

type Tx = Prisma.TransactionClient;

/** A version created inside a business transaction, sent after commit. */
export type ProofRef = { kind: ProofKind; id: string };

/** Chain access; the default wraps the shared `utils/blockchain.ts`. */
export type ProofChain = {
  contractAddress(): string | null;
  read(recordId: string): Promise<{
    onChainHash: string | null;
    contractAddress: string;
  }>;
  /** Sends the hash; `onSubmitted` runs once the transaction is broadcast. */
  anchor(
    recordId: string,
    dataHash: string,
    onSubmitted: (txHash: string, contractAddress: string) => Promise<unknown>,
  ): Promise<{
    txHash: string;
    blockNumber: number;
    contractAddress: string;
  }>;
  /**
   * State of an earlier transaction; a reverted one counts as missing. A mined transaction
   * also reports whether it was sent to this contract and, when a `HashConfirmed` log decodes,
   * the recordId/dataHash it actually confirmed — a swapped transaction hash must not pass
   * just because it happens to be mined in the expected block (specs/blockchain-tx-verification).
   */
  lookup(txHash: string): Promise<
    | {
        state: "mined";
        blockNumber: number;
        toContract: boolean;
        event: { recordId: string; dataHash: string } | null;
      }
    | { state: "pending" }
    | { state: "missing" }
  >;
  /**
   * Sends the encrypted snapshot to the vault (specs/blockchain-sealed-snapshot FR-004).
   * "ALREADY" when this record was sealed before. Absent on chains without a vault.
   */
  seal?(recordId: string, blob: string): Promise<"SEALED" | "ALREADY">;
  /** The sealed blob of a record, null when there is none or no vault (FR-005). */
  readSealed?(recordId: string): Promise<string | null>;
};

/** Sepolia blocks are ~12s apart; the shared helper's 15s wait is too short. */
export function receiptTimeoutMs(): number {
  const value = Number(process.env.BLOCKCHAIN_RECEIPT_TIMEOUT_MS);
  return Number.isInteger(value) && value > 0 ? value : 120_000;
}

/** Downloads a stored registration file; null when the storage no longer has it. */
export type DocumentReader = (
  document: OnboardingDocument,
) => Promise<Buffer | null>;

const fetchDocument: DocumentReader = async (document) => {
  const response = await fetch(documentStorage.download(document), {
    signal: AbortSignal.timeout(30_000),
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Tải tài liệu lỗi HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
};

const defaultChain: ProofChain = {
  contractAddress() {
    try {
      return loadDeployment().address;
    } catch {
      return null;
    }
  },
  async read(recordId) {
    const { onChainHash, deployment } = await readHashFromChain(recordId);
    return { onChainHash, contractAddress: deployment.address };
  },
  async anchor(recordId, dataHash, onSubmitted) {
    const provider = createBlockchainProvider();
    try {
      const { contract, deployment } = await getContractInstance(
        provider,
        true,
      );
      const confirmHash: (id: string, hash: string) => Promise<unknown> =
        contract.getFunction("confirmHash");
      const tx = (await confirmHash(
        recordId,
        dataHash,
      )) as ContractTransactionResponse;
      await onSubmitted(tx.hash, deployment.address);
      const receipt = await tx.wait(1, receiptTimeoutMs());
      if (!receipt)
        throw new Error("Chưa xác thực được. Vui lòng thử lại sau.");
      return {
        txHash: tx.hash,
        blockNumber: receipt.blockNumber,
        contractAddress: deployment.address,
      };
    } finally {
      provider.destroy();
    }
  },
  async lookup(txHash) {
    const provider = createBlockchainProvider();
    try {
      const receipt = await provider.getTransactionReceipt(txHash);
      if (!receipt)
        return (await provider.getTransaction(txHash))
          ? { state: "pending" }
          : { state: "missing" };
      if (receipt.status !== 1) return { state: "missing" };
      const { contract, deployment } = await getContractInstance(
        provider,
        false,
      );
      const toContract = same(receipt.to, deployment.address);
      let event: { recordId: string; dataHash: string } | null = null;
      for (const log of receipt.logs) {
        let parsed: ReturnType<typeof contract.interface.parseLog>;
        try {
          parsed = contract.interface.parseLog(log);
        } catch {
          continue;
        }
        if (parsed?.name === "HashConfirmed") {
          event = {
            recordId: String(parsed.args.recordId),
            dataHash: String(parsed.args.dataHash),
          };
          break;
        }
      }
      return {
        state: "mined",
        blockNumber: receipt.blockNumber,
        toContract,
        event,
      };
    } finally {
      provider.destroy();
    }
  },
  async seal(recordId, blob) {
    const deployment = loadVaultDeployment();
    if (!deployment) throw new Error("Chưa cấu hình kho bản chụp.");
    const provider = createBlockchainProvider();
    try {
      const { contract } = await getContractInstance(
        provider,
        true,
        deployment,
      );
      const sealFn: (id: string, data: string) => Promise<unknown> =
        contract.getFunction("seal");
      try {
        const tx = (await sealFn(
          recordId,
          blob,
        )) as ContractTransactionResponse;
        await tx.wait(1, receiptTimeoutMs());
        return "SEALED";
      } catch (error) {
        if (
          isError(error, "CALL_EXCEPTION") &&
          error.revert?.name === "AlreadySealed"
        )
          return "ALREADY";
        throw error;
      }
    } finally {
      provider.destroy();
    }
  },
  async readSealed(recordId) {
    const deployment = loadVaultDeployment();
    if (!deployment) return null;
    const provider = createBlockchainProvider();
    try {
      const { contract } = await getContractInstance(
        provider,
        false,
        deployment,
      );
      const sealedBlockFn: (id: string) => Promise<unknown> =
        contract.getFunction("sealedBlock");
      const block = Number(await sealedBlockFn(recordId));
      if (!Number.isSafeInteger(block) || block <= 0) return null;
      const logs = await contract.queryFilter(
        contract.filters.SnapshotSealed(recordId),
        block,
        block,
      );
      for (const log of logs) {
        const parsed = contract.interface.parseLog(log);
        if (
          parsed?.name === "SnapshotSealed" &&
          same(String(parsed.args.recordId), recordId)
        )
          return String(parsed.args.blob);
      }
      return null;
    } finally {
      provider.destroy();
    }
  },
};

/** On-chain key of a proof; every kind lives in `blockchain_proofs`. */
export function proofRecordId(proofId: string): string {
  return keccakId(`foodprint:blockchain_proofs:${proofId}`);
}

export function explorerUrl(
  networkName: string,
  transactionHash: string | null,
): string | null {
  return networkName === "sepolia" && transactionHash
    ? `https://sepolia.etherscan.io/tx/${transactionHash}`
    : null;
}

/** Proof fields a seal view reads. */
export type SealProof = Pick<
  SealProofRow,
  "transactionStatus" | "transactionHash" | "networkName" | "createdAt"
>;

/**
 * Seal view of one record. A proof is created at the milestone, so having one also means sealed
 * (for example a delivery cancelled while in transit).
 */
export function sealView(
  sealedByStatus: boolean,
  proof: SealProof | null | undefined,
): SealViewDTO {
  if (!proof)
    return {
      sealed: sealedByStatus,
      sealedAt: null,
      transactionStatus: null,
      transactionHash: null,
      explorerUrl: null,
    };
  return {
    sealed: true,
    sealedAt: proof.createdAt.toISOString(),
    transactionStatus: proof.transactionStatus,
    transactionHash: proof.transactionHash,
    explorerUrl: explorerUrl(proof.networkName, proof.transactionHash),
  };
}

/**
 * Seal of one step from a record's own proofs (newest first). Rows built without the relation,
 * such as test doubles, read as "no proof".
 */
export function recordSeal(
  sealedByStatus: boolean,
  proofs: (SealProof & { entityType: string })[] | null | undefined,
  entityType: string,
): SealViewDTO {
  return sealView(
    sealedByStatus,
    proofs?.find((proof) => proof.entityType === entityType),
  );
}

/** Newest proof of each record, keyed by its id; rows arrive newest version first. */
export type SealProofs = {
  declarations: Map<string, SealProof>;
  inspections: Map<string, SealProof>;
  cookingBatches: Map<string, SealProof>;
  samples: Map<string, SealProof>;
  /** Keyed by meal allocation id: the newest distribution proof whose snapshot lists it. */
  allocations: Map<string, SealProof>;
  /**
   * Keyed by the school's meal code: the newest distribution proof covering that meal.
   * Only meaningful when the query names a single school-day.
   */
  meals: Map<string, SealProof>;
};

/** String values of one field across a distribution snapshot's allocations. */
function allocationField(
  snapshot: unknown,
  field: "mealAllocationId" | "mealType",
): string[] {
  const list = (snapshot as { allocations?: unknown } | null)?.allocations;
  if (!Array.isArray(list)) return [];
  return list.flatMap((entry) => {
    const value = (entry as Record<string, unknown> | null)?.[field];
    return typeof value === "string" ? [value] : [];
  });
}

/** Keep RPC URLs (which may carry API keys) out of stored errors. */
export function safeError(error: unknown): string {
  const short = (error as { shortMessage?: unknown } | null)?.shortMessage;
  const raw =
    typeof short === "string"
      ? short
      : error instanceof Error
        ? error.message
        : "Lỗi không xác định";
  return raw.replace(/(?:https?|wss?):\/\/\S+/g, "[url]").slice(0, 500);
}

/** Automatic resends stop after this many failed sends; a manual resend still works. */
export const ANCHOR_MAX_ATTEMPTS = 6;
const MINUTE_MS = 60_000;

/** Wait after the n-th failed send: 1, 2, 4, 8, 16, then 30 minutes. */
export function retryDelayMs(attempts: number): number {
  return Math.min(2 ** Math.max(attempts - 1, 0), 30) * MINUTE_MS;
}

export const NONCE_CONFLICT_MESSAGE =
  "Ví ghi blockchain đang được dùng ở nơi khác (trùng nonce). Hệ thống sẽ tự gửi lại.";
const NONCE_CODES = new Set(["NONCE_EXPIRED", "REPLACEMENT_UNDERPRICED"]);

/** `last_error` of a failed send; a nonce clash names its usual cause (a shared writer key). */
export function anchorError(error: unknown): string {
  const detail = error as {
    code?: unknown;
    shortMessage?: unknown;
    message?: unknown;
  } | null;
  const text = [detail?.shortMessage, detail?.message]
    .filter((value): value is string => typeof value === "string")
    .join(" ")
    .toLowerCase();
  if (
    (typeof detail?.code === "string" && NONCE_CODES.has(detail.code)) ||
    /nonce too low|nonce has already been used/.test(text)
  )
    return NONCE_CONFLICT_MESSAGE;
  return safeError(error);
}

const same = (a: string | null, b: string | null) =>
  a !== null && b !== null && a.toLowerCase() === b.toLowerCase();

function asPayload(value: Prisma.JsonValue): ProofPayload {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as ProofPayload)
    : {};
}

/** Name ids both payloads mention, so a changed id is named on either side. */
function mergeNameIds(left: NameIds, right: NameIds): NameIds {
  const merged = { ...left, meals: new Map(left.meals) } as NameIds;
  for (const key of NAME_KEYS)
    merged[key] = new Set([...left[key], ...right[key]]);
  for (const [schoolId, codes] of right.meals)
    merged.meals.set(
      schoolId,
      new Set([...(merged.meals.get(schoolId) ?? []), ...codes]),
    );
  return merged;
}

function toDTO(row: VersionRow): BlockchainProofVersionResponseDTO {
  return {
    id: row.id,
    kind: row.kind,
    recordId: row.recordId,
    version: row.version,
    eventType: row.eventType,
    dataHash: row.dataHash,
    hashAlgorithm: row.hashAlgorithm,
    previousVersionId: row.previousVersionId,
    changeReason: row.changeReason,
    transactionStatus: row.transactionStatus,
    transactionHash: row.transactionHash,
    blockNumber: row.blockNumber === null ? null : row.blockNumber.toString(),
    networkName: row.networkName,
    contractAddress: row.contractAddress,
    explorerUrl: explorerUrl(row.networkName, row.transactionHash),
    recordedAt: row.recordedAt?.toISOString() ?? null,
    lastError: row.lastError,
    verificationStatus: row.verificationStatus,
    verificationResult: row.verificationResult,
    verifiedAt: row.verifiedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export type BlockchainProofOptions = {
  connect?: () => Promise<PrismaClient>;
  repository?: BlockchainProofRepository;
  chain?: ProofChain;
  enabled?: () => boolean;
  /** Chính sách bật/tắt theo trường (specs/school-blockchain-policy, BC-08). */
  policy?: ProofPolicyGate;
  network?: () => string;
  now?: () => Date;
  warn?: (message: string) => void;
  readDocument?: DocumentReader;
  /** Snapshot encryption (specs/blockchain-sealed-snapshot); null = feature off. */
  sealConfig?: () => SealConfig | null;
};

export function createBlockchainProofService(
  options: BlockchainProofOptions = {},
) {
  const connect = options.connect ?? getPrisma;
  const repo = options.repository ?? createBlockchainProofRepository();
  const chain = options.chain ?? defaultChain;
  const enabled =
    options.enabled ?? (() => process.env.BLOCKCHAIN_ENABLED === "true");
  const policy = options.policy ?? proofPolicyGate;
  // Kiểm chứng đọc chuỗi khi có hợp đồng để đọc, kể cả lúc hệ thống không ghi bằng chứng mới
  // (BC-08, D3): tắt ghi không được làm bằng chứng cũ thành "không kiểm chứng được".
  const readable = () => chain.contractAddress() !== null;
  const network =
    options.network ??
    (() => process.env.BLOCKCHAIN_NETWORK?.trim() || "localhost");
  const now = options.now ?? (() => new Date());
  const warn = options.warn ?? ((message: string) => console.warn(message));
  const readDocument = options.readDocument ?? fetchDocument;
  const sealConfig = options.sealConfig ?? (() => loadSealConfig());

  // Sending runs in the BullMQ anchor worker (one job at a time across processes, so
  // transactions never share a nonce). This process only wakes its own dispatcher.
  const wakeListeners = new Set<() => void>();
  function wake() {
    for (const listener of wakeListeners) {
      try {
        listener();
      } catch {
        warn("[BlockchainProof] Không đánh thức được hàng đợi gửi blockchain.");
      }
    }
  }

  function newVersion(
    eventType: NewVersion["eventType"],
    payload: ProofPayload,
    actorId: string,
    version = 1,
    previousVersionId: string | null = null,
    changeReason: string | null = null,
  ): NewVersion {
    const id = randomUUID();
    return {
      id,
      recordId: proofRecordId(id),
      eventType,
      version,
      dataHash: hashPayload(payload),
      hashAlgorithm: HASH_ALGORITHM,
      payloadVersion: typeof payload.v === "number" ? payload.v : 1,
      snapshot: payload,
      previousVersionId,
      changeReason,
      networkName: network(),
      contractAddress: chain.contractAddress(),
      createdByUserId: actorId,
      policyId: null,
    };
  }

  type Delivery = NonNullable<
    Awaited<ReturnType<BlockchainProofRepository["readDelivery"]>>
  >;
  type Batch = NonNullable<
    Awaited<ReturnType<BlockchainProofRepository["readCookingBatch"]>>
  >;
  type Sample = NonNullable<
    Awaited<ReturnType<BlockchainProofRepository["readSample"]>>
  >;

  const deliveryPayload = (
    row: Delivery,
    declarationHash: string | null,
    refs?: { declarationProofId: string | null },
  ) =>
    buildDeliveryInspectedPayload({
      ...row,
      declarationHash,
      ...(refs ? { refs } : {}),
      approvals: row.deliveryApprovals.map((a) => ({
        ...a,
        roleCode: a.Role.code,
      })),
      items: row.deliveryItems.map((item) => ({
        ...item,
        requestedQuantity: item.SupplyRequestItem?.requestedQuantity ?? null,
        requestedUnit: item.SupplyRequestItem?.unit ?? null,
        lots: item.ingredientLots,
      })),
    });
  const batchPayload = (
    row: Batch,
    hashFor: (lot: Batch["cookingBatchLots"][number]) => string | null,
    proofIdFor?: (lot: Batch["cookingBatchLots"][number]) => string | null,
    // v4 seals each dish name; older anchored proofs must re-hash without it.
    withDishNames = false,
  ) => {
    const proofIds = proofIdFor
      ? new Map(
          row.cookingBatchLots.map((lot) => [
            `${lot.ingredientLotId}|${lot.dishId}`,
            proofIdFor(lot),
          ]),
        )
      : null;
    return buildCookingCompletedPayload({
      ...row,
      dishes: row.dishes.map((dish) => ({ ...dish, name: dish.Dish.name })),
      withDishNames,
      ...(proofIds
        ? {
            refs: {
              inspectionProofId: (lot) =>
                proofIds.get(`${lot.ingredientLotId}|${lot.dishId}`) ?? null,
            },
          }
        : {}),
      lots: row.cookingBatchLots.map((lot) => ({
        ...lot,
        deliveryInspectionHash: hashFor(lot),
      })),
    });
  };
  const declaredPayload = (
    row: Delivery,
    declaredByUserId: string,
    declaredAt: string | null,
  ) =>
    buildDeliveryDeclaredPayload({
      ...row,
      declaredAt,
      declaredByUserId,
      items: row.deliveryItems.map((item) => ({
        ...item,
        requestedQuantity: item.SupplyRequestItem?.requestedQuantity ?? null,
        requestedUnit: item.SupplyRequestItem?.unit ?? null,
        lots: item.ingredientLots,
      })),
    });
  type DistributedRefs = NonNullable<MealDistributedInput["refs"]>;
  const distributedPayload = async (
    db: Tx,
    schoolId: string,
    date: string,
    // Values frozen in an anchored snapshot (rebuild); null → fresh query (prepare).
    frozen: {
      hash: (cookingBatchId: string) => string | null;
      refs: DistributedRefs | null;
    } | null,
    onlyAllocationIds: ReadonlySet<string> | null = null,
    // Fresh mode only: the previous school-day version this one chains to.
    previous?: { proofId: string | null; hash: string | null },
  ) => {
    // An older version covers only the meals confirmed when it was sealed.
    const allocations = (
      await repo.readDistribution(db, schoolId, date)
    ).filter((a) => !onlyAllocationIds || onlyAllocationIds.has(a.id));
    if (!allocations.length) return null;
    const hashes = frozen
      ? null
      : await repo.cookingBatchHashes(
          db,
          allocations.flatMap((a) =>
            a.mealAllocationBatches.map((batch) => batch.cookingBatchId),
          ),
        );
    const refs: DistributedRefs | null = frozen
      ? frozen.refs
      : {
          cookingCompletedProofId: (id) => hashes?.get(id)?.proofId ?? null,
          previousProofId: previous?.proofId ?? null,
          previousHash: previous?.hash ?? null,
        };
    return buildMealDistributedPayload({
      schoolId,
      date,
      allocations,
      cookingCompletedHash: (id) =>
        frozen ? frozen.hash(id) : (hashes?.get(id)?.hash ?? null),
      ...(refs ? { refs } : {}),
    });
  };
  const storedPayload = (
    row: Sample,
    cookingCompletedHash: string | null,
    refs?: { cookingCompletedProofId: string | null },
  ) =>
    buildSampleStoredPayload({
      ...row,
      cookingCompletedHash,
      ...(refs ? { refs } : {}),
    });
  const disposedPayload = (
    row: Sample,
    disposedByUserId: string,
    previousHash: string | null,
    refs?: { previousProofId: string | null },
  ) =>
    buildSampleDisposedPayload({
      ...row,
      disposedByUserId,
      previousHash,
      ...(refs ? { refs } : {}),
    });

  type Registration = NonNullable<
    Awaited<ReturnType<BlockchainProofRepository["readRegistration"]>>
  >;
  const storedDocuments = (row: Registration) => {
    try {
      return readDocuments(row.supportingDocuments, row.applicantUserId);
    } catch {
      return null;
    }
  };
  const submittedPayload = (
    row: Registration,
    previousHash: string | null,
  ): ProofPayload | null => {
    const documents = storedDocuments(row);
    return documents
      ? buildRegistrationSubmittedPayload({
          ...row,
          documents,
          previousHash,
        })
      : null;
  };
  const approvedPayload = (row: Registration, submittedHash: string | null) =>
    buildRegistrationApprovedPayload({
      ...row,
      organizationId:
        row.applicantUser.schoolId ?? row.applicantUser.supplierId ?? null,
      submittedHash,
    });
  const text = (payload: ProofPayload, key: string) => {
    const value = payload[key];
    return typeof value === "string" ? value : null;
  };

  /** The SUBMITTED version the current registration data belongs to. */
  async function currentSubmission(db: Tx, registrationRequestId: string) {
    const rows = await repo.listVersions(
      db,
      "registrations",
      registrationRequestId,
      null,
    );
    return (
      rows.filter((row) => row.eventType === "REGISTRATION_SUBMITTED").at(-1) ??
      null
    );
  }

  type SourceRef = { kind: ProofKind; proofId: string | null; hash: string };

  /**
   * Source references a proof's snapshot carries: the hash of each upstream proof it
   * includes, pinned to its proof row when the snapshot format records it
   * (specs/blockchain-hash-include). One entry per distinct source.
   */
  function sourceRefsOf(row: VersionRow): SourceRef[] {
    const snapshot = asPayload(row.snapshot);
    const refs: SourceRef[] = [];
    const push = (kind: ProofKind, hash: unknown, proofId: unknown) => {
      if (typeof hash === "string")
        refs.push({
          kind,
          hash,
          proofId: typeof proofId === "string" ? proofId : null,
        });
    };
    if (row.kind === "deliveries")
      push(
        "delivery-declarations",
        snapshot.declarationHash,
        snapshot.declarationProofId,
      );
    if (row.kind === "cooking-batches")
      for (const lot of objects(snapshot.lots))
        push("deliveries", lot.deliveryInspectionHash, lot.inspectionProofId);
    if (row.kind === "retained-samples") {
      if (row.eventType === "SAMPLE_STORED")
        push(
          "cooking-batches",
          snapshot.cookingCompletedHash,
          snapshot.cookingCompletedProofId,
        );
      else
        push(
          "retained-samples",
          snapshot.previousHash,
          snapshot.previousProofId ?? row.previousVersionId,
        );
    }
    if (row.kind === "meal-distributions") {
      for (const batch of objects(snapshot.batches))
        push(
          "cooking-batches",
          batch.cookingCompletedHash,
          batch.cookingCompletedProofId,
        );
      push(
        "meal-distributions",
        snapshot.previousHash,
        snapshot.previousProofId ?? row.previousVersionId,
      );
    }
    const seen = new Set<string>();
    return refs.filter((ref) => {
      const key = `${ref.kind}|${ref.proofId ?? ""}|${ref.hash}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  /**
   * Why a source reference blocks anchoring, or null when it is sound. A source that is
   * not CONFIRMED yet holds the proof back (`wait`) instead of failing it: pending is
   * never treated as verified, and the kitchen flow is never blocked (G3, Q5).
   */
  async function sourceBlocked(
    db: Tx,
    ref: SourceRef,
  ): Promise<{ wait: boolean; detail: string } | null> {
    const retry = {
      wait: true,
      detail: "Chưa kiểm tra được bằng chứng nguồn, thử lại sau",
    };
    const source = ref.proofId
      ? await repo.findVersion(db, ref.kind, ref.proofId, null)
      : await repo.findByDataHash(db, ref.kind, ref.hash);
    if (!source) {
      if (!ref.proofId)
        return { wait: false, detail: "Thiếu bằng chứng nguồn" };
      // Row gone but pinned: the chain itself can still vouch for the reference.
      try {
        const { onChainHash } = await chain.read(proofRecordId(ref.proofId));
        return onChainHash !== null && same(onChainHash, ref.hash)
          ? null
          : { wait: false, detail: "Thiếu bằng chứng nguồn" };
      } catch {
        return retry;
      }
    }
    if (source.transactionStatus === "CONFIRMED") {
      if (same(source.dataHash, ref.hash)) return null;
      // The source row drifted after this proof was prepared; the chain decides.
      try {
        const { onChainHash } = await chain.read(proofRecordId(source.id));
        return onChainHash !== null && same(onChainHash, ref.hash)
          ? null
          : { wait: false, detail: "Hash nguồn không khớp blockchain" };
      } catch {
        return retry;
      }
    }
    return {
      wait: true,
      detail:
        source.transactionStatus === "FAILED"
          ? "Bằng chứng nguồn đang lỗi gửi, chờ gửi lại"
          : "Chờ bằng chứng nguồn được xác nhận",
    };
  }

  async function anchorVersion(ref: ProofRef): Promise<VersionRow | null> {
    const db = await connect();
    const row = await repo.findVersion(db, ref.kind, ref.id, null);
    if (!row || row.transactionStatus === "CONFIRMED") return row;
    const recordId = proofRecordId(ref.id);
    try {
      // Never anchor on top of an unconfirmed, drifted or missing source (G3).
      for (const sourceRef of sourceRefsOf(row)) {
        const blocked = await sourceBlocked(db, sourceRef);
        if (!blocked) continue;
        if (blocked.wait)
          await repo.markWaiting(db, ref.kind, ref.id, blocked.detail);
        else await repo.markFailed(db, ref.kind, ref.id, blocked.detail);
        return repo.findVersion(db, ref.kind, ref.id, null);
      }
      const existing = await chain.read(recordId);
      // A previous send that timed out keeps its hash: reuse it, never double-send.
      const prior = row.transactionHash
        ? await chain.lookup(row.transactionHash)
        : null;
      if (existing.onChainHash !== null) {
        const mined = prior?.state === "mined" ? prior : null;
        if (same(existing.onChainHash, row.dataHash)) {
          await repo.markConfirmed(db, ref.kind, ref.id, {
            transactionHash: mined ? row.transactionHash : null,
            blockNumber: mined ? BigInt(mined.blockNumber) : null,
            contractAddress: existing.contractAddress,
            recordedAt: now(),
            lastError: mined ? null : "Đã có trên chain, không rõ giao dịch",
          });
          await sealConfirmed(row);
        } else
          await repo.markFailed(
            db,
            ref.kind,
            ref.id,
            "Hash trên chain khác hash đã lưu",
          );
      } else if (prior?.state === "pending") {
        await repo.markFailed(
          db,
          ref.kind,
          ref.id,
          "Giao dịch trước vẫn đang chờ xác nhận, thử lại sau",
        );
      } else {
        const result = await chain.anchor(
          recordId,
          row.dataHash,
          (transactionHash, contractAddress) =>
            repo.markSubmitted(db, ref.kind, ref.id, {
              transactionHash,
              contractAddress,
            }),
        );
        await repo.markConfirmed(db, ref.kind, ref.id, {
          transactionHash: result.txHash,
          blockNumber: BigInt(result.blockNumber),
          contractAddress: result.contractAddress,
          recordedAt: now(),
          lastError: null,
        });
        await sealConfirmed(row);
      }
    } catch (error) {
      await repo.markFailed(db, ref.kind, ref.id, anchorError(error));
    }
    return repo.findVersion(db, ref.kind, ref.id, null);
  }

  /**
   * Seals the encrypted snapshot of a proof whose hash is now confirmed
   * (specs/blockchain-sealed-snapshot FR-004). Best effort: a failure only warns and
   * never changes the proof, and a snapshot that no longer hashes to the proof's
   * hash is never sealed. Returns what happened, for the backfill script.
   */
  async function sealConfirmed(
    row: Pick<VersionRow, "id" | "snapshot" | "dataHash">,
  ): Promise<"SEALED" | "ALREADY" | "DRIFTED" | "OFF" | "FAILED"> {
    const config = sealConfig();
    if (!config || !chain.seal) return "OFF";
    const snapshot = asPayload(row.snapshot);
    if (!same(hashPayload(snapshot), row.dataHash)) {
      warn(
        `[BlockchainProof] Bản chụp của bằng chứng ${row.id} không còn khớp mã băm; không niêm phong.`,
      );
      return "DRIFTED";
    }
    const recordId = proofRecordId(row.id);
    try {
      return await chain.seal(
        recordId,
        sealSnapshot(recordId, snapshot, config),
      );
    } catch {
      warn(
        `[BlockchainProof] Chưa niêm phong được bản chụp của bằng chứng ${row.id}.`,
      );
      return "FAILED";
    }
  }

  /**
   * The "before" of a MISMATCH that is backed by the chain (FR-006–FR-008): the stored
   * snapshot while its hash still matches the chain, else the sealed copy from the vault
   * once decrypted and re-hashed to that same hash. Null when neither can be trusted.
   */
  async function trustedBefore(
    row: Pick<VersionRow, "id" | "snapshot">,
    onChainHash: string | null,
    cache?: ChainReadCache,
  ): Promise<{ payload: ProofPayload; source: "SNAPSHOT" | "SEALED" } | null> {
    if (onChainHash === null) return null;
    const snapshot = asPayload(row.snapshot);
    if (same(hashPayload(snapshot), onChainHash))
      return { payload: snapshot, source: "SNAPSHOT" };
    const opened = await openedSeal(row, cache);
    return opened && same(hashPayload(opened), onChainHash)
      ? { payload: opened, source: "SEALED" }
      : null;
  }

  /** The decrypted sealed snapshot of a proof, or null (no vault, no seal, bad blob). */
  async function openedSeal(
    row: Pick<VersionRow, "id">,
    cache?: ChainReadCache,
  ): Promise<ProofPayload | null> {
    const config = sealConfig();
    const readSealed = chain.readSealed?.bind(chain);
    if (!config || !readSealed) return null;
    const recordId = proofRecordId(row.id);
    let blob: string | null;
    try {
      blob = await (cache
        ? cache.sealed(recordId, () => readSealed(recordId))
        : readSealed(recordId));
    } catch {
      return null;
    }
    if (!blob) return null;
    const opened = openSealed(recordId, blob, config);
    return opened ? (opened as ProofPayload) : null;
  }

  /**
   * The three layers of a lookup: stored snapshot against its hash, hash against the
   * contract, and the transaction against the chain. Chain layers run only for a confirmed
   * proof of this system; a chain error is "unchecked", never a mismatch.
   */
  async function lookupChecks(
    row: VersionRow,
  ): Promise<{ checks: BlockchainProofLookupCheckDTO[]; unchecked: boolean }> {
    const snapshotOk = same(hashPayload(asPayload(row.snapshot)), row.dataHash);
    const snapshotCheck: BlockchainProofLookupCheckDTO = {
      key: "snapshot",
      status: snapshotOk ? "PASS" : "FAIL",
      message: snapshotOk
        ? "Dữ liệu lưu trong hệ thống băm ra đúng mã băm đã niêm phong."
        : "Dữ liệu lưu trong hệ thống đã bị thay đổi so với lúc niêm phong.",
    };
    const skipped = (message: string): BlockchainProofLookupCheckDTO[] => [
      { key: "chain", status: "SKIPPED", message },
      { key: "transaction", status: "SKIPPED", message },
    ];
    if (row.transactionStatus !== "CONFIRMED")
      return {
        checks: [snapshotCheck, ...skipped("Chưa ghi lên blockchain.")],
        unchecked: false,
      };
    const configured = chain.contractAddress();
    if (
      !readable() ||
      row.networkName !== network() ||
      (row.contractAddress &&
        configured &&
        !same(row.contractAddress, configured))
    )
      return {
        checks: [
          snapshotCheck,
          ...skipped(
            "Bằng chứng thuộc mạng hoặc hợp đồng blockchain khác với cấu hình hiện tại.",
          ),
        ],
        unchecked: true,
      };

    let unchecked = false;
    const offline = "Không kết nối được blockchain.";
    let chainCheck: BlockchainProofLookupCheckDTO;
    try {
      const { onChainHash } = await chain.read(proofRecordId(row.id));
      chainCheck =
        onChainHash === null
          ? {
              key: "chain",
              status: "FAIL",
              message: "Không tìm thấy bản ghi này trên blockchain.",
            }
          : same(onChainHash, row.dataHash)
            ? {
                key: "chain",
                status: "PASS",
                message: "Mã băm trên blockchain khớp với mã băm đã lưu.",
              }
            : {
                key: "chain",
                status: "FAIL",
                message: "Mã băm trên blockchain khác mã băm đã lưu.",
              };
    } catch {
      unchecked = true;
      chainCheck = { key: "chain", status: "SKIPPED", message: offline };
    }

    let transactionCheck: BlockchainProofLookupCheckDTO;
    if (!row.transactionHash)
      transactionCheck = {
        key: "transaction",
        status: "SKIPPED",
        message: "Bằng chứng chưa có mã giao dịch để đối chiếu.",
      };
    else
      try {
        const sent = await chain.lookup(row.transactionHash);
        if (sent.state === "mined") {
          const sameBlock =
            row.blockNumber === null ||
            BigInt(sent.blockNumber) === row.blockNumber;
          const recordId = proofRecordId(row.id);
          transactionCheck = !sameBlock
            ? {
                key: "transaction",
                status: "FAIL",
                message: "Giao dịch nằm ở block khác với block đã lưu.",
              }
            : !sent.toContract
              ? {
                  key: "transaction",
                  status: "FAIL",
                  message: "Giao dịch không gửi tới hợp đồng FoodPrint.",
                }
              : !sent.event ||
                  !same(sent.event.recordId, recordId) ||
                  !same(sent.event.dataHash, row.dataHash)
                ? {
                    key: "transaction",
                    status: "FAIL",
                    message:
                      "Giao dịch không xác nhận đúng mã băm của bằng chứng này.",
                  }
                : {
                    key: "transaction",
                    status: "PASS",
                    message: `Giao dịch đã được xác nhận ở block ${sent.blockNumber}, đúng bằng chứng này.`,
                  };
        } else
          transactionCheck = {
            key: "transaction",
            status: "FAIL",
            message:
              sent.state === "pending"
                ? "Giao dịch chưa được xác nhận trên blockchain."
                : "Không tìm thấy giao dịch trên blockchain hoặc giao dịch đã bị hoàn tác.",
          };
      } catch {
        unchecked = true;
        transactionCheck = {
          key: "transaction",
          status: "SKIPPED",
          message: offline,
        };
      }
    const sealed = await sealedCheck(row);
    return {
      checks: [
        snapshotCheck,
        chainCheck,
        transactionCheck,
        ...(sealed ? [sealed] : []),
      ],
      unchecked,
    };
  }

  /**
   * Whether the encrypted copy on the vault opens and hashes to the proof's hash
   * (specs/blockchain-sealed-snapshot FR-011). Absent while the feature is off, so the
   * lookup reads as before (D6); skipped when the proof was never sealed; a chain error
   * is "unchecked", never a failure.
   */
  async function sealedCheck(
    row: VersionRow,
  ): Promise<BlockchainProofLookupCheckDTO | null> {
    const config = sealConfig();
    if (!config || !chain.readSealed) return null;
    const recordId = proofRecordId(row.id);
    let blob: string | null;
    let onChainHash: string | null;
    try {
      blob = await chain.readSealed(recordId);
      onChainHash = blob ? (await chain.read(recordId)).onChainHash : null;
    } catch {
      return {
        key: "sealed",
        status: "SKIPPED",
        message: "Không kết nối được blockchain.",
      };
    }
    if (!blob)
      return {
        key: "sealed",
        status: "SKIPPED",
        message: "Bằng chứng này chưa có bản chụp mã hoá trên blockchain.",
      };
    const opened = openSealed(recordId, blob, config);
    // Against the chain's hash, not the stored copy: the copy may be the tampered part.
    return opened && same(hashPayload(opened as ProofPayload), onChainHash)
      ? {
          key: "sealed",
          status: "PASS",
          message:
            "Bản chụp mã hoá trên blockchain giải mã ra đúng dữ liệu đã niêm phong.",
        }
      : {
          key: "sealed",
          status: "FAIL",
          message:
            "Bản chụp mã hoá trên blockchain không giải mã được hoặc không khớp mã băm.",
        };
  }

  /**
   * Rebuilds the payload from the data as it stands now. `meta` reports back how
   * the payload was obtained: one branch can only re-hash the stored snapshot, and
   * a pass over a snapshot proves less than a pass over live data, so the caller
   * has to be able to say which it ran.
   */
  async function rebuild(
    db: Tx,
    row: VersionRow,
    meta?: { basis: VerificationBasis },
  ): Promise<ProofPayload> {
    const snapshot = asPayload(row.snapshot);
    // The anchored format decides which branch of the builder re-hashes this row:
    // older proofs must keep producing their original hash (no `...ProofId` fields).
    const anchoredV = typeof snapshot.v === "number" ? snapshot.v : 1;
    if (row.kind === "registrations") {
      const registration = await repo.readRegistration(db, row.recordId);
      if (!registration) return {};
      if (row.eventType === "REGISTRATION_APPROVED")
        return approvedPayload(registration, text(snapshot, "submittedHash"));
      // A resubmission replaces the data; older versions can only be checked as stored.
      if ((await currentSubmission(db, row.recordId))?.id !== row.id) {
        if (meta) meta.basis = "SNAPSHOT";
        return snapshot;
      }
      return (
        submittedPayload(registration, text(snapshot, "previousHash")) ?? {}
      );
    }
    // An approved correction moved the business row on (specs/blockchain-correction-workflow):
    // an older version can only be checked as anchored, against its own snapshot.
    // The supplier declaration has no versions of its own, but it hashes the same lot
    // and quantity columns an approved kiểm nhận correction rewrites. Those columns stay
    // guarded by the inspection's newest version, so the declaration is checked as declared.
    if (
      ((row.kind === "deliveries" ||
        row.kind === "delivery-declarations" ||
        row.kind === "cooking-batches") &&
        row.superseded) ||
      row.supersededByCorrection ||
      (row.kind === "delivery-declarations" && row.deliveryCorrected)
    ) {
      if (meta) meta.basis = "SNAPSHOT";
      return snapshot;
    }
    if (row.kind === "deliveries") {
      const delivery = await repo.readDelivery(db, row.recordId);
      return delivery
        ? deliveryPayload(
            delivery,
            text(snapshot, "declarationHash"),
            anchoredV >= SOURCE_REF_VERSIONS.DELIVERY_INSPECTED
              ? { declarationProofId: text(snapshot, "declarationProofId") }
              : undefined,
          )
        : {};
    }
    if (row.kind === "delivery-declarations") {
      const delivery = await repo.readDelivery(db, row.recordId);
      return delivery
        ? declaredPayload(
            delivery,
            row.createdByUserId,
            text(snapshot, "declaredAt"),
          )
        : {};
    }
    if (row.kind === "meal-distributions") {
      if (!row.subject) return {};
      // Batch hashes are fixed at anchoring time and read back from the snapshot.
      const anchored = new Map<
        string,
        { hash: string | null; proofId: string | null }
      >();
      for (const batch of objects(snapshot.batches))
        if (typeof batch.cookingBatchId === "string")
          anchored.set(batch.cookingBatchId, {
            hash:
              typeof batch.cookingCompletedHash === "string"
                ? batch.cookingCompletedHash
                : null,
            proofId:
              typeof batch.cookingCompletedProofId === "string"
                ? batch.cookingCompletedProofId
                : null,
          });
      return (
        (await distributedPayload(
          db,
          row.subject.schoolId,
          row.subject.date,
          {
            hash: (id) => anchored.get(id)?.hash ?? null,
            refs:
              anchoredV >= SOURCE_REF_VERSIONS.MEAL_DISTRIBUTED
                ? {
                    cookingCompletedProofId: (id) =>
                      anchored.get(id)?.proofId ?? null,
                    previousProofId: text(snapshot, "previousProofId"),
                    previousHash: text(snapshot, "previousHash"),
                  }
                : null,
          },
          sealedAllocationIds(snapshot),
        )) ?? {}
      );
    }
    if (row.kind === "cooking-batches") {
      const batch = await repo.readCookingBatch(db, row.recordId);
      if (!batch) return {};
      // Reference hashes are fixed at anchoring time and read back from the snapshot.
      const anchored = new Map<
        string,
        { hash: string | null; proofId: string | null }
      >();
      for (const lot of objects(snapshot.lots))
        if (
          typeof lot.ingredientLotId === "string" &&
          typeof lot.dishId === "string"
        )
          anchored.set(`${lot.ingredientLotId}|${lot.dishId}`, {
            hash:
              typeof lot.deliveryInspectionHash === "string"
                ? lot.deliveryInspectionHash
                : null,
            proofId:
              typeof lot.inspectionProofId === "string"
                ? lot.inspectionProofId
                : null,
          });
      return batchPayload(
        batch,
        (lot) =>
          anchored.get(`${lot.ingredientLotId}|${lot.dishId}`)?.hash ?? null,
        anchoredV >= SOURCE_REF_VERSIONS.COOKING_COMPLETED
          ? (lot) =>
              anchored.get(`${lot.ingredientLotId}|${lot.dishId}`)?.proofId ??
              null
          : undefined,
        anchoredV >= DISH_NAME_VERSIONS.COOKING_COMPLETED,
      );
    }
    const sample = await repo.readSample(db, row.recordId);
    if (!sample) return {};
    const reference = (key: string) => {
      const value = snapshot[key];
      return typeof value === "string" ? value : null;
    };
    return row.eventType === "SAMPLE_STORED"
      ? storedPayload(
          sample,
          reference("cookingCompletedHash"),
          anchoredV >= SOURCE_REF_VERSIONS.SAMPLE_STORED
            ? {
                cookingCompletedProofId: reference("cookingCompletedProofId"),
              }
            : undefined,
        )
      : disposedPayload(
          sample,
          row.createdByUserId,
          reference("previousHash"),
          anchoredV >= SOURCE_REF_VERSIONS.SAMPLE_DISPOSED
            ? { previousProofId: reference("previousProofId") }
            : undefined,
        );
  }

  /** Registrations belong to no school: only System Admin reviews them. */
  function proofScope(
    kind: ProofKind,
    principal: AuthPrincipal,
    action: "view" | "verify" | "anchor",
  ): ProofScope {
    if (kind === "registrations") {
      assertSystemManager(
        principal,
        action === "anchor" ? "registration.approve" : "registration.view",
      );
      return null;
    }
    // Suppliers see the declarations of their own deliveries.
    if (kind === "delivery-declarations" && principal.orgType === "SUPPLIER")
      return { supplierId: supplierOrderManagementScope(principal).supplierId };
    assertPermission(
      principal,
      action === "view" ? "traceability.view" : "traceability.verify",
    );
    const schoolId = blockchainProofScope(principal);
    return schoolId ? { schoolId } : null;
  }

  /** Each file listed in the anchored submission, re-hashed from storage. */
  async function checkDocuments(
    db: Tx,
    row: VersionRow,
  ): Promise<RegistrationDocumentCheckDTO[] | null> {
    const submission =
      row.eventType === "REGISTRATION_APPROVED"
        ? row.previousVersionId
          ? await repo.findVersion(db, row.kind, row.previousVersionId, null)
          : null
        : row;
    if (!submission) return null;
    const current = await currentSubmission(db, row.recordId);
    // Files replaced by a later submission are deleted from storage.
    if (current?.id !== submission.id) return null;
    const registration = await repo.readRegistration(db, row.recordId);
    const stored = registration ? (storedDocuments(registration) ?? []) : [];
    const anchored = asPayload(submission.snapshot).documents;
    const results: RegistrationDocumentCheckDTO[] = [];
    for (const item of Array.isArray(anchored) ? anchored : []) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const id = typeof item.id === "string" ? item.id : "";
      const base = {
        id,
        field: typeof item.field === "string" ? item.field : "",
        fileName: typeof item.fileName === "string" ? item.fileName : "",
      };
      const document = stored.find((candidate) => candidate.id === id);
      if (!document) {
        results.push({ ...base, status: "MISSING" });
        continue;
      }
      if (typeof item.sha256 !== "string") {
        results.push({ ...base, status: "NO_HASH" });
        continue;
      }
      const data = await readDocument(document);
      results.push({
        ...base,
        status:
          data === null
            ? "MISSING"
            : documentSha256(data) === item.sha256
              ? "MATCH"
              : "MISMATCH",
      });
    }
    return results;
  }

  async function scopedVersion(
    params: BlockchainProofVersionParamsDTO,
    principal: AuthPrincipal,
    action: "verify" | "anchor",
  ) {
    const scope = proofScope(params.kind, principal, action);
    const db = await connect();
    const row = await repo.findVersion(
      db,
      params.kind,
      params.versionId,
      scope,
    );
    if (!row) throw new HttpError(404, "Không tìm thấy bằng chứng blockchain");
    return { db, row };
  }

  function requireEnabled() {
    if (!enabled()) throw new HttpError(409, "Chức năng blockchain đang tắt");
  }
  function requireReadable() {
    if (!readable())
      throw new HttpError(
        409,
        "Chưa cấu hình hợp đồng blockchain để kiểm chứng",
      );
  }
  /** Tạo bằng chứng mới cho bản ghi này không, theo chính sách của trường (BC-08). */
  async function allowed(tx: Tx, subject: PolicySubject) {
    const decision = await policy.decide(tx, subject);
    return decision.record ? { policyId: decision.policyId } : null;
  }

  const service = {
    async prepareDeliveryInspected(
      tx: Tx,
      deliveryId: string,
      actorId: string,
    ): Promise<ProofRef | null> {
      if (!enabled() || (await repo.hasDeliveryVersion(tx, deliveryId)))
        return null;
      const gate = await allowed(tx, { kind: "delivery", deliveryId });
      if (!gate) return null;
      const delivery = await repo.readDelivery(tx, deliveryId);
      if (!delivery) return null;
      const declaration = await repo.declarationHash(tx, deliveryId);
      const id = await repo.createVersion(
        tx,
        { kind: "deliveries", deliveryId },
        {
          ...newVersion(
            "INSPECTED",
            deliveryPayload(delivery, declaration?.hash ?? null, {
              declarationProofId: declaration?.proofId ?? null,
            }),
            actorId,
          ),
          ...gate,
        },
      );
      return { kind: "deliveries", id };
    },
    /** Supplier dispatch (PREPARING → IN_TRANSIT) fixes what was promised. */
    async prepareDeliveryDeclared(
      tx: Tx,
      deliveryId: string,
      actorId: string,
    ): Promise<ProofRef | null> {
      if (!enabled() || (await repo.hasDeclarationVersion(tx, deliveryId)))
        return null;
      // Theo trường nhận hàng và ngày giao, không theo lúc NCC bấm (D13, D18).
      const gate = await allowed(tx, { kind: "delivery", deliveryId });
      if (!gate) return null;
      const delivery = await repo.readDelivery(tx, deliveryId);
      if (!delivery) return null;
      const id = await repo.createVersion(
        tx,
        { kind: "delivery-declarations", deliveryId },
        {
          ...newVersion(
            "DECLARED",
            declaredPayload(delivery, actorId, iso(now())),
            actorId,
          ),
          ...gate,
        },
      );
      return { kind: "delivery-declarations", id };
    },
    /**
     * NCC đổi nguồn cung hoặc biển số của chuyến đã khai báo (specs/weekly-delivery-day-edit): ghi bản khai
     * báo kế tiếp, trỏ về bản trước. Chuyến chưa có bản khai báo (chưa bật niêm phong lúc xuất) thì bỏ qua.
     */
    async prepareDeliveryRedeclared(
      tx: Tx,
      deliveryId: string,
      actorId: string,
    ): Promise<ProofRef | null> {
      if (!enabled()) return null;
      const latest = await repo.latestDeclarationVersion(tx, deliveryId);
      if (!latest) return null;
      const delivery = await repo.readDelivery(tx, deliveryId);
      if (!delivery) return null;
      const id = await repo.createVersion(
        tx,
        { kind: "delivery-declarations", deliveryId },
        newVersion(
          "DECLARED",
          declaredPayload(delivery, actorId, iso(now())),
          actorId,
          latest.version + 1,
          latest.id,
          "NCC sửa nguồn cung hoặc biển số trước khi trường xác nhận xe đến",
        ),
      );
      return { kind: "delivery-declarations", id };
    },
    /**
     * Each version covers all confirmed allocations for the school-day and links
     * to its predecessor. A new version requires at least one unsealed allocation.
     */
    async prepareMealDistributed(
      tx: Tx,
      schoolId: string,
      date: string,
      actorId: string,
    ): Promise<ProofRef | null> {
      if (!enabled()) return null;
      const latest = await repo.latestDistributionVersion(tx, schoolId, date);
      // Ngày đã có bằng chứng phát suất thì các đợt sau nối tiếp chuỗi đó (giống điều chỉnh, D15);
      // ngày chưa có thì theo chính sách của trường.
      const gate = latest
        ? { policyId: latest.policyId ?? null }
        : await allowed(tx, { kind: "school-day", schoolId, date });
      if (!gate) return null;
      const payload = await distributedPayload(tx, schoolId, date, null, null, {
        proofId: latest?.id ?? null,
        hash: latest?.dataHash ?? null,
      });
      if (!payload) return null;
      const sealed = latest
        ? (sealedAllocationIds(asPayload(latest.snapshot)) ?? new Set<string>())
        : null;
      const current = sealedAllocationIds(payload) ?? new Set<string>();
      if (sealed && [...current].every((id) => sealed.has(id))) return null;
      const id = await repo.createVersion(
        tx,
        { kind: "meal-distributions", schoolId, date },
        {
          ...newVersion(
            "DISTRIBUTED",
            payload,
            actorId,
            latest ? latest.version + 1 : 1,
            latest?.id ?? null,
          ),
          ...gate,
        },
      );
      return { kind: "meal-distributions", id };
    },
    async prepareCookingCompleted(
      tx: Tx,
      cookingBatchId: string,
      actorId: string,
    ): Promise<ProofRef | null> {
      if (!enabled() || (await repo.hasCookingBatchVersion(tx, cookingBatchId)))
        return null;
      const gate = await allowed(tx, { kind: "cooking-batch", cookingBatchId });
      if (!gate) return null;
      const batch = await repo.readCookingBatch(tx, cookingBatchId);
      if (!batch) return null;
      const hashes = await repo.latestDeliveryHashes(
        tx,
        batch.cookingBatchLots.map(
          (lot) => lot.IngredientLot.DeliveryItem.deliveryId,
        ),
      );
      const id = await repo.createVersion(
        tx,
        { kind: "cooking-batches", cookingBatchId },
        {
          ...newVersion(
            "COMPLETED",
            batchPayload(
              batch,
              (lot) =>
                hashes.get(lot.IngredientLot.DeliveryItem.deliveryId)?.hash ??
                null,
              (lot) =>
                hashes.get(lot.IngredientLot.DeliveryItem.deliveryId)
                  ?.proofId ?? null,
              true,
            ),
            actorId,
          ),
          ...gate,
        },
      );
      return { kind: "cooking-batches", id };
    },
    /**
     * The next version of a kiểm nhận or mẻ nấu after an approved correction
     * (specs/blockchain-correction-workflow). Runs in the approval's transaction, after
     * the new values were written, so the payload hashes the corrected data. The older
     * versions and their on-chain hashes stay as they are. Null when blockchain is off
     * or the record was never sealed into a proof.
     */
    async prepareCorrection(
      tx: Tx,
      kind:
        | "deliveries"
        | "delivery-declarations"
        | "retained-samples"
        | "meal-distributions"
        | "cooking-batches",
      recordId: string,
      actorId: string,
      reason: string,
    ): Promise<ProofRef | null> {
      if (!enabled()) return null;
      const latest = await repo.latestCorrectableVersion(tx, kind, recordId);
      if (!latest) return null;
      const next = (
        eventType: NewVersion["eventType"],
        payload: ProofPayload,
      ) => ({
        ...newVersion(
          eventType,
          payload,
          actorId,
          latest.version + 1,
          latest.id,
          reason.slice(0, 255),
        ),
        ...(latest.policyId ? { policyId: latest.policyId } : {}),
      });
      if (kind === "delivery-declarations") {
        const delivery = await repo.readDelivery(tx, recordId);
        if (!delivery) return null;
        const id = await repo.createVersion(
          tx,
          { kind, deliveryId: recordId },
          next("DECLARED", declaredPayload(delivery, actorId, iso(now()))),
        );
        return { kind, id };
      }
      if (kind === "deliveries") {
        const delivery = await repo.readDelivery(tx, recordId);
        if (!delivery) return null;
        const declaration = await repo.declarationHash(tx, recordId);
        const id = await repo.createVersion(
          tx,
          { kind, deliveryId: recordId },
          next(
            "INSPECTED",
            deliveryPayload(delivery, declaration?.hash ?? null, {
              declarationProofId: declaration?.proofId ?? null,
            }),
          ),
        );
        return { kind, id };
      }
      if (kind === "retained-samples") {
        const sample = await repo.readSample(tx, recordId);
        if (!sample) return null;
        const cooking = await repo.latestCookingBatchHash(
          tx,
          sample.cookingBatchId,
        );
        const id = await repo.createVersion(
          tx,
          { kind, retainedFoodSampleId: recordId },
          next(
            "STORED",
            storedPayload(sample, cooking?.hash ?? null, {
              cookingCompletedProofId: cooking?.proofId ?? null,
            }),
          ),
        );
        return { kind, id };
      }
      if (kind === "meal-distributions") {
        const [schoolId, date] = recordId.split(":");
        if (!schoolId || !date) return null;
        const payload = await distributedPayload(
          tx,
          schoolId,
          date,
          null,
          null,
          {
            proofId: latest.id,
            hash: latest.dataHash,
          },
        );
        if (!payload) return null;
        const id = await repo.createVersion(
          tx,
          { kind, schoolId, date },
          next("DISTRIBUTED", payload),
        );
        return { kind, id };
      }
      const batch = await repo.readCookingBatch(tx, recordId);
      if (!batch) return null;
      const hashes = await repo.latestDeliveryHashes(
        tx,
        batch.cookingBatchLots.map(
          (lot) => lot.IngredientLot.DeliveryItem.deliveryId,
        ),
      );
      const deliveryOf = (lot: (typeof batch.cookingBatchLots)[number]) =>
        hashes.get(lot.IngredientLot.DeliveryItem.deliveryId);
      const id = await repo.createVersion(
        tx,
        { kind, cookingBatchId: recordId },
        next(
          "COMPLETED",
          batchPayload(
            batch,
            (lot) => deliveryOf(lot)?.hash ?? null,
            (lot) => deliveryOf(lot)?.proofId ?? null,
            true,
          ),
        ),
      );
      return { kind, id };
    },
    async prepareSampleStored(
      tx: Tx,
      sampleId: string,
      actorId: string,
    ): Promise<ProofRef | null> {
      if (!enabled() || (await repo.findSampleVersion(tx, sampleId, "STORED")))
        return null;
      const gate = await allowed(tx, { kind: "sample", sampleId });
      if (!gate) return null;
      const sample = await repo.readSample(tx, sampleId);
      if (!sample) return null;
      const cooking = await repo.latestCookingBatchHash(
        tx,
        sample.cookingBatchId,
      );
      const id = await repo.createVersion(
        tx,
        { kind: "retained-samples", retainedFoodSampleId: sampleId },
        {
          ...newVersion(
            "STORED",
            storedPayload(sample, cooking?.hash ?? null, {
              cookingCompletedProofId: cooking?.proofId ?? null,
            }),
            actorId,
          ),
          ...gate,
        },
      );
      return { kind: "retained-samples", id };
    },
    /** Skipped when the sample was stored before anchoring was enabled (no version 1). */
    async prepareSampleDisposed(
      tx: Tx,
      sampleId: string,
      actorId: string,
    ): Promise<ProofRef | null> {
      if (
        !enabled() ||
        (await repo.findSampleVersion(tx, sampleId, "DISPOSED"))
      )
        return null;
      const stored = await repo.findSampleVersion(tx, sampleId, "STORED");
      const sample = stored ? await repo.readSample(tx, sampleId) : null;
      if (!stored || !sample) return null;
      const id = await repo.createVersion(
        tx,
        { kind: "retained-samples", retainedFoodSampleId: sampleId },
        newVersion(
          "DISPOSED",
          disposedPayload(sample, actorId, stored.dataHash, {
            previousProofId: stored.id,
          }),
          actorId,
          stored.version + 1,
          stored.id,
          "Tiêu huỷ mẫu",
        ),
      );
      return { kind: "retained-samples", id };
    },
    /** Each submission or resubmission adds a version linked to the previous one. */
    async prepareRegistrationSubmitted(
      tx: Tx,
      registrationRequestId: string,
      actorId: string,
    ): Promise<ProofRef | null> {
      if (!enabled()) return null;
      const registration = await repo.readRegistration(
        tx,
        registrationRequestId,
      );
      if (!registration || registration.status !== "PENDING") return null;
      const latest = await repo.latestRegistrationVersion(
        tx,
        registrationRequestId,
      );
      if (latest?.eventType === "APPROVED") return null;
      const payload = submittedPayload(registration, latest?.dataHash ?? null);
      if (!payload) return null;
      const id = await repo.createVersion(
        tx,
        { kind: "registrations", registrationRequestId },
        newVersion(
          "SUBMITTED",
          payload,
          actorId,
          (latest?.version ?? 0) + 1,
          latest?.id ?? null,
          latest ? "Nộp lại hồ sơ" : null,
        ),
      );
      return { kind: "registrations", id };
    },
    /** Skipped when the approved data was never anchored (submitted before proofs, or while disabled). */
    async prepareRegistrationApproved(
      tx: Tx,
      registrationRequestId: string,
      actorId: string,
    ): Promise<ProofRef | null> {
      if (!enabled()) return null;
      const latest = await repo.latestRegistrationVersion(
        tx,
        registrationRequestId,
      );
      if (latest?.eventType !== "SUBMITTED") return null;
      const registration = await repo.readRegistration(
        tx,
        registrationRequestId,
      );
      if (
        !registration ||
        registration.status !== "APPROVED" ||
        text(asPayload(latest.snapshot), "submittedAt") !==
          iso(registration.submittedAt)
      )
        return null;
      const id = await repo.createVersion(
        tx,
        { kind: "registrations", registrationRequestId },
        newVersion(
          "APPROVED",
          approvedPayload(registration, latest.dataHash),
          actorId,
          latest.version + 1,
          latest.id,
          "Duyệt hồ sơ",
        ),
      );
      return { kind: "registrations", id };
    },
    /**
     * After commit: the proof is already PREPARED in the database, so only wake this
     * process's anchor dispatcher. Never sends and never throws into the business flow.
     */
    scheduleAnchor(ref: ProofRef | null) {
      if (ref) wake();
    },
    /** Sends one proof. Only the anchor worker calls this (specs/blockchain-anchor-worker). */
    anchorVersion,
    /**
     * Seals the encrypted snapshot of every confirmed proof of this network that has none
     * yet (specs/blockchain-sealed-snapshot FR-010). A snapshot that no longer hashes to
     * its proof's hash is skipped, so a tampered copy is never sealed. Operations script only.
     */
    async sealBackfill(): Promise<
      Record<"SEALED" | "ALREADY" | "DRIFTED" | "FAILED", number>
    > {
      if (!sealConfig() || !chain.seal || !chain.readSealed)
        throw new Error("Chưa cấu hình kho bản chụp hoặc khoá mã hoá.");
      const tally = { SEALED: 0, ALREADY: 0, DRIFTED: 0, FAILED: 0 };
      const db = await connect();
      for (const row of await repo.listConfirmedForSeal(db, network())) {
        let existing: string | null;
        try {
          existing = await chain.readSealed(proofRecordId(row.id));
        } catch {
          tally.FAILED += 1;
          continue;
        }
        if (existing) {
          tally.ALREADY += 1;
          continue;
        }
        const outcome = await sealConfirmed(row);
        if (outcome !== "OFF") tally[outcome] += 1;
      }
      return tally;
    },
    /** The anchor runtime of this process listens here; returns an unsubscribe. */
    onAnchorScheduled(listener: () => void): () => void {
      wakeListeners.add(listener);
      return () => {
        wakeListeners.delete(listener);
      };
    },
    /**
     * Proofs the worker should send now: PREPARED ones, FAILED ones whose backoff has
     * passed (under the attempt cap) and SUBMITTED ones stuck past the receipt wait.
     */
    async dueAnchors(at: Date = now(), limit = 50): Promise<ProofRef[]> {
      if (!enabled()) return [];
      const rows = await repo.listDueAnchors(await connect(), {
        maxAttempts: ANCHOR_MAX_ATTEMPTS,
        failedBefore: new Date(at.getTime() - retryDelayMs(1)),
        submittedBefore: new Date(
          at.getTime() - receiptTimeoutMs() - MINUTE_MS,
        ),
        take: limit * 4,
      });
      return rows
        .filter(
          (row) =>
            row.transactionStatus !== "FAILED" ||
            row.updatedAt.getTime() + retryDelayMs(row.attemptCount) <=
              at.getTime(),
        )
        .slice(0, limit)
        .map(({ kind, id }) => ({ kind, id }));
    },

    /**
     * Proofs behind the `seal` of detail views. The caller has already scope-checked every id
     * and passes its own client when it reads inside a transaction.
     */
    async sealProofs(query: SealQuery, db?: Tx): Promise<SealProofs> {
      const { records, distributions } = await repo.sealProofs(
        db ?? (await connect()),
        query,
      );
      const result: SealProofs = {
        declarations: new Map(),
        inspections: new Map(),
        cookingBatches: new Map(),
        samples: new Map(),
        allocations: new Map(),
        meals: new Map(),
      };
      const keep = (
        map: Map<string, SealProof>,
        id: string | null,
        row: SealProof,
      ) => {
        if (id && !map.has(id)) map.set(id, row);
      };
      for (const row of records) {
        if (row.entityType === "DELIVERY_DECLARATION")
          keep(result.declarations, row.deliveryId, row);
        else if (row.entityType === "DELIVERY_INSPECTION")
          keep(result.inspections, row.deliveryId, row);
        else if (row.entityType === "COOKING_BATCH")
          keep(result.cookingBatches, row.cookingBatchId, row);
        else if (row.entityType === "RETAINED_SAMPLE")
          keep(result.samples, row.retainedFoodSampleId, row);
      }
      for (const row of distributions) {
        for (const id of allocationField(row.snapshot, "mealAllocationId"))
          keep(result.allocations, id, row);
        for (const mealCode of allocationField(row.snapshot, "mealType"))
          keep(result.meals, mealCode, row);
      }
      return result;
    },

    async listVersions(
      params: BlockchainProofRecordParamsDTO,
      principal: AuthPrincipal,
    ): Promise<BlockchainProofVersionResponseDTO[]> {
      const scope = proofScope(params.kind, principal, "view");
      const rows = await repo.listVersions(
        await connect(),
        params.kind,
        params.recordId,
        scope,
      );
      return rows.map(toDTO);
    },
    async anchor(
      params: BlockchainProofVersionParamsDTO,
      principal: AuthPrincipal,
    ): Promise<BlockchainProofVersionResponseDTO> {
      requireEnabled();
      const { db, row } = await scopedVersion(params, principal, "anchor");
      if (row.transactionStatus === "CONFIRMED")
        throw new HttpError(409, "Bằng chứng đã được xác nhận trên blockchain");
      // Queue it and answer at once; the worker sends and the card polls PREPARED.
      if (row.transactionStatus === "FAILED") await repo.requeue(db, row.id);
      wake();
      return toDTO(
        (await repo.findVersion(db, params.kind, row.id, null)) ?? row,
      );
    },
    async verify(
      params: BlockchainProofVersionParamsDTO,
      principal: AuthPrincipal,
    ): Promise<BlockchainProofVersionResponseDTO> {
      requireReadable();
      const { db, row } = await scopedVersion(params, principal, "verify");
      return verifyRow(db, row);
    },
    /**
     * Reverse trace: a transaction hash (or on-chain record id) back to the sealed step,
     * with the stored proof compared to the chain. Read-only; never records a verification.
     */
    async lookup(
      query: BlockchainProofLookupQueryDTO,
      principal: AuthPrincipal,
    ): Promise<BlockchainProofLookupResponseDTO> {
      // Investigation tooling is the board's alone (specs/reverse-trace-graph).
      assertPermission(principal, "traceability.investigate");
      const schoolId = blockchainProofScope(principal);
      const scope: ProofScope = schoolId ? { schoolId } : null;
      const db = await connect();
      const found = await repo.findByHash(db, query.hash, scope);
      if (!found)
        throw new HttpError(404, "Không tìm thấy mã này trong hệ thống");
      const { row, matchedBy, cookingSchoolId } = found;
      const snapshot = asPayload(row.snapshot);

      const { checks, unchecked } = await lookupChecks(row);
      // Read-only: the shared core runs but nothing is written, so looking a proof up
      // never changes its recorded verification.
      const verification = await dataVerificationOf(db, row);
      const refs = relatedRefs(snapshot);
      const lotIds = lotIdsOf(snapshot);
      // Delivery proofs list every item of the delivery; show which ones went into a dish.
      const lotUsage = lotIds.length
        ? repo.lotUsage(db, lotIds)
        : Promise.resolve(null);
      const [names, neighbours, usage] = await Promise.all([
        lotUsage.then((usage) =>
          repo.lookupNames(
            db,
            collectNameIds(snapshot, usage, cookingSchoolId),
          ),
        ),
        repo.relatedProofs(db, refs, row.id, scope),
        lotUsage,
      ]);
      const pointedAt = new Set(refs.hashes);
      const rank = { UPSTREAM: 0, SAME_RECORD: 1, DOWNSTREAM: 2 } as const;
      const related: BlockchainProofLookupRelatedDTO[] = neighbours
        .map((item) => ({
          relation: pointedAt.has(item.dataHash.toLowerCase())
            ? ("UPSTREAM" as const)
            : refs.samplesOfBatchId && item.kind === "retained-samples"
              ? ("DOWNSTREAM" as const)
              : ("SAME_RECORD" as const),
          kind: item.kind,
          eventType: item.eventType,
          version: item.version,
          title: relatedTitle(item.eventType, asPayload(item.snapshot)),
          transactionStatus: item.transactionStatus,
          transactionHash: item.transactionHash,
          recordedAt: item.recordedAt?.toISOString() ?? null,
        }))
        .sort((a, b) => rank[a.relation] - rank[b.relation])
        .slice(0, 30);

      const dto = toDTO(row);
      return {
        proof: {
          id: dto.id,
          kind: dto.kind,
          version: dto.version,
          eventType: dto.eventType,
          dataHash: dto.dataHash,
          transactionStatus: dto.transactionStatus,
          transactionHash: dto.transactionHash,
          blockNumber: dto.blockNumber,
          networkName: dto.networkName,
          contractAddress: dto.contractAddress,
          explorerUrl: dto.explorerUrl,
          recordedAt: dto.recordedAt,
          createdAt: dto.createdAt,
        },
        chainRecordId: proofRecordId(row.id),
        matchedBy,
        verdict: verdictOf(checks, {
          confirmed: row.transactionStatus === "CONFIRMED",
          unchecked,
        }),
        checks,
        verification,
        summary: summarize(snapshot, names, usage, cookingSchoolId),
        related,
      };
    },
    /** Candidates for a business code the board typed; 0, 1 or many to pick from. */
    async traceSearch(
      query: BlockchainProofTraceSearchQueryDTO,
      principal: AuthPrincipal,
    ): Promise<TraceSearchResultDTO[]> {
      assertPermission(principal, "traceability.investigate");
      const schoolId = blockchainProofScope(principal);
      const db = await connect();
      const rows = await repo.searchTraceEntries(
        db,
        schoolId,
        query.type,
        query.q,
      );
      const titles = {
        delivery: "Phiếu giao",
        lot: "Lô",
        "cooking-batch": "Mẻ nấu",
      } as const;
      return rows.slice(0, 20).map((row) => ({
        nodeType: row.nodeType,
        id: row.id,
        title: `${titles[row.nodeType as keyof typeof titles]} ${row.code}`,
        subtitle: row.name || null,
        date: row.date ? row.date.toISOString() : null,
      }));
    },
    /**
     * Investigation trace around one record: sources above, uses below, the
     * "phạm vi cần kiểm tra" summary, and every proof in reach. Traversal runs
     * tier by tier over id sets, so the query count is fixed and cycles are
     * impossible; each tier is capped and reports its real total. `verify=true`
     * re-checks every CONFIRMED proof against live business data and the chain
     * through `verifyRow` — not just the stored snapshot.
     */
    async trace(
      params: BlockchainProofTraceParamsDTO,
      query: BlockchainProofTraceQueryDTO,
      principal: AuthPrincipal,
    ): Promise<BlockchainProofTraceResponseDTO> {
      assertPermission(principal, "traceability.investigate");
      const schoolId = blockchainProofScope(principal);
      const db = await connect();
      const notFound = () =>
        new HttpError(404, "Không tìm thấy bản ghi trong phạm vi trường");
      const truncated: { layer: string; total: number }[] = [];
      const note = (
        layer: string,
        result: { rows: unknown[]; total: number },
      ) => {
        if (result.total > result.rows.length)
          truncated.push({ layer, total: result.total });
      };
      const uniq = (values: string[]) => [...new Set(values)];

      let deliveries: TraceDeliveryRow[] = [];
      let lots: TraceLotRow[] = [];
      let batchLinks: TraceBatchLink[] = [];
      let allocations: TraceAllocationRow[] = [];
      let seasonings: TraceSeasoningRow[] = [];
      let batchIds: string[];
      /** Restrict samples and allocations to these (batch, dish) pairs when set. */
      let dishPairs: Set<string> | null = null;
      const pair = (batchId: string, dishId: string) => `${batchId}|${dishId}`;

      if (params.nodeType === "delivery" || params.nodeType === "lot") {
        const lotResult =
          params.nodeType === "delivery"
            ? await repo.traceLots(db, { deliveryIds: [params.id] }, schoolId)
            : await repo.traceLots(db, { lotIds: [params.id] }, schoolId);
        if (params.nodeType === "lot" && !lotResult.rows.length)
          throw notFound();
        note("lots", lotResult);
        lots = lotResult.rows;
        deliveries = await repo.traceDeliveries(
          db,
          params.nodeType === "delivery"
            ? [params.id]
            : uniq(lots.map((lot) => lot.deliveryId)),
          schoolId,
        );
        if (params.nodeType === "delivery" && !deliveries.length)
          throw notFound();
        const linkResult = await repo.traceBatchLinks(db, {
          lotIds: lots.map((lot) => lot.id),
        });
        note("batch-links", linkResult);
        batchLinks = linkResult.rows;
        batchIds = uniq(batchLinks.map((link) => link.cookingBatchId));
        dishPairs = new Set(
          batchLinks.map((link) => pair(link.cookingBatchId, link.dishId)),
        );
        seasonings = await repo.traceSeasonings(
          db,
          lots.map((lot) => lot.id),
        );
      } else if (params.nodeType === "allocation") {
        const allocationResult = await repo.traceAllocations(
          db,
          { allocationIds: [params.id] },
          schoolId,
        );
        if (!allocationResult.rows.length) throw notFound();
        allocations = allocationResult.rows;
        batchIds = uniq(allocations.map((row) => row.cookingBatchId));
        dishPairs = new Set(
          allocations.map((row) => pair(row.cookingBatchId, row.dishId)),
        );
      } else {
        // cooking-batch or sample
        const sampleRoot =
          params.nodeType === "sample"
            ? await repo.traceSampleRoot(db, params.id, schoolId)
            : null;
        if (params.nodeType === "sample" && !sampleRoot) throw notFound();
        batchIds = [sampleRoot ? sampleRoot.cookingBatchId : params.id];
        if (sampleRoot)
          dishPairs = new Set([
            pair(sampleRoot.cookingBatchId, sampleRoot.dishId),
          ]);
      }

      const batches = await repo.traceBatches(db, batchIds, schoolId);
      if (params.nodeType === "cooking-batch" && !batches.length)
        throw notFound();
      batchIds = batches.map((batch) => batch.id);

      // Upstream of batch-side roots: every lot the batches used, then their deliveries.
      if (
        params.nodeType === "cooking-batch" ||
        params.nodeType === "sample" ||
        params.nodeType === "allocation"
      ) {
        const linkResult = await repo.traceBatchLinks(db, { batchIds });
        note("batch-links", linkResult);
        batchLinks = dishPairs
          ? linkResult.rows.filter((link) =>
              dishPairs.has(pair(link.cookingBatchId, link.dishId)),
            )
          : linkResult.rows;
        const lotResult = await repo.traceLots(
          db,
          { lotIds: uniq(batchLinks.map((link) => link.ingredientLotId)) },
          schoolId,
        );
        note("lots", lotResult);
        lots = lotResult.rows;
        deliveries = await repo.traceDeliveries(
          db,
          uniq(lots.map((lot) => lot.deliveryId)),
          schoolId,
        );
      }

      const inPairs = (batchId: string, dishId: string) =>
        !dishPairs || dishPairs.has(pair(batchId, dishId));

      const allSamples = await repo.traceSamples(db, batchIds);
      const samples = allSamples.filter((sample) =>
        params.nodeType === "sample"
          ? sample.id === params.id
          : inPairs(sample.cookingBatchId, sample.dishId),
      );

      if (params.nodeType !== "allocation") {
        // Lots name the exact allocations they fed (meal_allocation_materials);
        // batches without that record fall back to their (batch, dish) allocations.
        const keys =
          params.nodeType === "delivery" || params.nodeType === "lot"
            ? await repo.traceAllocationKeysByLots(
                db,
                lots.map((lot) => lot.id),
              )
            : [];
        const allocationResult = keys.length
          ? await repo.traceAllocations(
              db,
              { allocationIds: uniq(keys.map((key) => key.mealAllocationId)) },
              schoolId,
            )
          : await repo.traceAllocations(db, { batchIds }, schoolId);
        note("allocations", allocationResult);
        const allowed = keys.length
          ? new Set(
              keys.map((key) =>
                [key.mealAllocationId, key.cookingBatchId, key.dishId].join(
                  "|",
                ),
              ),
            )
          : null;
        allocations = allocationResult.rows.filter((row) =>
          allowed
            ? allowed.has(
                [row.mealAllocationId, row.cookingBatchId, row.dishId].join(
                  "|",
                ),
              )
            : inPairs(row.cookingBatchId, row.dishId),
        );
      }

      const schoolDays = new Map<string, { schoolId: string; date: string }>();
      for (const allocation of allocations) {
        const date = allocation.mealDate.toISOString().slice(0, 10);
        schoolDays.set(`${allocation.schoolId}:${date}`, {
          schoolId: allocation.schoolId,
          date,
        });
      }
      const proofRows = await repo.traceProofs(db, {
        deliveryIds: deliveries.map((delivery) => delivery.id),
        cookingBatchIds: batchIds,
        sampleIds: samples.map((sample) => sample.id),
        schoolDays: [...schoolDays.values()],
      });

      const lotDeliveries = new Map(
        lots.map((lot) => [lot.id, lot.deliveryId]),
      );
      // The business batch→lot relation the traversal already read, so the
      // relation-set comparison works here too and not only on the chain view.
      const traceBatchLots = new Map<string, Set<string>>();
      for (const link of batchLinks) {
        const used =
          traceBatchLots.get(link.cookingBatchId) ?? new Set<string>();
        used.add(link.ingredientLotId);
        traceBatchLots.set(link.cookingBatchId, used);
      }
      const batchIdSet = new Set(batchIds);
      const links = linkChecks(proofRows, lotDeliveries, batchIdSet, {
        batchLots: traceBatchLots,
        batchIds: batchIdSet,
      });

      // verify=true: every CONFIRMED proof is re-hashed from live business data
      // and compared with the chain, up to a per-request cap. Its links are
      // re-checked against the chain in the same pass.
      let verification: BlockchainProofTraceResponseDTO["verification"] = null;
      const verifiedById = new Map<string, BlockchainProofVersionResponseDTO>();
      const checkedLinks = new Map<string, ProofLinkCheckDTO[]>();
      if (query.verify) {
        requireReadable();
        const confirmed = proofRows.filter(
          (row) => row.transactionStatus === "CONFIRMED",
        );
        const VERIFY_CAP = 60;
        // A trace reaches the same source proof from many batches; one memo per
        // request keeps that to a single chain read without caching across requests.
        const cache = new ChainReadCache();
        for (const row of confirmed.slice(0, VERIFY_CAP)) {
          try {
            verifiedById.set(row.id, await verifyRow(db, row, true, cache));
            checkedLinks.set(
              row.id,
              await verifyLinks(links.get(row.id) ?? [], cache),
            );
          } catch {
            // Kept with its stored verification fields; verifyRow's own
            // FAILED outcome already covers RPC errors.
          }
        }
        verification = {
          verifiedCount: verifiedById.size,
          truncated: confirmed.length > VERIFY_CAP,
          scope: null,
        };
      }
      const rows: TraceRows = {
        deliveries,
        lots,
        batchLinks,
        batches,
        samples,
        allocations,
        seasonings,
        truncated,
      };
      const proofs = proofRows.map((row) => ({
        ...(verifiedById.get(row.id) ?? toDTO(row)),
        links: checkedLinks.get(row.id) ?? links.get(row.id) ?? [],
      }));
      return {
        root: {
          nodeType: params.nodeType,
          id: params.id,
          label: traceRootLabel(params.nodeType, params.id, rows),
        },
        ...assembleTraceTree(rows),
        proofs,
        impact: traceImpactOf(rows),
        truncated,
        verification:
          verification === null
            ? null
            : {
                ...verification,
                // One verdict for the whole traversal, not just per proof: an
                // investigation needs to know whether anything in the scope was
                // tampered with, and the per-proof list does not answer that.
                scope: summariseChain(
                  proofs.map((proof) => ({
                    kind: proof.kind,
                    recordId: proof.recordId,
                    eventType: proof.eventType,
                    version: proof.version,
                    transactionStatus: proof.transactionStatus,
                    verification: proof.verification,
                    links: proof.links,
                  })),
                ),
              },
      };
    },
    /** Grade meals of a day to pick from; a school only sees its own. */
    async gradeMeals(
      query: BlockchainProofGradeMealsQueryDTO,
      principal: AuthPrincipal,
    ): Promise<BlockchainProofGradeMealDTO[]> {
      assertPermission(principal, "traceability.view");
      const scope = blockchainProofScope(principal);
      const db = await connect();
      return repo.listGradeMeals(db, {
        date: query.date,
        schoolId: scope ?? query.schoolId ?? null,
      });
    },
    /** Journey of one grade's meal on a day, every class of the grade together. */
    async gradeChain(
      params: BlockchainProofGradeParamsDTO,
      query: BlockchainProofGradeChainQueryDTO,
      principal: AuthPrincipal,
    ): Promise<BlockchainProofChainResponseDTO> {
      assertPermission(
        principal,
        query.verify ? "traceability.verify" : "traceability.view",
      );
      const scope = blockchainProofScope(principal);
      const schoolId = scope ?? query.schoolId ?? null;
      // Classes without a grade exist in every school; pick one first.
      if (params.gradeId === null && schoolId === null)
        throw new HttpError(400, "Cần chọn trường để xem lớp chưa xếp khối");
      if (query.verify) requireReadable();
      const db = await connect();
      const subjects = await repo.gradeChainSubjects(db, {
        schoolId,
        gradeId: params.gradeId,
        date: query.date,
        mealType: query.mealType,
      });
      return buildChain(db, subjects, null, {
        verify: query.verify,
        persist: true,
      });
    },
    /** Grade meals of a day for the public page of one school; no login needed. */
    async publicGradeMeals(
      params: BlockchainProofPublicSchoolParamsDTO,
      query: BlockchainProofPublicGradeMealsQueryDTO,
    ): Promise<BlockchainProofGradeMealDTO[]> {
      const db = await connect();
      const school = await publicSchool(db, params.schoolCode);
      return repo.listGradeMeals(db, {
        date: query.date,
        schoolId: school.id,
      });
    },
    /**
     * Public journey of one grade's meal. Operational details are left out, and
     * a check reads the chain without saving its result, so visitors cannot
     * change what staff see.
     */
    async publicGradeChain(
      params: BlockchainProofPublicGradeParamsDTO,
      query: BlockchainProofPublicGradeChainQueryDTO,
    ): Promise<BlockchainProofChainResponseDTO> {
      if (query.verify) requireReadable();
      const db = await connect();
      const school = await publicSchool(db, params.schoolCode);
      const subjects = await repo.gradeChainSubjects(db, {
        schoolId: school.id,
        gradeId: params.gradeId,
        date: query.date,
        mealType: query.mealType,
      });
      const chain = await buildChain(db, subjects, null, {
        verify: query.verify,
        persist: false,
      });
      return publicView(chain);
    },
    /**
     * `showOperational` keeps vehicle plates, slip and batch codes: the class
     * meal traceability page is allowed to show them. Send errors stay hidden.
     */
    async publicMealAllocationChain(
      mealAllocationId: string,
      verify = false,
      options: { showOperational?: boolean } = {},
    ): Promise<BlockchainProofChainResponseDTO> {
      if (verify) requireReadable();
      const db = await connect();
      const subjects = await repo.chainSubjects(db, mealAllocationId, null);
      const chain = await buildChain(db, subjects, mealAllocationId, {
        verify,
        persist: false,
      });
      return options.showOperational
        ? publicProofDetail(chain)
        : publicView(chain);
    },
    /**
     * Journey of one grade's meal for the grade traceability page: every class
     * of the grade together. Like the class page it keeps vehicle plates, slip
     * and batch codes; send errors stay hidden and a check is never saved.
     */
    async publicGradeMealChain(
      query: {
        schoolId: string;
        gradeId: string;
        date: string;
        mealType: string;
        extraSubjects?: {
          cookingBatchIds?: string[];
          sampleIds?: string[];
          deliveryIds?: string[];
          lotDeliveries?: Map<string, string>;
        };
      },
      verify = false,
    ): Promise<BlockchainProofChainResponseDTO> {
      if (verify) requireReadable();
      const db = await connect();
      const baseSubjects = await repo.gradeChainSubjects(db, query);
      const extra = query.extraSubjects;
      const mergedLotDeliveries = new Map<string, string>(
        baseSubjects?.lotDeliveries ?? [],
      );
      if (extra?.lotDeliveries) {
        for (const [lotId, delId] of extra.lotDeliveries) {
          if (!mergedLotDeliveries.has(lotId)) {
            mergedLotDeliveries.set(lotId, delId);
          }
        }
      }
      const uniqueIds = (
        base: string[] | undefined,
        added: string[] | undefined,
      ) => [...new Set([...(base ?? []), ...(added ?? [])])];

      const subjects: ChainSubjects | null = baseSubjects
        ? {
            ...baseSubjects,
            cookingBatchIds: uniqueIds(
              baseSubjects.cookingBatchIds,
              extra?.cookingBatchIds,
            ),
            sampleIds: uniqueIds(baseSubjects.sampleIds, extra?.sampleIds),
            deliveryIds: uniqueIds(
              baseSubjects.deliveryIds,
              extra?.deliveryIds,
            ),
            lotDeliveries: mergedLotDeliveries,
          }
        : extra
          ? {
              schoolId: query.schoolId,
              date: query.date,
              cookingBatchIds: uniqueIds([], extra.cookingBatchIds),
              sampleIds: uniqueIds([], extra.sampleIds),
              deliveryIds: uniqueIds([], extra.deliveryIds),
              lotDeliveries: mergedLotDeliveries,
              // No allocation was found, so no business batch→lot relation was read;
              // an empty map means the relation-set comparison stays silent rather
              // than declaring every lot of the snapshot an extra one.
              batchLots: new Map<string, Set<string>>(),
              meal: {
                gradeId: query.gradeId,
                gradeName: null,
                mealType: query.mealType,
                mealName: await repo.findMealName(
                  db,
                  query.schoolId,
                  query.mealType,
                ),
                portions: 0,
                status: "PLANNED",
                distributedAt: null,
                classes: [],
              },
              steps: {
                deliveries: [],
                cookingBatches: [],
                retainedSamples: [],
                distribution: {
                  recordId: `${query.schoolId}:${query.date}`,
                  date: query.date,
                },
              },
            }
          : null;

      const chain = await buildChain(db, subjects, null, {
        verify,
        persist: false,
      });
      // The grade page has no login: it keeps slip and batch codes but never
      // internal record ids (`publicProofDetail`).
      return publicProofDetail(chain);
    },
    async chain(
      params: BlockchainProofChainParamsDTO,
      query: BlockchainProofChainQueryDTO,
      principal: AuthPrincipal,
    ): Promise<BlockchainProofChainResponseDTO> {
      assertPermission(
        principal,
        query.verify ? "traceability.verify" : "traceability.view",
      );
      const schoolId = blockchainProofScope(principal);
      if (query.verify) requireReadable();
      const db = await connect();
      const subjects = await repo.chainSubjects(
        db,
        params.mealAllocationId,
        schoolId,
      );
      return buildChain(db, subjects, params.mealAllocationId, {
        verify: query.verify,
        persist: true,
      });
    },
  };

  async function publicSchool(db: Tx, code: string) {
    const school = await repo.findPublicSchool(db, code);
    if (!school) throw new HttpError(404, "Không tìm thấy trường");
    return school;
  }

  /** One meal's steps and proofs; `persist: false` keeps checks out of the database. */
  async function buildChain(
    db: Tx,
    subjects: ChainSubjects | null,
    mealAllocationId: string | null,
    options: { verify: boolean; persist: boolean },
  ): Promise<BlockchainProofChainResponseDTO> {
    if (!subjects)
      throw new HttpError(404, "Không tìm thấy bữa ăn trong phạm vi");
    const rows = await repo.listChain(db, subjects);
    const gaps = await coverageGaps(db, subjects, rows);
    const policyOff = new Set(
      gaps
        .filter((gap) => gap.reason === "POLICY_OFF")
        .map((gap) => gap.recordId),
    );
    const batchIds = new Set(subjects.cookingBatchIds);
    const links = linkChecks(rows, subjects.lotDeliveries, batchIds, {
      batchLots: subjects.batchLots,
      batchIds,
    });
    const nodes: BlockchainProofChainResponseDTO["nodes"] = [];
    // One memo per pass: a source proof shared by several batches is read from the
    // chain once, and nothing survives the request — a verification always reads
    // the chain itself at least once.
    const cache = new ChainReadCache();
    for (const row of rows) {
      let checked = toDTO(row);
      if (options.verify)
        if (row.transactionStatus === "CONFIRMED")
          try {
            checked = await verifyRow(db, row, options.persist, cache);
          } catch (error) {
            // One proof on another network or contract must not hide the rest.
            if (!(error instanceof HttpError)) throw error;
            checked = {
              ...checked,
              verificationStatus: "FAILED",
              verificationResult: error.message,
              verification: unverifiable(error.message),
            };
          }
        // Nothing was anchored to check, which is not the same as a failed check:
        // say which of the two it is instead of leaving the node silent.
        else
          checked = {
            ...checked,
            verification: unreadableResult(row.transactionStatus),
          };
      const rowLinks = links.get(row.id) ?? [];
      nodes.push({
        ...checked,
        links: markPolicyOffLinks(
          options.verify ? await verifyLinks(rowLinks, cache) : rowLinks,
          policyOff,
        ),
      });
    }
    return {
      mealAllocationId,
      schoolId: subjects.schoolId,
      date: subjects.date,
      meal: subjects.meal,
      steps: subjects.steps,
      // A chain with no proof at all must not read as "intact": `nodes.every` on an empty
      // list is vacuously true, which let a fully deleted chain still report VERIFIED (BC-01 R2).
      intact:
        nodes.length > 0 &&
        nodes.every(
          (node) =>
            node.links.every((link) => link.status !== "MISMATCH") &&
            (!options.verify ||
              node.transactionStatus !== "CONFIRMED" ||
              node.verificationStatus === "VERIFIED"),
        ),
      verification: summariseChain(
        nodes.map((node) => ({
          kind: node.kind,
          recordId: node.recordId,
          eventType: node.eventType,
          version: node.version,
          transactionStatus: node.transactionStatus,
          verification: node.verification,
          links: node.links,
        })),
        gaps,
      ),
      nodes,
    };
  }

  /**
   * Sealed steps of the chain with no proof, each with why (specs/blockchain-policy-coverage):
   * the school's policy for that business day decides between "not recorded by policy",
   * "missing" and "unknown". Same rules as the write path: a delivery by its expected
   * arrival day, a batch and its samples by the meal day.
   */
  async function coverageGaps(
    db: Tx,
    subjects: ChainSubjects,
    rows: { kind: string; recordId: string }[],
  ): Promise<ChainGap[]> {
    const proven = new Set(rows.map((row) => `${row.kind}:${row.recordId}`));
    const mealDay = new Date(`${subjects.date}T00:00:00.000Z`);
    const sealed: { kind: ChainGap["kind"]; recordId: string; day: Date }[] = [
      ...subjects.steps.deliveries
        .filter((delivery) => delivery.receivedAt)
        .map((delivery) => ({
          kind: "deliveries" as const,
          recordId: delivery.id,
          day: vietnamToday(
            new Date(delivery.expectedArrivalAt ?? delivery.receivedAt!),
          ),
        })),
      ...subjects.steps.cookingBatches
        .filter((batch) => batch.completedAt)
        .map((batch) => ({
          kind: "cooking-batches" as const,
          recordId: batch.id,
          day: mealDay,
        })),
      ...subjects.steps.retainedSamples
        .filter((sample) => sample.sampledAt)
        .map((sample) => ({
          kind: "retained-samples" as const,
          recordId: sample.id,
          day: mealDay,
        })),
    ].filter((step) => !proven.has(`${step.kind}:${step.recordId}`));
    const states = new Map<string, Promise<"ON" | "OFF" | "UNKNOWN">>();
    const stateOf = (day: Date) => {
      const key = day.toISOString();
      if (!states.has(key))
        states.set(key, policy.stateAt(db, subjects.schoolId, day));
      return states.get(key)!;
    };
    return Promise.all(
      sealed.map(async (step) => {
        const state = await stateOf(step.day);
        const reason =
          state === "OFF"
            ? "POLICY_OFF"
            : state === "ON"
              ? "MISSING"
              : "UNKNOWN";
        return {
          kind: step.kind,
          recordId: step.recordId,
          reason,
          message: GAP_MESSAGES[reason],
        };
      }),
    );
  }

  /**
   * One proof against the chain, with no writing and no throwing: the shared path
   * behind `POST …/verify` and `lookup`, so the two can no longer disagree about what
   * "verified" means (specs/blockchain-verification).
   *
   * The chain is the only authority. The recomputed hash is compared with the hash the
   * contract holds, never with the copy stored beside the proof, so a tampered copy
   * cannot make intact data look changed; the copy is reported through
   * `storedHashDiverged`. The anchoring transaction is read back too, so a proof whose
   * transaction went to another contract or confirmed another record is called out
   * instead of passing because its hash happened to match.
   */
  async function dataVerificationOf(
    db: Tx,
    row: VersionRow,
    cache?: ChainReadCache,
  ): Promise<DataVerification> {
    if (row.transactionStatus !== "CONFIRMED")
      return unreadableResult(row.transactionStatus);
    const configured = chain.contractAddress();
    if (
      !readable() ||
      row.networkName !== network() ||
      (row.contractAddress &&
        configured &&
        !same(row.contractAddress, configured))
    )
      return unverifiable(
        "Bằng chứng thuộc mạng hoặc hợp đồng blockchain khác với cấu hình hiện tại.",
      );

    const meta = { basis: "LIVE_DATA" as VerificationBasis };
    let current: ProofPayload | null = null;
    let recomputedHash: string | null = null;
    try {
      current = await rebuild(db, row, meta);
      recomputedHash = hashPayload(current);
    } catch {
      // Nothing to compare: `recomputedHash` stays null, and the pass says it
      // proved nothing rather than calling the data a mismatch.
    }

    const recordId = proofRecordId(row.id);
    let onChainHash: string | null = null;
    let transactionCheck: TransactionCheck = "NOT_CHECKED";
    let chainUnreachable = false;
    try {
      onChainHash = (
        await (cache
          ? cache.hash(recordId, () => chain.read(recordId))
          : chain.read(recordId))
      ).onChainHash;
      if (row.transactionHash && onChainHash !== null) {
        const txHash = row.transactionHash;
        const state = await (cache
          ? cache.transaction(txHash, () => chain.lookup(txHash))
          : chain.lookup(txHash));
        // Expected against the chain's own hash, not the stored copy: a diverged
        // copy is a separate finding and must not turn into a bad transaction.
        transactionCheck = classifyTransaction(state, {
          recordId,
          dataHash: onChainHash,
        });
      }
    } catch {
      chainUnreachable = true;
    }

    // Only a "before" the chain vouches for may name what changed (FR-008).
    const before =
      current !== null &&
      recomputedHash !== null &&
      onChainHash !== null &&
      !same(recomputedHash, onChainHash)
        ? await trustedBefore(row, onChainHash, cache)
        : null;
    const result = classifyData({
      recomputedHash,
      onChainHash,
      storedHash: row.dataHash,
      basis: meta.basis,
      changedFields:
        current === null || before === null
          ? []
          : changedFields(before.payload, current),
      beforeUnknown: before === null,
      transactionCheck,
      chainUnreachable,
      unapprovedCorrection:
        row.version > 1 &&
        row.correctionStatus !== "APPROVED" &&
        (row.kind === "deliveries" ||
          row.kind === "delivery-declarations" ||
          row.kind === "cooking-batches" ||
          (row.kind === "retained-samples" &&
            row.eventType === "SAMPLE_STORED") ||
          (row.kind === "meal-distributions" && row.changeReason !== null)),
    });
    if (result.dataResult !== "MISMATCH" || current === null) return result;
    return {
      ...result,
      ...(await differencesOf(db, current, before)),
    };
  }

  /**
   * What changed since sealing, for a MISMATCH (specs/verification-differences). The
   * snapshot is only a trustworthy "before" while its own hash still matches the chain;
   * when it does not, the stored copy was changed too and the sealed values are unknown.
   * Names are looked up for display only, so a failed lookup still returns the changes.
   */
  async function differencesOf(
    db: Tx,
    current: ProofPayload,
    before: { payload: ProofPayload; source: "SNAPSHOT" | "SEALED" } | null,
  ): Promise<
    Pick<
      DataVerification,
      "differences" | "differencesTruncated" | "differencesSource"
    >
  > {
    if (!before) return { differences: null };
    const anchored = before.payload;
    const { items, truncated } = payloadDifferences(anchored, current);
    const ids = mergeNameIds(collectNameIds(anchored), collectNameIds(current));
    for (const lotId of [
      ...materialLotIds(anchored),
      ...materialLotIds(current),
    ])
      ids.lots.add(lotId);
    let names = emptyNames();
    try {
      names = await repo.lookupNames(db, ids);
    } catch {
      warn("[BlockchainProof] Không tải được tên hiển thị cho phần thay đổi.");
    }
    return {
      differences: describeDifferences(items, names, { anchored, current }),
      ...(truncated ? { differencesTruncated: true } : {}),
      differencesSource: before.source,
    };
  }
  /**
   * Re-checks each reference against the chain. Without this the pinned hash is only
   * compared with the copy of the source hash stored in the database, so two copies
   * tampered to agree with each other would read as a valid link — the same mistake
   * `classifyData` used to make, one level up (specs/blockchain-verification).
   */
  async function verifyLinks(
    links: ProofLinkCheckDTO[],
    cache: ChainReadCache,
  ): Promise<ProofLinkCheckDTO[]> {
    const checked: ProofLinkCheckDTO[] = [];
    for (const link of links) {
      // Nothing to read: no reference, no source row, or a source never anchored.
      if (link.sourceProofId === null || link.sourceState !== "CONFIRMED") {
        checked.push({ ...link, live: true });
        continue;
      }
      const recordId = proofRecordId(link.sourceProofId);
      let sourceOnChainHash: string | null = null;
      let chainUnreachable = false;
      try {
        sourceOnChainHash = (
          await cache.hash(recordId, () => chain.read(recordId))
        ).onChainHash;
      } catch {
        chainUnreachable = true;
      }
      const { result, reason } = classifyLink({
        includedHash: link.includedHash,
        sourceFound: true,
        sourceRecordMatches: link.result !== "WRONG_SOURCE",
        sourceTransactionStatus: "CONFIRMED",
        sourceOnChainHash,
        chainUnreachable,
      });
      checked.push({
        ...link,
        result,
        reason,
        sourceOnChainHash,
        live: true,
      });
    }
    return checked;
  }
  /**
   * Verifies one confirmed proof against the chain and records the result.
   *
   * The chain is the only authority here. The recomputed hash is compared with the
   * hash the contract holds, never with the copy stored beside the proof, so a
   * tampered copy can no longer make intact data look changed; the copy is reported
   * separately through `storedHashDiverged`. The anchoring transaction is read back
   * as well, so a proof whose transaction went to another contract or confirmed
   * another record is called out instead of passing because its hash happened to
   * match. `cache` memoises chain reads for the length of one pass.
   */
  async function verifyRow(
    db: Tx,
    row: VersionRow,
    persist = true,
    cache?: ChainReadCache,
  ): Promise<BlockchainProofVersionResponseDTO> {
    if (row.transactionStatus !== "CONFIRMED")
      throw new HttpError(409, "Bằng chứng chưa được xác nhận trên blockchain");
    if (row.networkName !== network())
      throw new HttpError(409, "Bằng chứng không khớp hệ thống hiện tại.");
    const configured = chain.contractAddress();
    if (
      row.contractAddress &&
      configured &&
      !same(row.contractAddress, configured)
    )
      throw new HttpError(409, "Bằng chứng không khớp hệ thống hiện tại.");

    const verification = await dataVerificationOf(db, row, cache);

    const stored = storedStatus(verification.dataResult);
    let outcome: Outcome = {
      // `verifyRow` only runs on a confirmed proof, so every outcome it can reach
      // maps onto the database enum; `FAILED` is the honest fallback either way.
      verificationStatus: stored ?? "FAILED",
      verificationResult: verification.reason,
    };
    let documents: RegistrationDocumentCheckDTO[] | null = null;
    if (row.kind === "registrations") {
      try {
        documents = await checkDocuments(db, row);
      } catch {
        if (outcome.verificationStatus === "VERIFIED")
          outcome = {
            verificationStatus: "FAILED",
            verificationResult: "Không tải được tài liệu để đối chiếu",
          };
      }
      outcome = withDocuments(outcome, documents);
    }
    if (outcome.verificationStatus !== "FAILED")
      outcome = withNotes(outcome, await reconcile(db, row));
    // Document and note folding can turn an intact record into a mismatch, so the
    // detailed result follows the recorded one instead of contradicting it.
    const detailed: DataVerification = {
      ...verification,
      dataResult:
        outcome.verificationStatus === "MISMATCH" &&
        !isViolation(verification.dataResult)
          ? "MISMATCH"
          : outcome.verificationStatus === "FAILED" &&
              verification.dataResult === "MATCH"
            ? "UNVERIFIABLE"
            : verification.dataResult,
      reason: outcome.verificationResult,
    };
    const verifiedAt = now();
    if (persist && stored !== null)
      await repo.setVerification(db, row.kind, row.id, {
        ...outcome,
        verifiedAt,
      });
    return {
      ...toDTO({ ...row, ...outcome, verifiedAt }),
      ...(documents ? { documents } : {}),
      verification: detailed,
    };
  }

  /** Business cross-checks against the previous step; notes only, never a status. */
  async function reconcile(db: Tx, row: VersionRow): Promise<string[]> {
    const snapshot = asPayload(row.snapshot);
    if (row.kind === "deliveries") {
      const declared = (
        await repo.listVersions(db, "delivery-declarations", row.recordId, null)
      ).at(-1);
      if (!declared) return [];
      const promised = new Map<string, string | null>();
      const lots = new Set<string>();
      for (const item of objects(asPayload(declared.snapshot).items)) {
        if (typeof item.deliveryItemId === "string")
          promised.set(
            item.deliveryItemId,
            typeof item.quantity === "string" ? item.quantity : null,
          );
        for (const lot of objects(item.lots))
          if (typeof lot.id === "string") lots.add(lot.id);
      }
      const notes: string[] = [];
      for (const item of objects(snapshot.items)) {
        const id =
          typeof item.deliveryItemId === "string" ? item.deliveryItemId : "";
        if (!promised.has(id))
          notes.push(`mặt hàng ${id} không có trong khai báo`);
        else if (promised.get(id) !== item.actualQuantity)
          notes.push(
            `mặt hàng ${id} nhận ${show(item.actualQuantity)}, khai ${show(promised.get(id))}`,
          );
        for (const lot of objects(item.lots))
          if (typeof lot.id === "string" && !lots.has(lot.id))
            notes.push(`lô ${lot.id} không có trong khai báo`);
      }
      return notes.length
        ? [`Khác khai báo giao hàng: ${notes.join("; ")}`]
        : ["Khớp khai báo giao hàng của NCC"];
    }
    if (row.kind === "meal-distributions") {
      const served = new Map<string, number>();
      for (const batch of objects(snapshot.batches))
        if (
          typeof batch.cookingBatchId === "string" &&
          typeof batch.portions === "number"
        )
          served.set(
            batch.cookingBatchId,
            (served.get(batch.cookingBatchId) ?? 0) + batch.portions,
          );
      const planned = await repo.plannedPortions(db, [...served.keys()]);
      const over = [...served].filter(([id, portions]) => {
        const limit = planned.get(id);
        return typeof limit === "number" && portions > limit;
      });
      return over.length
        ? [
            `Phân phối vượt số suất của mẻ: ${over
              .map(([id, portions]) => `${id} (${portions}/${planned.get(id)})`)
              .join(", ")}`,
          ]
        : [];
    }
    return [];
  }

  return service;
}

/** Readable form of a JSON value in a message. */
const show = (value: unknown): string =>
  typeof value === "string" ? value : (JSON.stringify(value) ?? "null");

const objects = (value: unknown): ProofPayload[] =>
  Array.isArray(value)
    ? value.filter(
        (item): item is ProofPayload =>
          Boolean(item) && typeof item === "object" && !Array.isArray(item),
      )
    : [];

/** Meal allocations a distribution snapshot sealed; null when it lists none. */
function sealedAllocationIds(snapshot: ProofPayload): Set<string> | null {
  const ids = objects(snapshot.allocations)
    .map((item) => item.mealAllocationId)
    .filter((id): id is string => typeof id === "string");
  return ids.length ? new Set(ids) : null;
}

/**
 * Each reference hash a proof carries must equal the data hash of the proof it
 * points to; a null reference (record older than anchoring) is not linked.
 */
/**
 * `cookingBatchScope` limits the batch links of a school-day distribution proof
 * to the batches of the chain: the proof also covers other meals and grades,
 * whose batches are not chain nodes and must not count as broken links.
 */
export function linkChecks(
  rows: VersionRow[],
  lotDeliveries: Map<string, string>,
  cookingBatchScope?: ReadonlySet<string>,
  relations?: {
    /** Lots each batch uses in the business data now. */
    batchLots: ReadonlyMap<string, ReadonlySet<string>>;
    /** Batches the traced meal uses now. */
    batchIds: ReadonlySet<string>;
  },
): Map<string, ProofLinkCheckDTO[]> {
  /**
   * The source row a reference points to: the exact proof row when the snapshot pins one
   * (`...ProofId`, specs/blockchain-hash-include), otherwise any version of the record
   * whose hash matches — never blindly "the latest", so a downstream proof anchored
   * against an older source version still reads MATCH (AC14).
   */
  const sourceOf = (
    kind: ProofKind,
    recordId: string | null | undefined,
    proofId: unknown,
    hash: unknown,
  ): VersionRow | null => {
    if (typeof proofId === "string")
      return (
        rows.find((row) => row.kind === kind && row.id === proofId) ?? null
      );
    if (typeof hash !== "string" || !recordId) return null;
    const ofRecord = rows.filter(
      (row) => row.kind === kind && row.recordId === recordId,
    );
    return (
      ofRecord.find((row) => same(row.dataHash, hash)) ??
      // No version carries this hash: report the mismatch against the newest one.
      ofRecord.at(-1) ??
      null
    );
  };
  /** The newest version of a record, to report a correction the link did not pin. */
  const newestOf = (kind: ProofKind, recordId: string) =>
    rows
      .filter((row) => row.kind === kind && row.recordId === recordId)
      .at(-1) ?? null;
  const check = (
    field: string,
    kind: ProofKind,
    expectedRecordId: string | null | undefined,
    source: VersionRow | null,
    actual: unknown,
  ): ProofLinkCheckDTO => {
    const includedHash = typeof actual === "string" ? actual : null;
    // The structural verdict, from the rows alone. A pass that reads the chain
    // replaces it through `verifyLinks`; without one there is no on-chain hash to
    // compare against, so the stored copy is all this can use.
    const { result, reason } = classifyLink({
      includedHash,
      sourceFound: source !== null,
      sourceRecordMatches:
        source !== null &&
        (!expectedRecordId || source.recordId === expectedRecordId),
      sourceTransactionStatus: source?.transactionStatus ?? null,
      sourceOnChainHash: source?.dataHash ?? null,
    });
    const status: ProofLinkCheckDTO["status"] =
      includedHash === null
        ? "NOT_LINKED"
        : source !== null && same(source.dataHash, includedHash)
          ? "MATCH"
          : "MISMATCH";
    const newest =
      source && expectedRecordId ? newestOf(kind, expectedRecordId) : null;
    return {
      field,
      status,
      sourceState:
        status === "NOT_LINKED"
          ? "NOT_LINKED"
          : source === null
            ? "MISSING"
            : source.transactionStatus === "CONFIRMED"
              ? "CONFIRMED"
              : source.transactionStatus === "FAILED"
                ? "FAILED"
                : "PENDING",
      result,
      reason,
      sourceKind: source?.kind ?? (includedHash === null ? null : kind),
      sourceRecordId: source?.recordId ?? expectedRecordId ?? null,
      sourceProofId: source?.id ?? null,
      sourceVersion: source?.version ?? null,
      includedHash,
      sourceOnChainHash: null,
      supersededBy:
        newest && source && newest.version > source.version
          ? { proofId: newest.id, version: newest.version }
          : null,
      live: false,
    };
  };
  /** A relation-set finding as a link; it points at no single source proof. */
  const setLink = (finding: {
    field: string;
    result: "MISSING_LINK" | "EXTRA_LINK";
  }): ProofLinkCheckDTO => ({
    field: finding.field,
    // The old three-value field has nothing for this; MISMATCH is the closest
    // thing a screen reading `status` can act on.
    status: "MISMATCH",
    sourceState: "MISSING",
    result: finding.result,
    reason: LINK_REASONS[finding.result],
    sourceKind: null,
    sourceRecordId: null,
    sourceProofId: null,
    sourceVersion: null,
    includedHash: null,
    sourceOnChainHash: null,
    supersededBy: null,
    live: false,
  });
  const result = new Map<string, ProofLinkCheckDTO[]>();
  for (const row of rows) {
    const snapshot = asPayload(row.snapshot);
    const links: ProofLinkCheckDTO[] = [];
    if (row.kind === "deliveries")
      links.push(
        check(
          "declarationHash",
          "delivery-declarations",
          row.recordId,
          sourceOf(
            "delivery-declarations",
            row.recordId,
            snapshot.declarationProofId,
            snapshot.declarationHash,
          ),
          snapshot.declarationHash,
        ),
      );
    if (row.kind === "cooking-batches")
      for (const lot of objects(snapshot.lots)) {
        const delivery =
          typeof lot.ingredientLotId === "string"
            ? lotDeliveries.get(lot.ingredientLotId)
            : undefined;
        links.push(
          check(
            `lots.${show(lot.ingredientLotId)}.deliveryInspectionHash`,
            "deliveries",
            delivery,
            sourceOf(
              "deliveries",
              delivery,
              lot.inspectionProofId,
              lot.deliveryInspectionHash,
            ),
            lot.deliveryInspectionHash,
          ),
        );
      }
    if (row.kind === "cooking-batches" && relations)
      links.push(
        ...compareRelationSet({
          anchored: objects(snapshot.lots)
            .map((lot) => lot.ingredientLotId)
            .filter((id): id is string => typeof id === "string"),
          actual: relations.batchLots.get(row.recordId) ?? null,
          field: (id) => `lots.${id}`,
        }).map(setLink),
      );
    if (row.kind === "retained-samples") {
      if (row.eventType === "SAMPLE_STORED")
        links.push(
          check(
            "cookingCompletedHash",
            "cooking-batches",
            typeof snapshot.cookingBatchId === "string"
              ? snapshot.cookingBatchId
              : null,
            sourceOf(
              "cooking-batches",
              typeof snapshot.cookingBatchId === "string"
                ? snapshot.cookingBatchId
                : null,
              snapshot.cookingCompletedProofId,
              snapshot.cookingCompletedHash,
            ),
            snapshot.cookingCompletedHash,
          ),
        );
      else
        links.push(
          check(
            "previousHash",
            "retained-samples",
            row.recordId,
            sourceOf(
              "retained-samples",
              row.recordId,
              snapshot.previousProofId ?? row.previousVersionId,
              snapshot.previousHash,
            ),
            snapshot.previousHash,
          ),
        );
    }
    if (row.kind === "meal-distributions") {
      // The snapshot repeats a batch once per class; keep one link per batch.
      const byField = new Map<string, ProofLinkCheckDTO>();
      for (const batch of objects(snapshot.batches)) {
        if (
          cookingBatchScope &&
          typeof batch.cookingBatchId === "string" &&
          !cookingBatchScope.has(batch.cookingBatchId)
        )
          continue;
        const link = check(
          `batches.${show(batch.cookingBatchId)}.cookingCompletedHash`,
          "cooking-batches",
          typeof batch.cookingBatchId === "string"
            ? batch.cookingBatchId
            : null,
          sourceOf(
            "cooking-batches",
            typeof batch.cookingBatchId === "string"
              ? batch.cookingBatchId
              : null,
            batch.cookingCompletedProofId,
            batch.cookingCompletedHash,
          ),
          batch.cookingCompletedHash,
        );
        if (byField.get(link.field)?.status !== "MISMATCH")
          byField.set(link.field, link);
      }
      links.push(...byField.values());
      if (relations)
        links.push(
          ...compareRelationSet({
            anchored: objects(snapshot.batches)
              .map((batch) => batch.cookingBatchId)
              .filter((id): id is string => typeof id === "string")
              .filter((id) => !cookingBatchScope || cookingBatchScope.has(id)),
            actual: relations.batchIds,
            field: (id) => `batches.${id}`,
          }).map(setLink),
        );
    }
    result.set(row.id, links);
  }
  return result;
}

/** Appends cross-check notes without changing the integrity status. */
function withNotes(outcome: Outcome, notes: string[]): Outcome {
  if (!notes.length || outcome.verificationStatus === "FAILED") return outcome;
  return {
    ...outcome,
    verificationResult: [outcome.verificationResult, ...notes]
      .join(". ")
      .slice(0, 500),
  };
}

type Outcome = {
  verificationStatus: "VERIFIED" | "MISMATCH" | "FAILED";
  verificationResult: string;
};

/** Folds the per-file comparison into the record-level result. */
export function withDocuments(
  outcome: Outcome,
  documents: RegistrationDocumentCheckDTO[] | null,
): Outcome {
  if (!documents || outcome.verificationStatus === "FAILED") return outcome;
  const broken = documents.filter(
    (document) =>
      document.status === "MISMATCH" || document.status === "MISSING",
  );
  const unhashed = documents.filter(
    (document) => document.status === "NO_HASH",
  ).length;
  const notes: string[] = [];
  if (broken.length)
    notes.push(
      `Tài liệu khác bản đã ghi nhận: ${broken
        .map(
          (document) =>
            `${document.fileName} (${document.status === "MISSING" ? "không còn" : "đã thay đổi"})`,
        )
        .join(", ")}`,
    );
  if (unhashed)
    notes.push(`${unhashed} tài liệu nộp trước khi có mã băm, chưa đối chiếu`);
  if (!notes.length) return outcome;
  // The record hash matched, so say so without implying the files did too.
  const lead =
    outcome.verificationStatus === "VERIFIED" && broken.length
      ? "Thông tin hồ sơ khớp blockchain"
      : outcome.verificationResult;
  return {
    verificationStatus: broken.length ? "MISMATCH" : outcome.verificationStatus,
    verificationResult: [lead, ...notes].join(". ").slice(0, 500),
  };
}

export const blockchainProofService = createBlockchainProofService();
export type BlockchainProofService = ReturnType<
  typeof createBlockchainProofService
>;

/**
 * What any page without a login may show of the proof chain itself: send errors,
 * internal record and proof ids, and the names of changed columns are for staff.
 *
 * Separate from `publicView` on purpose. Slip codes, batch codes and vehicle
 * plates are a different question — the grade and class pages are allowed to
 * show those — but no page without a login may show internal identifiers,
 * whatever operational detail it carries.
 */
export function publicProofDetail(
  chain: BlockchainProofChainResponseDTO,
): BlockchainProofChainResponseDTO {
  return {
    ...chain,
    verification: {
      ...chain.verification,
      // `corrections` names internal records; the public page gets the count only.
      corrections: chain.verification.corrections.map((item) => ({
        ...item,
        recordId: null,
      })),
    },
    nodes: chain.nodes.map((node) => ({
      ...node,
      lastError: null,
      // A reference tells the reader which step it points at through `sourceKind`
      // and `field`; the record and proof ids add nothing they can use and are
      // the ids staff endpoints are keyed by.
      links: node.links.map((link) => ({
        ...link,
        sourceRecordId: null,
        sourceProofId: null,
      })),
      ...(node.verification
        ? { verification: publicVerification(node.verification) }
        : {}),
    })),
  };
}

/**
 * What the fully public page may show of a meal's journey: on top of
 * `publicProofDetail`, vehicle plates and slip and batch codes are operational
 * details for staff only.
 */
export function publicView(
  chain: BlockchainProofChainResponseDTO,
): BlockchainProofChainResponseDTO {
  const base = publicProofDetail(chain);
  return {
    ...base,
    steps: {
      ...base.steps,
      deliveries: base.steps.deliveries.map((delivery) => ({
        ...delivery,
        deliveryNo: null,
        vehiclePlate: null,
      })),
      cookingBatches: base.steps.cookingBatches.map((batch) => ({
        ...batch,
        batchCode: null,
      })),
    },
  };
}
