import { expect } from "chai";
import { runDanyScenario } from "../harness/runDany";
import { Scenario } from "../harness/scenario";

describe("Dany protocol simulation", () => {
  it("happy path: fully synchronized honest run touches the chain exactly once (the closing prove)", async () => {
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

    const report = await runDanyScenario(scenario);

    expect(report.finalState).to.equal(22n); // 5+3+2+7+1+4
    expect(report.txLog).to.have.length(1);
    expect(report.txLog[0].method).to.equal("prove");
    expect(report.txLog[0].round).to.equal(3);
  });

  it("happy path still reaches full agreement when participants see disjoint but overlapping sensor subsets", async () => {
    const scenario: Scenario = {
      numSensors: 2,
      numParticipants: 3,
      s0: 10n,
      rounds: [
        {
          readings: [{ sensorIndex: 0, value: 6n }, { sensorIndex: 1, value: 9n }],
          // participant 0 only hears sensor 0, participant 1 only hears sensor 1, participant 2 hears both
          visibility: (p, sensor) => (p === 0 ? sensor === 0 : p === 1 ? sensor === 1 : true),
        },
      ],
    };

    const report = await runDanyScenario(scenario);
    expect(report.finalState).to.equal(25n); // 10 + 6 + 9, agreed via off-chain view exchange merging
    expect(report.txLog).to.have.length(1);
    expect(report.txLog[0].method).to.equal("prove");
  });

  it("a crashed participant forces a dispute and an on-chain resolve() for that round only", async () => {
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

    const report = await runDanyScenario(scenario);

    expect(report.finalState).to.equal(41n); // 5+5+10+20+1
    const methodsByRound = (r: number) => report.txLog.filter((e) => e.round === r).map((e) => e.method);

    expect(methodsByRound(1)).to.deep.equal([]); // round 1: fully optimistic and not the closing round -> stays off-chain entirely
    // round 2: the crash makes unanimity impossible -> every active participant disputes, then resolve() fires
    expect(methodsByRound(2)).to.include("resolve");
    expect(methodsByRound(2).filter((m) => m === "openDispute" || m === "openDisputeWithProof")).to.have.length(2);
    // round 3: back to normal, and since round 2 was decided on-chain, no previous proof is needed
    expect(methodsByRound(3)).to.deep.equal(["prove"]);
  });

  it("a griefing dispute against a fully-agreed round still resolves to the honestly agreed state via a reactive prove()", async () => {
    const scenario: Scenario = {
      numSensors: 2,
      numParticipants: 3,
      s0: 0n,
      rounds: [
        {
          readings: [{ sensorIndex: 0, value: 8n }, { sensorIndex: 1, value: 4n }],
          faults: [{ participantIndex: 1, type: "grief" }],
        },
        { readings: [{ sensorIndex: 0, value: 2n }] },
      ],
    };

    const report = await runDanyScenario(scenario);

    expect(report.finalState).to.equal(14n); // 8+4+2, unaffected by the griefing attempt
    const round1 = report.txLog.filter((e) => e.round === 1);
    expect(round1.map((e) => e.method)).to.include("openDispute");
    expect(round1.map((e) => e.method)).to.include("prove");
    expect(round1.map((e) => e.method)).to.not.include("resolve"); // resolved via reactive proof, not the fallback
    expect(round1.find((e) => e.method === "openDispute")?.participantIndex).to.equal(1); // the griefer
  });
});
