import { ethers } from "hardhat";
import { Wallet, keccak256, toUtf8Bytes } from "ethers";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import { OFDSChannel, DanyChannel } from "../../typechain-types";

export const DEFAULT_S0 = 0n;
// Simulated schedule (seconds of simulated block time). These are controlled-benchmark values,
// not a validated production timing configuration (see paper, Section 6.4).
export const COLLECTION_DURATION = 100; // w_c
export const GRACE_DURATION = 20; // g (ODFS)
export const SUBMISSION_DURATION = 50; // w_s (ODFS)
export const OFFCHAIN_DURATION = 60; // w_o (Dany)
export const DISPUTE_DURATION = 50; // w_d (Dany)
export const PROOF_DURATION = 50; // w_p (Dany)
export const RESERVE_DURATION = 30; // w_r (both)
export const DEFAULT_MAX_VIEW_SIZE = 4096; // w_max
export const GENESIS_BUFFER = 20;

export function makeSensors(n: number): Wallet[] {
  // Deterministic, not Wallet.createRandom(): sensor index i always yields the same keypair, so
  // an otherwise-identical scenario produces byte-identical calldata (addresses, signatures) --
  // and hence identical gasUsed -- on every run. This matters for the eval suite's gas benchmarks
  // to be reproducible; it's a strict improvement for the correctness suite too (same addresses
  // in every trace/error message run to run), with no downside since each test deploys its own
  // fresh contract regardless.
  return Array.from({ length: n }, (_, i) => new Wallet(keccak256(toUtf8Bytes(`sensor-${i}`))));
}

export async function fundedParticipants(n: number) {
  const signers = await ethers.getSigners();
  if (signers.length < n) {
    throw new Error(`Need ${n} funded signers, hardhat only provided ${signers.length}`);
  }
  return signers.slice(0, n);
}

export async function futureGenesis(): Promise<number> {
  return (await time.latest()) + GENESIS_BUFFER;
}

export interface OFDSSetup {
  channel: OFDSChannel;
  sensors: Wallet[];
  participants: Awaited<ReturnType<typeof fundedParticipants>>;
  genesisTime: number;
  t: number;
}

export async function deployOFDS(params: {
  numSensors: number;
  numParticipants: number;
  t: number;
  s0?: bigint;
  collectionDuration?: number;
  graceDuration?: number;
  submissionDuration?: number;
  reserveDuration?: number;
  maxViewSize?: number;
  genesisTime?: number;
}): Promise<OFDSSetup> {
  const sensors = makeSensors(params.numSensors);
  const participants = await fundedParticipants(params.numParticipants);
  const genesisTime = params.genesisTime ?? (await futureGenesis());

  const factory = await ethers.getContractFactory("OFDSChannel");
  const channel = await factory.deploy(
    sensors.map((s) => s.address),
    participants.map((p) => p.address),
    params.t,
    params.s0 ?? DEFAULT_S0,
    genesisTime,
    params.collectionDuration ?? COLLECTION_DURATION,
    params.graceDuration ?? GRACE_DURATION,
    params.submissionDuration ?? SUBMISSION_DURATION,
    params.reserveDuration ?? RESERVE_DURATION,
    params.maxViewSize ?? DEFAULT_MAX_VIEW_SIZE
  );
  await channel.waitForDeployment();

  return { channel, sensors, participants, genesisTime, t: params.t };
}

export interface DanySetup {
  channel: DanyChannel;
  sensors: Wallet[];
  participants: Awaited<ReturnType<typeof fundedParticipants>>;
  genesisTime: number;
  t: number;
}

export async function deployDany(params: {
  numSensors: number;
  numParticipants: number;
  t: number;
  s0?: bigint;
  collectionDuration?: number;
  offchainDuration?: number;
  disputeDuration?: number;
  proofDuration?: number;
  reserveDuration?: number;
  maxViewSize?: number;
  genesisTime?: number;
}): Promise<DanySetup> {
  const sensors = makeSensors(params.numSensors);
  const participants = await fundedParticipants(params.numParticipants);
  const genesisTime = params.genesisTime ?? (await futureGenesis());

  const factory = await ethers.getContractFactory("DanyChannel");
  const channel = await factory.deploy(
    sensors.map((s) => s.address),
    participants.map((p) => p.address),
    params.t,
    params.s0 ?? DEFAULT_S0,
    genesisTime,
    {
      collection: params.collectionDuration ?? COLLECTION_DURATION,
      offchain: params.offchainDuration ?? OFFCHAIN_DURATION,
      dispute: params.disputeDuration ?? DISPUTE_DURATION,
      proof: params.proofDuration ?? PROOF_DURATION,
      reserve: params.reserveDuration ?? RESERVE_DURATION,
    },
    params.maxViewSize ?? DEFAULT_MAX_VIEW_SIZE
  );
  await channel.waitForDeployment();

  return { channel, sensors, participants, genesisTime, t: params.t };
}
