import { expect } from "chai";
import { buildScenario } from "../../eval/scenarioBuilder";

describe("eval/scenarioBuilder", () => {
  it("builds a scenario with one reading per sensor per round, sized by viewSize", () => {
    const scenario = buildScenario({ numParticipants: 3, viewSize: 4, numRounds: 2 });
    expect(scenario.numParticipants).to.equal(3);
    expect(scenario.numSensors).to.equal(4);
    expect(scenario.rounds).to.have.length(2);
    for (const round of scenario.rounds) {
      expect(round.readings).to.have.length(4);
      expect(round.faults).to.equal(undefined);
    }
  });

  it("still deploys at least one sensor when viewSize is 0 (contracts require D non-empty)", () => {
    const scenario = buildScenario({ numParticipants: 2, viewSize: 0, numRounds: 1 });
    expect(scenario.numSensors).to.equal(1);
    expect(scenario.rounds[0].readings).to.have.length(0);
  });

  it("places a DisputeSpec's faults on exactly the round requested, affecting the first k participants", () => {
    const scenario = buildScenario({
      numParticipants: 5,
      viewSize: 2,
      numRounds: 3,
      disputes: [{ round: 2, kind: "crash", count: 3 }],
    });
    expect(scenario.rounds[0].faults).to.equal(undefined);
    expect(scenario.rounds[1].faults).to.deep.equal([
      { participantIndex: 0, type: "crash" },
      { participantIndex: 1, type: "crash" },
      { participantIndex: 2, type: "crash" },
    ]);
    expect(scenario.rounds[2].faults).to.equal(undefined);
  });

  it("rejects a non-positive numParticipants", () => {
    expect(() => buildScenario({ numParticipants: 0, viewSize: 1, numRounds: 1 })).to.throw(/numParticipants/);
    expect(() => buildScenario({ numParticipants: -1, viewSize: 1, numRounds: 1 })).to.throw(/numParticipants/);
  });

  it("rejects a negative viewSize", () => {
    expect(() => buildScenario({ numParticipants: 1, viewSize: -1, numRounds: 1 })).to.throw(/viewSize/);
  });

  it("rejects a non-positive numRounds", () => {
    expect(() => buildScenario({ numParticipants: 1, viewSize: 1, numRounds: 0 })).to.throw(/numRounds/);
  });

  it("rejects a dispute round outside [1, numRounds]", () => {
    expect(() =>
      buildScenario({ numParticipants: 2, viewSize: 1, numRounds: 3, disputes: [{ round: 0, kind: "crash", count: 1 }] })
    ).to.throw(/round 0/);
    expect(() =>
      buildScenario({ numParticipants: 2, viewSize: 1, numRounds: 3, disputes: [{ round: 4, kind: "crash", count: 1 }] })
    ).to.throw(/round 4/);
  });

  it("rejects a dispute count outside [1, numParticipants]", () => {
    expect(() =>
      buildScenario({ numParticipants: 3, viewSize: 1, numRounds: 1, disputes: [{ round: 1, kind: "crash", count: 0 }] })
    ).to.throw(/count 0/);
    expect(() =>
      buildScenario({ numParticipants: 3, viewSize: 1, numRounds: 1, disputes: [{ round: 1, kind: "crash", count: 4 }] })
    ).to.throw(/count 4/);
  });

  it("rejects two DisputeSpecs targeting the same round", () => {
    expect(() =>
      buildScenario({
        numParticipants: 4,
        viewSize: 1,
        numRounds: 2,
        disputes: [
          { round: 1, kind: "crash", count: 1 },
          { round: 1, kind: "grief", count: 1 },
        ],
      })
    ).to.throw(/DisputeSpec per round/);
  });
});
