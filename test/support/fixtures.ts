import { ethers } from "hardhat";
import { Wallet, keccak256, toUtf8Bytes } from "ethers";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import { OFDSChannel, DanyChannel } from "../../typechain-types";

export const DEFAULT_S0 = 0n;
export const COLLECTION_DURATION = 100;
export const SUBMISSION_GRACE_DURATION = 50;
export const DISPUTE_DURATION = 50;
export const PROOF_DURATION = 50;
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
  submissionGraceDuration?: number;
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
    params.submissionGraceDuration ?? SUBMISSION_GRACE_DURATION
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
  disputeDuration?: number;
  proofDuration?: number;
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
    params.collectionDuration ?? COLLECTION_DURATION,
    params.disputeDuration ?? DISPUTE_DURATION,
    params.proofDuration ?? PROOF_DURATION
  );
  await channel.waitForDeployment();

  return { channel, sensors, participants, genesisTime, t: params.t };
}
