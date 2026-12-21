import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { canonicalizeJson } from "./canonical-hash";

/**
 * Encrypted copy of a proof snapshot, kept on the snapshot vault contract so the
 * sealed values can be told even when the database copy was changed too
 * (specs/blockchain-sealed-snapshot). The blob is public on chain: only ciphertext
 * goes there, bound to its recordId so it cannot be replayed onto another record.
 *
 * Layout (FR-002): 0x01 ‖ keyId length (1 byte) ‖ keyId (ASCII) ‖ IV (12) ‖ GCM tag (16) ‖ ciphertext.
 * Plaintext: canonical JSON of the snapshot, UTF-8, raw-deflated.
 */

const FORMAT_VERSION = 0x01;
const IV_LENGTH = 12;
const TAG_LENGTH = 16;
const KEY_LENGTH = 32;
const KEY_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;

export type SealConfig = {
  vaultDeploymentPath: string;
  keyId: string;
  key: Buffer;
  /** Every key that may open a blob, current one included, by keyId. */
  keys: Map<string, Buffer>;
};

function decodeKey(value: string): Buffer | null {
  const key = Buffer.from(value.trim(), "base64");
  return key.length === KEY_LENGTH ? key : null;
}

/**
 * Reads FR-003. Anything missing turns the feature off (D6); a malformed key also
 * turns it off, with a warning, instead of breaking the server.
 */
export function loadSealConfig(
  env: NodeJS.ProcessEnv = process.env,
  warn: (message: string) => void = (message) => console.warn(message),
): SealConfig | null {
  const vaultDeploymentPath =
    env.BLOCKCHAIN_SNAPSHOT_VAULT_DEPLOYMENT_PATH?.trim();
  const rawKey = env.BLOCKCHAIN_SNAPSHOT_KEY?.trim();
  const keyId = env.BLOCKCHAIN_SNAPSHOT_KEY_ID?.trim();
  if (!vaultDeploymentPath || !rawKey || !keyId) return null;
  if (!KEY_ID_PATTERN.test(keyId)) {
    warn(
      "[SnapshotSeal] BLOCKCHAIN_SNAPSHOT_KEY_ID không hợp lệ; tắt niêm phong bản chụp.",
    );
    return null;
  }
  const key = decodeKey(rawKey);
  if (!key) {
    warn(
      "[SnapshotSeal] BLOCKCHAIN_SNAPSHOT_KEY phải là 32 byte base64; tắt niêm phong bản chụp.",
    );
    return null;
  }
  const keys = new Map<string, Buffer>();
  for (const entry of (env.BLOCKCHAIN_SNAPSHOT_KEYS_OLD ?? "").split(",")) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const at = trimmed.indexOf(":");
    const oldId = at > 0 ? trimmed.slice(0, at) : "";
    const oldKey = at > 0 ? decodeKey(trimmed.slice(at + 1)) : null;
    if (!KEY_ID_PATTERN.test(oldId) || !oldKey) {
      warn(
        "[SnapshotSeal] Bỏ qua một khoá cũ không hợp lệ trong BLOCKCHAIN_SNAPSHOT_KEYS_OLD.",
      );
      continue;
    }
    keys.set(oldId, oldKey);
  }
  keys.set(keyId, key);
  return { vaultDeploymentPath, keyId, key, keys };
}

function recordAad(recordId: string): Buffer {
  return Buffer.from(recordId.toLowerCase(), "utf8");
}

/** Encrypts a snapshot for `recordId`; returns the blob as 0x-hex. */
export function sealSnapshot(
  recordId: string,
  snapshot: unknown,
  config: Pick<SealConfig, "keyId" | "key">,
): string {
  const plain = deflateRawSync(Buffer.from(canonicalizeJson(snapshot), "utf8"));
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv("aes-256-gcm", config.key, iv);
  cipher.setAAD(recordAad(recordId));
  const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
  const keyId = Buffer.from(config.keyId, "ascii");
  const blob = Buffer.concat([
    Buffer.from([FORMAT_VERSION, keyId.length]),
    keyId,
    iv,
    cipher.getAuthTag(),
    encrypted,
  ]);
  return `0x${blob.toString("hex")}`;
}

/**
 * Opens a blob sealed for `recordId`. Any failure — unknown format or key, wrong
 * record, tampered bytes, bad JSON — returns null: an unreadable blob proves nothing,
 * and the caller still has to check the result against the hash on chain (D4).
 */
export function openSealed(
  recordId: string,
  blobHex: string,
  config: Pick<SealConfig, "keys">,
): Record<string, unknown> | null {
  try {
    const blob = Buffer.from(blobHex.replace(/^0x/i, ""), "hex");
    if (blob.length < 2 || blob[0] !== FORMAT_VERSION) return null;
    const keyIdLength = blob[1];
    const ivAt = 2 + keyIdLength;
    const tagAt = ivAt + IV_LENGTH;
    const dataAt = tagAt + TAG_LENGTH;
    if (blob.length < dataAt) return null;
    const key = config.keys.get(blob.subarray(2, ivAt).toString("ascii"));
    if (!key) return null;
    const decipher = createDecipheriv(
      "aes-256-gcm",
      key,
      blob.subarray(ivAt, tagAt),
    );
    decipher.setAAD(recordAad(recordId));
    decipher.setAuthTag(blob.subarray(tagAt, dataAt));
    const plain = Buffer.concat([
      decipher.update(blob.subarray(dataAt)),
      decipher.final(),
    ]);
    const parsed: unknown = JSON.parse(inflateRawSync(plain).toString("utf8"));
    return parsed !== null &&
      typeof parsed === "object" &&
      !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}
