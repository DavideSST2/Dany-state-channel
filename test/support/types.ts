export interface SensorMessageStruct {
  sensor: string;
  value: bigint;
  timestamp: bigint;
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
