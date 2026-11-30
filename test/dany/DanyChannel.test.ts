import { expect } from "chai";
import { ethers } from "hardhat";
import { Wallet } from "ethers";
import { deployDany, DanySetup } from "../support/fixtures";
import { advanceTo } from "../support/timeHelpers";
import { hashState, hashView, signPP, signSensorMessage } from "../support/crypto";
import { buildAgreementProof } from "../support/danyHelpers";
import { AgreementProofStruct, SensorMessageStruct } from "../support/types";

/** Small helpers that read every phase boundary from the contract instead of hard-coding it. */
async function msgFor(setup: DanySetup, i: number, sensorIdx: number, value: bigint, seq: bigint, offset = 5) {
  const ts = BigInt(Number(await setup.channel.collectionWindowStart(i)) + offset);
  return signSensorMessage(setup.sensors[sensorIdx], value, ts, seq);
}
async function toDispute(setup: DanySetup, i: number) {
  await advanceTo(Number(await setup.channel.disputeWindowStart(i)));
}
async function toProof(setup: DanySetup, i: number) {
  await advanceTo(Number(await setup.channel.proofWindowStart(i)));
}
async function toResolve(setup: DanySetup, i: number) {
  await advanceTo(Number(await setup.channel.proofWindowEnd(i)));
}
async function proofFor(setup: DanySetup, i: number, view: SensorMessageStruct[], state: bigint) {
  return buildAgreementProof(await setup.channel.getAddress(), BigInt(i), view, state, setup.participants);
}

