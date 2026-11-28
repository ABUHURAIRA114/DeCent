import { ExternalLink, RefreshCw, ShieldAlert, ShieldCheck } from "lucide-react";
import { EXPLORER_URL, CHAIN_NAME, formatAvax, shortAddr } from "../config";

export interface NodeRecord {
  nodeId: string;
  owner: string;
  endpoint: string;
  model: string;
  stake: bigint;
  active: boolean;
  activeJobs: number;
  jobsCompleted: number;
  timesSlashed: number;
  totalSlashed: bigint;
}

interface Props {
  nodes: NodeRecord[];
  loading: boolean;
  onRefresh: () => void;
}

function getReputation(node: NodeRecord) {
  if (node.timesSlashed > 0) {
    return {
      label: "Slashed",
      cls: "border-red-500/30 bg-red-500/10 text-red-300",
      icon: ShieldAlert
    };
  }
  if (node.jobsCompleted >= 1) {
    return {
      label: "Trusted",
      cls: "border-red-500/30 bg-red-500/10 text-red-300",
      icon: ShieldCheck
    };
  }
  return {
    label: "New",
    cls: "border-red-500/30 bg-red-500/10 text-red-300",
    icon: ShieldCheck
  };
}

export function NodesTable({ nodes, loading, onRefresh }: Props) {
  return (
    <div className="rounded-2xl border border-zinc-800 bg-zinc-800 p-5 ">
      <div className="mb-4 flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold text-white">Registered Compute Nodes</h2>
          <p className="text-xs text-zinc-400">
            Staked GPU workers registered in NodeRegistry on {CHAIN_NAME}
          </p>
        </div>
        <button
          onClick={onRefresh}
          className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-700"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          Refresh
        </button>
      </div>

      {nodes.length === 0 ? (
        <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-8 text-center text-sm text-zinc-400">
          No registered nodes found yet.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-zinc-800 text-[11px] uppercase tracking-wider text-zinc-400">
                <th className="py-3 pr-4">Node ID / Owner</th>
                <th className="py-3 pr-4">Endpoint</th>
                <th className="py-3 pr-4">Model</th>
                <th className="py-3 pr-4">Stake</th>
                <th className="py-3 pr-4">Completed</th>
                <th className="py-3 pr-4">Slashed</th>
                <th className="py-3 pr-4">Status</th>
                <th className="py-3">Reputation</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/70">
              {nodes.map((node) => {
                const rep = getReputation(node);
                const RepIcon = rep.icon;
                return (
                  <tr key={node.nodeId} className="hover:bg-zinc-800/30">
                    <td className="py-3 pr-4 font-mono">
                      {EXPLORER_URL ? (
                        <a
                          href={`${EXPLORER_URL}/address/${node.owner}`}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-zinc-200 hover:text-red-400"
                        >
                          <span>
                            #{node.nodeId} · {shortAddr(node.owner)}
                          </span>
                          <ExternalLink className="h-3 w-3 text-zinc-500" />
                        </a>
                      ) : (
                        <span className="text-zinc-200">
                          #{node.nodeId} · {shortAddr(node.owner)}
                        </span>
                      )}
                    </td>
                    <td className="py-3 pr-4 text-zinc-300">{node.endpoint}</td>
                    <td className="py-3 pr-4 font-mono text-red-300">{node.model}</td>
                    <td className="py-3 pr-4 font-mono text-zinc-200">
                      {formatAvax(node.stake)} AVAX
                    </td>
                    <td className="py-3 pr-4 font-mono text-zinc-200">{node.jobsCompleted}</td>
                    <td className="py-3 pr-4 font-mono text-zinc-300">
                      {node.timesSlashed} ({formatAvax(node.totalSlashed)} AVAX)
                    </td>
                    <td className="py-3 pr-4">
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                          node.active
                            ? "border border-red-500/30 bg-red-500/10 text-red-300"
                            : "border border-zinc-700 bg-zinc-800 text-zinc-400"
                        }`}
                      >
                        {node.active ? "Active" : "Inactive"}
                      </span>
                    </td>
                    <td className="py-3">
                      <span
                        className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${rep.cls}`}
                      >
                        <RepIcon className="h-3 w-3" />
                        {rep.label}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
