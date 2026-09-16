import { AbiCoder, keccak256, getBytes } from "ethers";
import { SensorMessageStruct } from "./types";

/** Anything that can sign an off-chain message: sensor wallets and Hardhat's funded signers alike. */
export interface Signable {
  address: string;
  signMessage(message: Uint8Array | string): Promise<string>;
}

const coder = AbiCoder.defaultAbiCoder();

/** Digest identifying a single reading instance, mirrors Aggregator.digest in Solidity. */
export function messageDigest(sensor: string, value: bigint, timestamp: bigint): string {
  return keccak256(coder.encode(["address", "int256", "uint256"], [sensor, value, timestamp]));
}

/** Builds and signs a SensorMessage exactly as WindowedChannel.isValidView expects it. */
export async function signSensorMessage(
  sensor: Signable,
  channelAddress: string,
  value: bigint,
  timestamp: bigint
): Promise<SensorMessageStruct> {
  const digest = keccak256(
    coder.encode(
      ["address", "address", "int256", "uint256"],
      [channelAddress, sensor.address, value, timestamp]
    )
  );
  const signature = await sensor.signMessage(getBytes(digest));
  return { sensor: sensor.address, value, timestamp, signature };
}

/** Signs a <PP, i, viewHash, stateHash> message exactly as DanyChannel.isValidProof expects it. */
export async function signPP(
  participant: Signable,
  channelAddress: string,
  round: bigint,
  viewHash: string,
  stateHash: string
): Promise<string> {
  const digest = keccak256(
    coder.encode(
      ["address", "string", "uint256", "bytes32", "bytes32"],
      [channelAddress, "PP", round, viewHash, stateHash]
    )
  );
  return participant.signMessage(getBytes(digest));
}

export function hashState(state: bigint): string {
  return keccak256(coder.encode(["int256"], [state]));
}

/**
 * Canonical, order-independent hash of a view (a *set* of sensor messages): sort by each
 * message's own digest, then hash the sorted list. Two participants who assembled the same set
 * of readings via different network orderings must produce the same viewHash.
 */
export function hashView(messages: SensorMessageStruct[]): string {
  const digests = messages
    .map((m) => messageDigest(m.sensor, m.value, m.timestamp))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return keccak256(coder.encode(["bytes32[]"], [digests]));
}
