import { FaultSpec, FaultType, ReadingSpec, RoundSpec, Scenario } from "../test/harness/scenario";

/** One round's worth of injected fault(s): `count` participants exhibit `kind` simultaneously. */
export interface DisputeSpec {
  round: number; // 1-indexed round at which the fault(s) occur
  kind: FaultType; // "crash" | "grief"
  count: number; // how many participants (k) exhibit this fault simultaneously
}

export interface BenchmarkParams {
  numParticipants: number;
  viewSize: number; // number of sensor readings per round (== numSensors, one reading each)
  numRounds: number; // t
  disputes?: DisputeSpec[]; // zero or more rounds with injected faults; omit for the happy path
}

/**
 * Builds a Scenario (the same format the correctness test suite's harness consumes) from a small
 * set of benchmark knobs, so the evaluation suite exercises the exact same off-chain simulation
 * code as the correctness tests rather than a parallel implementation.
 */
export function buildScenario(params: BenchmarkParams): Scenario {
  if (!Number.isInteger(params.numParticipants) || params.numParticipants < 1) {
    throw new Error(`numParticipants must be a positive integer, got ${params.numParticipants}`);
  }
  if (!Number.isInteger(params.viewSize) || params.viewSize < 0) {
    throw new Error(`viewSize must be a non-negative integer, got ${params.viewSize}`);
  }
  if (!Number.isInteger(params.numRounds) || params.numRounds < 1) {
    throw new Error(`numRounds must be a positive integer, got ${params.numRounds}`);
  }
  for (const d of params.disputes ?? []) {
    if (!Number.isInteger(d.round) || d.round < 1 || d.round > params.numRounds) {
      throw new Error(`dispute round ${d.round} out of range [1, ${params.numRounds}]`);
    }
    if (!Number.isInteger(d.count) || d.count < 1 || d.count > params.numParticipants) {
      throw new Error(`dispute count ${d.count} out of range [1, ${params.numParticipants}]`);
    }
  }
  const roundsWithDisputes = new Set((params.disputes ?? []).map((d) => d.round));
  if (roundsWithDisputes.size !== (params.disputes ?? []).length) {
    throw new Error("at most one DisputeSpec per round is supported");
  }

  const readings: ReadingSpec[] = Array.from({ length: params.viewSize }, (_, idx) => ({
    sensorIndex: idx,
    value: BigInt(idx + 1),
  }));

  const rounds: RoundSpec[] = [];
  for (let r = 1; r <= params.numRounds; r++) {
    const spec = params.disputes?.find((d) => d.round === r);
    const faults: FaultSpec[] | undefined = spec
      ? Array.from({ length: spec.count }, (_, k) => ({ participantIndex: k, type: spec.kind }))
      : undefined;
    rounds.push({ readings, faults });
  }

  return {
    // WindowedChannel requires a non-empty sensor set even when a round's view is empty
    // (viewSize = 0), so at least one sensor always exists even though it contributes nothing.
    numSensors: Math.max(params.viewSize, 1),
    numParticipants: params.numParticipants,
    s0: 0n,
    rounds,
  };
}