describe("DanyChannel", () => {
  describe("schedule", () => {
    it("has run length L = w_c + w_o + w_d + w_p + w_r and the phase boundaries of Section 4.1", async () => {
      const s = await deployDany({ numSensors: 1, numParticipants: 2, t: 3 });
      const c = s.channel;
      const L = Number(await c.roundDuration());
      expect(L).to.equal(100 + 60 + 50 + 50 + 30);
      const a2 = Number(await c.collectionWindowStart(2));
      expect(a2).to.equal(s.genesisTime + L);
      expect(Number(await c.disputeWindowStart(2))).to.equal(a2 + 100 + 60);
      expect(Number(await c.proofWindowStart(2))).to.equal(a2 + 100 + 60 + 50);
      expect(Number(await c.proofWindowEnd(2))).to.equal(a2 + 100 + 60 + 50 + 50);
    });
  });

  describe("ValidView", () => {
    it("accepts a canonically ordered view of in-window, correctly signed messages", async () => {
      const s = await deployDany({ numSensors: 3, numParticipants: 2, t: 1 });
      const view = [await msgFor(s, 1, 0, 1n, 1n), await msgFor(s, 1, 1, 2n, 1n), await msgFor(s, 1, 2, 3n, 1n)];
      const sorted = [...view].sort((a, b) => (BigInt(a.sensor) < BigInt(b.sensor) ? -1 : 1));
      expect(await s.channel.isValidView(sorted, 1)).to.equal(true);
      expect(await s.channel.isValidView([...sorted].reverse(), 1)).to.equal(false); // not canonical
    });

    it("rejects a duplicate identifier (device, sequence) inside one view", async () => {
      const s = await deployDany({ numSensors: 1, numParticipants: 2, t: 1 });
      const m = await msgFor(s, 1, 0, 1n, 7n);
      expect(await s.channel.isValidView([m, m], 1)).to.equal(false);
    });

    it("keeps repeated equal payloads distinct when their sequence numbers differ", async () => {
      const s = await deployDany({ numSensors: 1, numParticipants: 2, t: 1 });
      const m1 = await msgFor(s, 1, 0, 5n, 1n);
      const m2 = await msgFor(s, 1, 0, 5n, 2n);
      expect(await s.channel.isValidView([m1, m2], 1)).to.equal(true);
    });

    it("uses the half-open collection interval [a_i, a_i + w_c)", async () => {
      const s = await deployDany({ numSensors: 1, numParticipants: 2, t: 2 });
      const start = Number(await s.channel.collectionWindowStart(1));
      const end = Number(await s.channel.collectionWindowEnd(1));
      const atStart = await signSensorMessage(s.sensors[0], 1n, BigInt(start), 1n);
      const lastIn = await signSensorMessage(s.sensors[0], 1n, BigInt(end - 1), 2n);
      const atEnd = await signSensorMessage(s.sensors[0], 1n, BigInt(end), 3n);
      expect(await s.channel.isValidView([atStart], 1)).to.equal(true);
      expect(await s.channel.isValidView([lastIn], 1)).to.equal(true);
      expect(await s.channel.isValidView([atEnd], 1)).to.equal(false);
    });

    it("rejects views larger than w_max", async () => {
      const s = await deployDany({ numSensors: 3, numParticipants: 2, t: 1, maxViewSize: 2 });
      const view = [await msgFor(s, 1, 0, 1n, 1n, 1), await msgFor(s, 1, 1, 1n, 1n, 2), await msgFor(s, 1, 2, 1n, 1n, 3)];
      expect(await s.channel.isValidView(view.slice(0, 2), 1)).to.equal(true);
      expect(await s.channel.isValidView(view, 1)).to.equal(false);
    });

    it("rejects messages from unregistered devices and forged signatures", async () => {
      const s = await deployDany({ numSensors: 1, numParticipants: 2, t: 1 });
      const ts = BigInt(Number(await s.channel.collectionWindowStart(1)) + 5);
      const stranger = Wallet.createRandom();
      expect(await s.channel.isValidView([await signSensorMessage(stranger, 1n, ts, 1n)], 1)).to.equal(false);
      const m = await msgFor(s, 1, 0, 1n, 1n);
      expect(await s.channel.isValidView([{ ...m, value: 2n }], 1)).to.equal(false);
    });
  });

  describe("ValidProof", () => {
    it("accepts one matching, correctly signed proof-piece per participant", async () => {
      const s = await deployDany({ numSensors: 1, numParticipants: 3, t: 1 });
      const m = await msgFor(s, 1, 0, 4n, 1n);
      expect(await s.channel.isValidProof(await proofFor(s, 1, [m], 4n), 1)).to.equal(true);
    });

    it("rejects missing, duplicate and non-participant signers", async () => {
      const s = await deployDany({ numSensors: 1, numParticipants: 3, t: 1 });
      const addr = await s.channel.getAddress();
      const m = await msgFor(s, 1, 0, 4n, 1n);
      const p = s.participants;
      const outsider = (await ethers.getSigners())[40];
      expect(await s.channel.isValidProof(await buildAgreementProof(addr, 1n, [m], 4n, p.slice(0, 2)), 1)).to.equal(false);
      expect(await s.channel.isValidProof(await buildAgreementProof(addr, 1n, [m], 4n, [p[0], p[0], p[1]]), 1)).to.equal(false);
      expect(await s.channel.isValidProof(await buildAgreementProof(addr, 1n, [m], 4n, [p[0], p[1], outsider]), 1)).to.equal(false);
    });

    it("rejects wrong run, disagreeing view hashes, wrong state and tampered signatures", async () => {
      const s = await deployDany({ numSensors: 2, numParticipants: 3, t: 2 });
      const m = await msgFor(s, 1, 0, 4n, 1n);
      const good = await proofFor(s, 1, [m], 4n);
      expect(await s.channel.isValidProof(good, 2)).to.equal(false); // signed for run 1
      expect(await s.channel.isValidProof({ ...good, state: 5n }, 1)).to.equal(false);
      const other = await msgFor(s, 1, 1, 9n, 1n);
      const addr = await s.channel.getAddress();
      const vh = hashView([other]);
      const sh = hashState(4n);
      const odd = { participant: s.participants[2].address, round: 1n, viewHash: vh, stateHash: sh, signature: await signPP(s.participants[2], addr, 1n, vh, sh) };
      expect(await s.channel.isValidProof({ state: 4n, ppSet: [good.ppSet[0], good.ppSet[1], odd] }, 1)).to.equal(false);
      const tampered = { ...good.ppSet[0], signature: good.ppSet[1].signature };
      expect(await s.channel.isValidProof({ state: 4n, ppSet: [tampered, good.ppSet[1], good.ppSet[2]] }, 1)).to.equal(false);
    });

    it("binds the chain id: proof-pieces signed for another chain are rejected", async () => {
      const s = await deployDany({ numSensors: 1, numParticipants: 2, t: 1 });
      const addr = await s.channel.getAddress();
      const m = await msgFor(s, 1, 0, 4n, 1n);
      const vh = hashView([m]);
      const sh = hashState(4n);
      const ppSet = await Promise.all(
        s.participants.map(async (p) => ({ participant: p.address, round: 1n, viewHash: vh, stateHash: sh, signature: await signPP(p, addr, 1n, vh, sh, 1n) }))
      );
      expect(await s.channel.isValidProof({ state: 4n, ppSet }, 1)).to.equal(false);
    });

    it("binds the contract address: proof-pieces for another deployment are rejected", async () => {
      const s1 = await deployDany({ numSensors: 1, numParticipants: 2, t: 1 });
      const s2 = await deployDany({ numSensors: 1, numParticipants: 2, t: 1, genesisTime: s1.genesisTime + 1 });
      const m = await msgFor(s1, 1, 0, 4n, 1n);
      const proof = await proofFor(s1, 1, [m], 4n);
      expect(await s2.channel.isValidProof(proof, 1)).to.equal(false);
    });

    it("rejects construction with more than 256 participants", async () => {
      const factory = await ethers.getContractFactory("DanyChannel");
      const many = Array.from({ length: 257 }, () => Wallet.createRandom().address);
      const now = (await ethers.provider.getBlock("latest"))!.timestamp + 100;
      await expect(
        factory.deploy([Wallet.createRandom().address], many, 1, 0, now, { collection: 1, offchain: 1, dispute: 1, proof: 1, reserve: 1 }, 10)
      ).to.be.revertedWith("too many participants for bitmap dedup");
    });
  });

  describe("openDispute (Figures 4-5: CheckContribution)", () => {
    it("run 1 binds previousState to s0 and records the contribution", async () => {
      const s = await deployDany({ numSensors: 1, numParticipants: 2, t: 1, s0: 10n });
      const m = await msgFor(s, 1, 0, 3n, 1n);
      await toDispute(s, 1);
      await s.channel.connect(s.participants[0]).openDispute([m], 1);
      expect(await s.channel.disputeOpened(1)).to.equal(true);
      expect(await s.channel.hasSubmitted(1, s.participants[0].address)).to.equal(true);
      await toResolve(s, 1);
      await s.channel.resolve(1);
      expect(await s.channel.getState(1)).to.equal(13n);
    });

    it("rejects a caller that is not a participant", async () => {
      const s = await deployDany({ numSensors: 1, numParticipants: 2, t: 1 });
      const outsider = (await ethers.getSigners())[40];
      const m = await msgFor(s, 1, 0, 3n, 1n);
      await toDispute(s, 1);
      await expect(s.channel.connect(outsider).openDispute([m], 1)).to.be.revertedWith("not a participant");
    });

    it("accepts at most one contribution per participant and run (both overloads)", async () => {
      const s = await deployDany({ numSensors: 2, numParticipants: 2, t: 3 });
      const m = await msgFor(s, 1, 0, 3n, 1n);
      await toDispute(s, 1);
      await s.channel.connect(s.participants[0]).openDispute([m], 1);
      await expect(s.channel.connect(s.participants[0]).openDispute([m], 1)).to.be.revertedWith(
        "already contributed to this dispute"
      );
      // run 2 via the proof-carrying overload, predecessor off-chain
      const s2 = await deployDany({ numSensors: 1, numParticipants: 2, t: 3 });
      const m1 = await msgFor(s2, 1, 0, 3n, 1n);
      const prev = await proofFor(s2, 1, [m1], 3n);
      const m2 = await msgFor(s2, 2, 0, 4n, 2n);
      await toDispute(s2, 2);
      await s2.channel.connect(s2.participants[1]).openDisputeWithProof([m2], prev, 2);
      await expect(s2.channel.connect(s2.participants[1]).openDisputeWithProof([m2], prev, 2)).to.be.revertedWith(
        "already contributed to this dispute"
      );
    });

    it("rejects outside the half-open dispute window", async () => {
      const s = await deployDany({ numSensors: 1, numParticipants: 2, t: 1 });
      const m = await msgFor(s, 1, 0, 3n, 1n);
      await advanceTo(Number(await s.channel.disputeWindowStart(1)) - 2);
      await expect(s.channel.connect(s.participants[0]).openDispute([m], 1)).to.be.revertedWith("not in dispute window");
      await advanceTo(Number(await s.channel.disputeWindowEnd(1)));
      await expect(s.channel.connect(s.participants[0]).openDispute([m], 1)).to.be.revertedWith("not in dispute window");
    });

    it("rejects an invalid view as a whole", async () => {
      const s = await deployDany({ numSensors: 1, numParticipants: 2, t: 1 });
      const m = await msgFor(s, 1, 0, 3n, 1n);
      await toDispute(s, 1);
      await expect(s.channel.connect(s.participants[0]).openDispute([{ ...m, value: 4n }], 1)).to.be.revertedWith("invalid view");
    });

    it("run i>1 without a proof requires state[i-1] decided", async () => {
      const s = await deployDany({ numSensors: 1, numParticipants: 2, t: 2 });
      const m = await msgFor(s, 2, 0, 3n, 1n);
      await toDispute(s, 2);
      await expect(s.channel.connect(s.participants[0]).openDispute([m], 2)).to.be.revertedWith(
        "previous round not decided: use openDisputeWithProof"
      );
    });

    it("openDisputeWithProof chains from an off-chain predecessor certificate", async () => {
      const s = await deployDany({ numSensors: 1, numParticipants: 2, t: 2 });
      const m1 = await msgFor(s, 1, 0, 10n, 1n);
      const prev = await proofFor(s, 1, [m1], 10n);
      const m2 = await msgFor(s, 2, 0, 7n, 2n);
      await toDispute(s, 2);
      await s.channel.connect(s.participants[0]).openDisputeWithProof([m2], prev, 2);
      await toResolve(s, 2);
      await s.channel.resolve(2);
      expect(await s.channel.getState(2)).to.equal(17n);
    });

    it("openDisputeWithProof is rejected for run 1, with an invalid proof, or once i-1 is decided", async () => {
      const s = await deployDany({ numSensors: 1, numParticipants: 2, t: 2 });
      const m1 = await msgFor(s, 1, 0, 10n, 1n);
      const prev = await proofFor(s, 1, [m1], 10n);
      await toDispute(s, 1);
      await expect(s.channel.connect(s.participants[0]).openDisputeWithProof([m1], prev, 1)).to.be.revertedWith(
        "previous round decided: use openDispute"
      );
      await s.channel.connect(s.participants[0]).openDispute([m1], 1);
      await toProof(s, 1);
      await s.channel.prove(prev, 1);
      const m2 = await msgFor(s, 2, 0, 7n, 2n);
      await toDispute(s, 2);
      await expect(s.channel.connect(s.participants[1]).openDisputeWithProof([m2], prev, 2)).to.be.revertedWith(
        "previous round decided: use openDispute"
      );
      const s2 = await deployDany({ numSensors: 1, numParticipants: 2, t: 2 });
      const bad: AgreementProofStruct = { ...(await proofFor(s2, 1, [m1], 10n)), state: 11n };
      const m2b = await msgFor(s2, 2, 0, 7n, 2n);
      await toDispute(s2, 2);
      await expect(s2.channel.connect(s2.participants[0]).openDisputeWithProof([m2b], bad, 2)).to.be.revertedWith(
        "invalid previous proof"
      );
    });

    it("unions contributions with (device, sequence) deduplication", async () => {
      const s = await deployDany({ numSensors: 2, numParticipants: 2, t: 1 });
      const a = await msgFor(s, 1, 0, 10n, 1n);
      const b = await msgFor(s, 1, 1, 20n, 1n);
      const both = [a, b].sort((x, y) => (BigInt(x.sensor) < BigInt(y.sensor) ? -1 : 1));
      await toDispute(s, 1);
      await s.channel.connect(s.participants[0]).openDispute([a], 1);
      await s.channel.connect(s.participants[1]).openDispute(both, 1);
      expect((await s.channel.viewOf(1)).length).to.equal(2);
      await toResolve(s, 1);
      await s.channel.resolve(1);
      expect(await s.channel.getState(1)).to.equal(30n);
    });
  });

  describe("prove", () => {
    it("decides the final run in its proof window even without a dispute", async () => {
      const s = await deployDany({ numSensors: 1, numParticipants: 2, t: 1 });
      const m = await msgFor(s, 1, 0, 12n, 1n);
      await toProof(s, 1);
      await s.channel.prove(await proofFor(s, 1, [m], 12n), 1);
      expect(await s.channel.decided(1)).to.equal(true);
      expect(await s.channel.certificateOf(1)).to.deep.equal([true, 12n]);
    });

    it("requires i = t or dispute[i] (Figure 4 guard)", async () => {
      const s = await deployDany({ numSensors: 1, numParticipants: 2, t: 2 });
      const m = await msgFor(s, 1, 0, 12n, 1n);
      const proof = await proofFor(s, 1, [m], 12n);
      await toProof(s, 1);
      await expect(s.channel.prove(proof, 1)).to.be.revertedWith("prove only for the final run or a disputed run");
    });

    it("accepts a certificate for a disputed non-final run, disabling resolve", async () => {
      const s = await deployDany({ numSensors: 1, numParticipants: 2, t: 2 });
      const m = await msgFor(s, 1, 0, 12n, 1n);
      await toDispute(s, 1);
      await s.channel.connect(s.participants[0]).openDispute([m], 1);
      await toProof(s, 1);
      await s.channel.connect(s.participants[1]).prove(await proofFor(s, 1, [m], 12n), 1);
      await toResolve(s, 1);
      await expect(s.channel.resolve(1)).to.be.revertedWith("round already decided");
    });

    it("rejects outside the proof window, invalid proofs and double decisions", async () => {
      const s = await deployDany({ numSensors: 1, numParticipants: 2, t: 1 });
      const m = await msgFor(s, 1, 0, 12n, 1n);
      const proof = await proofFor(s, 1, [m], 12n);
      await toDispute(s, 1);
      await expect(s.channel.prove(proof, 1)).to.be.revertedWith("not in proof window");
      await toProof(s, 1);
      await expect(s.channel.prove({ ...proof, state: 13n }, 1)).to.be.revertedWith("invalid proof");
      await s.channel.prove(proof, 1);
      await expect(s.channel.prove(proof, 1)).to.be.revertedWith("round already decided");
      await toResolve(s, 1);
      await expect(s.channel.prove(proof, 1)).to.be.revertedWith("not in proof window");
    });

    it("is permissionless: any holder of a valid certificate may submit it", async () => {
      const s = await deployDany({ numSensors: 1, numParticipants: 2, t: 1 });
      const outsider = (await ethers.getSigners())[40];
      const m = await msgFor(s, 1, 0, 12n, 1n);
      await toProof(s, 1);
      await s.channel.connect(outsider).prove(await proofFor(s, 1, [m], 12n), 1);
      expect(await s.channel.getState(1)).to.equal(12n);
    });
  });

  describe("resolve", () => {
    it("rejects before the proof window ends, without a dispute, and out of range", async () => {
      const s = await deployDany({ numSensors: 1, numParticipants: 2, t: 1 });
      const m = await msgFor(s, 1, 0, 1n, 1n);
      await toDispute(s, 1);
      await expect(s.channel.resolve(1)).to.be.revertedWith("proof window not over yet");
      await toResolve(s, 1);
      await expect(s.channel.resolve(1)).to.be.revertedWith("no dispute was opened");
      await expect(s.channel.resolve(2)).to.be.revertedWith("round out of range");
      void m;
    });

    it("is callable by any party once ProofWindow(i) has expired", async () => {
      const s = await deployDany({ numSensors: 1, numParticipants: 2, t: 1 });
      const outsider = (await ethers.getSigners())[40];
      const m = await msgFor(s, 1, 0, 5n, 1n);
      await toDispute(s, 1);
      await s.channel.connect(s.participants[0]).openDispute([m], 1);
      await toResolve(s, 1);
      await s.channel.connect(outsider).resolve(1);
      expect(await s.channel.certificateOf(1)).to.deep.equal([false, 5n]);
    });

    it("resolution completes before the next run's collection window (resolution reserve w_r)", async () => {
      const s = await deployDany({ numSensors: 1, numParticipants: 2, t: 2 });
      const reserveEnd = Number(await s.channel.proofWindowEnd(1)) + Number(await s.channel.reserveDuration());
      expect(reserveEnd).to.equal(Number(await s.channel.collectionWindowStart(2)));
    });
  });
});
