import { reset } from "@nomicfoundation/hardhat-network-helpers";
import { runOFDSScenario } from "../test/harness/runOFDS";
import { runDanyScenario } from "../test/harness/runDany";
import { RunReport, Scenario, TxMethod } from "../test/harness/scenario";
import { BenchmarkParams, buildScenario, DisputeSpec } from "./scenarioBuilder";

const METHODS: TxMethod[] = ["submitView", "finalize", "openDispute", "openDisputeWithProof", "prove", "resolve"];

function gasByMethod(report: RunReport): Record<TxMethod, bigint> {
  const totals = Object.fromEntries(METHODS.map((m) => [m, 0n])) as Record<TxMethod, bigint>;
  for (const entry of report.txLog) {
    totals[entry.method] += entry.gasUsed;
  }
  return totals;
}

function maxTx(report: RunReport): { maxTxGas: string; maxTxMethod: string } {
  let best: { gas: bigint; method: string } = { gas: 0n, method: "" };
  for (const e of report.txLog) if (e.gasUsed > best.gas) best = { gas: e.gasUsed, method: e.method };
  return { maxTxGas: best.gas.toString(), maxTxMethod: best.method };
}

export interface BenchmarkRow {
  sweep: string;
  paramLabel: string; // human-readable value of the swept parameter (x-axis label for a graph)
  protocol: "OFDS" | "Dany";
  numParticipants: number;
  viewSize: number;
  numRounds: number;
  disputeKind: string; // "" | "crash" | "grief"
  disputeCount: number; // 0 if no dispute this run
  disputeRound: number; // 0 if no dispute this run
  // Populated when the run itself failed (e.g. a transaction exceeded the block gas limit) --
  // itself a meaningful data point (a scalability wall), not something to hide by crashing the
  // whole sweep. All gas fields are "" when this is set.
  error: string;
  totalGasUsed: string; // bigint serialized as a decimal string (CSV/JSON-safe)
  txCount: number;
  gas_submitView: string;
  gas_finalize: string;
  gas_openDispute: string;
  gas_openDisputeWithProof: string;
  gas_prove: string;
  gas_resolve: string;
  // Largest single transaction in the run, and its method: the quantity that must stay below the
  // per-transaction gas limit (2^24 under EIP-7825) for the run to be executable at all.
  maxTxGas: string;
  maxTxMethod: string;
}

function describeDispute(disputes?: DisputeSpec[]): { kind: string; count: number; round: number } {
  if (!disputes || disputes.length === 0) return { kind: "", count: 0, round: 0 };
  if (disputes.length > 1) {
    throw new Error("describeDispute only supports benchmark scenarios with a single DisputeSpec");
  }
  return { kind: disputes[0].kind, count: disputes[0].count, round: disputes[0].round };
}

function toRow(
  sweep: string,
  paramLabel: string,
  params: BenchmarkParams,
  protocol: "OFDS" | "Dany",
  outcome: RunReport | { error: string }
): BenchmarkRow {
  const dispute = describeDispute(params.disputes);
  const base = {
    sweep,
    paramLabel,
    protocol,
    numParticipants: params.numParticipants,
    viewSize: params.viewSize,
    numRounds: params.numRounds,
    disputeKind: dispute.kind,
    disputeCount: dispute.count,
    disputeRound: dispute.round,
  };
  if ("error" in outcome) {
    return {
      ...base,
      error: outcome.error,
      totalGasUsed: "",
      txCount: 0,
      gas_submitView: "",
      gas_finalize: "",
      gas_openDispute: "",
      gas_openDisputeWithProof: "",
      gas_prove: "",
      gas_resolve: "",
      maxTxGas: "",
      maxTxMethod: "",
    };
  }
  const gas = gasByMethod(outcome);
  return {
    ...base,
    error: "",
    totalGasUsed: outcome.totalGasUsed.toString(),
    txCount: outcome.txLog.length,
    gas_submitView: gas.submitView.toString(),
    gas_finalize: gas.finalize.toString(),
    gas_openDispute: gas.openDispute.toString(),
    gas_openDisputeWithProof: gas.openDisputeWithProof.toString(),
    gas_prove: gas.prove.toString(),
    gas_resolve: gas.resolve.toString(),
    ...maxTx(outcome),
  };
}

/** Exported for reuse by other eval scripts that need a raw RunReport (not a BenchmarkRow). */
export async function runProtocol(
  protocol: "OFDS" | "Dany",
  scenario: Scenario
): Promise<RunReport | { error: string }> {
  try {
    // Hardhat re-derives the same fixed initial timestamp on every reset() within a single
    // process (verified empirically -- it is not based on wall-clock time at the call site), so
    // resetting before each run makes every deployment's genesisTime, and hence every sensor
    // message's timestamp, byte-for-byte identical across sweep points. Without this, the network
    // clock only ever advances across successive measure() calls, so otherwise-identical runs
    // embed different absolute timestamps in their calldata, and since calldata gas depends on
    // the number of zero/non-zero bytes in the encoding (EIP-2028), that alone shifts gasUsed by
    // a small, non-monotonic amount unrelated to the parameter actually being swept.
    await reset();
    return protocol === "OFDS" ? await runOFDSScenario(scenario) : await runDanyScenario(scenario);
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Runs both protocols against the same generated scenario and returns one CSV row per protocol.
 * A run that fails (e.g. a transaction exceeds the block gas limit) does not throw -- it produces
 * a row with `error` set instead, so one bad data point doesn't abort the whole sweep.
 */
export async function measure(sweep: string, paramLabel: string, params: BenchmarkParams): Promise<BenchmarkRow[]> {
  const scenario = buildScenario(params);
  const ofds = await runProtocol("OFDS", scenario);
  const dany = await runProtocol("Dany", scenario);
  return [toRow(sweep, paramLabel, params, "OFDS", ofds), toRow(sweep, paramLabel, params, "Dany", dany)];
}

export interface CumulativeGasPoint {
  round: number;
  gasThisRound: number;
  cumulativeGas: number;
}

/** Turns a RunReport's per-transaction log into a per-round running total, one point per round
 *  from 1 to numRounds (a round with no on-chain transactions simply contributes 0). */
export function toCumulativeGas(report: RunReport, numRounds: number): CumulativeGasPoint[] {
  const gasByRound = new Array(numRounds + 1).fill(0);
  for (const entry of report.txLog) {
    gasByRound[entry.round] += Number(entry.gasUsed);
  }
  const points: CumulativeGasPoint[] = [];
  let running = 0;
  for (let round = 1; round <= numRounds; round++) {
    running += gasByRound[round];
    points.push({ round, gasThisRound: gasByRound[round], cumulativeGas: running });
  }
  return points;
}
