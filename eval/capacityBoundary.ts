/**
 * Exact dispute-path capacity: for each configuration, binary-searches the largest view size whose
 * execution succeeds, i.e. whose every transaction stays within the per-transaction gas limit
 * (2^24, see hardhat.config.ts). Same scenario as Sweep 8 in runSweeps.ts: a single fault at run 2
 * of t=3, whose predecessor stayed off-chain, so every dispute contribution carries the predecessor
 * certificate.
 *
 * Usage: npx hardhat run eval/capacityBoundary.ts
 */
import * as fs from "fs";
import * as path from "path";
import { buildScenario } from "./scenarioBuilder";
import { runProtocol } from "./measure";
import { FaultType, RunReport } from "../test/harness/scenario";
import { toCsv } from "./csv";

const RESULTS_DIR = path.join(__dirname, "results");
const LOW = 200; // known to succeed in Sweep 8
const HIGH = 225; // known to fail in Sweep 8

interface Config {
  protocol: "OFDS" | "Dany";
  n: number;
  kind: FaultType;
}

const CONFIGS: Config[] = [];
for (const protocol of ["Dany", "OFDS"] as const)
  for (const n of [5, 10])
    for (const kind of ["crash", "grief"] as const) CONFIGS.push({ protocol, n, kind });

async function run(c: Config, v: number): Promise<RunReport | { error: string }> {
  const scenario = buildScenario({ numParticipants: c.n, viewSize: v, numRounds: 3, disputes: [{ round: 2, kind: c.kind, count: 1 }] });
  return runProtocol(c.protocol, scenario);
}

function largest(r: RunReport): { gas: bigint; method: string } {
  let best = { gas: 0n, method: "" };
  for (const e of r.txLog) if (e.gasUsed > best.gas) best = { gas: e.gasUsed, method: e.method };
  return best;
}

async function main() {
  const rows: Record<string, string | number>[] = [];
  for (const c of CONFIGS) {
    let lo = LOW;
    let hi = HIGH;
    const atLow = await run(c, lo);
    const atHigh = await run(c, hi);
    if ("error" in atLow || !("error" in atHigh)) throw new Error(`bracket [${lo}, ${hi}] invalid for ${JSON.stringify(c)}`);
    let best = atLow as RunReport;
    while (hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2);
      const out = await run(c, mid);
      if ("error" in out) hi = mid;
      else {
        lo = mid;
        best = out;
      }
    }
    const tx = largest(best);
    const row = {
      protocol: c.protocol,
      numParticipants: c.n,
      faultKind: c.kind,
      maxViewSize: lo,
      firstFailingViewSize: hi,
      largestTxGasAtMax: tx.gas.toString(),
      largestTxMethod: tx.method,
    };
    rows.push(row);
    console.log(JSON.stringify(row));
  }
  fs.writeFileSync(path.join(RESULTS_DIR, "dispute-capacity-boundary.csv"), toCsv(rows));
  console.log("wrote eval/results/dispute-capacity-boundary.csv");
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
