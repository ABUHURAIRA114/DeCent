import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import dotenv from "dotenv";
import { ethers } from "ethers";
import { hashText } from "@vericompute/shared/hash";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WORKER_ROOT = path.resolve(__dirname, "..");
const ROOT_DIR = path.resolve(__dirname, "../..");
const LOCAL_MODE = process.argv.includes("--local");

// Load root .env first, then optional worker-specific env file (--env=.env.node1)
dotenv.config({ path: path.join(ROOT_DIR, ".env") });
const envArg = process.argv.find((arg) => arg.startsWith("--env="));
if (envArg) {
  const envFile = path.resolve(WORKER_ROOT, envArg.slice("--env=".length));
  if (fs.existsSync(envFile)) {
    dotenv.config({ path: envFile, override: true });
  }
}

const COLORS = {
  reset: "\x1b[0m",
  cyan: "\x1b[36m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  red: "\x1b[31m",
  magenta: "\x1b[35m",
  dim: "\x1b[2m"
};

const nameArg = process.argv.find((arg) => arg.startsWith("--name="));
const NODE_NAME =
  nameArg?.slice("--name=".length) ||
  process.env.NODE_NAME ||
  (envArg ? envArg.slice("--env=.env.".length) : "node-1");
const MALICIOUS =
  process.argv.includes("--malicious") || String(process.env.MALICIOUS || "false").toLowerCase() === "true";
const LOCAL_MNEMONIC = "test test test test test test test test test test test junk";

// Allow fallback to NODE1_PRIVATE_KEY / NODE2_PRIVATE_KEY / NODE3_PRIVATE_KEY from root .env
function resolvePrivateKey() {
  if (LOCAL_MODE) {
    const match = NODE_NAME.match(/(\d+)/);
    if (!match) {
      throw new Error(`Local worker name must include its node number: ${NODE_NAME}`);
    }
    const nodeIndex = Number(match[1]);
    if (nodeIndex < 1 || nodeIndex > 3) {
      throw new Error(`Local worker index must be 1, 2, or 3: ${NODE_NAME}`);
    }
    return ethers.HDNodeWallet.fromPhrase(
      LOCAL_MNEMONIC,
      undefined,
      `m/44'/60'/0'/0/${nodeIndex}`
    ).privateKey;
  }
  if (process.env.NODE_PRIVATE_KEY && !/^0x0+$/.test(process.env.NODE_PRIVATE_KEY)) {
    return process.env.NODE_PRIVATE_KEY;
  }
  const match = NODE_NAME.match(/(\d+)/);
  if (match) {
    const keyName = `NODE${match[1]}_PRIVATE_KEY`;
    if (process.env[keyName] && !/^0x0+$/.test(process.env[keyName])) {
      return process.env[keyName];
    }
  }
  return "";
}

const NODE_PRIVATE_KEY = resolvePrivateKey();
function resolveNodeIds() {
  const configured = process.env.NODE_IDS || process.env.NODE_ID;
  if (configured) {
    const ids = configured.split(",").map((id) => id.trim());
    if (ids.some((id) => !/^[1-9]\d*$/.test(id))) {
      throw new Error("NODE_IDS must be a comma-separated list of positive node IDs");
    }
    if (new Set(ids).size !== ids.length) {
      throw new Error("NODE_IDS must not contain duplicate IDs");
    }
    return ids;
  }
  if (LOCAL_MODE) {
    const match = NODE_NAME.match(/(\d+)/);
    if (match && Number(match[1]) >= 1 && Number(match[1]) <= 3) {
      return [String(match[1])];
    }
  }
  return [];
}
const NODE_IDS = resolveNodeIds();
const FUJI_RPC_URL = LOCAL_MODE
  ? "http://127.0.0.1:8545"
  : process.env.FUJI_RPC_URL || "https://api.avax-test.network/ext/bc/C/rpc";
const COORDINATOR_URL = (
  LOCAL_MODE ? "http://localhost:8788" : process.env.COORDINATOR_URL || "http://localhost:8787"
).replace(/\/$/, "");
const OLLAMA_URL = (process.env.OLLAMA_URL || "http://localhost:11434").replace(/\/$/, "");

const DEPLOYMENT_FILE = LOCAL_MODE
  ? path.join(ROOT_DIR, "shared/deployments/local.json")
  : process.env.DEPLOYMENT_FILE || path.join(ROOT_DIR, "shared/deployments/fuji.json");
const REGISTRY_ABI_FILE = path.join(ROOT_DIR, "shared/abi/NodeRegistry.json");
const MARKET_ABI_FILE = path.join(ROOT_DIR, "shared/abi/JobMarket.json");
const STATE_FILE = path.join(WORKER_ROOT, `.state-${LOCAL_MODE ? "local-" : ""}${NODE_NAME}.json`);

function log(color, msg) {
  const prefix = `${COLORS[color]}[${NODE_NAME}${MALICIOUS ? ":MALICIOUS" : ""}]${COLORS.reset}`;
  console.log(`${COLORS.dim}${new Date().toLocaleTimeString()}${COLORS.reset} ${prefix} ${msg}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function loadState(currentBlock, deploymentBlock) {
  const firstReplayBlock = Math.max(
    Math.max(0, Number(deploymentBlock || 0) - 1),
    currentBlock - 99
  );
  try {
    if (fs.existsSync(STATE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
      return {
        lastProcessedBlock:
          typeof parsed.lastProcessedBlock === "number"
            ? Math.max(parsed.lastProcessedBlock, firstReplayBlock)
            : firstReplayBlock,
        processedJobs: new Set((parsed.processedJobs || []).map(String))
      };
    }
  } catch (err) {
    log("yellow", `Could not read state file, starting fresh: ${err.message}`);
  }
  return {
    lastProcessedBlock: firstReplayBlock,
    processedJobs: new Set()
  };
}

function saveState(state) {
  const data = {
    lastProcessedBlock: state.lastProcessedBlock,
    processedJobs: Array.from(state.processedJobs)
  };
  fs.writeFileSync(STATE_FILE, JSON.stringify(data, null, 2));
}

async function fetchPromptWithRetry(jobId, maxWaitMs = 90_000) {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${COORDINATOR_URL}/jobs/${jobId}/prompt`);
      if (res.ok) {
        const data = await res.json();
        if (typeof data.prompt === "string") {
          return data.prompt;
        }
      }
    } catch (err) {
      // Retry until timeout
    }
    await sleep(2000);
  }
  throw new Error(`Timed out waiting for prompt for job #${jobId} from coordinator`);
}

