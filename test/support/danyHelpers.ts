import { hashState, hashView, signPP, Signable } from "./crypto";
import { AgreementProofStruct, SensorMessageStruct } from "./types";

/**
 * Builds a valid AgreementProof {state, ppSet}: every participant signs a matching
 * <PP, round, h(view), h(state)>, exactly reproducing Dany's PROOF-OF-AGREEMENT step
 * for the case where all participants agree.
 */
export async function buildAgreementProof(
  channelAddress: string,
  round: bigint,
  view: SensorMessageStruct[],
  state: bigint,
  participants: Signable[]
): Promise<AgreementProofStruct> {
  const viewHash = hashView(view);
  const stateHash = hashState(state);
  const ppSet = await Promise.all(
    participants.map(async (p) => ({
      participant: p.address,
      round,
      viewHash,
      stateHash,
      signature: await signPP(p, channelAddress, round, viewHash, stateHash),
    }))
  );
  return { state, ppSet };
}
