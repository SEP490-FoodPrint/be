import { Queue, Worker } from "bullmq";
import { createClient } from "redis";
import { requireRedisUrl } from "../../config/env";
import {
  blockchainProofService,
  receiptTimeoutMs,
  type BlockchainProofService,
  type ProofRef,
} from "./blockchain-proof.service";
import type { ProofKind } from "./blockchain-proof.repository";
import { QUEUE_STALLED_INTERVAL_MS } from "../../utils/queue-stalled-check";

/**
 * Sends blockchain proofs from one BullMQ queue (specs/blockchain-anchor-worker).
 * The queue's global concurrency is 1, so across every process sharing Redis only one
 * transaction is in flight and two sends never take the same nonce. `blockchain_proofs`
 * stays the source of truth: the dispatcher re-reads it, so a lost job is found again.
 */
const prefix = "foodprint:queue";
const name = "blockchain-anchor";
const intervalMs = 15_000;
const KINDS = new Set<ProofKind>([
  "deliveries",
  "delivery-declarations",
  "cooking-batches",
  "retained-samples",
  "registrations",
  "meal-distributions",
]);
const connections = new WeakMap<object, ReturnType<typeof queueConnection>>();

function queueConnection(worker = false) {
  return createClient({
    url: requireRedisUrl(),
    disableOfflineQueue: !worker,
    socket: {
      connectTimeout: 5000,
      reconnectStrategy: (retries: number) =>
        !worker && retries >= 3 ? false : Math.min(200 * 2 ** retries, 5000),
    },
  });
}

/** Job data is only a proof reference; anything else is rejected. */
export function readAnchorJob(data: unknown): ProofRef {
  if (
    data &&
    typeof data === "object" &&
    "kind" in data &&
    "id" in data &&
    typeof data.id === "string" &&
    typeof data.kind === "string" &&
    KINDS.has(data.kind as ProofKind)
  )
    return { kind: data.kind as ProofKind, id: data.id };
  throw new Error("Blockchain anchor job is invalid");
}

type AnchorQueue = Pick<Queue, "add" | "getJob" | "setGlobalConcurrency">;
type AnchorService = Pick<
  BlockchainProofService,
  "anchorVersion" | "dueAnchors" | "onAnchorScheduled"
>;

export function createAnchorQueue(queuePrefix = prefix) {
  const connection = queueConnection();
  const queue = new Queue(name, { prefix: queuePrefix, connection });
  connections.set(queue, connection);
  return queue;
}

export async function closeAnchorQueue(
  queue: ReturnType<typeof createAnchorQueue>,
) {
  await queue.close();
  const connection = connections.get(queue);
  if (connection?.isOpen) await connection.quit();
}

export function createAnchorWorker(
  service: Pick<AnchorService, "anchorVersion"> = blockchainProofService,
  queuePrefix = prefix,
) {
  const connection = queueConnection(true);
  const worker = new Worker(
    name,
    async (job) => {
      await service.anchorVersion(readAnchorJob(job.data));
    },
    {
      prefix: queuePrefix,
      connection,
      concurrency: 1,
      // A send waits for its receipt; keep the job locked well past that wait.
      lockDuration: receiptTimeoutMs() + 60_000,
      maxStalledCount: 1,
      stalledInterval: QUEUE_STALLED_INTERVAL_MS,
    },
  );
  connections.set(worker, connection);
  return worker;
}

export async function closeAnchorWorker(
  worker: ReturnType<typeof createAnchorWorker>,
) {
  await worker.close();
  const connection = connections.get(worker);
  if (connection?.isOpen) await connection.quit();
}

/** Queue every proof due now; a job still waiting or running for it is left alone. */
export async function dispatchAnchors(
  service: Pick<AnchorService, "dueAnchors">,
  queue: Pick<AnchorQueue, "add" | "getJob">,
): Promise<number> {
  let added = 0;
  for (const ref of await service.dueAnchors()) {
    const old = await queue.getJob(ref.id);
    if (old) {
      const state = await old.getState();
      if (state !== "completed" && state !== "failed" && state !== "unknown")
        continue;
      await old.remove();
    }
    await queue.add("anchor", ref, {
      jobId: ref.id,
      removeOnComplete: true,
      removeOnFail: true,
    });
    added++;
  }
  return added;
}

interface AnchorRuntimeDependencies {
  enabled: () => boolean;
  service: AnchorService;
  createQueue: () => AnchorQueue;
  createWorker: (service: AnchorService) => { on: Worker["on"] };
  dispatch: typeof dispatchAnchors;
  closeQueue: (queue: AnchorQueue) => Promise<void>;
  closeWorker: (worker: { on: Worker["on"] }) => Promise<void>;
  schedule: (tick: () => void) => () => void;
  logError: (message: string) => void;
}

const defaults: AnchorRuntimeDependencies = {
  enabled: () => process.env.BLOCKCHAIN_ENABLED === "true",
  service: blockchainProofService,
  createQueue: createAnchorQueue,
  createWorker: (service) => createAnchorWorker(service),
  dispatch: dispatchAnchors,
  closeQueue: (queue) =>
    closeAnchorQueue(queue as ReturnType<typeof createAnchorQueue>),
  closeWorker: (worker) =>
    closeAnchorWorker(worker as ReturnType<typeof createAnchorWorker>),
  schedule(tick) {
    const timer = setInterval(tick, intervalMs);
    return () => clearInterval(timer);
  },
  logError: console.error,
};

/** Starts the queue, the worker and the dispatcher; a no-op while blockchain is off. */
export async function startBlockchainAnchorRuntime(
  dependencies: Partial<AnchorRuntimeDependencies> = {},
) {
  const deps = { ...defaults, ...dependencies };
  if (!deps.enabled()) return { stop: () => Promise.resolve() };

  const queue = deps.createQueue();
  let worker: { on: Worker["on"] };
  try {
    await queue.setGlobalConcurrency(1);
    worker = deps.createWorker(deps.service);
  } catch (error) {
    await deps.closeQueue(queue);
    throw error;
  }
  worker.on("error", () =>
    deps.logError("Worker gửi blockchain gặp lỗi kết nối."),
  );

  let closing = false;
  let active: Promise<void> | undefined;
  let again = false;
  let stopping: Promise<void> | undefined;
  const tick = () => {
    if (closing) return;
    // A wake during a pass runs one more pass, so a new proof is never left waiting.
    if (active) {
      again = true;
      return;
    }
    active = Promise.resolve()
      .then(() => deps.dispatch(deps.service, queue))
      .then(
        () => undefined,
        () => deps.logError("Bộ điều phối gửi blockchain tạm thời lỗi."),
      )
      .finally(() => {
        active = undefined;
        if (again) {
          again = false;
          tick();
        }
      });
  };
  let cancel: () => void = () => {};
  let unsubscribe: () => void = () => {};
  try {
    cancel = deps.schedule(tick);
    unsubscribe = deps.service.onAnchorScheduled(tick);
  } catch (error) {
    cancel();
    try {
      await deps.closeWorker(worker);
    } finally {
      await deps.closeQueue(queue);
    }
    throw error;
  }
  tick();
  return {
    stop(): Promise<void> {
      stopping ??= (async () => {
        closing = true;
        unsubscribe();
        cancel();
        await active;
        try {
          await deps.closeWorker(worker);
        } finally {
          await deps.closeQueue(queue);
        }
      })();
      return stopping;
    },
  };
}
