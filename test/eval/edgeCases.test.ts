import { expect } from "chai";
import { measure } from "../../eval/measure";
import { DisputeSpec } from "../../eval/scenarioBuilder";

describe("eval suite edge cases", () => {
  describe("a single participant", () => {
    it("happy path: trivially agrees with itself every round", async () => {
      const [ofds, dany] = await measure("edge", "n=1 happy", { numParticipants: 1, viewSize: 2, numRounds: 2 });
      expect(ofds.error).to.equal("");
      expect(dany.error).to.equal("");
      expect(dany.txCount).to.equal(1); // only the closing prove(), same as any other fully-optimistic run
    });

    it("the sole participant crashing is caught as a clean error, not a silent wrong result", async () => {
      const disputes: DisputeSpec[] = [{ round: 1, kind: "crash", count: 1 }];
      const [ofds, dany] = await measure("edge", "n=1 crash", {
        numParticipants: 1,
        viewSize: 2,
        numRounds: 2,
        disputes,
      });
      expect(ofds.error).to.equal(""); // OFDS has no liveness requirement -- an empty round is fine
      expect(dany.error).to.match(/every participant crashed simultaneously/);
    });

    it("the sole participant griefing itself still resolves correctly via the fallback", async () => {
      const disputes: DisputeSpec[] = [{ round: 1, kind: "grief", count: 1 }];
      const [, dany] = await measure("edge", "n=1 grief", {
        numParticipants: 1,
        viewSize: 2,
        numRounds: 2,
        disputes,
      });
      expect(dany.error).to.equal("");
      expect(dany.gas_resolve).to.not.equal("0"); // no honest reactor remains, so it must fall back
    });
  });

  describe("every participant faulting simultaneously", () => {
    it("all-crash is caught as a clean error (nobody left to dispute or resolve)", async () => {
      const disputes: DisputeSpec[] = [{ round: 2, kind: "crash", count: 5 }];
      const [ofds, dany] = await measure("edge", "all-crash", {
        numParticipants: 5,
        viewSize: 3,
        numRounds: 3,
        disputes,
      });
      expect(ofds.error).to.equal(""); // OFDS just treats the round as empty
      expect(dany.error).to.match(/every participant crashed simultaneously/);
    });

    it("all-grief still resolves correctly (each griefer submits its own honestly-agreed view)", async () => {
      // t = 1 so this round isn't also the (always-proved) final round of a longer run, which
      // would call prove() regardless and confound the "no honest reactor" assertion below.
      const disputes: DisputeSpec[] = [{ round: 1, kind: "grief", count: 5 }];
      const [ofds, dany] = await measure("edge", "all-grief", {
        numParticipants: 5,
        viewSize: 3,
        numRounds: 1,
        disputes,
      });
      expect(ofds.error).to.equal("");
      expect(dany.error).to.equal("");
      expect(ofds.totalGasUsed).to.not.equal("");
      expect(dany.totalGasUsed).to.not.equal("");
      // every griefer opened its own dispute; no honest non-griefer remains to prove reactively
      expect(dany.gas_resolve).to.not.equal("0");
      expect(dany.gas_prove).to.equal("0");
    });
  });

  describe("t = 1 (a single round is simultaneously the first and the final round)", () => {
    it("a crash at round 1 with t = 1 still resolves correctly", async () => {
      const disputes: DisputeSpec[] = [{ round: 1, kind: "crash", count: 1 }];
      const [ofds, dany] = await measure("edge", "t=1 crash@1", {
        numParticipants: 3,
        viewSize: 2,
        numRounds: 1,
        disputes,
      });
      expect(ofds.error).to.equal("");
      expect(dany.error).to.equal("");
    });

    it("a grief at round 1 with t = 1 still resolves correctly", async () => {
      const disputes: DisputeSpec[] = [{ round: 1, kind: "grief", count: 1 }];
      const [ofds, dany] = await measure("edge", "t=1 grief@1", {
        numParticipants: 3,
        viewSize: 2,
        numRounds: 1,
        disputes,
      });
      expect(ofds.error).to.equal("");
      expect(dany.error).to.equal("");
    });
  });

  describe("a large view size combined with a dispute", () => {
    it("if a raw-view submission exceeds the block gas limit, it is caught as an error, not an uncaught crash", async () => {
      const disputes: DisputeSpec[] = [{ round: 1, kind: "crash", count: 1 }];
      const rows = await measure("edge", "big-view+dispute", {
        numParticipants: 3,
        viewSize: 150,
        numRounds: 1,
        disputes,
      });
      // whichever protocol(s) fail at this size, `measure` must return a row for each -- never throw
      expect(rows).to.have.length(2);
      for (const row of rows) {
        if (row.error) {
          expect(row.totalGasUsed).to.equal("");
        } else {
          expect(row.totalGasUsed).to.not.equal("");
        }
      }
    });
  });
});