async function runOllamaInference(prompt, model) {
  const res = await fetch(`${OLLAMA_URL}/api/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      prompt,
      stream: false,
      options: {
        temperature: 0,
        seed: 42,
        top_k: 1,
        top_p: 1,
        num_predict: 200
      }
    })
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Ollama error (${res.status}): ${body}`);
  }

  const data = await res.json();
  return data.response || "";
}

async function postResultToCoordinator(jobId, nodeId, nodeAddress, text) {
  const res = await fetch(`${COORDINATOR_URL}/jobs/${jobId}/result`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ nodeId, node: nodeAddress, text })
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Coordinator POST /jobs/${jobId}/result failed (${res.status}): ${body}`);
  }
  return res.json();
}

async function processJob(jobId, nodeId, wallet, market, state) {
  const jobKey = String(jobId);
  const processingKey = `${jobKey}:${nodeId}`;
  if (state.processedJobs.has(processingKey)) {
    return;
  }

  log("cyan", `Job #${jobKey} assigned to node ${nodeId}`);

  try {
    const job = await market.getJob(BigInt(jobKey));
    const status = Number(job.status);
    if (status !== 1 && status !== 2) {
      log("yellow", `Job #${jobKey} status is ${status} (not active), skipping`);
      state.processedJobs.add(processingKey);
      saveState(state);
      return;
    }
    const requestedModel = job.model;
    if (typeof requestedModel !== "string" || !requestedModel.trim()) {
      throw new Error(`Job #${jobKey} has no model configured`);
    }

    // Check if this node already submitted on-chain
    const assignedCount = Number(job.assignedCount);
    for (let i = 0; i < assignedCount; i++) {
      if (job.assigned[i] === BigInt(nodeId) && job.submitted[i]) {
        log("yellow", `Node ${nodeId} already submitted for job #${jobKey}, skipping`);
        state.processedJobs.add(processingKey);
        saveState(state);
        return;
      }
    }

    log("dim", `Fetching prompt for Job #${jobKey} from ${COORDINATOR_URL}...`);
    const prompt = await fetchPromptWithRetry(jobKey);

    const computedPromptHash = hashText(prompt);
    if (computedPromptHash.toLowerCase() !== job.promptHash.toLowerCase()) {
      log(
        "red",
        `Job #${jobKey} prompt hash mismatch! Expected ${job.promptHash}, got ${computedPromptHash}. Skipping.`
      );
      state.processedJobs.add(processingKey);
      saveState(state);
      return;
    }

    const staggerMs = Math.floor(Math.random() * 3001);
    log("dim", `Staggering ${staggerMs}ms before Ollama call for Job #${jobKey}...`);
    await sleep(staggerMs);

    log("magenta", `Running inference for Job #${jobKey} (model=${requestedModel})...`);
    let output = await runOllamaInference(prompt, requestedModel);

    if (MALICIOUS) {
      output = `${output.trim()} [tampered by malicious node]`;
      log("red", `MALICIOUS mode active: tampered output for Job #${jobKey}`);
    }

    const resultHash = hashText(output);
    log("cyan", `Submitted hash ${resultHash} for Job #${jobKey}...`);

    // Use ethers default fee data; state.processedJobs + on-chain submitted check prevent duplicate txs
    const tx = await market.submitResult(BigInt(jobKey), BigInt(nodeId), resultHash);
    log("dim", LOCAL_MODE ? `Local tx: ${tx.hash}` : `Tx: https://testnet.snowtrace.io/tx/${tx.hash}`);
    await tx.wait();
    log("green", `Job #${jobKey} on-chain submission confirmed`);

    await postResultToCoordinator(jobKey, nodeId, wallet.address, output);
    log("green", `Job #${jobKey} result uploaded to coordinator`);

    state.processedJobs.add(processingKey);
    saveState(state);
  } catch (err) {
    log("red", `Error processing Job #${jobKey}: ${err.message}`);
  }
}

