import { expect } from "chai";
import { ethers } from "hardhat";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import {
  deployOFDS,
  COLLECTION_DURATION,
  SUBMISSION_GRACE_DURATION,
} from "../support/fixtures";
import { signSensorMessage } from "../support/crypto";
import { SensorMessageStruct } from "../support/types";

describe("OFDSChannel", () => {
  describe("construction", () => {
    it("records D and P membership", async () => {
      const { channel, sensors, participants } = await deployOFDS({
        numSensors: 3,
        numParticipants: 2,
        t: 3,
      });
      for (const s of sensors) expect(await channel.isSensor(s.address)).to.equal(true);
      for (const p of participants) expect(await channel.isParticipant(p.address)).to.equal(true);
      expect(await channel.numParticipants()).to.equal(2n);
    });

    it("rejects an empty sensor set", async () => {
      const factory = await ethers.getContractFactory("OFDSChannel");
      const [p1] = await ethers.getSigners();
      await expect(
        factory.deploy([], [p1.address], 3, 0n, await time.latest(), COLLECTION_DURATION, SUBMISSION_GRACE_DURATION)
      ).to.be.revertedWith("D empty");
    });

    it("rejects a duplicate participant", async () => {
      const factory = await ethers.getContractFactory("OFDSChannel");
      const [p1] = await ethers.getSigners();
      const sensor = ethers.Wallet.createRandom();
      await expect(
        factory.deploy(
          [sensor.address],
          [p1.address, p1.address],
          3,
          0n,
          await time.latest(),
          COLLECTION_DURATION,
          SUBMISSION_GRACE_DURATION
        )
      ).to.be.revertedWith("duplicate participant");
    });
  });

  describe("submitView", () => {
    it("accepts a valid view from a participant inside the collection window", async () => {
      const { channel, sensors, participants, genesisTime } = await deployOFDS({
        numSensors: 2,
        numParticipants: 2,
        t: 1,
      });
      await time.increaseTo(genesisTime);

      const ts = BigInt(genesisTime + 10);
      const msg = await signSensorMessage(sensors[0], await channel.getAddress(), 5n, ts);

      await expect(channel.connect(participants[0]).submitView([msg], 1)).to.not.be.reverted;
      expect(await channel.hasSubmitted(1, participants[0].address)).to.equal(true);
      expect(await channel.submittedCount(1)).to.equal(1n);

      const stored = await channel.viewOf(1);
      expect(stored.length).to.equal(1);
      expect(stored[0].sensor).to.equal(sensors[0].address);
    });

    it("rejects a submission from a non-participant", async () => {
      const { channel, sensors, genesisTime } = await deployOFDS({
        numSensors: 1,
        numParticipants: 1,
        t: 1,
      });
      await time.increaseTo(genesisTime);
      const outsider = (await ethers.getSigners())[5];
      const ts = BigInt(genesisTime + 10);
      const msg = await signSensorMessage(sensors[0], await channel.getAddress(), 1n, ts);
      await expect(channel.connect(outsider).submitView([msg], 1)).to.be.revertedWith(
        "not a participant"
      );
    });

    it("rejects a double submission from the same participant", async () => {
      const { channel, sensors, participants, genesisTime } = await deployOFDS({
        numSensors: 1,
        numParticipants: 1,
        t: 1,
      });
      await time.increaseTo(genesisTime);
      const ts = BigInt(genesisTime + 10);
      const msg = await signSensorMessage(sensors[0], await channel.getAddress(), 1n, ts);
      await channel.connect(participants[0]).submitView([msg], 1);
      await expect(channel.connect(participants[0]).submitView([msg], 1)).to.be.revertedWith(
        "already submitted this round"
      );
    });

    it("rejects before the collection window opens", async () => {
      const { channel, sensors, participants, genesisTime } = await deployOFDS({
        numSensors: 1,
        numParticipants: 1,
        t: 1,
      });
      // do not advance time past genesisTime
      const ts = BigInt(genesisTime + 10);
      const msg = await signSensorMessage(sensors[0], await channel.getAddress(), 1n, ts);
      await expect(channel.connect(participants[0]).submitView([msg], 1)).to.be.revertedWith(
        "collection window not open yet"
      );
    });

    it("rejects after the submission deadline", async () => {
      const { channel, sensors, participants, genesisTime } = await deployOFDS({
        numSensors: 1,
        numParticipants: 1,
        t: 1,
      });
      const ts = BigInt(genesisTime + 10);
      const msg = await signSensorMessage(sensors[0], await channel.getAddress(), 1n, ts);
      await time.increaseTo(genesisTime + COLLECTION_DURATION + SUBMISSION_GRACE_DURATION + 1);
      await expect(channel.connect(participants[0]).submitView([msg], 1)).to.be.revertedWith(
        "submission deadline passed"
      );
    });

    it("rejects a message signed by a non-sensor address", async () => {
      const { channel, participants, genesisTime } = await deployOFDS({
        numSensors: 1,
        numParticipants: 1,
        t: 1,
      });
      await time.increaseTo(genesisTime);
      const impostor = ethers.Wallet.createRandom();
      const ts = BigInt(genesisTime + 10);
      const msg = await signSensorMessage(impostor, await channel.getAddress(), 1n, ts);
      await expect(channel.connect(participants[0]).submitView([msg], 1)).to.be.revertedWith(
        "invalid view"
      );
    });

    it("rejects a message with a forged signature (wrong sensor field)", async () => {
      const { channel, sensors, participants, genesisTime } = await deployOFDS({
        numSensors: 2,
        numParticipants: 1,
        t: 1,
      });
      await time.increaseTo(genesisTime);
      const ts = BigInt(genesisTime + 10);
      // signed by sensors[1] but claims to be from sensors[0]
      const msg = await signSensorMessage(sensors[1], await channel.getAddress(), 1n, ts);
      const tampered: SensorMessageStruct = { ...msg, sensor: sensors[0].address };
      await expect(channel.connect(participants[0]).submitView([tampered], 1)).to.be.revertedWith(
        "invalid view"
      );
    });

    it("rejects a timestamp outside the collection window", async () => {
      const { channel, sensors, participants, genesisTime } = await deployOFDS({
        numSensors: 1,
        numParticipants: 1,
        t: 1,
      });
      await time.increaseTo(genesisTime);
      const tooLate = BigInt(genesisTime + COLLECTION_DURATION + 1);
      const msg = await signSensorMessage(sensors[0], await channel.getAddress(), 1n, tooLate);
      await expect(channel.connect(participants[0]).submitView([msg], 1)).to.be.revertedWith(
        "invalid view"
      );
    });

    it("a message can never be valid for two different rounds at once (collection windows never touch)", async () => {
      // collectionWindowStart(i+1) = collectionWindowEnd(i) + submissionGraceDuration, and the
      // grace duration is required to be positive, so there is always a genuine gap between
      // consecutive rounds' collection windows -- no timestamp can fall inside both, which is
      // what rules out the same reading being double-counted across rounds.
      const { channel, sensors, genesisTime } = await deployOFDS({
        numSensors: 1,
        numParticipants: 1,
        t: 2,
      });
      const addr = await channel.getAddress();
      const round1End = Number(await channel.collectionWindowEnd(1));
      const round2Start = Number(await channel.collectionWindowStart(2));
      expect(round2Start).to.be.greaterThan(round1End);

      const atRound1End = await signSensorMessage(sensors[0], addr, 1n, BigInt(round1End));
      expect(await channel.isValidView([atRound1End], 1)).to.equal(true);
      expect(await channel.isValidView([atRound1End], 2)).to.equal(false);

      const atRound2Start = await signSensorMessage(sensors[0], addr, 1n, BigInt(round2Start));
      expect(await channel.isValidView([atRound2Start], 1)).to.equal(false);
      expect(await channel.isValidView([atRound2Start], 2)).to.equal(true);
    });
  });

  describe("finalize", () => {
    it("computes f as the sum of the deduplicated view, chained across rounds", async () => {
      const { channel, sensors, participants, genesisTime } = await deployOFDS({
        numSensors: 2,
        numParticipants: 2,
        t: 2,
      });
      const addr = await channel.getAddress();

      // round 1: both participants see both sensors, submit the identical set -> must not double count
      await time.increaseTo(genesisTime);
      const ts1 = BigInt(genesisTime + 10);
      const m1a = await signSensorMessage(sensors[0], addr, 3n, ts1);
      const m1b = await signSensorMessage(sensors[1], addr, 4n, ts1);
      await channel.connect(participants[0]).submitView([m1a, m1b], 1);
      await channel.connect(participants[1]).submitView([m1a, m1b], 1);

      await time.increaseTo(genesisTime + COLLECTION_DURATION + SUBMISSION_GRACE_DURATION + 1);
      await channel.finalize(1);
      expect(await channel.decided(1)).to.equal(true);
      expect(await channel.getState(1)).to.equal(7n); // 0 + 3 + 4, each counted once

      // round 2: participants see disjoint subsets, contract must union them.
      // Time is already inside round 2's collection window after round 1's finalize() above.
      const roundDuration = COLLECTION_DURATION + SUBMISSION_GRACE_DURATION;
      const r2Start = genesisTime + roundDuration;
      const ts2 = BigInt(r2Start + 10);
      const m2a = await signSensorMessage(sensors[0], addr, 10n, ts2);
      const m2b = await signSensorMessage(sensors[1], addr, 20n, ts2);
      await channel.connect(participants[0]).submitView([m2a], 2); // only saw sensor 0
      await channel.connect(participants[1]).submitView([m2b], 2); // only saw sensor 1

      await time.increaseTo(r2Start + roundDuration + 1);
      await channel.finalize(2);
      expect(await channel.getState(2)).to.equal(37n); // 7 + 10 + 20
    });

    it("finalizes early once every participant has submitted, without waiting for the deadline", async () => {
      const { channel, sensors, participants, genesisTime } = await deployOFDS({
        numSensors: 1,
        numParticipants: 2,
        t: 1,
      });
      const addr = await channel.getAddress();
      await time.increaseTo(genesisTime);
      const ts = BigInt(genesisTime + 5);
      const msg = await signSensorMessage(sensors[0], addr, 9n, ts);
      await channel.connect(participants[0]).submitView([msg], 1);
      await channel.connect(participants[1]).submitView([msg], 1);

      // still well before the submission deadline
      await expect(channel.finalize(1)).to.not.be.reverted;
      expect(await channel.getState(1)).to.equal(9n);
    });

    it("rejects finalizing out of order", async () => {
      const { channel, genesisTime } = await deployOFDS({
        numSensors: 1,
        numParticipants: 1,
        t: 3,
      });
      await time.increaseTo(genesisTime + 10 * (COLLECTION_DURATION + SUBMISSION_GRACE_DURATION));
      await expect(channel.finalize(2)).to.be.revertedWith("previous round not finalized yet");
    });

    it("rejects finalizing a round twice", async () => {
      const { channel, genesisTime } = await deployOFDS({
        numSensors: 1,
        numParticipants: 1,
        t: 1,
      });
      await time.increaseTo(genesisTime + COLLECTION_DURATION + SUBMISSION_GRACE_DURATION + 1);
      await channel.finalize(1);
      await expect(channel.finalize(1)).to.be.revertedWith("round already finalized");
    });

    it("rejects finalizing before the round is closed (partial submissions, deadline not passed)", async () => {
      const { channel, sensors, participants, genesisTime } = await deployOFDS({
        numSensors: 1,
        numParticipants: 2,
        t: 1,
      });
      const addr = await channel.getAddress();
      await time.increaseTo(genesisTime);
      const ts = BigInt(genesisTime + 5);
      const msg = await signSensorMessage(sensors[0], addr, 1n, ts);
      await channel.connect(participants[0]).submitView([msg], 1); // only 1 of 2 participants
      await expect(channel.finalize(1)).to.be.revertedWith(
        "round still open: not all participants submitted and deadline has not passed"
      );
    });

    it("finalizes on missing submissions once the deadline passes (missing = empty contribution)", async () => {
      const { channel, sensors, participants, genesisTime } = await deployOFDS({
        numSensors: 1,
        numParticipants: 2,
        t: 1,
      });
      const addr = await channel.getAddress();
      await time.increaseTo(genesisTime);
      const ts = BigInt(genesisTime + 5);
      const msg = await signSensorMessage(sensors[0], addr, 6n, ts);
      await channel.connect(participants[0]).submitView([msg], 1); // participants[1] stays silent

      await time.increaseTo(genesisTime + COLLECTION_DURATION + SUBMISSION_GRACE_DURATION + 1);
      await channel.finalize(1);
      expect(await channel.getState(1)).to.equal(6n);
    });
  });
});
