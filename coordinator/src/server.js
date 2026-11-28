import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import { ethers } from "ethers";
import pg from "pg";
import { hashText } from "@vericompute/shared/hash";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "../..");

dotenv.config({ path: path.join(ROOT_DIR, ".env") });

const { Pool } = pg;
const storePool = process.env.DATABASE_URL
  ? new Pool({ connectionString: process.env.DATABASE_URL })
  : null;
const LOCAL_MODE = process.argv.includes("--local");
const PORT = LOCAL_MODE ? 8788 : Number(process.env.PORT || 8787);
const RPC_URL = LOCAL_MODE
  ? "http://127.0.0.1:8545"
  : process.env.FUJI_RPC_URL || "https://api.avax-test.network/ext/bc/C/rpc";
const DATA_FILE = process.env.DATA_FILE
  ? path.resolve(process.env.DATA_FILE)
  : path.join(__dirname, LOCAL_MODE ? "../data.local.json" : "../data.json");
if (!storePool) {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
}
const DEPLOYMENT_FILE = LOCAL_MODE
  ? path.join(ROOT_DIR, "shared/deployments/local.json")
  : process.env.DEPLOYMENT_FILE || path.join(ROOT_DIR, "shared/deployments/fuji.json");
const REGISTRY_ABI_FILE = path.join(ROOT_DIR, "shared/abi/NodeRegistry.json");
const MARKET_ABI_FILE = path.join(ROOT_DIR, "shared/abi/JobMarket.json");

// In-memory store backed by data.json
// Prompt and result keys include the JobMarket address so redeployments cannot collide on job IDs.
const prompts = new Map();
const results = new Map();

function loadData() {
  try {
    if (!fs.existsSync(DATA_FILE)) return;
    const raw = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
    if (raw.prompts && typeof raw.prompts === "object") {
      for (const [k, v] of Object.entries(raw.prompts)) {
        prompts.set(String(k), v);
      }
    }
    if (raw.results && typeof raw.results === "object") {
      for (const [k, v] of Object.entries(raw.results)) {
        results.set(String(k), v);
      }
    }
    console.log(`[store] Loaded ${prompts.size} prompts and ${results.size} job result sets from data.json`);
  } catch (err) {
    console.error("[store] Failed to load data.json:", err.message);
  }
}

function saveData(nextPrompts = prompts, nextResults = results) {
  const payload = {
    prompts: Object.fromEntries(nextPrompts.entries()),
    results: Object.fromEntries(nextResults.entries())
  };
  fs.writeFileSync(DATA_FILE, JSON.stringify(payload, null, 2));
}

async function initializeStore() {
  if (!storePool) {
    if (process.env.VERCEL) {
      throw new Error("DATABASE_URL is required for Vercel deployments.");
    }
    loadData();
    console.log(`[store] Using JSON file ${DATA_FILE}`);
    return;
  }

  await storePool.query(`
    CREATE TABLE IF NOT EXISTS vericompute_prompts (
      job_id TEXT PRIMARY KEY,
      prompt TEXT NOT NULL
    )
  `);
  await storePool.query(`
    CREATE TABLE IF NOT EXISTS vericompute_results (
      job_id TEXT PRIMARY KEY,
      results JSONB NOT NULL DEFAULT '{}'::jsonb
    )
  `);

  const [promptRows, resultRows] = await Promise.all([
    storePool.query("SELECT job_id, prompt FROM vericompute_prompts"),
    storePool.query("SELECT job_id, results FROM vericompute_results")
  ]);
  for (const row of promptRows.rows) {
    prompts.set(String(row.job_id), row.prompt);
  }
  for (const row of resultRows.rows) {
    results.set(String(row.job_id), row.results);
  }
  console.log(
    `[store] Connected to PostgreSQL; loaded ${prompts.size} prompts and ${results.size} job result sets`
  );
}

async function storePrompt(jobId, prompt) {
  if (storePool) {
    await storePool.query(
      `INSERT INTO vericompute_prompts (job_id, prompt)
       VALUES ($1, $2)
       ON CONFLICT (job_id) DO UPDATE SET prompt = EXCLUDED.prompt`,
      [jobId, prompt]
    );
    prompts.set(jobId, prompt);
    return;
  }

  const nextPrompts = new Map(prompts);
  nextPrompts.set(jobId, prompt);
  saveData(nextPrompts);
  prompts.set(jobId, prompt);
}

