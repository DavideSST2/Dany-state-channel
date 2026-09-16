// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// A single reading broadcast and signed by a sensor device d in D.
struct SensorMessage {
    address sensor;
    int256 value;
    uint256 timestamp;
    bytes signature;
}

/// A single participant's signed <PP, i, h(view), h(state)> message.
struct ProofOfParticipation {
    address participant;
    uint256 round;
    bytes32 viewHash;
    bytes32 stateHash;
    bytes signature;
}

/// A round-i proof of agreement: {s_i, ppSet}. Valid only if ppSet carries one matching,
/// correctly-signed ProofOfParticipation from every participant in P (see DanyChannel.isValidProof).
struct AgreementProof {
    int256 state;
    ProofOfParticipation[] ppSet;
}
