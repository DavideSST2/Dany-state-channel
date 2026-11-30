/**
 * A protocol-agnostic description of one simulated channel run: t rounds of sensor readings,
 * optional partial visibility (who observed which sensor this round), and an optional fault
 * schedule. The same Scenario is consumed by both runOFDSScenario and runDanyScenario so the two
 * protocols can be compared on identical inputs.
 */
export interface ReadingSpec {
  sensorIndex: number;
  value: bigint;
}

export type FaultType = "crash" | "grief";

export interface FaultSpec {
  participantIndex: number;
  type: FaultType;
}

export interface RoundSpec {
  readings: ReadingSpec[];
  /** Returns false if participantIndex did not observe sensorIndex's broadcast this round. Defaults to fully visible. */
  visibility?: (participantIndex: number, sensorIndex: number) => boolean;
  faults?: FaultSpec[];
}

export interface Scenario {
  numSensors: number;
  numParticipants: number;
  s0: bigint;
  rounds: RoundSpec[]; // rounds[k] describes round k+1; t = rounds.length
}

/**
 * Device-local sequence number of the k-th reading of run i. Unique per (device, run, position),
 * so repeated measurements with equal payloads remain distinct messages.
 */
export function readingSequence(i: number, k: number): bigint {
  return BigInt(i) * 1_000_000n + BigInt(k);
}

export function isVisible(round: RoundSpec, participantIndex: number, sensorIndex: number): boolean {
  return round.visibility ? round.visibility(participantIndex, sensorIndex) : true;
}

export function faultOf(round: RoundSpec, participantIndex: number): FaultType | undefined {
  return round.faults?.find((f) => f.participantIndex === participantIndex)?.type;
}

export type TxMethod =
  | "submitView"
  | "finalize"
  | "openDispute"
  | "openDisputeWithProof"
  | "prove"
  | "resolve";

export interface TxLogEntry {
  round: number;
  method: TxMethod;
  participantIndex: number | null; // null = a call not attributed to any protocol participant
  // (e.g. OFDS's finalize(), which the protocol has nobody own). Dany's resolve() is always
  // attributed to an active participant: Dany's RESOLUTION phase has every process attempt it
  // itself, rather than delegating to an outside "keeper".
  gasUsed: bigint;
}

export interface RunReport {
  finalState: bigint;
  perRoundState: bigint[]; // perRoundState[i-1] = decided state after round i (only when decided on-chain)
  txLog: TxLogEntry[];
  totalGasUsed: bigint;
}
