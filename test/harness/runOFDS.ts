import { deployOFDS } from "../support/fixtures";
import { advanceTo } from "../support/timeHelpers";
import { canonical, signSensorMessage } from "../support/crypto";
import { Scenario, RunReport, TxLogEntry, isVisible, faultOf, readingSequence } from "./scenario";

/**
 * Drives an OFDSChannel through a Scenario: every non-crashed participant submits whatever
 * readings it could see this round, then anyone finalizes once the round is closed. There is no
 * off-chain coordination and no notion of "grief" in OFDS -- every round always requires exactly
 * one submitView per active participant plus one finalize call.
 */
export async function runOFDSScenario(scenario: Scenario): Promise<RunReport> {
  const t = scenario.rounds.length;
  const { channel, sensors, participants } = await deployOFDS({
    numSensors: scenario.numSensors,
    numParticipants: scenario.numParticipants,
    t,
    s0: scenario.s0,
  });
  const txLog: TxLogEntry[] = [];
  const perRoundState: bigint[] = [];

  for (let idx = 0; idx < t; idx++) {
    const i = idx + 1;
    const round = scenario.rounds[idx];
    const windowStart = Number(await channel.collectionWindowStart(i));
    await advanceTo(windowStart);
    const ts = BigInt(windowStart + 5);

    const signed = await Promise.all(
      round.readings.map((r, k) => signSensorMessage(sensors[r.sensorIndex], r.value, ts, readingSequence(i, k)))
    );
    // Correct processes submit when SubmissionWindow(i) opens.
    await advanceTo(Number(await channel.submissionWindowStart(i)));
    for (let p = 0; p < scenario.numParticipants; p++) {
      if (faultOf(round, p) === "crash") continue;
      const observed = canonical(signed.filter((_, k) => isVisible(round, p, round.readings[k].sensorIndex)));
      if (observed.length === 0) continue;
      const tx = await channel.connect(participants[p]).submitView(observed, i);
      const receipt = await tx.wait();
      txLog.push({ round: i, method: "submitView", participantIndex: p, gasUsed: receipt!.gasUsed });
    }

    const deadline = Number(await channel.submissionDeadline(i));
    await advanceTo(deadline);
    const tx = await channel.finalize(i);
    const receipt = await tx.wait();
    txLog.push({ round: i, method: "finalize", participantIndex: null, gasUsed: receipt!.gasUsed });
    perRoundState.push(await channel.getState(i));
  }

  const totalGasUsed = txLog.reduce((sum, e) => sum + e.gasUsed, 0n);
  return { finalState: perRoundState[perRoundState.length - 1], perRoundState, txLog, totalGasUsed };
}
