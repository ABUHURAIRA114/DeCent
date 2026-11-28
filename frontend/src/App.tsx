import { useCallback, useEffect, useMemo, useState } from "react";
import { Cpu, ShieldCheck, Wallet } from "lucide-react";
import {
  DEPLOYMENT,
  CHAIN_ID,
  CHAIN_NAME,
  EXPLORER_URL,
  LOCAL_MODE,
  NETWORK_LABEL,
  getReadContracts,
  isContractsDeployed,
  shortAddr
} from "./config";
import { useWallet } from "./hooks/useWallet";
import { HowItWorks } from "./components/HowItWorks";
import { RunInference } from "./components/RunInference";
import { JobTracker } from "./components/JobTracker";
import { NodeRecord, NodesTable } from "./components/NodesTable";
import { BecomeNode } from "./components/BecomeNode";
import { ActivityFeed } from "./components/ActivityFeed";
import { MyJobs } from "./components/MyJobs";

type Tab = "infer" | "tracker" | "nodes" | "become" | "activity" | "myjobs" | "how";

export default function App() {
  const wallet = useWallet();
  const [tab, setTab] = useState<Tab>("infer");
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [nodes, setNodes] = useState<NodeRecord[]>([]);
  const [loadingNodes, setLoadingNodes] = useState(false);

  const loadNodes = useCallback(async () => {
    if (!isContractsDeployed) return;
    setLoadingNodes(true);
    try {
      const { registry } = getReadContracts();
      const nodeIds: bigint[] = await registry.getAllNodes();
      const records = await Promise.all(
        nodeIds.map(async (nodeId) => {
          const n = await registry.getNode(nodeId);
          return {
            nodeId: nodeId.toString(),
            owner: n.owner,
            endpoint: n.endpoint,
            model: n.model,
            stake: n.stake,
            active: n.active,
            activeJobs: Number(n.activeJobs),
            jobsCompleted: Number(n.jobsCompleted),
            timesSlashed: Number(n.timesSlashed),
            totalSlashed: n.totalSlashed
          } as NodeRecord;
        })
      );
      setNodes(records);
    } catch {
      // Ignore transient RPC read errors
    } finally {
      setLoadingNodes(false);
    }
  }, []);

  useEffect(() => {
    loadNodes();
    const timer = setInterval(loadNodes, 8000);
    return () => clearInterval(timer);
  }, [loadNodes]);

  const activeNodeCount = nodes.filter((n) => n.active).length;
  const registeredModels = useMemo(
    () =>
      Array.from(
        new Set(nodes.filter((node) => node.active).map((node) => node.model.trim()).filter(Boolean))
      ).sort((a, b) => a.localeCompare(b)),
    [nodes]
  );

  const openJobTracker = (jobId: string) => {
    setSelectedJobId(jobId);
    setTab("tracker");
  };

  const tabs: { id: Tab; label: string }[] = [
    { id: "infer", label: "Run Inference" },
    { id: "tracker", label: "Job Tracker" },
    { id: "nodes", label: `Nodes (${activeNodeCount})` },
    { id: "become", label: "Become a Node" },
    { id: "activity", label: "Activity Feed" },
    { id: "myjobs", label: "My Jobs" },
    { id: "how", label: "How It Works" }
  ];

  return (
    <div className="min-h-screen bg-zinc-900 text-zinc-100">
      {/* Header */}
      <header className="sticky top-0 z-30 border-b border-zinc-800 bg-zinc-900">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 py-3.5">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-red-500/30 bg-red-500/15 text-red-400">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-base font-bold tracking-tight text-white">DeCent</h1>
                <span className="rounded-full border border-red-500/30 bg-red-500/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-red-300">
                  {NETWORK_LABEL}
                </span>
              </div>
              <p className="text-[11px] text-zinc-400">
                Verifiable Decentralized AI Inference
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <div className="hidden items-center gap-1.5 rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-300 sm:flex">
              <Cpu className="h-3.5 w-3.5 text-red-400" />
              <span>{activeNodeCount} Active Nodes</span>
            </div>

            {wallet.account ? (
              <div className="flex items-center gap-2 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-1.5 text-xs">
                <span className="font-mono font-semibold text-red-300">{wallet.balance} AVAX</span>
                <span className="text-zinc-600">|</span>
                <span className="font-mono text-zinc-200">{shortAddr(wallet.account)}</span>
                {wallet.chainId !== CHAIN_ID && (
                  <button
                    onClick={wallet.connect}
                    className="ml-1 rounded bg-red-500 px-2 py-0.5 text-[10px] font-semibold text-zinc-950"
                  >
                    Switch Network
                  </button>
                )}
              </div>
            ) : (
              <button
                onClick={wallet.connect}
                disabled={wallet.connecting}
                className="inline-flex items-center gap-2 rounded-xl bg-red-500 px-4 py-2 text-xs font-semibold text-zinc-950 hover:bg-red-400 disabled:opacity-50"
              >
                <Wallet className="h-3.5 w-3.5" />
                {wallet.connecting ? "Connecting..." : "Connect Wallet"}
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-6 px-4 py-6">
        {!isContractsDeployed && (
          <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-xs text-red-200">
            Contracts are not deployed yet in{" "}
            <code className="font-mono">shared/deployments/{LOCAL_MODE ? "local" : "fuji"}.json</code>.
            Run <code className="font-mono">{LOCAL_MODE ? "npm run local:setup" : "npm run deploy:fuji"}</code> to deploy NodeRegistry and JobMarket.
          </div>
        )}

        {wallet.error && (
          <div className="rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-3 text-xs text-red-200">
            {wallet.error}
          </div>
        )}

        {/* Navigation Tabs */}
        <nav className="flex flex-wrap gap-2 border-b border-zinc-800 pb-3">
          {tabs.map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={`rounded-xl px-4 py-2 text-xs font-semibold transition ${
                tab === t.id
                  ? "bg-red-500 text-zinc-950"
                  : "border border-zinc-800 bg-zinc-800 text-zinc-300 hover:border-zinc-700 hover:text-white"
              }`}
            >
              {t.label}
            </button>
          ))}
        </nav>

        {/* Tab Content */}
        <div>
          {tab === "infer" && (
            <RunInference
              wallet={wallet}
              activeNodeCount={activeNodeCount}
              registeredModels={registeredModels}
              onJobCreated={openJobTracker}
            />
          )}
          {tab === "tracker" && (
            <JobTracker
              selectedJobId={selectedJobId}
              onSelectJobId={setSelectedJobId}
              wallet={wallet}
            />
          )}
          {tab === "nodes" && (
            <NodesTable nodes={nodes} loading={loadingNodes} onRefresh={loadNodes} />
          )}
          {tab === "become" && (
            <BecomeNode wallet={wallet} nodes={nodes} onUpdated={loadNodes} />
          )}
          {tab === "activity" && <ActivityFeed onOpenJob={openJobTracker} />}
          {tab === "myjobs" && (
            <MyJobs account={wallet.account} onOpenJob={openJobTracker} />
          )}
          {tab === "how" && <HowItWorks />}
        </div>
      </main>

      <footer className="mx-auto mt-12 max-w-6xl border-t border-zinc-700 px-4 py-6 text-center text-[11px] text-zinc-500">
        DeCent • {CHAIN_NAME} (Chain ID {CHAIN_ID}) •{" "}
        {isContractsDeployed ? (
          <>
            {EXPLORER_URL ? (
              <>
                <a
                  href={`${EXPLORER_URL}/address/${DEPLOYMENT.nodeRegistry}`}
                  target="_blank"
                  rel="noreferrer"
                  className="underline hover:text-zinc-300"
                >
                  NodeRegistry
                </a>{" "}
                •{" "}
                <a
                  href={`${EXPLORER_URL}/address/${DEPLOYMENT.jobMarket}`}
                  target="_blank"
                  rel="noreferrer"
                  className="underline hover:text-zinc-300"
                >
                  JobMarket
                </a>
              </>
            ) : (
              "Contracts deployed locally"
            )}
          </>
        ) : (
          "Pending deployment"
        )}
      </footer>
    </div>
  );
}
