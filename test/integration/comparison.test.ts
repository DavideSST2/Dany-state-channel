import { expect } from "chai";
import { runOFDSScenario } from "../harness/runOFDS";
import { runDanyScenario } from "../harness/runDany";
import { Scenario } from "../harness/scenario";

describe("OFDS vs Dany: identical scenario, both constructions", () => {
  it("agree on the final application state for a fault-free run", async () => {
    const scenario: Scenario = {
      numSensors: 3,
      numParticipants: 3,
      s0: 0n,
      rounds: [
        { readings: [{ sensorIndex: 0, value: 5n }, { sensorIndex: 1, value: 3n }] },
        { readings: [{ sensorIndex: 1, value: 2n }, { sensorIndex: 2, value: 7n }] },
        { readings: [{ sensorIndex: 0, value: 1n }, { sensorIndex: 2, value: 4n }] },
      ],
    };

    const ofds = await runOFDSScenario(scenario);
    const dany = await runDanyScenario(scenario);

    expect(ofds.finalState).to.equal(dany.finalState);
    expect(ofds.finalState).to.equal(22n);
  });

  it("agree on the final state even when a participant crashes for one round", async () => {
    const scenario: Scenario = {
      numSensors: 2,
      numParticipants: 3,
      s0: 0n,
      rounds: [
        { readings: [{ sensorIndex: 0, value: 5n }, { sensorIndex: 1, value: 5n }] },
        {
          readings: [{ sensorIndex: 0, value: 10n }, { sensorIndex: 1, value: 20n }],
          faults: [{ participantIndex: 2, type: "crash" }],
        },
        { readings: [{ sensorIndex: 0, value: 1n }] },
      ],
    };

    const ofds = await runOFDSScenario(scenario);
    const dany = await runDanyScenario(scenario);

    expect(ofds.finalState).to.equal(dany.finalState);
    expect(ofds.finalState).to.equal(41n);
  });

  it("Dany requires far fewer on-chain transactions and less gas than OFDS on a fault-free multi-round run", async () => {
    const rounds = Array.from({ length: 5 }, (_, k) => ({
      readings: [
        { sensorIndex: 0, value: BigInt(k + 1) },
        { sensorIndex: 1, value: BigInt(2 * (k + 1)) },
      ],
    }));
    const scenario: Scenario = { numSensors: 2, numParticipants: 4, s0: 0n, rounds };

    const ofds = await runOFDSScenario(scenario);
    const dany = await runDanyScenario(scenario);

    expect(ofds.finalState).to.equal(dany.finalState);

    // OFDS: every participant submits every round, unconditionally (4 participants x 5 rounds
    // submitViews, plus 5 finalize calls).
    expect(ofds.txLog.length).to.equal(4 * 5 + 5);

    // Dany: fully synchronized run touches the chain exactly once, for the closing round.
    expect(dany.txLog.length).to.equal(1);

    expect(dany.totalGasUsed).to.be.lessThan(ofds.totalGasUsed);

    // eslint-disable-next-line no-console
    console.log(
      `      gas: OFDS=${ofds.totalGasUsed} (${ofds.txLog.length} txs) vs Dany=${dany.totalGasUsed} (${dany.txLog.length} txs)`
    );
  });
});
