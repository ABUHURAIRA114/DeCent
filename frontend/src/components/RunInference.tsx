import { useEffect, useState } from "react";
import { Contract, parseEther } from "ethers";
import { AlertCircle, CheckCircle2, ExternalLink, Loader2, Sparkles } from "lucide-react";
import {
  COORDINATOR_URL,
  CHAIN_NAME,
  DEFAULT_MODEL,
  DEPLOYMENT,
  EXPLORER_URL,
  JOB_MARKET_ABI,
  extractErrorMessage,
  getReadContracts,
  isContractsDeployed
} from "../config";
import { WalletState } from "../hooks/useWallet";
import { hashText } from "../utils/hash";

interface Props {
  wallet: WalletState;
  activeNodeCount: number;
  registeredModels: string[];
  onJobCreated: (jobId: string) => void;
}

export function RunInference({ wallet, activeNodeCount, registeredModels, onJobCreated }: Props) {
  const [prompt, setPrompt] = useState("");
  const [payment, setPayment] = useState("0.002");
  const [selectedModel, setSelectedModel] = useState(DEFAULT_MODEL);
  const [submitting, setSubmitting] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [txHash, setTxHash] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (registeredModels.length === 0) return;
    setSelectedModel((current: string) =>
      registeredModels.includes(current)
        ? current
        : registeredModels.includes(DEFAULT_MODEL)
          ? DEFAULT_MODEL
          : registeredModels[0]
    );
  }, [registeredModels]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setStatusMsg(null);
    setTxHash(null);

    if (!isContractsDeployed) {
      setErrorMsg("Contracts not deployed yet. Run npm run deploy:fuji first.");
      return;
    }
    if (!wallet.signer) {
      setErrorMsg(`Connect your wallet to ${CHAIN_NAME} first.`);
      return;
    }
    if (!prompt.trim()) {
      setErrorMsg("Enter a prompt to run inference.");
      return;
    }
    if (!registeredModels.includes(selectedModel)) {
      setErrorMsg("Select a model currently registered by an active node.");
      return;
    }

    const payNum = Number(payment);
    if (Number.isNaN(payNum) || payNum < 0.001) {
      setErrorMsg("Payment must be at least 0.001 AVAX.");
      return;
    }

    setSubmitting(true);
    try {
      const { registry } = getReadContracts();
      const liveActiveCount = Number(await registry.getActiveNodeCount());
      if (liveActiveCount < 3) {
        throw new Error("Need at least 3 active nodes");
      }

      const promptHash = hashText(prompt);
      const market = new Contract(DEPLOYMENT.jobMarket, JOB_MARKET_ABI, wallet.signer);
      const jobPayment = parseEther(payment);

      setStatusMsg("Estimating gas and confirming createJob transaction in wallet...");
      const estimatedGas = await market.createJob.estimateGas(promptHash, selectedModel, {
        value: jobPayment
      });
      const gasLimit = (estimatedGas * 125n) / 100n + 10000n;
      const tx = await market.createJob(promptHash, selectedModel, {
        value: jobPayment,
        gasLimit
      });
      setTxHash(tx.hash);
      setStatusMsg(`Waiting for ${CHAIN_NAME} confirmation...`);
      const receipt = await tx.wait();

      let jobId: string | null = null;
      for (const log of receipt.logs) {
        try {
          const parsed = market.interface.parseLog(log);
          if (parsed && parsed.name === "JobCreated") {
            jobId = parsed.args.jobId.toString();
            break;
          }
        } catch {
          // Ignore logs from other contracts
        }
      }

      if (jobId === null) {
        throw new Error("JobCreated event not found in transaction receipt");
      }

      setStatusMsg(`Job #${jobId} confirmed on-chain! Uploading prompt to coordinator...`);
      const res = await fetch(`${COORDINATOR_URL}/jobs/${jobId}/prompt`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt })
      });

      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody.error || `Coordinator returned ${res.status}`);
      }

      setStatusMsg(`Job #${jobId} submitted! Redirecting to Job Tracker...`);
      await wallet.refreshBalance();
      onJobCreated(jobId);
    } catch (err) {
      setErrorMsg(extractErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="rounded-2xl border border-zinc-700 bg-zinc-800 p-6">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-white">Run Verifiable AI Inference</h2>
          <p className="text-sm text-zinc-400">
            Prompts are hashed locally and verified by redundant staked GPU workers on {CHAIN_NAME}.
          </p>
        </div>
        <div className="flex items-center gap-2 rounded-xl border border-zinc-700/80 bg-zinc-900 px-3 py-1.5 text-xs">
          <span className="text-zinc-400">Preferred model:</span>
          <span className="font-mono font-medium text-red-400">{selectedModel}</span>
        </div>
      </div>

      {activeNodeCount < 3 && isContractsDeployed && (
        <div className="mb-4 flex items-center gap-2.5 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-xs text-red-200">
          <AlertCircle className="h-4 w-4 shrink-0 text-red-400" />
          <span>
            Currently {activeNodeCount} active node(s). Need at least 3 active nodes to dispatch a verifiable job.
          </span>
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-zinc-400">
            Inference Prompt
          </label>
          <textarea
            rows={4}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="Ask anything — e.g. Explain how Avalanche consensus achieves sub-second finality in 3 sentences."
            className="w-full rounded-xl border border-zinc-700/80 bg-zinc-900 px-4 py-3 text-sm text-zinc-100 placeholder-zinc-500 outline-none transition focus:border-red-500"
          />
          {prompt.trim() && (
            <p className="mt-1.5 truncate font-mono text-[11px] text-zinc-500">
              keccak256(prompt): <span className="text-zinc-300">{hashText(prompt)}</span>
            </p>
          )}
        </div>

        <div>
          <label
            htmlFor="preferred-model"
            className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-zinc-400"
          >
            Preferred Model
          </label>
          <select
            id="preferred-model"
            value={registeredModels.includes(selectedModel) ? selectedModel : ""}
            onChange={(e) => setSelectedModel(e.target.value)}
            disabled={submitting || registeredModels.length === 0}
            className="w-full rounded-xl border border-zinc-700/80 bg-zinc-900 px-4 py-2.5 font-mono text-sm text-zinc-100 outline-none transition focus:border-red-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <option value="" disabled>
              {registeredModels.length === 0 ? "No models registered by active nodes" : "Choose a model"}
            </option>
            {registeredModels.map((model) => (
              <option key={model} value={model}>
                {model}
              </option>
            ))}
          </select>
          <p className="mt-1 text-[11px] text-zinc-500">
            Choose from models advertised by active registered nodes.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-zinc-400">
              Job Bounty (AVAX)
            </label>
            <input
              type="number"
              step="0.001"
              min="0.001"
              value={payment}
              onChange={(e) => setPayment(e.target.value)}
              className="w-full rounded-xl border border-zinc-700/80 bg-zinc-900 px-4 py-2.5 font-mono text-sm text-zinc-100 outline-none transition focus:border-red-500"
            />
            <p className="mt-1 text-[11px] text-zinc-500">Minimum 0.001 AVAX • Split evenly among honest nodes</p>
          </div>

          <div className="flex items-end">
            <button
              type="submit"
              disabled={submitting || registeredModels.length === 0}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-red-500 px-5 py-2.5 text-sm font-semibold text-zinc-950 transition hover:bg-red-400 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {submitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Submitting Job...</span>
                </>
              ) : (
                <>
                  <Sparkles className="h-4 w-4" />
                  <span>Submit Job ({payment || "0"} AVAX)</span>
                </>
              )}
            </button>
          </div>
        </div>
      </form>

      {statusMsg && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-xs text-red-200">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-red-400" />
            <span>{statusMsg}</span>
          </div>
          {txHash && EXPLORER_URL && (
            <a
              href={`${EXPLORER_URL}/tx/${txHash}`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 font-mono text-red-300 underline hover:text-red-200"
            >
              Snowtrace <ExternalLink className="h-3 w-3" />
            </a>
          )}
        </div>
      )}

      {errorMsg && (
        <div className="mt-4 flex items-center gap-2 rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-3 text-xs text-red-200">
          <AlertCircle className="h-4 w-4 shrink-0 text-red-400" />
          <span>{errorMsg}</span>
        </div>
      )}
    </div>
  );
}
