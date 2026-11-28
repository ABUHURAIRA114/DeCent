import { useCallback, useEffect, useState } from "react";
import { Activity, ExternalLink, RefreshCw } from "lucide-react";
import {
  DEPLOYMENT,
  EXPLORER_URL,
  formatAvax,
  getReadContracts,
  isContractsDeployed,
  readProvider,
  shortAddr
} from "../config";

interface FeedItem {
  id: string;
  type: "JobCreated" | "JobDisputed" | "NodeSlashed" | "JobFinalized" | "JobRefunded";
  summary: string;
  blockNumber: number;
  txHash: string;
  jobId?: string;
}

interface Props {
  onOpenJob: (jobId: string) => void;
}

export function ActivityFeed({ onOpenJob }: Props) {
  const [items, setItems] = useState<FeedItem[]>([]);
  const [loading, setLoading] = useState(false);

  const loadEvents = useCallback(async () => {
    if (!isContractsDeployed) return;
    setLoading(true);
    try {
      const { market, registry } = getReadContracts();
      const latest = await readProvider.getBlockNumber();
      const fromBlock = Math.max(DEPLOYMENT.deployBlock || 0, latest - 1500);

      const [created, disputed, slashed, finalized, refunded] = await Promise.all([
        market.queryFilter(market.filters.JobCreated(), fromBlock, latest),
        market.queryFilter(market.filters.JobDisputed(), fromBlock, latest),
        registry.queryFilter(registry.filters.NodeSlashed(), fromBlock, latest),
        market.queryFilter(market.filters.JobFinalized(), fromBlock, latest),
        market.queryFilter(market.filters.JobRefunded(), fromBlock, latest)
      ]);

      const all: FeedItem[] = [];

      for (const ev of created) {
        if (!("args" in ev)) continue;
        all.push({
          id: `c-${ev.transactionHash}-${ev.index}`,
          type: "JobCreated",
          summary: `Job #${ev.args.jobId} created by ${shortAddr(ev.args.user)} (${formatAvax(ev.args.payment)} AVAX)`,
          blockNumber: ev.blockNumber,
          txHash: ev.transactionHash,
          jobId: ev.args.jobId.toString()
        });
      }

      for (const ev of disputed) {
        if (!("args" in ev)) continue;
        all.push({
          id: `d-${ev.transactionHash}-${ev.index}`,
          type: "JobDisputed",
          summary: `Job #${ev.args.jobId} disputed — tiebreaker assigned`,
          blockNumber: ev.blockNumber,
          txHash: ev.transactionHash,
          jobId: ev.args.jobId.toString()
        });
      }

      for (const ev of slashed) {
        if (!("args" in ev)) continue;
        all.push({
          id: `s-${ev.transactionHash}-${ev.index}`,
          type: "NodeSlashed",
          summary: `Node ${shortAddr(ev.args.node)} slashed ${formatAvax(ev.args.amount)} AVAX (${ev.args.reason})`,
          blockNumber: ev.blockNumber,
          txHash: ev.transactionHash
        });
      }

      for (const ev of finalized) {
        if (!("args" in ev)) continue;
        all.push({
          id: `f-${ev.transactionHash}-${ev.index}`,
          type: "JobFinalized",
          summary: `Job #${ev.args.jobId} finalized (${ev.args.unanimous ? "unanimous 2/2" : "tiebreaker 2/3"})`,
          blockNumber: ev.blockNumber,
          txHash: ev.transactionHash,
          jobId: ev.args.jobId.toString()
        });
      }

      for (const ev of refunded) {
        if (!("args" in ev)) continue;
        all.push({
          id: `r-${ev.transactionHash}-${ev.index}`,
          type: "JobRefunded",
          summary: `Job #${ev.args.jobId} refunded (${ev.args.reason})`,
          blockNumber: ev.blockNumber,
          txHash: ev.transactionHash,
          jobId: ev.args.jobId.toString()
        });
      }

      all.sort((a, b) => b.blockNumber - a.blockNumber);
      setItems(all.slice(0, 30));
    } catch {
      // Ignore transient RPC rate limits
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadEvents();
    const timer = setInterval(loadEvents, 5000);
    return () => clearInterval(timer);
  }, [loadEvents]);

  const badgeStyle = (type: FeedItem["type"]) => {
    switch (type) {
      case "JobFinalized":
        return "bg-red-500/15 text-red-300 border-red-500/30";
      case "JobDisputed":
        return "bg-red-500/15 text-red-300 border-red-500/30";
      case "NodeSlashed":
      case "JobRefunded":
        return "bg-red-500/15 text-red-300 border-red-500/30";
      default:
        return "bg-red-500/15 text-red-300 border-red-500/30";
    }
  };

  return (
    <div className="rounded-2xl border border-zinc-800 bg-zinc-800 p-5 ">
      <div className="mb-4 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Activity className="h-4 w-4 text-red-400" />
          <h2 className="text-lg font-semibold text-white">Live On-Chain Activity</h2>
        </div>
        <button
          onClick={loadEvents}
          className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs text-zinc-200 hover:bg-zinc-700"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          Refresh
        </button>
      </div>

      {items.length === 0 ? (
        <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-8 text-center text-sm text-zinc-400">
          No recent events in the latest 1,500 blocks.
        </div>
      ) : (
        <div className="space-y-2.5">
          {items.map((item) => (
            <div
              key={item.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-zinc-800 bg-zinc-900 px-4 py-3 text-xs"
            >
              <div className="flex flex-wrap items-center gap-2.5">
                <span className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${badgeStyle(item.type)}`}>
                  {item.type}
                </span>
                <span className="text-zinc-200">{item.summary}</span>
              </div>
              <div className="flex items-center gap-3 font-mono text-[11px] text-zinc-400">
                <span>Block #{item.blockNumber}</span>
                {item.jobId !== undefined && (
                  <button
                    onClick={() => onOpenJob(item.jobId!)}
                    className="text-red-400 hover:underline"
                  >
                    Track
                  </button>
                )}
                {EXPLORER_URL && (
                  <a
                    href={`${EXPLORER_URL}/tx/${item.txHash}`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-zinc-300 hover:text-white"
                  >
                    Tx <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
