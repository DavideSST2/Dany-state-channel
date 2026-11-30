import { expect } from "chai";
import { ethers } from "hardhat";
import { Wallet } from "ethers";
import { deployOFDS, OFDSSetup } from "../support/fixtures";
import { advanceTo } from "../support/timeHelpers";
import { canonical, signSensorMessage } from "../support/crypto";

async function msgFor(setup: OFDSSetup, i: number, sensorIdx: number, value: bigint, seq: bigint, offset = 5) {
  const ts = BigInt(Number(await setup.channel.collectionWindowStart(i)) + offset);
  return signSensorMessage(setup.sensors[sensorIdx], value, ts, seq);
}
async function toSubmission(setup: OFDSSetup, i: number) {
  await advanceTo(Number(await setup.channel.submissionWindowStart(i)));
}
async function toDeadline(setup: OFDSSetup, i: number) {
  await advanceTo(Number(await setup.channel.submissionDeadline(i)));
}

describe("OFDSChannel", () => {
  describe("construction and schedule", () => {
    it("records D and P membership", async () => {
      const s = await deployOFDS({ numSensors: 2, numParticipants: 3, t: 1 });
      expect(await s.channel.isSensor(s.sensors[0].address)).to.equal(true);
      expect(await s.channel.isParticipant(s.participants[2].address)).to.equal(true);
      expect(await s.channel.numParticipants()).to.equal(3n);
    });

    it("rejects an empty sensor set and duplicate participants", async () => {
      const factory = await ethers.getContractFactory("OFDSChannel");
      const now = (await ethers.provider.getBlock("latest"))!.timestamp + 100;
      const p = Wallet.createRandom().address;
      await expect(factory.deploy([], [p], 1, 0, now, 1, 1, 1, 1, 10)).to.be.revertedWith("D empty");
      await expect(factory.deploy([Wallet.createRandom().address], [p, p], 1, 0, now, 1, 1, 1, 1, 10)).to.be.revertedWith(
        "duplicate participant"
      );
    });

    it("has L_ODFS = w_c + g + w_s + w_r and SubmissionWindow(i) = [a_i + w_c + g, ... + w_s)", async () => {
      const s = await deployOFDS({ numSensors: 1, numParticipants: 2, t: 2 });
      const c = s.channel;
      expect(Number(await c.roundDuration())).to.equal(100 + 20 + 50 + 30);
      const a2 = Number(await c.collectionWindowStart(2));
      expect(Number(await c.submissionWindowStart(2))).to.equal(a2 + 120);
      expect(Number(await c.submissionDeadline(2))).to.equal(a2 + 170);
    });
  });

  describe("submitView", () => {
    it("accepts a valid view from a participant in the submission window", async () => {
      const s = await deployOFDS({ numSensors: 1, numParticipants: 2, t: 1 });
      const m = await msgFor(s, 1, 0, 4n, 1n);
      await toSubmission(s, 1);
      await s.channel.connect(s.participants[0]).submitView([m], 1);
      expect(await s.channel.submittedCount(1)).to.equal(1n);
    });

    it("rejects non-participants and double submissions", async () => {
      const s = await deployOFDS({ numSensors: 1, numParticipants: 2, t: 1 });
      const outsider = (await ethers.getSigners())[40];
      const m = await msgFor(s, 1, 0, 4n, 1n);
      await toSubmission(s, 1);
      await expect(s.channel.connect(outsider).submitView([m], 1)).to.be.revertedWith("not a participant");
      await s.channel.connect(s.participants[0]).submitView([m], 1);
      await expect(s.channel.connect(s.participants[0]).submitView([m], 1)).to.be.revertedWith(
        "already submitted this round"
      );
    });

    it("rejects before the submission window and at/after its deadline", async () => {
      const s = await deployOFDS({ numSensors: 1, numParticipants: 2, t: 1 });
      const m = await msgFor(s, 1, 0, 4n, 1n);
      await advanceTo(Number(await s.channel.submissionWindowStart(1)) - 2);
      await expect(s.channel.connect(s.participants[0]).submitView([m], 1)).to.be.revertedWith(
        "submission window not open yet"
      );
      await toDeadline(s, 1);
      await expect(s.channel.connect(s.participants[0]).submitView([m], 1)).to.be.revertedWith(
        "submission deadline passed"
      );
    });

    it("rejects an invalid view as a whole", async () => {
      const s = await deployOFDS({ numSensors: 1, numParticipants: 2, t: 2 });
      const good = await msgFor(s, 1, 0, 4n, 1n);
      const wrongRun = await msgFor(s, 2, 0, 4n, 2n);
      await toSubmission(s, 1);
      await expect(s.channel.connect(s.participants[0]).submitView([good, wrongRun], 1)).to.be.revertedWith("invalid view");
      await expect(s.channel.connect(s.participants[0]).submitView([{ ...good, value: 5n }], 1)).to.be.revertedWith(
        "invalid view"
      );
    });
  });

  describe("finalize", () => {
    it("computes f over the (device, sequence)-deduplicated union, chained across runs", async () => {
      const s = await deployOFDS({ numSensors: 2, numParticipants: 2, t: 2, s0: 1n });
      const a = await msgFor(s, 1, 0, 10n, 1n);
      const b = await msgFor(s, 1, 1, 20n, 1n);
      await toSubmission(s, 1);
      await s.channel.connect(s.participants[0]).submitView([a], 1);
      await s.channel.connect(s.participants[1]).submitView(canonical([a, b]), 1);
      await s.channel.finalize(1);
      expect(await s.channel.getState(1)).to.equal(31n);
      const c = await msgFor(s, 2, 0, 5n, 2n);
      await toSubmission(s, 2);
      await s.channel.connect(s.participants[0]).submitView([c], 2);
      await toDeadline(s, 2);
      await s.channel.finalize(2);
      expect(await s.channel.getState(2)).to.equal(36n);
    });

    it("finalises early once every participant has submitted", async () => {
      const s = await deployOFDS({ numSensors: 1, numParticipants: 2, t: 1 });
      const m = await msgFor(s, 1, 0, 3n, 1n);
      await toSubmission(s, 1);
      await s.channel.connect(s.participants[0]).submitView([m], 1);
      await expect(s.channel.finalize(1)).to.be.revertedWith(
        "round still open: not all participants submitted and deadline has not passed"
      );
      await s.channel.connect(s.participants[1]).submitView([m], 1);
      await s.channel.finalize(1);
      expect(await s.channel.decided(1)).to.equal(true);
      await expect(s.channel.connect(s.participants[0]).submitView([m], 1)).to.be.revertedWith("round already finalized");
    });

    it("rejects out-of-order and repeated finalisation", async () => {
      const s = await deployOFDS({ numSensors: 1, numParticipants: 1, t: 2 });
      await toDeadline(s, 2);
      await expect(s.channel.finalize(2)).to.be.revertedWith("previous round not finalized yet");
      await s.channel.finalize(1);
      await expect(s.channel.finalize(1)).to.be.revertedWith("round already finalized");
    });
  });
});
