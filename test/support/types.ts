export interface SensorMessageStruct {
  sensor: string;
  sequence: bigint;
  timestamp: bigint;
  value: bigint;
  signature: string;
}

export interface ProofOfParticipationStruct {
  participant: string;
  round: bigint;
  viewHash: string;
  stateHash: string;
  signature: string;
}

export interface AgreementProofStruct {
  state: bigint;
  ppSet: ProofOfParticipationStruct[];
}
