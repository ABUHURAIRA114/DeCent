# DeCent — Verifiable Decentralized AI Inference on Avalanche Fuji

A decentralized AI compute marketplace where node IDs stake AVAX, run LLM inference for users, and are paid or slashed on-chain based on whether redundant executions produce matching output hashes. Multiple node IDs may share one owner wallet; those IDs are not independent operators, so consensus guarantees are weaker when one operator controls several assigned IDs.

---

## Architecture Overview

```mermaid
flowchart LR
    U["User Browser (React + Vite)"] -->|"1. createJob(promptHash, model) + AVAX"| JM["JobMarket.sol (Avalanche Fuji)"]
    U -->|"2. POST /jobs/:id/prompt"| CO["Coordinator Relay (Express + data.json)"]
    JM -->|"3. JobAssigned(jobId, nodeId)"| W1["Node Worker 1 (0-3s stagger)"]
    JM -->|"3. JobAssigned(jobId, nodeId)"| W2["Node Worker 2 (0-3s stagger)"]
    JM -.->|"Tiebreaker if mismatch"| W3["Node Worker 3 (0-3s stagger)"]
    W1 & W2 & W3 <-->|"Verify promptHash & upload text"| CO
    W1 & W2 & W3 -->|"Queued (OLLAMA_NUM_PARALLEL=1)"| OL["Local Ollama (localhost:11434)"]
    W1 & W2 & W3 -->|"4. submitResult(jobId, nodeId, resultHash)"| JM
    JM <-->|"Lock / Unlock / Slash 50% / Pay"| NR["NodeRegistry.sol (Avalanche Fuji)"]
```

> **Trust model:** The Coordinator is an untrusted off-chain data relay only. Every prompt and output it stores is cryptographically verified against the on-chain `promptHash` and `resultHashes` using `keccak256(normalize(text))`, and the frontend re-verifies every result hash directly in the browser.

> **Operator independence:** Each registration has a unique on-chain node ID and may be owned by the same wallet as other IDs. A single operator controlling multiple IDs can influence multiple votes; use independently operated nodes when independent verification is required.

---

## Budget & Single-Machine Economics (~0.5 AVAX Total)

Tuned specifically to fit comfortably within a **0.5 AVAX** Fuji faucet budget on a single machine:

