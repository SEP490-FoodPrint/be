import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import {
  Contract,
  FetchRequest,
  JsonRpcProvider,
  Wallet,
  isError,
} from "ethers";
import { z } from "zod";

const deploymentSchema = z.object({
  contractName: z.string().optional(),
  chainId: z.number(),
  address: z.string(),
  abi: z.array(z.unknown()),
});

export type DeploymentInfo = z.infer<typeof deploymentSchema>;

/**
 * `BLOCKCHAIN_DEPLOYMENT_PATH` is meant to always be set (see `.env.example` and
 * `be/blockchain/README.md`: `./blockchain/FoodPrintHashRegistry.json`); this fallback only
 * covers a missing env var, so it points at that same documented default.
 */
function resolveDeploymentPath(): string {
  const configured = process.env.BLOCKCHAIN_DEPLOYMENT_PATH;
  return resolve(
    process.cwd(),
    configured && configured.length > 0
      ? configured
      : "blockchain/FoodPrintHashRegistry.json",
  );
}

function getRpcUrl(): string {
  return process.env.BLOCKCHAIN_RPC_URL || "http://127.0.0.1:8545";
}

export function loadDeployment(): DeploymentInfo {
  const filePath = resolveDeploymentPath();
  if (!existsSync(filePath)) {
    throw new Error(
      `Không tìm thấy file deployment tại ${filePath}. Vui lòng chạy npm run deploy:local trong FoodPrintBlockChain.`,
    );
  }
  const raw = readFileSync(filePath, "utf8");
  return deploymentSchema.parse(JSON.parse(raw));
}

export function createBlockchainProvider(): JsonRpcProvider {
  const rpc = new FetchRequest(getRpcUrl());
  rpc.timeout = 8000;
  return new JsonRpcProvider(rpc);
}

/**
 * The optional snapshot vault (specs/blockchain-sealed-snapshot). Null when not
 * configured or its deployment file is missing: the feature is simply off (D6).
 */
export function loadVaultDeployment(
  configuredPath: string | undefined = process.env
    .BLOCKCHAIN_SNAPSHOT_VAULT_DEPLOYMENT_PATH,
): DeploymentInfo | null {
  const path = configuredPath?.trim();
  if (!path) return null;
  const filePath = resolve(process.cwd(), path);
  if (!existsSync(filePath)) return null;
  return deploymentSchema.parse(JSON.parse(readFileSync(filePath, "utf8")));
}

export async function getContractInstance(
  provider: JsonRpcProvider,
  withSigner = false,
  deployment: DeploymentInfo = loadDeployment(),
) {
  const network = await provider.getNetwork();

  if (Number(network.chainId) !== deployment.chainId) {
    throw new Error(
      `Chain ID của RPC (${network.chainId}) không khớp với deployment (${deployment.chainId}).`,
    );
  }

  const code = await provider.getCode(deployment.address);
  if (code === "0x") {
    throw new Error(
      `Chưa có bytecode hợp đồng tại địa chỉ ${deployment.address}. Vui lòng deploy lại hợp đồng.`,
    );
  }

  const contract = new Contract(
    deployment.address,
    JSON.stringify(deployment.abi),
    provider,
  );

  if (!withSigner) {
    return { contract, deployment };
  }

  let signer;
  if (process.env.BLOCKCHAIN_WRITER_PRIVATE_KEY) {
    signer = new Wallet(process.env.BLOCKCHAIN_WRITER_PRIVATE_KEY, provider);
  } else {
    signer = await provider.getSigner(0);
  }

  return { contract: contract.connect(signer), deployment };
}

/**
 * Reads hash from the blockchain registry for a given recordId.
 */
export async function readHashFromChain(
  recordId: string,
): Promise<{ onChainHash: string | null; deployment: DeploymentInfo }> {
  const provider = createBlockchainProvider();
  try {
    const { contract, deployment } = await getContractInstance(provider, false);
    const getHashFn: (rId: string) => Promise<unknown> =
      contract.getFunction("getHash");

    try {
      const rawHash = await getHashFn(recordId);
      return { onChainHash: z.string().parse(rawHash), deployment };
    } catch (error) {
      if (
        isError(error, "CALL_EXCEPTION") &&
        error.revert?.name === "RecordNotFound"
      ) {
        return { onChainHash: null, deployment };
      }
      throw error;
    }
  } finally {
    provider.destroy();
  }
}
