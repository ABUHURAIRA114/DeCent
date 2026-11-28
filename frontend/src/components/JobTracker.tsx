import { useCallback, useEffect, useMemo, useState } from "react";
import { Contract, ZeroHash } from "ethers";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  ExternalLink,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  XCircle
} from "lucide-react";
import {
  COORDINATOR_URL,
  DEPLOYMENT,
  JOB_MARKET_ABI,
  JOB_STATUS_LABELS,
  EXPLORER_URL,
  extractErrorMessage,
  formatAvax,
  getReadContracts,
  isContractsDeployed,
  readProvider,
  shortAddr,
  shortHash
} from "../config";
import { WalletState } from "../hooks/useWallet";
import { hashText } from "../utils/hash";

interface Props {
  selectedJobId: string | null;
  onSelectJobId: (jobId: string) => void;
  wallet: WalletState;
}

interface OnChainJob {
  user: string;
  promptHash: string;
  model: string;
  payment: bigint;
  createdAt: bigint;
  deadline: bigint;
  status: number;
  assigned: string[];
  assignedCount: number;
  resultHashes: string[];
  submitted: boolean[];
  finalHash: string;
}

interface CoordinatorResult {
  node: string;
  text: string;
  hash: string;
  onChainHash: string | null;
}

interface SlashBannerInfo {
  node: string;
  amountAvax: string;
  txHash?: string;
}

