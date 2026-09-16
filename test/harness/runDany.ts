import { deployDany } from "../support/fixtures";
import { advanceTo } from "../support/timeHelpers";
import { hashState, hashView, signPP, signSensorMessage } from "../support/crypto";
import { AgreementProofStruct, ProofOfParticipationStruct, SensorMessageStruct } from "../support/types";
import { Scenario, RunReport, TxLogEntry, isVisible, faultOf } from "./scenario";

function dedupeKey(m: SensorMessageStruct): string {
  return `${m.sensor}-${m.value}-${m.timestamp}`;
}

function mergeMessages(base: SensorMessageStruct[], extra: SensorMessageStruct[]): SensorMessageStruct[] {
  const seen = new Set(base.map(dedupeKey));
  const out = [...base];
  for (const m of extra) {
    const k = dedupeKey(m);
    if (!seen.has(k)) {
      seen.add(k);
      out.push(m);
    }
  }
  return out;
}

/**
 * Drives a DanyChannel through a Scenario, faithfully replaying the four-phase per-round Dany
 * protocol for every simulated participant: view exchange, proof-of-agreement construction,
 * finalisation (optimistic continuation, reactive proving on a griefed dispute, or opening an
 * on-chain dispute when agreement fails, e.g. because a participant crashed), and resolution
 * (called by an active participant, not a separate "keeper" role -- the protocol has every process
 * run this phase itself).
 *
 * This is a single-threaded simulation, so instead of each participant independently "waiting"
 * and "monitoring", the round is processed in the same explicit phases the pseudocode describes,
 * applied across all participants at once.
 */
