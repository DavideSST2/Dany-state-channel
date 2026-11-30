/**
 * Gas evaluation suite: runs a series of 1D parameter sweeps (one knob varied at a time against a
 * fixed baseline) through both OFDSChannel and DanyChannel, and writes the results as CSV and
 * JSON under eval/results/ for external plotting.
 *
 * Usage: npx hardhat run eval/runSweeps.ts
 */
import * as fs from "fs";
import * as path from "path";
import { BenchmarkParams, buildScenario, DisputeSpec } from "./scenarioBuilder";
import { FaultType } from "../test/harness/scenario";
import { BenchmarkRow, measure, runProtocol, toCumulativeGas } from "./measure";
import { toCsv } from "./csv";
import { ChartSeries, ChartSpec, renderLineChartSVG } from "./chart";

const RESULTS_DIR = path.join(__dirname, "results");

const PROTOCOL_COLOR = { OFDS: "#2a78d6", Dany: "#eb6834" } as const;

/**
 * Groups rows by (protocol, disputeKind) into series -- color always encodes protocol identity;
 * a dashed line marks "grief" where a sweep has that second dimension, so a 4-series sweep never
 * needs a third hue.
 */
function buildGasChart(title: string, xLabel: string, rows: BenchmarkRow[], xOf: (row: BenchmarkRow) => number): ChartSpec {
  const groups = new Map<string, { protocol: "OFDS" | "Dany"; kind: string; points: { x: number; y: number | null }[] }>();
  for (const row of rows) {
    const key = `${row.protocol}|${row.disputeKind}`;
    if (!groups.has(key)) groups.set(key, { protocol: row.protocol, kind: row.disputeKind, points: [] });
    groups.get(key)!.points.push({ x: xOf(row), y: row.error ? null : Number(row.totalGasUsed) });
  }
  const series: ChartSeries[] = Array.from(groups.values())
    .sort((a, b) => (a.protocol === b.protocol ? a.kind.localeCompare(b.kind) : a.protocol === "OFDS" ? -1 : 1))
    .map((g) => ({
      label: g.kind ? `${g.protocol} (${g.kind})` : g.protocol,
      color: PROTOCOL_COLOR[g.protocol],
      dash: g.kind === "grief" ? "7,5" : undefined,
      points: g.points,
    }));
  return { title, xLabel, yLabel: "Total gas used", series };
}

const BASELINE: BenchmarkParams = {
  numParticipants: 4,
  viewSize: 5,
  numRounds: 5,
};

async function runSweep(
  name: string,
  values: { label: string; params: BenchmarkParams }[]
): Promise<BenchmarkRow[]> {
  const rows: BenchmarkRow[] = [];
  for (const { label, params } of values) {
    process.stdout.write(`  [${name}] ${label} ... `);
    const start = Date.now();
    const runRows = await measure(name, label, params);
    rows.push(...runRows);
    const failures = runRows.filter((r) => r.error);
    if (failures.length > 0) {
      console.log(`done with ${failures.length} failure(s) (${Date.now() - start}ms)`);
      for (const f of failures) console.log(`      ${f.protocol}: ${f.error}`);
    } else {
      console.log(`done (${Date.now() - start}ms)`);
    }
  }
  return rows;
}

function writeResults(
  name: string,
  rows: BenchmarkRow[],
  chart: { title: string; xLabel: string; xOf: (row: BenchmarkRow) => number }
): void {
  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  fs.writeFileSync(path.join(RESULTS_DIR, `${name}.csv`), toCsv(rows));
  fs.writeFileSync(path.join(RESULTS_DIR, `${name}.json`), JSON.stringify(rows, null, 2));
  const spec = buildGasChart(chart.title, chart.xLabel, rows, chart.xOf);
  fs.writeFileSync(path.join(RESULTS_DIR, `${name}.svg`), renderLineChartSVG(spec));
  console.log(`  wrote eval/results/${name}.csv, .json, and .svg (${rows.length} rows)\n`);
}

// --- Sweep 1: gas vs. number of participants (happy path, no disputes) ---
const PARTICIPANT_VALUES = [2, 3, 4, 5, 6, 8, 10, 15, 20];