async function main() {
  if (!NODE_PRIVATE_KEY) {
    throw new Error(`Missing NODE_PRIVATE_KEY (or NODE<n>_PRIVATE_KEY) for ${NODE_NAME}`);
  }
  if (NODE_IDS.length === 0) {
    throw new Error("Missing NODE_ID or NODE_IDS for this worker");
  }
  if (!fs.existsSync(DEPLOYMENT_FILE)) {
    throw new Error(`Deployment file not found: ${DEPLOYMENT_FILE}`);
  }

  const deployment = JSON.parse(fs.readFileSync(DEPLOYMENT_FILE, "utf8"));
  if (Number(deployment.schemaVersion) !== 3) {
    throw new Error(
      "The configured contracts use an incompatible schema. Deploy the current contracts and update the deployment file."
    );
  }
  const registryAbi = JSON.parse(fs.readFileSync(REGISTRY_ABI_FILE, "utf8"));
  const marketAbi = JSON.parse(fs.readFileSync(MARKET_ABI_FILE, "utf8"));

  const provider = new ethers.JsonRpcProvider(FUJI_RPC_URL);
  const wallet = new ethers.Wallet(NODE_PRIVATE_KEY, provider);
  const registry = new ethers.Contract(deployment.nodeRegistry, registryAbi, provider);
  const market = new ethers.Contract(
    deployment.jobMarket,
    marketAbi,
    new ethers.NonceManager(wallet)
  );

  const balance = await provider.getBalance(wallet.address);
  log("cyan", `Address: ${wallet.address} | Balance: ${ethers.formatEther(balance)} AVAX`);
  for (const nodeId of NODE_IDS) {
    const nodeInfo = await registry.getNode(BigInt(nodeId));
    if (!nodeInfo.active) {
      throw new Error(`Node ${nodeId} is not active. Register it in the frontend first.`);
    }
    if (nodeInfo.owner.toLowerCase() !== wallet.address.toLowerCase()) {
      throw new Error(`Wallet ${wallet.address} does not own node ${nodeId}`);
    }
    log(
      "green",
      `Node ${nodeId} active (stake=${ethers.formatEther(nodeInfo.stake)} AVAX, completed=${nodeInfo.jobsCompleted}, slashed=${nodeInfo.timesSlashed})`
    );
  }

  const currentBlock = await provider.getBlockNumber();
  const state = LOCAL_MODE
    ? { lastProcessedBlock: currentBlock, processedJobs: new Set() }
    : loadState(currentBlock, deployment.deployBlock);
  log("cyan", `Polling JobAssigned events every 3s from block ${state.lastProcessedBlock}...`);

  const filter = market.filters.JobAssigned(null, null, wallet.address);
  let consecutivePollingErrors = 0;

  while (true) {
    try {
      const latestBlock = await provider.getBlockNumber();
      if (latestBlock > state.lastProcessedBlock) {
        const fromBlock = state.lastProcessedBlock + 1;
        // Fuji RPC providers may limit eth_getLogs to a 100-block span.
        let cursor = fromBlock;
        while (cursor <= latestBlock) {
          const toBlock = Math.min(cursor + 99, latestBlock);
          const events = await market.queryFilter(filter, cursor, toBlock);
          for (const ev of events) {
            const nodeId = ev.args.nodeId.toString();
            if (NODE_IDS.includes(nodeId)) {
              await processJob(ev.args.jobId, nodeId, wallet, market, state);
            }
          }
          state.lastProcessedBlock = toBlock;
          saveState(state);
          cursor = toBlock + 1;
        }
      }
      consecutivePollingErrors = 0;
    } catch (err) {
      log("red", `Polling error: ${err.message}`);
      consecutivePollingErrors += 1;
    }
    const retryDelay = Math.min(
      30000,
      3000 * 2 ** Math.min(Math.max(consecutivePollingErrors - 1, 0), 4)
    );
    await sleep(retryDelay);
  }
}

main().catch((err) => {
  log("red", `Fatal error: ${err.message}`);
  process.exit(1);
});