export function JobTracker({ selectedJobId, onSelectJobId, wallet }: Props) {
  const [inputId, setInputId] = useState(selectedJobId || "0");
  const [activeId, setActiveId] = useState<string>(selectedJobId || "0");
  const [job, setJob] = useState<OnChainJob | null>(null);
  const [promptText, setPromptText] = useState<string | null>(null);
  const [results, setResults] = useState<CoordinatorResult[]>([]);
  const [slashInfo, setSlashInfo] = useState<SlashBannerInfo | null>(null);
  const [loading, setLoading] = useState(false);
  const [refunding, setRefunding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));

  useEffect(() => {
    if (selectedJobId !== null) {
      setInputId(selectedJobId);
      setActiveId(selectedJobId);
    }
  }, [selectedJobId]);

  useEffect(() => {
    const t = setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(t);
  }, []);

  const fetchJobData = useCallback(async (idStr: string) => {
    if (!isContractsDeployed || idStr === "") return;
    setError(null);
    try {
      const { market, registry } = getReadContracts();
      const nextId = Number(await market.nextJobId());
      const parsedId = Number(idStr);
      if (Number.isNaN(parsedId) || parsedId < 0 || parsedId >= nextId) {
        if (nextId === 0) {
          setJob(null);
          return;
        }
        setError(`Job #${idStr} does not exist yet (nextJobId = ${nextId}).`);
        setJob(null);
        return;
      }

      const raw = await market.getJob(BigInt(parsedId));
      const parsedJob: OnChainJob = {
        user: raw.user,
        promptHash: raw.promptHash,
        model: raw.model,
        payment: raw.payment,
        createdAt: raw.createdAt,
        deadline: raw.deadline,
        status: Number(raw.status),
        assigned: Array.from(raw.assigned),
        assignedCount: Number(raw.assignedCount),
        resultHashes: Array.from(raw.resultHashes),
        submitted: Array.from(raw.submitted),
        finalHash: raw.finalHash
      };
      setJob(parsedJob);

      const [promptRes, resultsRes] = await Promise.all([
        fetch(`${COORDINATOR_URL}/jobs/${parsedId}/prompt`).catch(() => null),
        fetch(`${COORDINATOR_URL}/jobs/${parsedId}/results`).catch(() => null)
      ]);

      if (promptRes && promptRes.ok) {
        const pData = await promptRes.json();
        setPromptText(pData.prompt || null);
      } else {
        setPromptText(null);
      }

      if (resultsRes && resultsRes.ok) {
        const rData = await resultsRes.json();
        setResults(Array.isArray(rData) ? rData : []);
      } else {
        setResults([]);
      }

      // If resolved via tiebreaker (Completed & 3 assigned nodes), find the slashed node event
      if (parsedJob.status === 3 && parsedJob.assignedCount === 3) {
        const oddIdx = [0, 1, 2].find(
          (i) => parsedJob.resultHashes[i].toLowerCase() !== parsedJob.finalHash.toLowerCase()
        );
        if (oddIdx !== undefined) {
          const oddNode = parsedJob.assigned[oddIdx];
          let detectedAmount: string | null = null;
          let detectedTx: string | undefined;
          try {
            const latest = await readProvider.getBlockNumber();
            const fromBlock = Math.max(DEPLOYMENT.deployBlock || 0, latest - 1500);
            const events = await registry.queryFilter(
              registry.filters.NodeSlashed(oddNode),
              fromBlock,
              latest
            );
            const lastEv = events[events.length - 1];
            if (lastEv && "args" in lastEv) {
              detectedAmount = formatAvax(lastEv.args.amount);
              detectedTx = lastEv.transactionHash;
            }
          } catch {
            // Fallback below if event is outside RPC query window
          }
          setSlashInfo({
            node: oddNode,
            amountAvax: detectedAmount || "50% of stake",
            txHash: detectedTx
          });
        }
      } else {
        setSlashInfo(null);
      }
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  }, []);

  useEffect(() => {
    setLoading(true);
    fetchJobData(activeId).finally(() => setLoading(false));
    const timer = setInterval(() => {
      fetchJobData(activeId);
    }, 3500);
    return () => clearInterval(timer);
  }, [activeId, fetchJobData]);

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    setActiveId(inputId.trim());
    onSelectJobId(inputId.trim());
  };

  const handleRefundExpired = async () => {
    if (!wallet.signer || !job) return;
    setRefunding(true);
    setError(null);
    try {
      const market = new Contract(DEPLOYMENT.jobMarket, JOB_MARKET_ABI, wallet.signer);
      const tx = await market.refundExpired(BigInt(activeId));
      await tx.wait();
      await fetchJobData(activeId);
      await wallet.refreshBalance();
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setRefunding(false);
    }
  };

  const resultByNode = useMemo(() => {
    const map = new Map<string, CoordinatorResult>();
    for (const r of results) {
      map.set(r.node.toLowerCase(), r);
    }
    return map;
  }, [results]);

  const finalAnswerEntry = useMemo(() => {
    if (!job || job.status !== 3 || job.finalHash === ZeroHash) return null;
    for (const r of results) {
      if (hashText(r.text).toLowerCase() === job.finalHash.toLowerCase()) {
        return r;
      }
    }
    return null;
  }, [job, results]);

  const agreeCount = useMemo(() => {
    if (!job || job.finalHash === ZeroHash) return 0;
    let count = 0;
    for (let i = 0; i < job.assignedCount; i++) {
      if (job.submitted[i] && job.resultHashes[i].toLowerCase() === job.finalHash.toLowerCase()) {
        count++;
      }
    }
    return count;
  }, [job]);

  const deadlineSec = job ? Number(job.deadline) : 0;
  const secondsLeft = deadlineSec - nowSec;
  const isExpired =
    job !== null && (job.status === 1 || job.status === 2) && deadlineSec > 0 && secondsLeft < 0;

  const isDisputedFlow = job !== null && (job.status === 2 || job.assignedCount === 3);

  const stepperSteps = useMemo(() => {
    if (!job) return [];
    const submittedCount = job.submitted.slice(0, job.assignedCount).filter(Boolean).length;
    if (isDisputedFlow) {
      return [
        { label: "Created", done: true },
        { label: "Nodes Assigned", done: job.assignedCount >= 2 },
        { label: "Disputed", done: true, active: job.status === 2 && !job.submitted[2] },
        { label: "Tiebreaker", done: job.submitted[2], active: job.status === 2 && !job.submitted[2] },
        {
          label: job.status === 4 ? "Refunded" : "Resolved",
          done: job.status === 3 || job.status === 4
        }
      ];
    }
    return [
      { label: "Created", done: true },
      { label: "Nodes Assigned", done: job.assignedCount >= 2 },
      {
        label: "Results Submitted",
        done: submittedCount >= 2,
        active: job.status === 1 && submittedCount < 2
      },
      { label: "Verified", done: job.status === 3 },
      { label: job.status === 4 ? "Refunded" : "Completed", done: job.status === 3 || job.status === 4 }
    ];
  }, [job, isDisputedFlow]);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-zinc-800 bg-zinc-800 p-4 ">
        <div className="flex items-center gap-3">
          <h2 className="text-lg font-semibold text-white">Live Job Tracker</h2>
          {job && (
            <span
              className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                job.status === 3
                  ? "bg-red-500/15 text-red-300 border border-red-500/30"
                  : job.status === 2
                  ? "bg-red-500/15 text-red-300 border border-red-500/30"
                  : job.status === 4
                  ? "bg-red-500/15 text-red-300 border border-red-500/30"
                  : "bg-red-500/15 text-red-300 border border-red-500/30"
              }`}
            >
              {JOB_STATUS_LABELS[job.status]}
            </span>
          )}
        </div>

        <form onSubmit={handleSearch} className="flex items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-zinc-500" />
            <input
              type="number"
              min="0"
              value={inputId}
              onChange={(e) => setInputId(e.target.value)}
              placeholder="Job ID"
              className="w-28 rounded-xl border border-zinc-700 bg-zinc-900 py-1.5 pl-9 pr-3 font-mono text-sm text-zinc-100 outline-none focus:border-red-500"
            />
          </div>
          <button
            type="submit"
            className="rounded-xl border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-700"
          >
            Load Job
          </button>
          <button
            type="button"
            onClick={() => fetchJobData(activeId)}
            className="rounded-xl border border-zinc-700 bg-zinc-800 p-2 text-zinc-300 hover:bg-zinc-700"
            title="Refresh"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>
        </form>
      </div>

      {error && (
        <div className="rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-3 text-xs text-red-200">
          {error}
        </div>
      )}

      {!job ? (
        <div className="rounded-2xl border border-zinc-800 bg-zinc-800 p-10 text-center text-sm text-zinc-400">
          {isContractsDeployed
            ? "No job loaded. Submit a prompt in Run Inference or enter a valid Job ID above."
            : "Deploy contracts first to track live jobs on the selected network."}
        </div>
      ) : (
        <>
          {/* Dispute & Slashing Banners */}
          {isDisputedFlow && job.status === 2 && (
            <div className="flex items-center gap-3 rounded-2xl border border-red-500/40 bg-red-500/10 px-5 py-4 text-sm text-red-200">
              <AlertTriangle className="h-5 w-5 shrink-0 text-red-400" />
              <div>
                <p className="font-semibold">Dispute detected - tiebreaker node assigned</p>
                <p className="text-xs text-red-300/80">
                  The first two nodes returned conflicting hashes. A 3rd independent node ({shortAddr(job.assigned[2])})
                  is resolving consensus.
                </p>
              </div>
            </div>
          )}

          {slashInfo && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-red-500/40 bg-red-500/10 px-5 py-4 text-sm text-red-200">
              <div className="flex items-center gap-3">
                <ShieldAlert className="h-5 w-5 shrink-0 text-red-400" />
                <div>
                  <p className="font-semibold">
                    Node {shortAddr(slashInfo.node)} slashed {slashInfo.amountAvax} AVAX
                  </p>
                  <p className="text-xs text-red-300/80">
                    Dishonest output rejected by 2-of-3 majority; slashed stake rewarded to honest nodes.
                  </p>
                </div>
              </div>
              {slashInfo.txHash && EXPLORER_URL && (
                <a
                  href={`${EXPLORER_URL}/tx/${slashInfo.txHash}`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-xs font-mono text-red-200 underline"
                >
                  Slash Tx <ExternalLink className="h-3 w-3" />
                </a>
              )}
            </div>
          )}

          {/* Stepper */}
          <div className="rounded-2xl border border-zinc-800 bg-zinc-800 p-5">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-400">
              <span>
                Job <strong className="font-mono text-white">#{activeId}</strong> • Bounty{" "}
                <strong className="font-mono text-red-400">{formatAvax(job.payment)} AVAX</strong> • Model{" "}
                <strong className="font-mono text-zinc-200">{job.model}</strong>
              </span>
              <div className="flex items-center gap-3">
                {(job.status === 1 || job.status === 2) && (
                  <span className="inline-flex items-center gap-1.5 font-mono text-xs text-zinc-300">
                    <Clock className="h-3.5 w-3.5 text-red-400" />
                    {secondsLeft > 0
                      ? `${Math.floor(secondsLeft / 60)}m ${secondsLeft % 60}s left`
                      : "Deadline passed"}
                  </span>
                )}
                {isExpired && (
                  <button
                    onClick={handleRefundExpired}
                    disabled={refunding || !wallet.signer}
                    className="rounded-lg bg-red-500 px-3 py-1 text-xs font-semibold text-white hover:bg-red-400 disabled:opacity-50"
                  >
                    {refunding ? "Refunding..." : "Refund expired job"}
                  </button>
                )}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
              {stepperSteps.map((s, idx) => (
                <div
                  key={s.label}
                  className={`flex items-center gap-2 rounded-xl border px-3 py-2.5 text-xs font-medium ${
                    s.done
                      ? "border-red-500/40 bg-red-500/10 text-red-300"
                      : s.active
                      ? "border-red-500/40 bg-red-500/10 text-red-200 "
                      : "border-zinc-800 bg-zinc-900 text-zinc-500"
                  }`}
                >
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-current text-[10px]">
                    {idx + 1}
                  </span>
                  <span className="truncate">{s.label}</span>
                </div>
              ))}
            </div>
          </div>

          {/* Prompt Card */}
          <div className="rounded-2xl border border-zinc-800 bg-zinc-800 p-5">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">Prompt</h3>
              <span className="font-mono text-[11px] text-zinc-500">
                On-chain hash: {shortHash(job.promptHash)}
              </span>
            </div>
            <p className="whitespace-pre-wrap text-sm text-zinc-200">
              {promptText || "Prompt text not found on coordinator yet."}
            </p>
          </div>

          {/* Final Verified Answer */}
          {job.status === 3 && (
            <div className="rounded-2xl border border-red-500/40 bg-zinc-800 p-6">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="h-5 w-5 text-red-400" />
                  <h3 className="text-sm font-semibold text-red-300">Verified Output</h3>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-full border border-red-500/30 bg-red-500/15 px-3 py-0.5 text-xs font-medium text-red-300">
                    Verified by {agreeCount} of {job.assignedCount} nodes
                  </span>
                  {finalAnswerEntry && (
                    <span className="rounded-full border border-red-500/30 bg-red-500/15 px-3 py-0.5 text-xs font-medium text-red-300">
                      Verified on-chain hash match
                    </span>
                  )}
                </div>
              </div>
              <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-4 text-sm leading-relaxed text-zinc-100 whitespace-pre-wrap">
                {finalAnswerEntry
                  ? finalAnswerEntry.text
                  : "Consensus reached on-chain; awaiting text upload from nodes..."}
              </div>
            </div>
          )}

          {/* Assigned Nodes Comparison */}
          <div className="rounded-2xl border border-zinc-800 bg-zinc-800 p-5">
            <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-zinc-400">
              Assigned Workers ({job.assignedCount})
            </h3>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              {Array.from({ length: job.assignedCount }).map((_, idx) => {
                const nodeAddr = job.assigned[idx];
                const submitted = job.submitted[idx];
                const onChainHash = job.resultHashes[idx];
                const coordRes = resultByNode.get(nodeAddr.toLowerCase());
                const browserHashMatchesOnChain =
                  coordRes && submitted
                    ? hashText(coordRes.text).toLowerCase() === onChainHash.toLowerCase()
                    : false;

                const agreedWithFinal =
                  job.status === 3 &&
                  submitted &&
                  onChainHash.toLowerCase() === job.finalHash.toLowerCase();
                const disagreedWithFinal =
                  job.status === 3 &&
                  submitted &&
                  onChainHash.toLowerCase() !== job.finalHash.toLowerCase();

                return (
                  <div
                    key={`${nodeAddr}-${idx}`}
                    className={`rounded-xl border p-4 ${
                      agreedWithFinal
                        ? "border-red-500/40 bg-red-950/20"
                        : disagreedWithFinal
                        ? "border-red-500/40 bg-red-950/20"
                        : "border-zinc-800 bg-zinc-900"
                    }`}
                  >
                    <div className="mb-2 flex items-center justify-between">
                      {EXPLORER_URL ? (
                        <a
                          href={`${EXPLORER_URL}/address/${nodeAddr}`}
                          target="_blank"
                          rel="noreferrer"
                          className="font-mono text-xs font-semibold text-zinc-200 hover:text-red-400"
                        >
                          {idx === 2 ? "Tiebreaker: " : `Node ${idx + 1}: `}
                          {shortAddr(nodeAddr)}
                        </a>
                      ) : (
                        <span className="font-mono text-xs font-semibold text-zinc-200">
                          {idx === 2 ? "Tiebreaker: " : `Node ${idx + 1}: `}
                          {shortAddr(nodeAddr)}
                        </span>
                      )}
                      {agreedWithFinal ? (
                        <CheckCircle2 className="h-4 w-4 text-red-400" />
                      ) : disagreedWithFinal ? (
                        <XCircle className="h-4 w-4 text-red-400" />
                      ) : submitted ? (
                        <span className="text-[11px] font-medium text-red-400">Submitted</span>
                      ) : (
                        <span className="text-[11px] text-zinc-500">Pending...</span>
                      )}
                    </div>

                    <div className="space-y-1.5 text-[11px]">
                      <div className="font-mono text-zinc-400">
                        Hash: {submitted ? shortHash(onChainHash) : "—"}
                      </div>
                      {coordRes && (
                        <div className="pt-1">
                          <span
                            className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10px] font-medium ${
                              browserHashMatchesOnChain
                                ? "bg-red-500/15 text-red-300"
                                : "bg-red-500/15 text-red-300"
                            }`}
                          >
                            {browserHashMatchesOnChain
                              ? "Verified on-chain hash match"
                              : "Browser hash mismatch"}
                          </span>
                          <p className="mt-2 max-h-28 overflow-y-auto rounded-lg border border-zinc-800 bg-zinc-900 p-2 text-xs text-zinc-300 whitespace-pre-wrap">
                            {coordRes.text}
                          </p>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