// --- Sweep 2: gas vs. view size / messages per round (happy path, no disputes) ---
const VIEW_SIZE_VALUES = [0, 1, 2, 5, 10, 20, 50, 100, 200, 300];

// --- Sweep 3: gas vs. number of rounds (happy path, no disputes) ---
const NUM_ROUNDS_VALUES = [1, 2, 3, 5, 8, 12, 20];

// --- Sweep 4: gas vs. number of simultaneous disputers k (fixed N, fixed round, both fault kinds) ---
const DISPUTERS_N = 10;
const DISPUTERS_ROUND = 3;
const DISPUTERS_NUM_ROUNDS = 5;
const DISPUTERS_K_VALUES = [1, 2, 3, 4, 5, 6, 7, 8, 9]; // up to N-1, so at least one participant stays active

// --- Sweep 5: gas vs. when the dispute happens (round 1 / middle / final round t), both fault kinds ---
const TIMING_N = 6;
const TIMING_NUM_ROUNDS = 5;
const TIMING_ROUNDS: { label: string; round: number }[] = [
  { label: "round 1 (first)", round: 1 },
  { label: "round 3 (middle)", round: 3 },
  { label: "round 5 (final, t)", round: 5 },
];

// --- Sweeps 6-7: OFDS vs. Dany under different dispute frequencies, over the channel's full
// lifetime -- cumulative gas per view processed, not a single end total, so the shape of each
// cost curve (steady climb vs. flat-with-steps) is visible. Fixed: t=100, viewSize=10,
// participants=5. Run once per fault kind (grief, then crash) since the two behave very
// differently: a single griefer still leaves the other 4 free to close out cheaply via one
// reactive prove(), while a single crash prevents *anyone* reaching full agreement, forcing all 4
// remaining participants to independently dispute and the round to fall back to resolve().
// All dispute occurrences involve exactly 1 participant (count=1), placed at the end of each
// period (e.g. "every 20 windows" -> rounds 20, 40, 60, 80, 100).
const COMPARISON_PARTICIPANTS = 5;
const COMPARISON_VIEW_SIZE = 10;
const COMPARISON_ROUNDS = 100;

interface ComparisonConfig {
  label: string;
  protocol: "OFDS" | "Dany";
  color: string;
  disputes?: DisputeSpec[];
}

function everyNWindows(n: number, total: number, kind: FaultType): DisputeSpec[] {
  const disputes: DisputeSpec[] = [];
  for (let round = n; round <= total; round += n) disputes.push({ round, kind, count: 1 });
  return disputes;
}

// Dispute frequency is an ordered quantity (never -> every 100 -> ... -> every window), so the
// Dany variants get a sequential lightness ramp (light = infrequent, dark = frequent) on the same
// orange hue, rather than trying to stack 7 dash patterns on one color -- validated as an ordinal
// ramp: monotonic lightness by construction, lightest step clears the 2:1 ordinal contrast floor
// against the chart surface (2.32:1). OFDS keeps the one distinct categorical hue (blue), since
// it's a different protocol, not a point on this same ordered scale. Reused for both fault kinds:
// the two charts are never shown side by side, so the title/filename carries the distinction.
const DANY_FREQUENCY_RAMP = ["#f38d68", "#f07548", "#ee5c28", "#e04912", "#c03f10", "#a0340d", "#7f2a0a"];

const OFDS_MATCHED_COLOR = "#174a87";

