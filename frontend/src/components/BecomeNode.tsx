import { useState } from "react";
import { Contract, parseEther } from "ethers";
import { AlertCircle, CheckCircle2, ExternalLink, Loader2, Server, Trash2 } from "lucide-react";
import {
  DEFAULT_MODEL,
  DEPLOYMENT,
  EXPLORER_URL,
  NODE_REGISTRY_ABI,
  extractErrorMessage,
  formatAvax,
  isContractsDeployed
} from "../config";
import { WalletState } from "../hooks/useWallet";
import { NodeRecord } from "./NodesTable";

interface Props {
  wallet: WalletState;
  nodes: NodeRecord[];
  onUpdated: () => void;
}

export function BecomeNode({ wallet, nodes, onUpdated }: Props) {
  const [endpoint, setEndpoint] = useState("my-node-1");
  const [model, setModel] = useState(DEFAULT_MODEL);
  const [stake, setStake] = useState("0.01");
  const [busy, setBusy] = useState(false);
  const [txHash, setTxHash] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const currentNode = wallet.account
    ? nodes.find((n) => n.address.toLowerCase() === wallet.account!.toLowerCase())
    : undefined;

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setStatus(null);
    setTxHash(null);

    if (!isContractsDeployed) {
      setError("Contracts not deployed yet.");
      return;
    }
    if (!wallet.signer) {
      setError("Connect your wallet to the selected network first.");
      return;
    }
    if (Number(stake) < 0.01) {
      setError("Minimum stake is 0.01 AVAX.");
      return;
    }

    setBusy(true);
    try {
      const registry = new Contract(DEPLOYMENT.nodeRegistry, NODE_REGISTRY_ABI, wallet.signer);
      const tx = await registry.registerNode(endpoint.trim(), model.trim(), {
        value: parseEther(stake)
      });
      setTxHash(tx.hash);
      setStatus("Registration submitted. Waiting for confirmation...");
      await tx.wait();
      setStatus("Node registered and active on-chain!");
      await wallet.refreshBalance();
      onUpdated();
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handleUnregister = async () => {
    setError(null);
    setStatus(null);
    setTxHash(null);

    if (!wallet.signer) {
      setError("Connect your wallet to the selected network first.");
      return;
    }

    setBusy(true);
    try {
      const registry = new Contract(DEPLOYMENT.nodeRegistry, NODE_REGISTRY_ABI, wallet.signer);
      const tx = await registry.unregisterNode();
      setTxHash(tx.hash);
      setStatus("Unregistering node and returning stake...");
      await tx.wait();
      setStatus("Node unregistered and stake refunded!");
      await wallet.refreshBalance();
      onUpdated();
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
      <div className="rounded-2xl border border-zinc-800 bg-zinc-800 p-6 ">
        <div className="mb-4 flex items-center gap-2.5">
          <Server className="h-5 w-5 text-red-400" />
          <h2 className="text-lg font-semibold text-white">Register as a Compute Node</h2>
        </div>
        <p className="mb-5 text-xs text-zinc-400">
          Stake at least 0.01 AVAX to join the VeriCompute worker pool. Honest inference earns job
          bounties and slash rewards; dishonest results forfeit 50% of your stake.
        </p>

        <form onSubmit={handleRegister} className="space-y-4">
          <div>
            <label className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-zinc-400">
              Endpoint / Node Label
            </label>
            <input
              type="text"
              value={endpoint}
              onChange={(e) => setEndpoint(e.target.value)}
              required
              className="w-full rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2.5 text-sm text-zinc-100 outline-none focus:border-red-500"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-zinc-400">
              Ollama Model
            </label>
            <input
              type="text"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              required
              className="w-full rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2.5 font-mono text-sm text-zinc-100 outline-none focus:border-red-500"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-zinc-400">
              Stake Amount (AVAX, min 0.01)
            </label>
            <input
              type="number"
              step="0.01"
              min="0.01"
              value={stake}
              onChange={(e) => setStake(e.target.value)}
              required
              className="w-full rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2.5 font-mono text-sm text-zinc-100 outline-none focus:border-red-500"
            />
          </div>

          <button
            type="submit"
            disabled={busy || Boolean(currentNode?.active)}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-red-500 px-5 py-2.5 text-sm font-semibold text-zinc-950 hover:bg-red-400 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            <span>{currentNode?.active ? "Wallet Already Active" : "Register Node"}</span>
          </button>
        </form>
      </div>

      <div className="rounded-2xl border border-zinc-800 bg-zinc-800 p-6 ">
        <h3 className="mb-3 text-lg font-semibold text-white">Your Node Status</h3>
        {!wallet.account ? (
          <p className="text-sm text-zinc-400">Connect your wallet to inspect or manage your node.</p>
        ) : !currentNode ? (
          <p className="text-sm text-zinc-400">
            This wallet is not registered in NodeRegistry yet.
          </p>
        ) : (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-3">
                <span className="text-zinc-400">Status</span>
                <p className="mt-1 font-semibold text-red-300">
                  {currentNode.active ? "Active" : "Inactive"}
                </p>
              </div>
              <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-3">
                <span className="text-zinc-400">Current Stake</span>
                <p className="mt-1 font-mono font-semibold text-white">
                  {formatAvax(currentNode.stake)} AVAX
                </p>
              </div>
              <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-3">
                <span className="text-zinc-400">Jobs Completed</span>
                <p className="mt-1 font-mono font-semibold text-white">{currentNode.jobsCompleted}</p>
              </div>
              <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-3">
                <span className="text-zinc-400">Active Jobs</span>
                <p className="mt-1 font-mono font-semibold text-white">{currentNode.activeJobs}</p>
              </div>
            </div>

            {currentNode.active && (
              <button
                type="button"
                onClick={handleUnregister}
                disabled={busy || currentNode.activeJobs > 0}
                className="flex w-full items-center justify-center gap-2 rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-2.5 text-sm font-semibold text-red-200 hover:bg-red-500/20 disabled:opacity-50"
              >
                <Trash2 className="h-4 w-4" />
                <span>
                  {currentNode.activeJobs > 0
                    ? "Cannot unregister with active jobs"
                    : "Unregister & Withdraw Full Stake"}
                </span>
              </button>
            )}
          </div>
        )}

        {status && (
          <div className="mt-4 flex items-center justify-between gap-2 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-xs text-red-200">
            <span className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-red-400" />
              {status}
            </span>
            {txHash && EXPLORER_URL && (
              <a
                href={`${EXPLORER_URL}/tx/${txHash}`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 font-mono underline"
              >
                Tx <ExternalLink className="h-3 w-3" />
              </a>
            )}
          </div>
        )}

        {error && (
          <div className="mt-4 flex items-center gap-2 rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-3 text-xs text-red-200">
            <AlertCircle className="h-4 w-4 text-red-400" />
            <span>{error}</span>
          </div>
        )}
      </div>
    </div>
  );
}
