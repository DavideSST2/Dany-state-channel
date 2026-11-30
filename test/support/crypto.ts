import { AbiCoder, keccak256, getBytes, id } from "ethers";
import { SensorMessageStruct } from "./types";

/** Anything that can sign an off-chain message: sensor wallets and Hardhat's funded signers alike. */
export interface Signable {
  address: string;
  signMessage(message: Uint8Array | string): Promise<string>;
}

const coder = AbiCoder.defaultAbiCoder();
const SENSOR_TAG = id("SENSOR");
const PP_TAG = id("PP");

/** Hardhat Network's chain id; bound into every proof-piece as part of Chid = (chainId, address). */
export const HARDHAT_CHAIN_ID = 31337n;

/** Builds and signs a SensorMessage exactly as WindowedChannel.sensorDigest expects it. */
export async function signSensorMessage(
  sensor: Signable,
  value: bigint,
  timestamp: bigint,
  sequence: bigint
): Promise<SensorMessageStruct> {
  const digest = keccak256(
    coder.encode(
      ["bytes32", "address", "uint64", "uint64", "int128"],
      [SENSOR_TAG, sensor.address, sequence, timestamp, value]
    )
  );
  const signature = await sensor.signMessage(getBytes(digest));
  return { sensor: sensor.address, sequence, timestamp, value, signature };
}

/** Canonical message order (timestamp, device, sequence), as required by ValidView. */
export function compareCanonical(a: SensorMessageStruct, b: SensorMessageStruct): number {
  if (a.timestamp !== b.timestamp) return a.timestamp < b.timestamp ? -1 : 1;
  const sa = BigInt(a.sensor);
  const sb = BigInt(b.sensor);
  if (sa !== sb) return sa < sb ? -1 : 1;
  if (a.sequence !== b.sequence) return a.sequence < b.sequence ? -1 : 1;
  return 0;
}

/** Deduplicates by (device, sequence) and returns the canonical encoding seq(X). */
export function canonical(messages: SensorMessageStruct[]): SensorMessageStruct[] {
  const seen = new Set<string>();
  const out: SensorMessageStruct[] = [];
  for (const m of messages) {
    const k = `${m.sensor.toLowerCase()}-${m.sequence}`;
    if (!seen.has(k)) {
      seen.add(k);
      out.push(m);
    }
  }
  return out.sort(compareCanonical);
}

/** Signs <PP, Chid, i, viewHash, stateHash> exactly as DanyChannel.ppDigest expects it. */
export async function signPP(
  participant: Signable,
  channelAddress: string,
  round: bigint,
  viewHash: string,
  stateHash: string,
  chainId: bigint = HARDHAT_CHAIN_ID
): Promise<string> {
  const digest = keccak256(
    coder.encode(
      ["bytes32", "uint256", "address", "uint256", "bytes32", "bytes32"],
      [PP_TAG, chainId, channelAddress, round, viewHash, stateHash]
    )
  );
  return participant.signMessage(getBytes(digest));
}

export function hashState(state: bigint): string {
  return keccak256(coder.encode(["int256"], [state]));
}

/**
 * h(X) for a view X: hash of the canonical encoding seq(X) of its (device, sequence, timestamp,
 * value) contents. Two participants holding the same set obtain the same hash regardless of
 * reception order. Used only off-chain (proof-pieces carry it; the contract never recomputes it).
 */
export function hashView(messages: SensorMessageStruct[]): string {
  const seq = canonical(messages);
  return keccak256(
    coder.encode(
      ["tuple(address,uint64,uint64,int128)[]"],
      [seq.map((m) => [m.sensor, m.sequence, m.timestamp, m.value])]
    )
  );
}