function buildComparisonConfigs(kind: FaultType): ComparisonConfig[] {
  // Griefing never changes ODFS's submissions, so the fault-free ODFS run is already the matched
  // baseline for every grief frequency. A crashed participant, instead, also skips its ODFS
  // submission in that run, so for crash faults ODFS is re-run under exactly the same fault
  // schedule as each Dany series (matched comparison, reviewer request).
  const ofdsMatched: ComparisonConfig[] =
    kind === "crash"
      ? [100, 50, 20, 10, 5, 1].map((every) => ({
          label: every === 1 ? `OFDS (1 crash / window)` : `OFDS (1 crash / ${every} windows)`,
          protocol: "OFDS" as const,
          color: OFDS_MATCHED_COLOR,
          disputes: everyNWindows(every, COMPARISON_ROUNDS, kind),
        }))
      : [];
  return [
    { label: "OFDS", protocol: "OFDS", color: PROTOCOL_COLOR.OFDS },
    ...ofdsMatched,
    { label: "Dany (no disputes)", protocol: "Dany", color: DANY_FREQUENCY_RAMP[0] },
    {
      label: `Dany (1 ${kind} / 100 windows)`,
      protocol: "Dany",
      color: DANY_FREQUENCY_RAMP[1],
      disputes: everyNWindows(100, COMPARISON_ROUNDS, kind),
    },
    {
      label: `Dany (1 ${kind} / 50 windows)`,
      protocol: "Dany",
      color: DANY_FREQUENCY_RAMP[2],
      disputes: everyNWindows(50, COMPARISON_ROUNDS, kind),
    },
    {
      label: `Dany (1 ${kind} / 20 windows)`,
      protocol: "Dany",
      color: DANY_FREQUENCY_RAMP[3],
      disputes: everyNWindows(20, COMPARISON_ROUNDS, kind),
    },
    {
      label: `Dany (1 ${kind} / 10 windows)`,
      protocol: "Dany",
      color: DANY_FREQUENCY_RAMP[4],
      disputes: everyNWindows(10, COMPARISON_ROUNDS, kind),
    },
    {
      label: `Dany (1 ${kind} / 5 windows)`,
      protocol: "Dany",
      color: DANY_FREQUENCY_RAMP[5],
      disputes: everyNWindows(5, COMPARISON_ROUNDS, kind),
    },
    {
      label: `Dany (1 ${kind} / window)`,
      protocol: "Dany",
      color: DANY_FREQUENCY_RAMP[6],
      disputes: everyNWindows(1, COMPARISON_ROUNDS, kind),
    },
  ];
}

interface ComparisonRow {
  round: number;
  series: string;
  protocol: "OFDS" | "Dany";
  cumulativeGas: string;
  gasThisRound: string;
}

async function runComparisonSweep(kind: FaultType, fileBaseName: string): Promise<void> {
  const rows: ComparisonRow[] = [];
  const chartSeries: ChartSeries[] = [];

  for (const config of buildComparisonConfigs(kind)) {
    process.stdout.write(`  [comparison-${kind}] ${config.label} ... `);
    const start = Date.now();
    const scenario = buildScenario({
      numParticipants: COMPARISON_PARTICIPANTS,
      viewSize: COMPARISON_VIEW_SIZE,
      numRounds: COMPARISON_ROUNDS,
      disputes: config.disputes,
    });
    const outcome = await runProtocol(config.protocol, scenario);
    if ("error" in outcome) {
      console.log(`FAILED (${Date.now() - start}ms): ${outcome.error}`);
      chartSeries.push({ label: config.label, color: config.color, points: [] });
      continue;
    }
    const points = toCumulativeGas(outcome, COMPARISON_ROUNDS);
    for (const p of points) {
      rows.push({
        round: p.round,
        series: config.label,
        protocol: config.protocol,
        cumulativeGas: p.cumulativeGas.toString(),
        gasThisRound: p.gasThisRound.toString(),
      });
    }
    chartSeries.push({
      label: config.label,
      color: config.color,
      points: points.map((p) => ({ x: p.round, y: p.cumulativeGas })),
    });
    console.log(`done (${Date.now() - start}ms), final cumulative gas: ${points[points.length - 1].cumulativeGas}`);
  }

  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  fs.writeFileSync(path.join(RESULTS_DIR, `${fileBaseName}.csv`), toCsv(rows));
  fs.writeFileSync(path.join(RESULTS_DIR, `${fileBaseName}.json`), JSON.stringify(rows, null, 2));
  const spec: ChartSpec = {
    title: `Cumulative gas used vs. views processed, ${kind} failures (t=${COMPARISON_ROUNDS}, viewSize=${COMPARISON_VIEW_SIZE}, participants=${COMPARISON_PARTICIPANTS})`,
    xLabel: "Views processed",
    yLabel: "Cumulative gas used",
    series: chartSeries,
    xTicks: [1, 20, 40, 60, 80, 100],
    // Values span multiple orders of magnitude -- a linear axis would flatten the low-dispute
    // Dany lines to invisible against OFDS and the every-window case.
    yScale: "log",
  };
  fs.writeFileSync(path.join(RESULTS_DIR, `${fileBaseName}.svg`), renderLineChartSVG(spec));
  console.log(`  wrote eval/results/${fileBaseName}.csv, .json, and .svg (${rows.length} rows)\n`);
}