async function storeResult(jobId, nodeKey, entry) {
  if (storePool) {
    const { rows } = await storePool.query(
      `INSERT INTO vericompute_results (job_id, results)
       VALUES ($1, $2::jsonb)
       ON CONFLICT (job_id) DO UPDATE
       SET results = vericompute_results.results || EXCLUDED.results
       RETURNING results`,
      [jobId, JSON.stringify({ [nodeKey]: entry })]
    );
    results.set(jobId, rows[0].results);
    return;
  }

  const updated = { ...(results.get(jobId) || {}), [nodeKey]: entry };
  const nextResults = new Map(results);
  nextResults.set(jobId, updated);
  saveData(prompts, nextResults);
  results.set(jobId, updated);
}

function loadDeployment() {
  if (!fs.existsSync(DEPLOYMENT_FILE)) {
    throw new Error(`Deployment file not found: ${DEPLOYMENT_FILE}`);
  }
  const deployment = JSON.parse(fs.readFileSync(DEPLOYMENT_FILE, "utf8"));
  if (Number(deployment.schemaVersion) !== 2) {
    throw new Error(
      "The configured contracts use an incompatible node schema. Deploy the node-ID contracts and update the deployment file."
    );
  }
  return deployment;
}

function getStorageJobId(deployment, jobId) {
  return `${deployment.jobMarket.toLowerCase()}:${jobId}`;
}

function loadContracts(provider) {
  if (!fs.existsSync(REGISTRY_ABI_FILE) || !fs.existsSync(MARKET_ABI_FILE)) {
    throw new Error("Contract ABIs not found in shared/abi/");
  }
  const deployment = loadDeployment();
  const registryAbi = JSON.parse(fs.readFileSync(REGISTRY_ABI_FILE, "utf8"));
  const marketAbi = JSON.parse(fs.readFileSync(MARKET_ABI_FILE, "utf8"));

  const registry = new ethers.Contract(deployment.nodeRegistry, registryAbi, provider);
  const market = new ethers.Contract(deployment.jobMarket, marketAbi, provider);
  return { deployment, registry, market };
}

const provider = new ethers.JsonRpcProvider(RPC_URL);
const app = express();

app.use(cors());
app.use(express.json({ limit: "1mb" }));

app.use((req, res, next) => {
  const start = Date.now();
  res.on("finish", () => {
    const ms = Date.now() - start;
    console.log(`[${new Date().toISOString()}] ${req.method} ${req.originalUrl} -> ${res.statusCode} (${ms}ms)`);
  });
  next();
});

const storeReady = initializeStore().then(
  () => null,
  (err) => {
    console.error("[store] Initialization failed:", err.message);
    return err;
  }
);
app.use((req, res, next) => {
  storeReady
    .then((err) => {
      if (err) {
        return res.status(503).json({ error: "Coordinator storage is unavailable" });
      }
      return next();
    });
});