| Parameter | Value |
|---|---|
| `MIN_STAKE` | `0.01 AVAX` per node ID (`0.03 AVAX` total staked across 3 IDs) |
| Node wallet funding (`setup:nodes`) | `0.05 AVAX` per node (skipped if balance `>= 0.04 AVAX`) |
| `MIN_PAYMENT` | `0.001 AVAX` (frontend & `simulate` default: `0.002 AVAX`) |
| `SLASH_MISMATCH_BPS` | `5000` (50% of dishonest node's stake split to honest pair) |
| `SLASH_NO_RESPONSE` | `0.001 AVAX` sent to user on timeout |
| `JOB_TIMEOUT` | `5 minutes` |
| Gas strategy | Uses `ethers` default fee data (no overpaying, no duplicate txs) |

---

## Job Lifecycle Sequence

```mermaid
sequenceDiagram
    actor User
    participant UI as Frontend / simulate-demo
    participant JM as JobMarket.sol
    participant NR as NodeRegistry.sol
    participant Relay as Coordinator
    participant N1 as Node 1
    participant N2 as Node 2
    participant N3 as Node 3 (Tiebreaker)

    User->>UI: Enter prompt & bounty (>= 0.001 AVAX, default 0.002)
    UI->>JM: createJob(promptHash, model) + AVAX
    JM->>NR: lockNode(N1), lockNode(N2)
    JM-->>N1: JobAssigned(jobId, N1)
    JM-->>N2: JobAssigned(jobId, N2)
    UI->>Relay: POST /jobs/:id/prompt
    N1->>Relay: GET /jobs/:id/prompt (verify hash)
    N2->>Relay: GET /jobs/:id/prompt (verify hash)
    N1->>JM: submitResult(jobId, hash1)
    N2->>JM: submitResult(jobId, hash2)
    alt hash1 == hash2 (Happy Path)
        JM->>NR: recordCompletion & unlock N1, N2
        JM-->>N1: 50% payment
        JM-->>N2: 50% payment
        JM-->>UI: JobFinalized(unanimous=true)
    else hash1 != hash2 (Dispute & Tiebreaker)
        JM->>NR: lockNode(N3)
        JM-->>N3: JobDisputed + JobAssigned(jobId, N3)
        N3->>JM: submitResult(jobId, hash3)
        alt hash3 matches N1 or N2 (2-of-3 Majority)
            JM->>NR: slash dishonest node 50% (split to honest pair)
            JM-->>UI: JobFinalized(unanimous=false)
        else All 3 differ
            JM-->>User: Full AVAX refund (no slashing)
        end
    end
```

---

## Prerequisites

- **Node.js 20+** and **npm 10+**
- **Ollama** installed (`http://localhost:11434`)
- Pull the default deterministic model:
  ```bash
  ollama pull qwen2.5:0.5b
  ```
- Each active worker must have the model selected for a job available in its local Ollama installation. The prompt tab offers models advertised by active registered nodes.
- **IMPORTANT (Single-Machine Ollama Queueing):** Start Ollama with `OLLAMA_NUM_PARALLEL=1` so concurrent requests from the 3 local worker processes queue safely on low-RAM machines (each worker also staggers 0–3 seconds randomly before calling Ollama):
  ```powershell
  # Windows PowerShell
  $env:OLLAMA_NUM_PARALLEL="1"; ollama serve
  ```
  ```bash
  # macOS / Linux / Git Bash
  OLLAMA_NUM_PARALLEL=1 ollama serve
  ```
- **MetaMask** or **Core Wallet** connected to **Avalanche Fuji Testnet** (Chain ID `43113`)
- ~0.5 AVAX on the Deployer wallet from [https://faucet.avax.network](https://faucet.avax.network)

---

## Run Fully Locally (No Fuji or Test AVAX)

The local mode uses a Hardhat node at `http://127.0.0.1:8545`, the local coordinator, three local workers, and the local Vite frontend. Ollama must already be running with `qwen2.5:0.5b` available. Do not start a second Ollama server if `http://localhost:11434` already responds.

1. Install dependencies from the repository root:
   ```powershell
   npm install
   ```

2. In terminal 1, start the local blockchain and leave it running:
   ```powershell
   npm run local:chain
   ```
   Hardhat prints funded development accounts. They are for this local chain only.

3. In terminal 2, deploy the contracts and register three local nodes:
   ```powershell
   npm run local:setup
   ```

4. In the same terminal, start the coordinator, workers, and frontend:
   ```powershell
   npm run dev:all:local
   ```
   Open [http://localhost:5173](http://localhost:5173). Connect a wallet and switch it to **Local Hardhat (Chain ID 31337)** when prompted. Import a funded account printed by `npm run local:chain` if your wallet does not already have one. Use these development accounts only on the local chain.

5. To confirm the local coordinator is running, open a separate terminal and run:
   ```powershell
   Invoke-RestMethod http://localhost:8788/health
   ```
   It should return `ok: true` and `chainId: 31337`. If it fails, check that `npm run dev:all:local` is still running and that the coordinator process started without a port error.

   To run an end-to-end terminal inference after the services are up:
   ```powershell
   npm run simulate:local
   ```

Local deployments are written to `shared/deployments/local.json`; the Fuji deployment file and Fuji wallet settings are left unchanged. Restart from step 2 after stopping/restarting the local Hardhat chain, since its blockchain state is ephemeral.

---

## Setup & Step-by-Step Run Guide

1. **Install dependencies** from the monorepo root:
   ```bash
   npm install
   ```

2. **Configure environment variables**:
   ```bash
   cp .env.example .env
   npm run generate-wallets
   ```
   Paste the 4 generated private keys (`PRIVATE_KEY`, `NODE1_PRIVATE_KEY`, `NODE2_PRIVATE_KEY`, `NODE3_PRIVATE_KEY`) into `.env`.

   For separate wallets, create per-worker env files in `node-worker/` from the examples. Set each `NODE_ID` to the ID shown after registration and each `NODE_PRIVATE_KEY` to the wallet that owns that ID.
   ```bash
   cp node-worker/.env.node1.example node-worker/.env.node1
   cp node-worker/.env.node2.example node-worker/.env.node2
   cp node-worker/.env.node3.example node-worker/.env.node3
   ```

   For multiple node IDs owned and operated by one wallet, create one combined worker config instead:
   ```bash
   cp node-worker/.env.nodes.example node-worker/.env.nodes
   ```
   Set `NODE_PRIVATE_KEY` to the owner wallet and `NODE_IDS` to the comma-separated IDs registered by that wallet. Run the combined worker once with `npm run nodes`; this serializes transactions from the shared key.

   Fund the **Deployer** address (`PRIVATE_KEY`) with ~0.5 AVAX from [https://faucet.avax.network](https://faucet.avax.network).

3. **Compile and run Hardhat tests on the local Hardhat network ONLY (zero testnet cost)**:
   ```bash
   npm run compile
   npm run test
   npm run build:frontend
   ```

4. **Deploy the node-ID contracts to Avalanche Fuji** after all local tests pass. The deploy script prints total gas spent and skips duplicate deployments for the current schema.
   ```bash
   npm run deploy:fuji
   ```
   If `shared/deployments/fuji.json` points to the old address-keyed contracts, first unregister old nodes using each old owner wallet and confirm their stakes are refunded. Old contracts are immutable, and new contracts cannot move or refund old stakes. Then explicitly force the new deployment from PowerShell:
   ```powershell
   $env:FORCE_REDEPLOY = "true"
   npm run deploy:fuji
   Remove-Item Env:FORCE_REDEPLOY
   ```
   The deploy script refuses an old-schema deployment without this explicit flag. Do not proceed until old stakes you want back have been withdrawn.

5. **Fund and register nodes**. `npm run setup:nodes` registers one node ID for each configured `NODE1_PRIVATE_KEY`..`NODE3_PRIVATE_KEY`. To register multiple node IDs from one wallet, use the **Become a Node** UI and register each entry separately from the same connected wallet; each entry needs at least `0.01 AVAX`.
   ```bash
   npm run setup:nodes
   ```

6. **Start the entire stack**. For separate wallet workers:
   ```bash
   npm run dev:all
   ```
   For a shared wallet configured in `.env.nodes`, run:
   ```bash
   npm run dev:all:same-wallet
   ```
   Or test the whole pipeline from the terminal first before opening the UI:
   ```bash
   npm run simulate
   ```
   Open [http://localhost:5173](http://localhost:5173) for the UI.

---

## 2-Minute Live Demo Script

### Part 1: Terminal Smoke Check or UI Happy Path (~60s)
1. Start Ollama with `OLLAMA_NUM_PARALLEL=1`, then run `npm run dev:all`.
2. Optional terminal verification before touching the UI:
   ```bash
   npm run simulate
   ```
   This submits a `0.002 AVAX` job from the deployer wallet, waits for 2-of-2 consensus, verifies the hash, and prints the answer.
3. In the UI (`http://localhost:5173`), check the **Nodes** tab (`node-1`, `node-2`, `node-3` active with `0.01 AVAX` stake each), connect MetaMask/Core on Fuji, submit a prompt (`0.002 AVAX` default), and watch **Job Tracker** reach **Completed** with **"Verified by 2 of 2 nodes"** and **"Verified on-chain hash match"**.

### Part 2: Malicious Node Dispute & Slashing (~60s)
1. Stop `npm run dev:all` (`Ctrl+C`) and start malicious mode (restarts `node3` with `--malicious`):
   ```bash
   npm run dev:all:malicious
   ```
2. Submit a new job in **Run Inference** (or run `npm run simulate`). With 3 active nodes, `node-3` has a 2/3 probability of being in the initial pair.
3. `node-3` logs `MALICIOUS mode active: tampered output` and submits a corrupted hash.
4. Watch **Job Tracker** display **"Dispute detected - tiebreaker node assigned"**, followed by **"Node 0x... slashed 0.005 AVAX"** when the 3rd node resolves the 2-of-3 majority. `node-3`'s stake drops to `0.005 AVAX` (`< 0.01 MIN_STAKE`), marking it `Inactive`.

---

## Design Choices & Ambiguity Notes

- **0-indexed Job IDs**: `JobMarket.nextJobId` starts at `0`, so the first job is `#0` (`Status.None = 0` distinguishes uninitialized storage).
- **Node IDs**: Registrations receive monotonically increasing IDs starting at `1`; jobs assign and record node IDs, while stake and rewards belong to the registration owner.
- **Worker env loading**: `node-worker/src/worker.js` loads root `.env` first, then overrides it with the selected `node-worker/.env.*` file. Workers require a configured `NODE_ID` or comma-separated `NODE_IDS`; they no longer auto-register.
- **Deploy-once guard**: `deploy.js` checks the Fuji deployment's schema and live bytecode. It skips deployment for the current schema; upgrading from the old address-keyed schema requires the explicit `FORCE_REDEPLOY=true` after old stakes are withdrawn.
- **No-response slash recipient**: On `refundExpired`, `JobMarket` calls `NodeRegistry.slash(nodeId, SLASH_NO_RESPONSE, user, user)` so 100% of the `0.001 AVAX` slash goes to the user as compensation while keeping `NodeRegistry.slash`'s 4-argument interface clean.

- **Existing Fuji deployment**: The contracts are not upgradeable. Deploying this node-ID version requires new Fuji contracts; it does not deactivate old-contract nodes or unlock their stakes. Unregister each old node using its original owner wallet on the existing deployment before switching the frontend/workers, if you want those old stakes refunded.

---

## Hosted Coordinator Storage

The coordinator uses PostgreSQL when `DATABASE_URL` is set and creates its tables automatically. Without it, the coordinator stores prompts and results in a local JSON file. That local-file mode is suitable for development, but Render's free web-service filesystem is ephemeral and can lose the file after a restart or spin-down.

For Railway, deploy the frontend and coordinator as separate services from the repository root so both can access the shared workspace. Configure the frontend with build command `npm install && npm run build:frontend` and start command `npm run serve:frontend`. Set `VITE_COORDINATOR_URL`, `VITE_FUJI_RPC_URL`, and `VITE_DEFAULT_MODEL` on the frontend service; these `VITE_` values are public browser settings.

Configure the coordinator service with build command `npm install` and start command `npm run coordinator`. Add a Railway PostgreSQL service and set the coordinator's private `DATABASE_URL` to its database connection string, along with `FUJI_RPC_URL`. Railway supplies `PORT`. The coordinator's `/health` response reports `"storage":"postgres"` when it is using the database. Keep wallet private keys off both services.

## Known Limitations

1. **LLM Nondeterminism Across Hardware**: Different GPUs, drivers, or floating-point kernels can cause token divergence even with `temperature: 0, seed: 42`. Mitigated in the demo by pinning the same model (`qwen2.5:0.5b`), quantization, and sampling parameters. Production path: TEE attestation (Intel TDX / NVIDIA Confidential Computing), semantic/embedding tolerance verification, or zkML proofs.
2. **Pseudo-Random Node Selection**: `JobMarket` uses `blockhash(block.number - 1)` and `block.timestamp`, which is explicitly documented in the contract as non-VRF-secure. Production path: Chainlink VRF v2.5 or commit-reveal randomness.
3. **Centralized Coordinator Relay**: A single Express server relays prompts and plaintext outputs, though it is *not* a trust anchor (all payloads are hash-verified against Fuji state). Production path: IPFS / Arweave / libp2p content-addressed storage.

---

## Roadmap

- **Pipeline-Parallel Model Sharding**: Petals-style layer partitioning across multiple staked consumer GPUs for 70B+ parameter models.
- **TEE Private Inference**: Confidential GPU enclaves so prompts and responses stay encrypted end-to-end while preserving attestable determinism.
- **Dedicated Avalanche L1**: Purpose-built Avalanche L1 subnet with sub-second block times and custom gas/staking economics for high-throughput AI inference.
- **Reputation & Stake Tiers**: Weighted node selection, staked delegation, and slashing multipliers for repeat offenders.