// --- Sweep 8: dispute-path capacity. For each view size, a single fault at a non-final run whose
// predecessor stayed off-chain (run 2 of t=3), so every dispute contribution must carry the
// predecessor certificate (openDisputeWithProof). Crash: n-1 contributions + resolve; grief: one
// contribution + prove. The quantity of interest is the largest single transaction (maxTxGas),
// which must stay below the per-transaction limit of 2^24 gas for the dispute path to execute.
const CAPACITY_N_VALUES = [5, 10];
const CAPACITY_VIEW_SIZES = [10, 25, 50, 100, 150, 200, 225, 250, 300, 400];

// --- Sweep 9: per-transaction gas log for a few reference scenarios (n=5, view size 10, t=3).
const PER_METHOD_SCENARIOS: { label: string; protocol: "OFDS" | "Dany"; disputes?: DisputeSpec[] }[] = [
  { label: "ODFS, no faults", protocol: "OFDS" },
  { label: "ODFS, 1 crash at run 2", protocol: "OFDS", disputes: [{ round: 2, kind: "crash", count: 1 }] },
  { label: "Dany, no disputes", protocol: "Dany" },
  { label: "Dany, 1 grief at run 2", protocol: "Dany", disputes: [{ round: 2, kind: "grief", count: 1 }] },
  { label: "Dany, 1 crash at run 2", protocol: "Dany", disputes: [{ round: 2, kind: "crash", count: 1 }] },
  { label: "Dany, 1 grief at run 1", protocol: "Dany", disputes: [{ round: 1, kind: "grief", count: 1 }] },
  { label: "Dany, 1 crash at run 1", protocol: "Dany", disputes: [{ round: 1, kind: "crash", count: 1 }] },
];

async function runPerMethodLog(): Promise<void> {
  const rows: { scenario: string; protocol: string; round: number; method: string; participantIndex: string; gasUsed: string }[] = [];
  for (const sc of PER_METHOD_SCENARIOS) {
    const scenario = buildScenario({ numParticipants: 5, viewSize: 10, numRounds: 3, disputes: sc.disputes });
    const out = await runProtocol(sc.protocol, scenario);
    if ("error" in out) {
      console.log(`  [per-method] ${sc.label}: FAILED ${out.error}`);
      continue;
    }
    for (const e of out.txLog) {
      rows.push({
        scenario: sc.label,
        protocol: sc.protocol,
        round: e.round,
        method: e.method,
        participantIndex: e.participantIndex === null ? "" : String(e.participantIndex),
        gasUsed: e.gasUsed.toString(),
      });
    }
    console.log(`  [per-method] ${sc.label}: ${out.txLog.length} txs, total ${out.totalGasUsed}`);
  }
  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  fs.writeFileSync(path.join(RESULTS_DIR, "per-method-gas.csv"), toCsv(rows));
  fs.writeFileSync(path.join(RESULTS_DIR, "per-method-gas.json"), JSON.stringify(rows, null, 2));
  console.log(`  wrote eval/results/per-method-gas.csv and .json (${rows.length} rows)
`);
}