app.get("/health", async (_req, res) => {
  try {
    const [network, blockNumber] = await Promise.all([
      provider.getNetwork(),
      provider.getBlockNumber()
    ]);
    res.json({
      ok: true,
      chainId: Number(network.chainId),
      blockNumber,
      storage: storePool ? "postgres" : "file"
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post("/jobs/:id/prompt", async (req, res) => {
  try {
    const jobId = req.params.id;
    const { prompt } = req.body || {};
    if (typeof prompt !== "string" || !prompt.trim()) {
      return res.status(400).json({ error: "Missing or empty prompt" });
    }

    const { deployment, market } = loadContracts(provider);
    const job = await market.getJob(BigInt(jobId));
    if (Number(job.status) === 0) {
      return res.status(404).json({ error: `Job ${jobId} does not exist on-chain` });
    }

    const computedHash = hashText(prompt);
    if (computedHash.toLowerCase() !== job.promptHash.toLowerCase()) {
      return res.status(400).json({
        error: "Prompt hash does not match on-chain promptHash",
        computedHash,
        onChainPromptHash: job.promptHash
      });
    }

    await storePrompt(getStorageJobId(deployment, String(jobId)), prompt);

    return res.json({ ok: true, jobId: String(jobId), promptHash: computedHash });
  } catch (err) {
    console.error(`[POST /jobs/${req.params.id}/prompt]`, err.message);
    return res.status(500).json({ error: err.message });
  }
});

app.get("/jobs/:id/prompt", (req, res) => {
  const jobId = String(req.params.id);
  try {
    const storageJobId = getStorageJobId(loadDeployment(), jobId);
    if (!prompts.has(storageJobId)) {
      return res.status(404).json({ error: `Prompt not stored for job ${jobId}` });
    }
    return res.json({ prompt: prompts.get(storageJobId) });
  } catch (err) {
    console.error(`[GET /jobs/${jobId}/prompt]`, err.message);
    return res.status(500).json({ error: err.message });
  }
});

app.post("/jobs/:id/result", async (req, res) => {
  try {
    const jobId = String(req.params.id);
    const { nodeId, node, text } = req.body || {};
    if (!/^[1-9]\d*$/.test(String(nodeId || ""))) {
      return res.status(400).json({ error: "Invalid node ID" });
    }
    if (!node || !ethers.isAddress(node)) {
      return res.status(400).json({ error: "Invalid node address" });
    }
    if (typeof text !== "string") {
      return res.status(400).json({ error: "Missing result text" });
    }

    const parsedNodeId = BigInt(nodeId);
    const checksumNode = ethers.getAddress(node);
    const { deployment, market, registry } = loadContracts(provider);
    const job = await market.getJob(BigInt(jobId));
    if (Number(job.status) === 0) {
      return res.status(404).json({ error: `Job ${jobId} does not exist on-chain` });
    }

    const assignedCount = Number(job.assignedCount);
    let slot = -1;
    for (let i = 0; i < assignedCount; i++) {
      if (job.assigned[i] === parsedNodeId) {
        slot = i;
        break;
      }
    }

    if (slot === -1) {
      return res.status(400).json({ error: `Node ${parsedNodeId} is not assigned to job ${jobId}` });
    }
    if (!job.submitted[slot]) {
      return res.status(400).json({ error: `Node ${parsedNodeId} has not submitted on-chain for job ${jobId}` });
    }

    const nodeInfo = await registry.getNode(parsedNodeId);
    if (nodeInfo.owner.toLowerCase() !== checksumNode.toLowerCase()) {
      return res.status(400).json({ error: `Wallet does not own node ${parsedNodeId}` });
    }

    const onChainHash = job.resultHashes[slot];
    const computedHash = hashText(text);
    if (computedHash.toLowerCase() !== onChainHash.toLowerCase()) {
      return res.status(400).json({
        error: "Result text hash does not match on-chain resultHash",
        computedHash,
        onChainHash
      });
    }

    const entry = {
      nodeId: parsedNodeId.toString(),
      node: checksumNode,
      text,
      hash: computedHash
    };
    await storeResult(getStorageJobId(deployment, jobId), parsedNodeId.toString(), entry);

    return res.json({
      ok: true,
      jobId,
      nodeId: parsedNodeId.toString(),
      node: checksumNode,
      hash: computedHash,
      onChainHash
    });
  } catch (err) {
    console.error(`[POST /jobs/${req.params.id}/result]`, err.message);
    return res.status(500).json({ error: err.message });
  }
});

app.get("/jobs/:id/results", async (req, res) => {
  try {
    const jobId = String(req.params.id);
    const { deployment, market } = loadContracts(provider);
    const stored = results.get(getStorageJobId(deployment, jobId)) || {};
    const job = await market.getJob(BigInt(jobId));

    const assignedCount = Number(job.assignedCount);
    const onChainByNodeId = new Map();
    for (let i = 0; i < assignedCount; i++) {
      if (job.submitted[i]) {
        onChainByNodeId.set(job.assigned[i].toString(), job.resultHashes[i]);
      }
    }

    const output = Object.values(stored).map((entry) => ({
      nodeId: entry.nodeId,
      node: entry.node,
      text: entry.text,
      hash: entry.hash,
      onChainHash: onChainByNodeId.get(String(entry.nodeId)) || null
    }));

    return res.json(output);
  } catch (err) {
    console.error(`[GET /jobs/${req.params.id}/results]`, err.message);
    return res.status(500).json({ error: err.message });
  }
});

app.get("/nodes", async (_req, res) => {
  try {
    const { registry } = loadContracts(provider);
    const activeIds = await registry.getActiveNodes();
    const details = await Promise.all(
      activeIds.map(async (nodeId) => {
        const info = await registry.getNode(nodeId);
        return {
          nodeId: nodeId.toString(),
          address: ethers.getAddress(info.owner),
          owner: info.owner,
          endpoint: info.endpoint,
          model: info.model,
          stake: ethers.formatEther(info.stake),
          stakeWei: info.stake.toString(),
          active: info.active,
          activeJobs: Number(info.activeJobs),
          jobsCompleted: Number(info.jobsCompleted),
          timesSlashed: Number(info.timesSlashed),
          totalSlashed: ethers.formatEther(info.totalSlashed),
          registeredAt: Number(info.registeredAt)
        };
      })
    );
    return res.json(details);
  } catch (err) {
    console.error("[GET /nodes]", err.message);
    return res.status(500).json({ error: err.message });
  }
});

export default app;

if (!process.env.VERCEL) {
  storeReady
    .then((err) => {
      if (err) {
        console.error("[startup] Failed to initialize coordinator storage:", err);
        process.exit(1);
        return;
      }
      app.listen(PORT, () => {
        console.log(`VeriCompute Coordinator listening on http://localhost:${PORT}`);
        console.log(`Connected RPC: ${RPC_URL}`);
      });
    });
}
