import { Cpu, FileCheck2, Lock, Scale, ShieldAlert } from "lucide-react";

const STEPS = [
  {
    icon: Lock,
    title: "1. Hash & Escrow",
    desc: "User hashes the prompt locally and locks AVAX payment in JobMarket."
  },
  {
    icon: Cpu,
    title: "2. Redundant Assignment",
    desc: "Contract assigns 2 staked GPU nodes pseudo-randomly from NodeRegistry."
  },
  {
    icon: FileCheck2,
    title: "3. Deterministic Inference",
    desc: "Workers verify the prompt hash, run Ollama (seed=42, temp=0), and submit output hashes."
  },
  {
    icon: Scale,
    title: "4. Consensus or Dispute",
    desc: "Matching hashes pay both nodes immediately. A mismatch dispatches a 3rd tiebreaker."
  },
  {
    icon: ShieldAlert,
    title: "5. Slash & Verify",
    desc: "Dishonest node loses 50% stake to the honest 2-of-3 majority. Browser verifies hashes."
  }
];

import { CHAIN_NAME } from "../config";

export function HowItWorks() {
  return (
    <section className="rounded-2xl border border-zinc-800/80 bg-zinc-800 p-5 ">
      <div className="mb-4 flex items-center justify-between">
        <div>
          <h2 className="text-sm font-semibold uppercase tracking-wider text-red-400">
            How VeriCompute Works
          </h2>
          <p className="text-xs text-zinc-400">
            Trustless AI inference verified on {CHAIN_NAME} via economic stake & redundant consensus
          </p>
        </div>
        <span className="hidden rounded-full border border-red-500/30 bg-red-500/10 px-2.5 py-0.5 text-[11px] font-medium text-red-300 sm:inline-block">
          2-of-3 Majority Consensus
        </span>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
        {STEPS.map((step, i) => {
          const Icon = step.icon;
          return (
            <div
              key={step.title}
              className="relative flex flex-col gap-2 rounded-xl border border-zinc-800 bg-zinc-900 p-3.5 transition hover:border-red-500/40"
            >
              <div className="flex items-center justify-between">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-red-500/15 text-red-400">
                  <Icon className="h-4 w-4" />
                </div>
                {i < STEPS.length - 1 && (
                  <span className="hidden text-xs text-zinc-600 lg:inline">→</span>
                )}
              </div>
              <h3 className="text-xs font-semibold text-zinc-100">{step.title}</h3>
              <p className="text-[11px] leading-relaxed text-zinc-400">{step.desc}</p>
            </div>
          );
        })}
      </div>
    </section>
  );
}
