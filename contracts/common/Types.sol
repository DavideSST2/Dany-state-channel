// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// A single authenticated reading m produced and signed by a trusted device d in D.
/// Its authenticated identifier is (sensor, sequence): a trusted device never signs two different
/// contents under the same identifier (paper, Section 4). The signed payload is
/// keccak256(abi.encode("SENSOR", sensor, sequence, timestamp, value)) (EIP-191 prefixed).
struct SensorMessage {
    address sensor;
    uint64 sequence;
    uint64 timestamp;
    int128 value;
    bytes signature;
}

/// The part of an accepted sensor message that the contract keeps in view[i]. The device signature
/// is verified on acceptance (ValidView) and is not needed afterwards, so it is not persisted.
/// Packed into two storage slots.
struct StoredMessage {
    address sensor;
    uint64 sequence;
    uint64 timestamp;
    int128 value;
}

/// A single participant's signed proof-piece <PP, Chid, i, h(view), h(state)>, with
/// Chid = (chainId, address(SC)). The signed payload is
/// keccak256(abi.encode("PP", block.chainid, address(this), round, viewHash, stateHash)).
struct ProofOfParticipation {
    address participant;
    uint256 round;
    bytes32 viewHash;
    bytes32 stateHash;
    bytes signature;
}

/// A round-i proof of agreement: <s_i, ppSet>. Valid only if ppSet carries exactly one matching,
/// correctly-signed ProofOfParticipation from every participant in P (DanyChannel.isValidProof).
struct AgreementProof {
    int256 state;
    ProofOfParticipation[] ppSet;
}
