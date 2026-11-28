import { useCallback, useEffect, useState } from "react";
import { ArrowRight, History, RefreshCw } from "lucide-react";
import {
  JOB_STATUS_LABELS,
  formatAvax,
  getReadContracts,
  isContractsDeployed
} from "../config";

interface UserJobSummary {
  id: string;
  model: string;
  payment: bigint;
  status: number;
  assignedCount: number;
  createdAt: number;
}

interface Props {
  account: string | null;
  onOpenJob: (jobId: string) => void;
}

export function MyJobs({ account, onOpenJob }: Props) {
  const [jobs, setJobs] = useState<UserJobSummary[]>([]);
  const [loading, setLoading] = useState(false);

  const loadJobs = useCallback(async () => {
    if (!account || !isContractsDeployed) {
      setJobs([]);
      return;
    }
    setLoading(true);
    try {
      const { market } = getReadContracts();
      const ids: bigint[] = await market.getJobsByUser(account);
      const fetched = await Promise.all(
        [...ids].reverse().map(async (id) => {
          const j = await market.getJob(id);
          return {
            id: id.toString(),
            model: j.model,
            payment: j.payment,
            status: Number(j.status),
            assignedCount: Number(j.assignedCount),
            createdAt: Number(j.createdAt)
          };
        })
      );
      setJobs(fetched);
    } catch {
      // Ignore transient RPC issues
    } finally {
      setLoading(false);
    }
  }, [account]);

  useEffect(() => {
    loadJobs();
  }, [loadJobs]);

  if (!account) {
    return (
      <div className="rounded-2xl border border-zinc-800 bg-zinc-800 p-8 text-center text-sm text-zinc-400">
        Connect your wallet to view your submitted jobs.
      </div>
    );
  }

  return (
    <div className="rounded-2xl border border-zinc-800 bg-zinc-800 p-5 ">
      <div className="mb-4 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <History className="h-4 w-4 text-red-400" />
          <h2 className="text-lg font-semibold text-white">My Submitted Jobs</h2>
        </div>
        <button
          onClick={loadJobs}
          className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs text-zinc-200 hover:bg-zinc-700"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          Refresh
        </button>
      </div>

      {jobs.length === 0 ? (
        <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-8 text-center text-sm text-zinc-400">
          You have not submitted any inference jobs yet.
        </div>
      ) : (
        <div className="space-y-2.5">
          {jobs.map((job) => (
            <div
              key={job.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-900 px-4 py-3 text-xs"
            >
              <div className="flex flex-wrap items-center gap-3">
                <span className="font-mono text-sm font-semibold text-white">#{job.id}</span>
                <span className="rounded-full border border-zinc-700 bg-zinc-800 px-2.5 py-0.5 text-[11px] text-zinc-200">
                  {JOB_STATUS_LABELS[job.status]}
                </span>
                <span className="font-mono text-red-300">{job.model}</span>
                <span className="font-mono text-zinc-300">{formatAvax(job.payment)} AVAX</span>
                <span className="text-zinc-500">
                  {new Date(job.createdAt * 1000).toLocaleString()}
                </span>
              </div>
              <button
                onClick={() => onOpenJob(job.id)}
                className="inline-flex items-center gap-1 rounded-lg bg-red-500/15 px-3 py-1.5 font-medium text-red-300 hover:bg-red-500/25"
              >
                Open Tracker <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
