import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import {
  dispatchAnchors,
  readAnchorJob,
  startBlockchainAnchorRuntime,
} from "../src/modules/blockchain-proof/blockchain-anchor.runtime";
import type { ProofRef } from "../src/modules/blockchain-proof/blockchain-proof.service";

type Dependencies = NonNullable<
  Parameters<typeof startBlockchainAnchorRuntime>[0]
>;

const ref = (id: string): ProofRef => ({ kind: "deliveries", id });

function fakeQueue(states: Record<string, string> = {}) {
  const added: { name: string; data: unknown; jobId: unknown }[] = [];
  const removed: string[] = [];
  const concurrency: number[] = [];
  const queue = {
    add: (name: string, data: unknown, opts: { jobId?: string }) => {
      added.push({ name, data, jobId: opts.jobId });
      return Promise.resolve({} as never);
    },
    getJob: (id: string) =>
      Promise.resolve(
        states[id]
          ? ({
              getState: () => Promise.resolve(states[id]),
              remove: () => {
                removed.push(id);
                return Promise.resolve();
              },
            } as never)
          : undefined,
      ),
    setGlobalConcurrency: (value: number) => {
      concurrency.push(value);
      return Promise.resolve(value);
    },
  };
  return { queue, added, removed, concurrency };
}

function fixture(enabled = true) {
  const events: string[] = [];
  const logs: string[] = [];
  const q = fakeQueue();
  const worker = new EventEmitter();
  let tick = () => {};
  let wake: (() => void) | undefined;
  let passes = 0;
  let running = 0;
  let maxRunning = 0;
  let release: (() => void) | undefined;
  let hold = false;
  const service = {
    anchorVersion: () => Promise.resolve(null),
    dueAnchors: () => Promise.resolve([]),
    onAnchorScheduled: (listener: () => void) => {
      wake = listener;
      return () => {
        events.push("unsubscribe");
        wake = undefined;
      };
    },
  };
  const dependencies: Partial<Dependencies> = {
    enabled: () => enabled,
    service: service,
    createQueue: () => {
      events.push("createQueue");
      return q.queue;
    },
    createWorker: (target) => {
      assert.equal(target, service);
      events.push("createWorker");
      return worker as never;
    },
    dispatch: async () => {
      passes++;
      running++;
      maxRunning = Math.max(maxRunning, running);
      if (hold) await new Promise<void>((resolve) => (release = resolve));
      running--;
      return 0;
    },
    closeWorker: (target) => {
      assert.equal(target, worker);
      events.push("worker");
      return Promise.resolve();
    },
    closeQueue: (target) => {
      assert.equal(target, q.queue);
      events.push("queue");
      return Promise.resolve();
    },
    schedule: (callback) => {
      tick = callback;
      return () => events.push("cancel");
    },
    logError: (message) => logs.push(message),
  };
  return {
    dependencies,
    events,
    logs,
    q,
    worker,
    tick: () => tick(),
    wake: () => wake?.(),
    passes: () => passes,
    maxRunning: () => maxRunning,
    hold: () => {
      hold = true;
    },
    release: () => {
      hold = false;
      release?.();
    },
  };
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

void test("blockchain off: no queue, no worker, no dispatcher", async () => {
  const f = fixture(false);
  const runtime = await startBlockchainAnchorRuntime(f.dependencies);
  await runtime.stop();
  assert.deepEqual(f.events, []);
  assert.equal(f.passes(), 0);
});

void test("one transaction at a time across processes: global concurrency is 1", async () => {
  const f = fixture();
  const runtime = await startBlockchainAnchorRuntime(f.dependencies);
  assert.deepEqual(f.q.concurrency, [1]);
  assert.deepEqual(f.events, ["createQueue", "createWorker"]);
  await flush();
  assert.equal(f.passes(), 1, "first pass picks up proofs left from before");
  await runtime.stop();
});

void test("a wake runs the dispatcher now, and a wake during a pass runs exactly one more", async () => {
  const f = fixture();
  const runtime = await startBlockchainAnchorRuntime(f.dependencies);
  await flush();
  assert.equal(f.passes(), 1);
  f.wake();
  await flush();
  assert.equal(f.passes(), 2);

  f.hold();
  f.tick();
  await flush();
  f.wake();
  f.wake();
  f.tick();
  assert.equal(f.passes(), 3);
  f.release();
  await flush();
  await flush();
  assert.equal(f.passes(), 4);
  assert.equal(f.maxRunning(), 1, "passes never overlap");
  await runtime.stop();
});

void test("stop unsubscribes, cancels, waits for the pass, then closes worker and queue", async () => {
  const f = fixture();
  const runtime = await startBlockchainAnchorRuntime(f.dependencies);
  await flush();
  f.hold();
  f.tick();
  await flush();
  const stopping = runtime.stop();
  assert.equal(runtime.stop(), stopping);
  await flush();
  assert.deepEqual(f.events.slice(2), ["unsubscribe", "cancel"]);
  f.release();
  await stopping;
  assert.deepEqual(f.events.slice(2), [
    "unsubscribe",
    "cancel",
    "worker",
    "queue",
  ]);
  f.wake();
  f.tick();
  await flush();
  assert.equal(f.passes(), 2, "nothing runs after stop");
});

void test("a failing pass is logged and the next pass still runs", async () => {
  const f = fixture();
  let fail = true;
  const runtime = await startBlockchainAnchorRuntime({
    ...f.dependencies,
    dispatch: () =>
      fail ? Promise.reject(new Error("redis down")) : Promise.resolve(0),
  });
  await flush();
  assert.deepEqual(f.logs, ["Bộ điều phối gửi blockchain tạm thời lỗi."]);
  fail = false;
  f.tick();
  await flush();
  assert.equal(f.logs.length, 1);
  f.worker.emit("error", new Error("socket"));
  assert.equal(f.logs.at(-1), "Worker gửi blockchain gặp lỗi kết nối.");
  await runtime.stop();
});

void test("startup failure closes the queue it opened", async () => {
  const f = fixture();
  await assert.rejects(
    () =>
      startBlockchainAnchorRuntime({
        ...f.dependencies,
        createWorker: () => {
          throw new Error("no redis");
        },
      }),
    /no redis/,
  );
  assert.deepEqual(f.events, ["createQueue", "queue"]);
});

void test("dispatch queues each due proof once under its own job id", async () => {
  const q = fakeQueue({
    waiting: "waiting",
    active: "active",
    delayed: "delayed",
    done: "completed",
    failed: "failed",
  });
  const service = {
    dueAnchors: () =>
      Promise.resolve(
        ["new", "waiting", "active", "delayed", "done", "failed"].map(ref),
      ),
  };
  assert.equal(await dispatchAnchors(service as never, q.queue as never), 3);
  assert.deepEqual(
    q.added.map((job) => [job.name, job.jobId, job.data]),
    [
      ["anchor", "new", ref("new")],
      ["anchor", "done", ref("done")],
      ["anchor", "failed", ref("failed")],
    ],
  );
  assert.deepEqual(q.removed, ["done", "failed"]);
});

void test("worker jobs only accept a known proof kind and an id", () => {
  assert.deepEqual(readAnchorJob({ kind: "cooking-batches", id: "x" }), {
    kind: "cooking-batches",
    id: "x",
  });
  for (const data of [
    null,
    "x",
    { id: "x" },
    { kind: "users", id: "x" },
    { kind: "deliveries", id: 1 },
  ])
    assert.throws(() => readAnchorJob(data), /invalid/);
});
