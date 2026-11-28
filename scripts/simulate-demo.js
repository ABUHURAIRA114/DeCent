import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import dotenv from "dotenv";
import { ethers } from "ethers";
import { hashText } from "@vericompute/shared/hash";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");

dotenv.config({ path: path.join(ROOT_DIR, ".env") });

const LOCAL_MODE = process.argv.includes("--local");
const LOCAL_MNEMONIC = "test test test test test test test test test test test junk";
const FUJI_RPC_URL = LOCAL_MODE
  ? "http://127.0.0.1:8545"
  : process.env.FUJI_RPC_URL || "https://api.avax-test.network/ext/bc/C/rpc";
const COORDINATOR_URL = (
  LOCAL_MODE ? "http://localhost:8788" : process.env.COORDINATOR_URL || "http://localhost:8787"
).replace(/\/$/, "");
const MODEL = process.env.MODEL || "qwen2.5:0.5b";
const PRIVATE_KEY = LOCAL_MODE
  ? ethers.HDNodeWallet.fromPhrase(LOCAL_MNEMONIC, undefined, "m/44'/60'/0'/0/0").privateKey
  : process.env.PRIVATE_KEY;

const PROMPT =
  process.argv.slice(2).filter((arg) => arg !== "--local").join(" ").trim() ||
  "In two concise sentences, explain why redundant execution catches dishonest AI nodes.";

const STATUS_NAMES = ["None", "Pending", "Disputed", "Completed", "Refunded"];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  if (!PRIVATE_KEY || /^0x0+$/.test(PRIVATE_KEY)) {
    throw new Error("Missing PRIVATE_KEY in .env");
  }

  const deploymentPath = path.join(ROOT_DIR, `shared/deployments/${LOCAL_MODE ? "local" : "fuji"}.json`);
  if (!fs.existsSync(deploymentPath)) {
    throw new Error(
      `${path.relative(ROOT_DIR, deploymentPath)} not found. Run npm run ${LOCAL_MODE ? "local:setup" : "deploy:fuji"} first.`
    );
  }

  const deployment = JSON.parse(fs.readFileSync(deploymentPath, "utf8"));
  if (Number(deployment.schemaVersion) !== 2) {
    throw new Error(
      "The configured contracts use an incompatible node schema. Deploy the node-ID contracts before running the demo."
    );
  }
  const registryAbi = JSON.parse(
    fs.readFileSync(path.join(ROOT_DIR, "shared/abi/NodeRegistry.json"), "utf8")
  );
  const marketAbi = JSON.parse(
    fs.readFileSync(path.join(ROOT_DIR, "shared/abi/JobMarket.json"), "utf8")
  );

  // Verify coordinator is reachable before spending any AVAX
  const healthRes = await fetch(`${COORDINATOR_URL}/health`).catch(() => null);
  if (!healthRes || !healthRes.ok) {
    throw new Error(
      `Coordinator is not reachable at ${COORDINATOR_URL}. Start it first (npm run ${LOCAL_MODE ? "dev:all:local" : "coordinator or npm run dev:all"}).`
    );
  }

  const provider = new ethers.JsonRpcProvider(FUJI_RPC_URL);
  const wallet = new ethers.Wallet(PRIVATE_KEY, provider);
  const registry = new ethers.Contract(deployment.nodeRegistry, registryAbi, provider);
  const market = new ethers.Contract(deployment.jobMarket, marketAbi, wallet);

  const balance = await provider.getBalance(wallet.address);
  const payment = ethers.parseEther("0.002");
  console.log(`Deployer/User wallet: ${wallet.address}`);
  console.log(`Balance: ${ethers.formatEther(balance)} AVAX`);

  if (balance < payment + ethers.parseEther("0.005")) {
    throw new Error("Insufficient balance to submit 0.002 AVAX job + gas.");
  }

  const activeCount = Number(await registry.getActiveNodeCount());
  console.log(`Active nodes on-chain: ${activeCount}`);
  if (activeCount < 3) {
    throw new Error(
      `Need at least 3 active nodes before submitting a job. Run npm run ${LOCAL_MODE ? "setup:nodes:local" : "setup:nodes"}.`
    );
  }

  const promptHash = hashText(PROMPT);
  console.log(`\nSubmitting job (bounty=0.002 AVAX, model=${MODEL})...`);
  console.log(`Prompt: "${PROMPT}"`);
  console.log(`PromptHash: ${promptHash}`);

  // Use ethers default fee data
  const tx = await market.createJob(promptHash, MODEL, { value: payment });
  console.log(`Tx sent: ${LOCAL_MODE ? tx.hash : `https://testnet.snowtrace.io/tx/${tx.hash}`}`);
  const receipt = await tx.wait();

  let jobId = null;
  for (const log of receipt.logs) {
    try {
      const parsed = market.interface.parseLog(log);
      if (parsed && parsed.name === "JobCreated") {
        jobId = parsed.args.jobId.toString();
        break;
      }
    } catch {
      // Ignore unrelated logs
    }
  }
  if (jobId === null) {
    throw new Error("JobCreated event not found in receipt");
  }

  console.log(`Job #${jobId} created! Uploading prompt to coordinator...`);
  const postRes = await fetch(`${COORDINATOR_URL}/jobs/${jobId}/prompt`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt: PROMPT })
  });
  if (!postRes.ok) {
    throw new Error(`Coordinator prompt upload failed (${postRes.status}): ${await postRes.text()}`);
  }

  console.log("Waiting for nodes to complete inference and consensus...");
  let lastStatus = -1;
  const maxWaitMs = 6 * 60 * 1000;
  const start = Date.now();

  while (Date.now() - start < maxWaitMs) {
    const job = await market.getJob(BigInt(jobId));
    const status = Number(job.status);
    if (status !== lastStatus) {
      const assigned = job.assigned.slice(0, Number(job.assignedCount));
      console.log(`[status=${STATUS_NAMES[status]}] Assigned nodes: ${assigned.join(", ")}`);
      lastStatus = status;
    }

    if (status === 3 || status === 4) {
      console.log(`\nFinal status: ${STATUS_NAMES[status]}`);
      console.log(`Final on-chain hash: ${job.finalHash}`);

      const resultsRes = await fetch(`${COORDINATOR_URL}/jobs/${jobId}/results`);
      const results = await resultsRes.json();

      for (const r of results) {
        const verified = hashText(r.text).toLowerCase() === String(r.onChainHash || "").toLowerCase();
        console.log(`\n--- Node ${r.node} (verified=${verified}) ---`);
        console.log(r.text);
      }

      if (status === 3) {
        const winner = results.find(
          (r) => hashText(r.text).toLowerCase() === job.finalHash.toLowerCase()
        );
        console.log("\n=== VERIFIED CONSENSUS OUTPUT ===");
        console.log(winner ? winner.text : "(Awaiting coordinator text upload)");
      }
      return;
    }

    await sleep(3000);
  }

  throw new Error(`Timed out waiting for Job #${jobId} completion`);
}

main().catch((err) => {
  console.error("simulate-demo failed:", err.message);
  process.exit(1);
});