export async function runDanyScenario(scenario: Scenario): Promise<RunReport> {
  const t = scenario.rounds.length;
  const n = scenario.numParticipants;
  const { channel, sensors, participants } = await deployDany({
    numSensors: scenario.numSensors,
    numParticipants: n,
    t,
    s0: scenario.s0,
  });
  const addr = await channel.getAddress();
  const txLog: TxLogEntry[] = [];
  const perRoundState: bigint[] = [];

  const s: bigint[] = Array(n).fill(scenario.s0); // s_{i-1,p}
  const proof: (AgreementProofStruct | null)[] = Array(n).fill(null); // proof_{i-1,p}
  const lastCompleted: number[] = Array(n).fill(0);

  for (let idx = 0; idx < t; idx++) {
    const i = idx + 1;
    const round = scenario.rounds[idx];
    const active = Array.from({ length: n }, (_, p) => p).filter((p) => faultOf(round, p) !== "crash");
    if (active.length === 0) {
      // With nobody active, no view exchange, PP round, or dispute can happen at all -- dispute[i]
      // never becomes true, so nothing would ever trigger resolve() either, and the round would
      // silently stay undecided forever (corrupting every later round's catch-up read of
      // getState(i-1)). This violates the protocol's baseline liveness assumption of at least one
      // active participant per round, so fail loudly here instead of masking it.
      throw new Error(
        `round ${i}: every participant crashed simultaneously -- nobody remains to submit a ` +
          `view, open a dispute, or resolve it`
      );
    }

    const windowStart = Number(await channel.collectionWindowStart(i));
    await advanceTo(windowStart);
    const ts = BigInt(windowStart + 5);

    // catch up any participant that missed round i-1 (e.g. it crashed then) to the on-chain state
    for (const p of active) {
      if (lastCompleted[p] < i - 1) {
        s[p] = await channel.getState(i - 1);
        proof[p] = null;
        lastCompleted[p] = i - 1;
      }
    }

    // --- DATA COLLECTION (per participant, filtered by this round's visibility) ---
    const observed: SensorMessageStruct[][] = [];
    for (const p of active) {
      const msgs = await Promise.all(
        round.readings
          .filter((r) => isVisible(round, p, r.sensorIndex))
          .map((r) => signSensorMessage(sensors[r.sensorIndex], addr, r.value, ts))
      );
      observed[p] = msgs;
    }

    // --- VIEW EXCHANGE (full gossip among active participants; a crashed one contributes nothing) ---
    const wBar: SensorMessageStruct[][] = [];
    for (const p of active) {
      let merged = observed[p];
      for (const q of active) {
        if (q === p) continue;
        merged = mergeMessages(merged, observed[q]);
      }
      wBar[p] = merged;
    }

    // --- PROOF-OF-AGREEMENT CONSTRUCTION ---
    const newState: Record<number, bigint> = {};
    const myPP: Record<number, ProofOfParticipationStruct> = {};
    for (const p of active) {
      newState[p] = s[p] + wBar[p].reduce((sum, m) => sum + m.value, 0n);
      const viewHash = hashView(wBar[p]);
      const stateHash = hashState(newState[p]);
      myPP[p] = {
        participant: participants[p].address,
        round: BigInt(i),
        viewHash,
        stateHash,
        signature: await signPP(participants[p], addr, BigInt(i), viewHash, stateHash),
      };
    }
    const ppSet: Record<number, ProofOfParticipationStruct[]> = {};
    for (const p of active) {
      ppSet[p] = [myPP[p]];
      for (const q of active) {
        if (q === p) continue;
        if (myPP[q].viewHash === myPP[p].viewHash && myPP[q].stateHash === myPP[p].stateHash) {
          ppSet[p].push(myPP[q]);
        }
      }
    }

    // --- FINALISATION: classify participants ---
    const optimistic = active.filter((p) => ppSet[p].length === n);
    const disputers = active.filter((p) => ppSet[p].length !== n);
    const griefers = optimistic.filter((p) => faultOf(round, p) === "grief");

    // dispute phase: genuine disagreement, and/or griefing despite full agreement
    if (disputers.length > 0 || griefers.length > 0) {
      const disputeStart = Number(await channel.disputeWindowStart(i));
      await advanceTo(disputeStart);

      for (const p of [...disputers, ...griefers]) {
        const decidedPrev = i === 1 ? true : await channel.decided(i - 1);
        let tx;
        if (i === 1 || decidedPrev) {
          tx = await channel.connect(participants[p]).openDispute(wBar[p], i);
          const receipt = await tx.wait();
          txLog.push({ round: i, method: "openDispute", participantIndex: p, gasUsed: receipt!.gasUsed });
        } else {
          const prevProof = proof[p];
          if (!prevProof) throw new Error(`participant ${p} has no previous proof to open a dispute at round ${i}`);
          tx = await channel.connect(participants[p]).openDisputeWithProof(wBar[p], prevProof, i);
          const receipt = await tx.wait();
          txLog.push({
            round: i,
            method: "openDisputeWithProof",
            participantIndex: p,
            gasUsed: receipt!.gasUsed,
          });
        }
      }
    }

    const disputeHappened = await channel.disputeOpened(i);

    // reactive/closing proof phase
    const honestOptimistic = optimistic.filter((p) => faultOf(round, p) !== "grief");
    const shouldProve = i === t || disputeHappened;
    if (shouldProve && honestOptimistic.length > 0) {
      const p = honestOptimistic[0];
      const proofWindowStart = Number(await channel.proofWindowStart(i));
      await advanceTo(proofWindowStart);
      const agreementProof: AgreementProofStruct = { state: newState[p], ppSet: ppSet[p] };
      const tx = await channel.connect(participants[p]).prove(agreementProof, i);
      const receipt = await tx.wait();
      txLog.push({ round: i, method: "prove", participantIndex: p, gasUsed: receipt!.gasUsed });
    }

    // --- RESOLUTION (runs, per process, whenever a dispute was opened) ---
    // Fall back to resolve() only when a dispute was actually opened and nobody could react with a
    // full proof (e.g. a crash made unanimity impossible). If there was no dispute at all (the
    // ordinary i < t optimistic case), the round must stay entirely off-chain: decided[i] simply
    // remains false and execution continues to round i+1, per the protocol. The pseudocode has
    // every process attempt this call itself once undecided past ProofWindow(i); simulating that
    // literally would just mean every later caller's tx reverts on "round already decided", so one
    // active participant (not an outside "keeper") makes the one call that actually lands.
    if (disputeHappened && !(await channel.decided(i))) {
      const proofWindowEnd = Number(await channel.proofWindowEnd(i));
      await advanceTo(proofWindowEnd + 1);
      const resolver = active[0];
      const tx = await channel.connect(participants[resolver]).resolve(i);
      const receipt = await tx.wait();
      txLog.push({ round: i, method: "resolve", participantIndex: resolver, gasUsed: receipt!.gasUsed });
    }

    // --- bookkeeping for the next round ---
    // Mirrors the RESOLUTION phase's own check: if a dispute happened, every active participant
    // reconciles its locally-computed state against whatever actually got decided on-chain,
    // instead of optimistic/griefing participants unconditionally trusting their own computation.
    if (disputeHappened) {
      const [hasCertificate, certificateState] = await channel.certificateOf(i);
      for (const p of active) {
        if (hasCertificate && certificateState === newState[p]) {
          s[p] = newState[p];
          proof[p] = { state: newState[p], ppSet: ppSet[p] };
        } else {
          s[p] = await channel.getState(i);
          proof[p] = null;
        }
        lastCompleted[p] = i;
      }
    } else {
      for (const p of active) {
        s[p] = newState[p];
        proof[p] = { state: newState[p], ppSet: ppSet[p] };
        lastCompleted[p] = i;
      }
    }

    const isDecided = await channel.decided(i);
    perRoundState.push(isDecided ? await channel.getState(i) : newState[active[0]]);
  }

  const totalGasUsed = txLog.reduce((sum, e) => sum + e.gasUsed, 0n);
  return { finalState: perRoundState[perRoundState.length - 1], perRoundState, txLog, totalGasUsed };
}