async function main() {
  console.log(`Baseline: ${JSON.stringify(BASELINE)}\n`);

  console.log("Sweep 1/9: gas vs. number of participants");
  writeResults(
    "sweep-participants",
    await runSweep(
      "participants",
      PARTICIPANT_VALUES.map((n) => ({
        label: String(n),
        params: { ...BASELINE, numParticipants: n },
      }))
    ),
    { title: "Total gas used vs. number of participants", xLabel: "Number of participants", xOf: (r) => r.numParticipants }
  );

  console.log("Sweep 2/9: gas vs. view size (messages per round)");
  writeResults(
    "sweep-viewsize",
    await runSweep(
      "viewsize",
      VIEW_SIZE_VALUES.map((v) => ({
        label: String(v),
        params: { ...BASELINE, viewSize: v },
      }))
    ),
    { title: "Total gas used vs. view size (messages per round)", xLabel: "Messages per round", xOf: (r) => r.viewSize }
  );

  console.log("Sweep 3/9: gas vs. number of rounds (t)");
  writeResults(
    "sweep-numrounds",
    await runSweep(
      "numrounds",
      NUM_ROUNDS_VALUES.map((r) => ({
        label: String(r),
        params: { ...BASELINE, numRounds: r },
      }))
    ),
    { title: "Total gas used vs. number of rounds (t)", xLabel: "Number of rounds", xOf: (r) => r.numRounds }
  );

  console.log("Sweep 4/9: gas vs. number of simultaneous disputers (k of n)");
  const disputerRows: BenchmarkRow[] = [];
  for (const kind of ["crash", "grief"] as const) {
    disputerRows.push(
      ...(await runSweep(
        "disputers",
        DISPUTERS_K_VALUES.map((k) => {
          const disputes: DisputeSpec[] = [{ round: DISPUTERS_ROUND, kind, count: k }];
          return {
            label: `${kind} k=${k}`,
            params: {
              numParticipants: DISPUTERS_N,
              viewSize: BASELINE.viewSize,
              numRounds: DISPUTERS_NUM_ROUNDS,
              disputes,
            },
          };
        })
      ))
    );
  }
  writeResults("sweep-disputers-count", disputerRows, {
    title: "Total gas used vs. number of simultaneous disputers (k)",
    xLabel: "Simultaneous disputers (k)",
    xOf: (r) => r.disputeCount,
  });

  console.log("Sweep 5/9: gas vs. dispute timing (round 1 / middle / final)");
  const timingRows: BenchmarkRow[] = [];
  for (const kind of ["crash", "grief"] as const) {
    timingRows.push(
      ...(await runSweep(
        "timing",
        TIMING_ROUNDS.map(({ label, round }) => {
          const disputes: DisputeSpec[] = [{ round, kind, count: 1 }];
          return {
            label: `${kind} @ ${label}`,
            params: {
              numParticipants: TIMING_N,
              viewSize: BASELINE.viewSize,
              numRounds: TIMING_NUM_ROUNDS,
              disputes,
            },
          };
        })
      ))
    );
  }
  writeResults("sweep-dispute-timing", timingRows, {
    title: "Total gas used vs. dispute timing (round)",
    xLabel: "Round the dispute occurs at",
    xOf: (r) => r.disputeRound,
  });

  console.log("Sweep 6/9: OFDS vs. Dany under different dispute frequencies, griefing (cumulative, t=100)");
  await runComparisonSweep("grief", "sweep-comparison-grief");

  console.log("Sweep 7/9: OFDS vs. Dany under different dispute frequencies, crashes (cumulative, t=100)");
  await runComparisonSweep("crash", "sweep-comparison-crash");

  console.log("Sweep 8/9: dispute-path capacity (largest single transaction vs. view size)");
  const capacityRows: BenchmarkRow[] = [];
  for (const n of CAPACITY_N_VALUES) {
    for (const kind of ["crash", "grief"] as const) {
      capacityRows.push(
        ...(await runSweep(
          "capacity",
          CAPACITY_VIEW_SIZES.map((v) => ({
            label: `n=${n} ${kind} v=${v}`,
            params: { numParticipants: n, viewSize: v, numRounds: 3, disputes: [{ round: 2, kind, count: 1 }] },
          }))
        ))
      );
    }
  }
  writeResults("sweep-dispute-capacity", capacityRows, {
    title: "Total gas vs. view size, single dispute at run 2 of 3",
    xLabel: "Messages per run",
    xOf: (r) => r.viewSize,
  });

  console.log("Sweep 9/9: per-transaction gas log");
  await runPerMethodLog();

  console.log("All sweeps complete.");
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
