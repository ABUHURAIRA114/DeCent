import { Contract, JsonRpcProvider, ZeroAddress, formatEther } from "ethers";
import fujiDeployment from "@shared/deployments/fuji.json";
import localDeployment from "@shared/deployments/local.json";
import NodeRegistryAbi from "@shared/abi/NodeRegistry.json";
import JobMarketAbi from "@shared/abi/JobMarket.json";

export const LOCAL_MODE = import.meta.env.MODE === "hardhat";
export const CONTRACT_SCHEMA_VERSION = 3;
export const CHAIN_ID = LOCAL_MODE ? 31337 : 43113;
export const CHAIN_HEX = LOCAL_MODE ? "0x7a69" : "0xa869";
export const CHAIN_NAME = LOCAL_MODE ? "Local Hardhat" : "Avalanche Fuji C-Chain";
export const NETWORK_LABEL = LOCAL_MODE ? "Local" : "Fuji Testnet";
export const RPC_URL = LOCAL_MODE
  ? "http://127.0.0.1:8545"
  : import.meta.env.VITE_FUJI_RPC_URL || "https://api.avax-test.network/ext/bc/C/rpc";
export const COORDINATOR_URL = (
  LOCAL_MODE
    ? "http://localhost:8788"
    : import.meta.env.VITE_COORDINATOR_URL || "http://localhost:8787"
).replace(/\/$/, "");
export const DEFAULT_MODEL = import.meta.env.VITE_DEFAULT_MODEL || "qwen2.5:0.5b";
export const EXPLORER_URL = LOCAL_MODE ? null : "https://testnet.snowtrace.io";

export const DEPLOYMENT = LOCAL_MODE ? localDeployment : fujiDeployment;
export const NODE_REGISTRY_ABI = NodeRegistryAbi;
export const JOB_MARKET_ABI = JobMarketAbi;

export const isContractsDeployed =
  "schemaVersion" in DEPLOYMENT &&
  Number(DEPLOYMENT.schemaVersion) === CONTRACT_SCHEMA_VERSION &&
  Number(DEPLOYMENT.chainId) === CHAIN_ID &&
  DEPLOYMENT.nodeRegistry !== ZeroAddress &&
  DEPLOYMENT.jobMarket !== ZeroAddress;

export const readProvider = new JsonRpcProvider(RPC_URL);

export function getReadContracts() {
  return {
    registry: new Contract(DEPLOYMENT.nodeRegistry, NodeRegistryAbi, readProvider),
    market: new Contract(DEPLOYMENT.jobMarket, JobMarketAbi, readProvider)
  };
}

export const JOB_STATUS_LABELS: Record<number, string> = {
  0: "None",
  1: "Pending",
  2: "Disputed",
  3: "Completed",
  4: "Refunded"
};

export function shortAddr(addr: string): string {
  if (!addr || addr.length < 10) return addr;
  return `${addr.slice(0, 6)}...${addr.slice(-4)}`;
}

export function shortHash(hash: string): string {
  if (!hash || hash.length < 14) return hash;
  return `${hash.slice(0, 10)}...${hash.slice(-6)}`;
}

export function formatAvax(wei: bigint | string): string {
  try {
    const val = Number(formatEther(wei));
    return val.toFixed(4).replace(/\.?0+$/, "");
  } catch {
    return "0";
  }
}

export function extractErrorMessage(err: unknown): string {
  if (!err || typeof err !== "object") return String(err);
  const e = err as { reason?: string; shortMessage?: string; message?: string };
  return e.reason || e.shortMessage || e.message || "Transaction failed";
}
