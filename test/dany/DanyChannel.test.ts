import { expect } from "chai";
import { ethers } from "hardhat";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import {
  deployDany,
  COLLECTION_DURATION,
  DISPUTE_DURATION,
  PROOF_DURATION,
} from "../support/fixtures";
import { hashState, hashView, signPP, signSensorMessage } from "../support/crypto";
import { buildAgreementProof } from "../support/danyHelpers";
import { SensorMessageStruct } from "../support/types";

describe("DanyChannel", () => {
  describe("isValidProof", () => {
    it("accepts a proof with one matching, correctly-signed PP per participant", async () => {
      const { channel, sensors, participants, genesisTime } = await deployDany({
        numSensors: 1,
        numParticipants: 3,
        t: 1,
      });
      const addr = await channel.getAddress();
      await time.increaseTo(genesisTime);
      const ts = BigInt(genesisTime + 5);
      const m = await signSensorMessage(sensors[0], addr, 4n, ts);
      const proof = await buildAgreementProof(addr, 1n, [m], 4n, participants);
      expect(await channel.isValidProof(proof, 1)).to.equal(true);
    });

    it("rejects a proof missing one participant's signature (ppSet size != |P|)", async () => {
      const { channel, sensors, participants, genesisTime } = await deployDany({
        numSensors: 1,
        numParticipants: 3,
        t: 1,
      });
      const addr = await channel.getAddress();
      const ts = BigInt(genesisTime + 5);
      const m = await signSensorMessage(sensors[0], addr, 4n, ts);
      const proof = await buildAgreementProof(addr, 1n, [m], 4n, participants.slice(0, 2));
      expect(await channel.isValidProof(proof, 1)).to.equal(false);
    });

    it("rejects a proof with a duplicate signer standing in for a missing one", async () => {
      const { channel, sensors, participants, genesisTime } = await deployDany({
        numSensors: 1,
        numParticipants: 3,
        t: 1,
      });
      const addr = await channel.getAddress();
      const ts = BigInt(genesisTime + 5);
      const m = await signSensorMessage(sensors[0], addr, 4n, ts);
      const proof = await buildAgreementProof(addr, 1n, [m], 4n, [
        participants[0],
        participants[0],
        participants[1],
      ]);
      expect(await channel.isValidProof(proof, 1)).to.equal(false);
    });

    it("rejects a proof containing a signature from a non-participant", async () => {
      const { channel, sensors, participants, genesisTime } = await deployDany({
        numSensors: 1,
        numParticipants: 2,
        t: 1,
      });
      const addr = await channel.getAddress();
      const ts = BigInt(genesisTime + 5);
      const m = await signSensorMessage(sensors[0], addr, 4n, ts);
      const outsider = ethers.Wallet.createRandom();
      const proof = await buildAgreementProof(addr, 1n, [m], 4n, [participants[0], outsider]);
      expect(await channel.isValidProof(proof, 1)).to.equal(false);
    });

    it("rejects a proof where one signer's PP is for the wrong round", async () => {
      const { channel, sensors, participants, genesisTime } = await deployDany({
        numSensors: 1,
        numParticipants: 2,
        t: 2,
      });
      const addr = await channel.getAddress();
      const ts = BigInt(genesisTime + 5);
      const m = await signSensorMessage(sensors[0], addr, 4n, ts);
      const viewHash = hashView([m]);
      const stateHash = hashState(4n);
      const ppSet = [
        {
          participant: participants[0].address,
          round: 1n,
          viewHash,
          stateHash,
          signature: await signPP(participants[0], addr, 1n, viewHash, stateHash),
        },
        {
          participant: participants[1].address,
          round: 2n, // wrong round
          viewHash,
          stateHash,
          signature: await signPP(participants[1], addr, 2n, viewHash, stateHash),
        },
      ];
      expect(await channel.isValidProof({ state: 4n, ppSet }, 1)).to.equal(false);
    });

    it("rejects a proof where signers disagree on the view hash", async () => {
      const { channel, sensors, participants, genesisTime } = await deployDany({
        numSensors: 2,
        numParticipants: 2,
        t: 1,
      });
      const addr = await channel.getAddress();
      const ts = BigInt(genesisTime + 5);
      const m1 = await signSensorMessage(sensors[0], addr, 4n, ts);
      const m2 = await signSensorMessage(sensors[1], addr, 5n, ts);
      const stateHash = hashState(4n);
      const viewHashA = hashView([m1]);
      const viewHashB = hashView([m1, m2]); // participant 1 claims a different view
      const ppSet = [
        {
          participant: participants[0].address,
          round: 1n,
          viewHash: viewHashA,
          stateHash,
          signature: await signPP(participants[0], addr, 1n, viewHashA, stateHash),
        },
        {
          participant: participants[1].address,
          round: 1n,
          viewHash: viewHashB,
          stateHash,
          signature: await signPP(participants[1], addr, 1n, viewHashB, stateHash),
        },
      ];
      expect(await channel.isValidProof({ state: 4n, ppSet }, 1)).to.equal(false);
    });

    it("rejects a proof with a tampered signature", async () => {
      const { channel, sensors, participants, genesisTime } = await deployDany({
        numSensors: 1,
        numParticipants: 2,
        t: 1,
      });
      const addr = await channel.getAddress();
      const ts = BigInt(genesisTime + 5);
      const m = await signSensorMessage(sensors[0], addr, 4n, ts);
      const proof = await buildAgreementProof(addr, 1n, [m], 4n, participants);
      proof.ppSet[0].signature = await signPP(participants[1], addr, 1n, proof.ppSet[0].viewHash, proof.ppSet[0].stateHash);
      expect(await channel.isValidProof(proof, 1)).to.equal(false);
    });

    it("duplicate detection (the bitmap dedup) still works with more than a couple of participants", async () => {
      const { channel, sensors, participants, genesisTime } = await deployDany({
        numSensors: 1,
        numParticipants: 10,
        t: 1,
      });
      const addr = await channel.getAddress();
      const ts = BigInt(genesisTime + 5);
      const m = await signSensorMessage(sensors[0], addr, 4n, ts);

      const honest = await buildAgreementProof(addr, 1n, [m], 4n, participants);
      expect(await channel.isValidProof(honest, 1)).to.equal(true);

      // participants[9] is missing; participants[0]'s signature stands in twice instead
      const withDuplicate = await buildAgreementProof(addr, 1n, [m], 4n, [
        ...participants.slice(0, 9),
        participants[0],
      ]);
      expect(await channel.isValidProof(withDuplicate, 1)).to.equal(false);
    });
  });

  describe("participant count limits", () => {
    it("rejects construction with more than 256 participants (the bitmap dedup's capacity)", async () => {
      const factory = await ethers.getContractFactory("DanyChannel");
      const sensor = ethers.Wallet.createRandom();
      const tooMany = Array.from({ length: 257 }, () => ethers.Wallet.createRandom().address);
      await expect(
        factory.deploy(
          [sensor.address],
          tooMany,
          1,
          0n,
          await time.latest(),
          COLLECTION_DURATION,
          DISPUTE_DURATION,
          PROOF_DURATION
        )
      ).to.be.revertedWith("too many participants for bitmap dedup in isValidProof");
    });
  });

  describe("prove", () => {
    it("finalizes a round with a valid unanimous proof, inside the proof window", async () => {
      const { channel, sensors, participants, genesisTime } = await deployDany({
        numSensors: 1,
        numParticipants: 2,
        t: 1,
      });
      const addr = await channel.getAddress();
      const ts = BigInt(genesisTime + 5);
      const m = await signSensorMessage(sensors[0], addr, 12n, ts);
      const proof = await buildAgreementProof(addr, 1n, [m], 12n, participants);

      await time.increaseTo(genesisTime + COLLECTION_DURATION + DISPUTE_DURATION + 1);
      await channel.prove(proof, 1);
      expect(await channel.decided(1)).to.equal(true);
      expect(await channel.getState(1)).to.equal(12n);
    });

    it("rejects prove() outside the proof window", async () => {
      const { channel, sensors, participants, genesisTime } = await deployDany({
        numSensors: 1,
        numParticipants: 2,
        t: 1,
      });
      const addr = await channel.getAddress();
      const ts = BigInt(genesisTime + 5);
      const m = await signSensorMessage(sensors[0], addr, 12n, ts);
      const proof = await buildAgreementProof(addr, 1n, [m], 12n, participants);
      await time.increaseTo(genesisTime); // still inside collection window
      await expect(channel.prove(proof, 1)).to.be.revertedWith("not in proof window");
    });

    it("rejects prove() with an invalid proof", async () => {
      const { channel, sensors, participants, genesisTime } = await deployDany({
        numSensors: 1,
        numParticipants: 2,
        t: 1,
      });
      const addr = await channel.getAddress();
      const ts = BigInt(genesisTime + 5);
      const m = await signSensorMessage(sensors[0], addr, 12n, ts);
      const proof = await buildAgreementProof(addr, 1n, [m], 12n, participants.slice(0, 1));
      await time.increaseTo(genesisTime + COLLECTION_DURATION + DISPUTE_DURATION + 1);
      await expect(channel.prove(proof, 1)).to.be.revertedWith("invalid proof");
    });

    it("certificateOf reflects the submitted proof after prove(), and stays empty before it", async () => {
      const { channel, sensors, participants, genesisTime } = await deployDany({
        numSensors: 1,
        numParticipants: 2,
        t: 1,
      });
      const addr = await channel.getAddress();
      const ts = BigInt(genesisTime + 5);
      const m = await signSensorMessage(sensors[0], addr, 12n, ts);
      const proof = await buildAgreementProof(addr, 1n, [m], 12n, participants);

      expect(await channel.certificateOf(1)).to.deep.equal([false, 0n]);

      await time.increaseTo(genesisTime + COLLECTION_DURATION + DISPUTE_DURATION + 1);
      await channel.prove(proof, 1);
      expect(await channel.certificateOf(1)).to.deep.equal([true, 12n]);
    });

    it("rejects proving an already-decided round twice", async () => {
      const { channel, sensors, participants, genesisTime } = await deployDany({
        numSensors: 1,
        numParticipants: 2,
        t: 1,
      });
      const addr = await channel.getAddress();
      const ts = BigInt(genesisTime + 5);
      const m = await signSensorMessage(sensors[0], addr, 12n, ts);
      const proof = await buildAgreementProof(addr, 1n, [m], 12n, participants);
      await time.increaseTo(genesisTime + COLLECTION_DURATION + DISPUTE_DURATION + 1);
      await channel.prove(proof, 1);
      await expect(channel.prove(proof, 1)).to.be.revertedWith("round already decided");
    });
  });

  describe("openDispute / openDisputeWithProof", () => {
    it("round 1 dispute bootstraps previousState from s0", async () => {
      const { channel, sensors, participants, genesisTime } = await deployDany({
        numSensors: 1,
        numParticipants: 2,
        t: 1,
        s0: 100n,
      });
      const addr = await channel.getAddress();
      const ts = BigInt(genesisTime + 5);
      const m = await signSensorMessage(sensors[0], addr, 3n, ts);
      await time.increaseTo(genesisTime + COLLECTION_DURATION + 1);
      await channel.connect(participants[0]).openDispute([m], 1);
      expect(await channel.dispute(1)).to.equal(true);

      await time.increaseTo(genesisTime + COLLECTION_DURATION + DISPUTE_DURATION + PROOF_DURATION + 1);
      await channel.resolve(1);
      expect(await channel.getState(1)).to.equal(103n); // s0=100 + 3
    });

    it("openDisputeWithProof for round 1 is rejected (must use openDispute)", async () => {
      const { channel, sensors, participants, genesisTime } = await deployDany({
        numSensors: 1,
        numParticipants: 2,
        t: 2,
      });
      const addr = await channel.getAddress();
      const ts = BigInt(genesisTime + 5);
      const m = await signSensorMessage(sensors[0], addr, 3n, ts);
      const fakeProof = await buildAgreementProof(addr, 0n, [], 0n, participants);
      await time.increaseTo(genesisTime + COLLECTION_DURATION + 1);
      await expect(
        channel.connect(participants[0]).openDisputeWithProof([m], fakeProof, 1)
      ).to.be.revertedWith("round out of range or has no previous proof: use openDispute for round 1");
    });

    it("round i>1 dispute requires the previous round to already be decided when no proof is given", async () => {
      const { channel, sensors, participants, genesisTime } = await deployDany({
        numSensors: 1,
        numParticipants: 2,
        t: 2,
      });
      const addr = await channel.getAddress();
      const ts = BigInt(genesisTime + 5);
      const m = await signSensorMessage(sensors[0], addr, 3n, ts);
      const roundDuration = COLLECTION_DURATION + DISPUTE_DURATION + PROOF_DURATION;
      await time.increaseTo(genesisTime + roundDuration + COLLECTION_DURATION + 1);
      await expect(channel.connect(participants[0]).openDispute([m], 2)).to.be.revertedWith(
        "previous round not decided"
      );
    });

    it("chains via openDisputeWithProof when the previous round was optimistic (never went on-chain)", async () => {
      const { channel, sensors, participants, genesisTime } = await deployDany({
        numSensors: 1,
        numParticipants: 2,
        t: 2,
      });
      const addr = await channel.getAddress();
      const roundDuration = COLLECTION_DURATION + DISPUTE_DURATION + PROOF_DURATION;

      // round 1 reaches full off-chain agreement; nobody ever calls prove() or openDispute() for it.
      const ts1 = BigInt(genesisTime + 5);
      const m1 = await signSensorMessage(sensors[0], addr, 10n, ts1);
      const round1Proof = await buildAgreementProof(addr, 1n, [m1], 10n, participants);
      expect(await channel.decided(1)).to.equal(false);

      // round 2: participants disagree, so one of them opens a dispute using round 1's off-chain
      // proof to bootstrap previousState[2], since state[1] itself was never posted on-chain.
      const ts2 = BigInt(genesisTime + roundDuration + 5);
      const m2 = await signSensorMessage(sensors[0], addr, 7n, ts2);
      await time.increaseTo(genesisTime + roundDuration + COLLECTION_DURATION + 1);
      await channel.connect(participants[0]).openDisputeWithProof([m2], round1Proof, 2);
      expect(await channel.dispute(2)).to.equal(true);
      expect(await channel.decided(1)).to.equal(false); // round 1 itself is still never decided on-chain

      await time.increaseTo(genesisTime + 2 * roundDuration + 1);
      await channel.resolve(2);
      expect(await channel.getState(2)).to.equal(17n); // 10 (from the proof) + 7
    });

    it("rejects openDisputeWithProof carrying an invalid previous proof", async () => {
      const { channel, sensors, participants, genesisTime } = await deployDany({
        numSensors: 1,
        numParticipants: 2,
        t: 2,
      });
      const addr = await channel.getAddress();
      const roundDuration = COLLECTION_DURATION + DISPUTE_DURATION + PROOF_DURATION;
      const badProof = await buildAgreementProof(addr, 1n, [], 10n, participants.slice(0, 1)); // too few signers
      const ts2 = BigInt(genesisTime + roundDuration + 5);
      const m2 = await signSensorMessage(sensors[0], addr, 7n, ts2);
      await time.increaseTo(genesisTime + roundDuration + COLLECTION_DURATION + 1);
      await expect(
        channel.connect(participants[0]).openDisputeWithProof([m2], badProof, 2)
      ).to.be.revertedWith("invalid previous proof");
    });

    it("rejects a second disputer supplying a different previousState for the same round", async () => {
      const { channel, sensors, participants, genesisTime } = await deployDany({
        numSensors: 1,
        numParticipants: 3,
        t: 2,
      });
      const addr = await channel.getAddress();
      const roundDuration = COLLECTION_DURATION + DISPUTE_DURATION + PROOF_DURATION;
      const ts1 = BigInt(genesisTime + 5);
      const m1 = await signSensorMessage(sensors[0], addr, 10n, ts1);
      const honestProof = await buildAgreementProof(addr, 1n, [m1], 10n, participants);
      // a conflicting (but internally well-formed, unanimously "signed" in this synthetic test)
      // proof claiming a different s_1 -- simulates a full n-of-n equivocation for the purpose of
      // exercising the on-chain consistency guard directly.
      const forgedProof = await buildAgreementProof(addr, 1n, [m1], 999n, participants);

      const ts2 = BigInt(genesisTime + roundDuration + 5);
      const m2 = await signSensorMessage(sensors[0], addr, 7n, ts2);
      await time.increaseTo(genesisTime + roundDuration + COLLECTION_DURATION + 1);
      await channel.connect(participants[0]).openDisputeWithProof([m2], honestProof, 2);
      await expect(
        channel.connect(participants[1]).openDisputeWithProof([m2], forgedProof, 2)
      ).to.be.revertedWith("previousState mismatch");
    });

    it("rejects openDisputeWithProof once round i-1 has already been decided on-chain", async () => {
      const { channel, sensors, participants, genesisTime } = await deployDany({
        numSensors: 1,
        numParticipants: 2,
        t: 2,
      });
      const addr = await channel.getAddress();
      const roundDuration = COLLECTION_DURATION + DISPUTE_DURATION + PROOF_DURATION;
      const ts1 = BigInt(genesisTime + 5);
      const m1 = await signSensorMessage(sensors[0], addr, 10n, ts1);
      const round1Proof = await buildAgreementProof(addr, 1n, [m1], 10n, participants);

      // round 1 gets decided the normal way, via prove()
      await time.increaseTo(genesisTime + COLLECTION_DURATION + DISPUTE_DURATION + 1);
      await channel.prove(round1Proof, 1);
      expect(await channel.decided(1)).to.equal(true);

      // using round 1's proof to bootstrap round 2 no longer makes sense: state[1] is already
      // authoritative on-chain, so this must go through openDispute (no proof), not this path.
      const ts2 = BigInt(genesisTime + roundDuration + 5);
      const m2 = await signSensorMessage(sensors[0], addr, 7n, ts2);
      await time.increaseTo(genesisTime + roundDuration + COLLECTION_DURATION + 1);
      await expect(
        channel.connect(participants[0]).openDisputeWithProof([m2], round1Proof, 2)
      ).to.be.revertedWith("previous round already decided: use openDispute");
    });

    it("catches a stale previousState if round i-1 is later decided differently than an off-chain proof assumed", async () => {
      // Models a liveness failure: round 1 reaches full off-chain agreement (state = 10), but
      // nobody ever submits that proof on-chain -- instead a spurious dispute (an empty view) is
      // opened against round 1 and nobody reacts with the real proof in time, so resolve()'s
      // fallback ends up deciding state[1] = 0 instead of 10. previousState[2], bootstrapped
      // earlier from the (now stale) off-chain proof, must be caught as inconsistent rather than
      // silently trusted once state[1] becomes authoritative.
      const { channel, sensors, participants, genesisTime } = await deployDany({
        numSensors: 1,
        numParticipants: 2,
        t: 2,
        s0: 0n,
      });
      const addr = await channel.getAddress();
      const roundDuration = COLLECTION_DURATION + DISPUTE_DURATION + PROOF_DURATION;
      const ts1 = BigInt(genesisTime + 5);
      const m1 = await signSensorMessage(sensors[0], addr, 10n, ts1);
      const round1Proof = await buildAgreementProof(addr, 1n, [m1], 10n, participants);

      await time.increaseTo(genesisTime + COLLECTION_DURATION + 1);
      await channel.connect(participants[0]).openDispute([], 1); // griefing dispute, empty view

      const ts2 = BigInt(genesisTime + roundDuration + 5);
      const m2 = await signSensorMessage(sensors[0], addr, 7n, ts2);
      await time.increaseTo(genesisTime + roundDuration + COLLECTION_DURATION + 1);
      await channel.connect(participants[0]).openDisputeWithProof([m2], round1Proof, 2);

      await channel.resolve(1); // proof window for round 1 already passed
      expect(await channel.getState(1)).to.equal(0n); // s0 + sum([]) = 0, not the 10 the proof assumed

      await expect(channel.connect(participants[1]).openDispute([m2], 2)).to.be.revertedWith(
        "previousState mismatch"
      );
    });
  });

  describe("round bounds", () => {
    it("rejects openDispute, openDisputeWithProof, prove and resolve for a round beyond t", async () => {
      const { channel, sensors, participants } = await deployDany({
        numSensors: 1,
        numParticipants: 2,
        t: 1,
      });
      const addr = await channel.getAddress();
      const phantomRound = 2n; // t = 1: round 2 was never meant to exist

      const ts = BigInt(Number(await channel.collectionWindowStart(phantomRound)) + 5);
      const m = await signSensorMessage(sensors[0], addr, 1n, ts);
      const phantomProof = await buildAgreementProof(addr, phantomRound, [m], 1n, participants);

      await expect(
        channel.connect(participants[0]).openDisputeWithProof([m], phantomProof, phantomRound)
      ).to.be.revertedWith("round out of range or has no previous proof: use openDispute for round 1");

      const disputeStart = Number(await channel.disputeWindowStart(phantomRound));
      await time.increaseTo(disputeStart);
      await expect(channel.connect(participants[0]).openDispute([m], phantomRound)).to.be.revertedWith(
        "round out of range"
      );

      const proofStart = Number(await channel.proofWindowStart(phantomRound));
      await time.increaseTo(proofStart);
      await expect(channel.connect(participants[0]).prove(phantomProof, phantomRound)).to.be.revertedWith(
        "round out of range"
      );

      const proofEnd = Number(await channel.proofWindowEnd(phantomRound));
      await time.increaseTo(proofEnd);
      await expect(channel.resolve(phantomRound)).to.be.revertedWith("round out of range");
    });
  });

  describe("resolve", () => {
    it("rejects resolving before the proof window is over", async () => {
      const { channel, genesisTime } = await deployDany({ numSensors: 1, numParticipants: 2, t: 1 });
      await time.increaseTo(genesisTime + COLLECTION_DURATION + 1);
      await expect(channel.resolve(1)).to.be.revertedWith("proof window not over yet");
    });

    it("rejects resolving a round that was already decided via prove()", async () => {
      const { channel, sensors, participants, genesisTime } = await deployDany({
        numSensors: 1,
        numParticipants: 2,
        t: 1,
      });
      const addr = await channel.getAddress();
      const ts = BigInt(genesisTime + 5);
      const m = await signSensorMessage(sensors[0], addr, 12n, ts);
      const proof = await buildAgreementProof(addr, 1n, [m], 12n, participants);
      await time.increaseTo(genesisTime + COLLECTION_DURATION + DISPUTE_DURATION + 1);
      await channel.prove(proof, 1);

      await time.increaseTo(genesisTime + COLLECTION_DURATION + DISPUTE_DURATION + PROOF_DURATION + 1);
      await expect(channel.resolve(1)).to.be.revertedWith("round already decided");
    });

    it("rejects resolving a round with neither a proof nor a dispute", async () => {
      const { channel, genesisTime } = await deployDany({ numSensors: 1, numParticipants: 2, t: 1 });
      await time.increaseTo(genesisTime + COLLECTION_DURATION + DISPUTE_DURATION + PROOF_DURATION + 1);
      await expect(channel.resolve(1)).to.be.revertedWith(
        "no dispute was opened and no proof was submitted"
      );
    });

    it("falls back to f(view[i], previousState[i]) using the union of all disputers' views", async () => {
      const { channel, sensors, participants, genesisTime } = await deployDany({
        numSensors: 2,
        numParticipants: 3,
        t: 1,
        s0: 5n,
      });
      const addr = await channel.getAddress();
      const ts = BigInt(genesisTime + 5);
      const m1 = await signSensorMessage(sensors[0], addr, 10n, ts);
      const m2 = await signSensorMessage(sensors[1], addr, 20n, ts);

      await time.increaseTo(genesisTime + COLLECTION_DURATION + 1);
      // two different (honest) participants each only saw one of the two sensors
      await channel.connect(participants[0]).openDispute([m1], 1);
      await channel.connect(participants[1]).openDispute([m1, m2], 1); // overlapping, must dedupe

      await time.increaseTo(genesisTime + COLLECTION_DURATION + DISPUTE_DURATION + PROOF_DURATION + 1);
      await channel.resolve(1);
      expect(await channel.getState(1)).to.equal(35n); // 5 + 10 + 20, m1 counted once
      expect(await channel.certificateOf(1)).to.deep.equal([false, 0n]); // decided via resolve(), not prove()
    });
  });

  describe("permissionless calls", () => {
    it("allows a third party (not a channel participant) to submit a valid proof on someone's behalf", async () => {
      const { channel, sensors, participants, genesisTime } = await deployDany({
        numSensors: 1,
        numParticipants: 2,
        t: 1,
      });
      const addr = await channel.getAddress();
      const ts = BigInt(genesisTime + 5);
      const m = await signSensorMessage(sensors[0], addr, 12n, ts);
      const proof = await buildAgreementProof(addr, 1n, [m], 12n, participants);
      const relayer = (await ethers.getSigners())[5];

      await time.increaseTo(genesisTime + COLLECTION_DURATION + DISPUTE_DURATION + 1);
      await expect(channel.connect(relayer).prove(proof, 1)).to.not.be.reverted;
      expect(await channel.getState(1)).to.equal(12n);
    });
  });
});
