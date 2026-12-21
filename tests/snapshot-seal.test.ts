import assert from "node:assert/strict";
import { test } from "node:test";
import {
  loadSealConfig,
  openSealed,
  sealSnapshot,
} from "../src/utils/snapshot-seal";

const recordId =
  "0x0e8597ed5e5596ab015267e8255368ad0f474e6d1d43bef71b80eb69a4776c79";
const otherId =
  "0x1111111111111111111111111111111111111111111111111111111111111111";
const key = Buffer.alloc(32, 1);
const config = { keyId: "k1", key, keys: new Map([["k1", key]]) };
const snapshot = { v: 3, b: [1, "2.500"], a: { vehiclePlate: "99Z-999.99" } };

void test("a sealed snapshot opens back to the same canonical payload", () => {
  const blob = sealSnapshot(recordId, snapshot, config);
  assert.match(blob, /^0x01/);
  assert.deepEqual(openSealed(recordId, blob, config), snapshot);
  // Fresh IV per seal: the same snapshot never yields the same blob.
  assert.notEqual(sealSnapshot(recordId, snapshot, config), blob);
});

void test("a wrong key, another record, a cut or flipped blob all fail closed", () => {
  const blob = sealSnapshot(recordId, snapshot, config);
  const otherKey = Buffer.alloc(32, 2);
  assert.equal(
    openSealed(recordId, blob, { keys: new Map([["k1", otherKey]]) }),
    null,
  );
  assert.equal(openSealed(otherId, blob, config), null);
  assert.equal(openSealed(recordId, blob.slice(0, -4), config), null);
  const flipped = `${blob.slice(0, -2)}${blob.endsWith("00") ? "01" : "00"}`;
  assert.equal(openSealed(recordId, flipped, config), null);
  assert.equal(openSealed(recordId, "0x02", config), null);
  assert.equal(openSealed(recordId, "not hex", config), null);
});

void test("an old key still opens blobs sealed under its keyId", () => {
  const oldKey = Buffer.alloc(32, 3);
  const blob = sealSnapshot(recordId, snapshot, { keyId: "old", key: oldKey });
  assert.deepEqual(
    openSealed(recordId, blob, {
      keys: new Map([
        ["k1", key],
        ["old", oldKey],
      ]),
    }),
    snapshot,
  );
  assert.equal(openSealed(recordId, blob, config), null);
});

void test("config: anything missing turns sealing off; bad values warn and turn it off", () => {
  const warnings: string[] = [];
  const warn = (message: string) => warnings.push(message);
  const good = {
    BLOCKCHAIN_SNAPSHOT_VAULT_DEPLOYMENT_PATH: "./blockchain/vault.json",
    BLOCKCHAIN_SNAPSHOT_KEY: key.toString("base64"),
    BLOCKCHAIN_SNAPSHOT_KEY_ID: "k1",
    BLOCKCHAIN_SNAPSHOT_KEYS_OLD: `old:${Buffer.alloc(32, 3).toString("base64")}, bad:xx`,
  };
  const loaded = loadSealConfig(good, warn);
  assert.equal(loaded?.keyId, "k1");
  assert.deepEqual([...(loaded?.keys.keys() ?? [])].sort(), ["k1", "old"]);
  assert.equal(warnings.length, 1);

  for (const name of [
    "BLOCKCHAIN_SNAPSHOT_VAULT_DEPLOYMENT_PATH",
    "BLOCKCHAIN_SNAPSHOT_KEY",
    "BLOCKCHAIN_SNAPSHOT_KEY_ID",
  ])
    assert.equal(loadSealConfig({ ...good, [name]: "" }, warn), null);
  assert.equal(
    loadSealConfig({ ...good, BLOCKCHAIN_SNAPSHOT_KEY: "c2hvcnQ=" }, warn),
    null,
  );
  assert.equal(
    loadSealConfig({ ...good, BLOCKCHAIN_SNAPSHOT_KEY_ID: "có dấu" }, warn),
    null,
  );
});
