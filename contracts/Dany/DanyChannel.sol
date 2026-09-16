// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";
import {WindowedChannel} from "../common/WindowedChannel.sol";
import {SensorMessage, ProofOfParticipation, AgreementProof} from "../common/Types.sol";
import {Aggregator} from "../common/Aggregator.sol";

/// SC(D, P, SM, t): the Dany state-channel construction (see README.md).
contract DanyChannel is WindowedChannel {
    uint256 public immutable disputeDuration;
    uint256 public immutable proofDuration;

    mapping(uint256 => int256) private _state; // state decided by the blockchain
    mapping(uint256 => bool) public decided; // TRUE if round i's state has been decided
    mapping(uint256 => bool) public dispute; // TRUE if a dispute has been opened for round i

    mapping(uint256 => int256) private _previousState; // s_{i-1} used to resolve round i
    mapping(uint256 => bool) private _hasPreviousState; // tracks whether previousState[i] is set

    // certificate[i], if any: the proof submitted for round i via prove(), kept purely as a
    // queryable record of how the round was decided. resolve() never reads it -- it always
    // recomputes from view[i]/previousState[i] -- since prove() already sets decided[i] = true in
    // the same call that sets a certificate, so resolve() (which requires decided[i] == false)
    // could never actually see one. Callers (e.g. an off-chain process reconciling its own proof
    // against the on-chain outcome) use certificateOf(i) to tell whether a round's decided state
    // came from prove() or from resolve()'s fallback.
    mapping(uint256 => bool) private _hasCertificate;
    mapping(uint256 => int256) private _certificateState;

    constructor(
        address[] memory _sensors,
        address[] memory _participants,
        uint256 _t,
        int256 _s0,
        uint256 _genesisTime,
        uint256 _collectionDuration,
        uint256 _disputeDuration,
        uint256 _proofDuration
    )
        WindowedChannel(
            _sensors,
            _requireBitmapCapacity(_participants),
            _t,
            _s0,
            _genesisTime,
            _collectionDuration
        )
    {
        require(_disputeDuration > 0, "dispute window must be positive");
        require(_proofDuration > 0, "proof window must be positive");
        disputeDuration = _disputeDuration;
        proofDuration = _proofDuration;
    }

    // Checked as part of evaluating the WindowedChannel(...) constructor arguments above -- i.e.
    // before its per-participant storage-writing loop runs -- so an oversized participant set is
    // rejected cheaply instead of only after paying for (and possibly running out of gas during)
    // that loop. isValidProof's duplicate-signer check packs participant membership into a
    // uint256 bitmap, which only has 256 bits to work with.
    function _requireBitmapCapacity(address[] memory p) private pure returns (address[] memory) {
        require(p.length <= 256, "too many participants for bitmap dedup in isValidProof");
        return p;
    }

    function roundDuration() public view override returns (uint256) {
        return collectionDuration + disputeDuration + proofDuration;
    }

    function disputeWindowStart(uint256 i) public view returns (uint256) {
        return collectionWindowEnd(i);
    }

    function disputeWindowEnd(uint256 i) public view returns (uint256) {
        return disputeWindowStart(i) + disputeDuration;
    }

    function proofWindowStart(uint256 i) public view returns (uint256) {
        return disputeWindowEnd(i);
    }

    function proofWindowEnd(uint256 i) public view returns (uint256) {
        return proofWindowStart(i) + proofDuration;
    }

    // ---- query methods ----

    function disputeOpened(uint256 i) external view returns (bool) {
        return dispute[i];
    }

    /// Returns state[i]. Callers must check decided(i) first (see OFDSChannel.getState).
    function getState(uint256 i) external view returns (int256) {
        return _state[i];
    }

    /// certificate[i]: whether prove() has been called for round i, and if so with what state.
    /// Lets an off-chain process tell, once decided(i) is true, whether that happened via its own
    /// (or anyone's) submitted proof or via resolve()'s view-recomputation fallback.
    function certificateOf(uint256 i) external view returns (bool hasCertificate, int256 state) {
        return (_hasCertificate[i], _certificateState[i]);
    }

    // ---- ValidProof ----

    /// ValidProof(proof, i): ppSet must carry exactly one correctly-signed PP message from every
    /// participant in P, all for round i, all agreeing on the same view hash and on h(state).
    function isValidProof(AgreementProof calldata proof, uint256 i) public view returns (bool) {
        uint256 n = participants.length;
        if (proof.ppSet.length != n) return false;

        // Each participant has a fixed 1-based index (<= 256, enforced at construction), so
        // "registered and not already seen in this ppSet" is a single bit-test against a local
        // bitmap instead of an O(n^2) pairwise address comparison.
        uint256 seen = 0;
        for (uint256 a = 0; a < n; a++) {
            uint256 idx1 = participantIndex1[proof.ppSet[a].participant];
            if (idx1 == 0) return false; // not a registered participant
            uint256 bit = 1 << (idx1 - 1);
            if (seen & bit != 0) return false; // this participant already appeared in ppSet
            seen |= bit;
        }

        bytes32 stateHash = keccak256(abi.encode(proof.state));
        bytes32 sharedViewHash = proof.ppSet[0].viewHash;

        for (uint256 a = 0; a < n; a++) {
            ProofOfParticipation calldata pp = proof.ppSet[a];
            if (pp.round != i) return false;
            if (pp.stateHash != stateHash) return false;
            if (pp.viewHash != sharedViewHash) return false;

            bytes32 digest = MessageHashUtils.toEthSignedMessageHash(
                keccak256(abi.encode(address(this), "PP", pp.round, pp.viewHash, pp.stateHash))
            );
            (address recovered, ECDSA.RecoverError err, ) = ECDSA.tryRecover(digest, pp.signature);
            if (err != ECDSA.RecoverError.NoError || recovered != pp.participant) return false;
        }
        return true;
    }

    // ---- main methods ----

    function openDispute(SensorMessage[] calldata W, uint256 i) external {
        require(i >= 1 && i <= t, "round out of range");
        require(block.timestamp >= disputeWindowStart(i) && block.timestamp <= disputeWindowEnd(i), "not in dispute window");
        require(!decided[i], "round already decided");
        require(i == 1 || decided[i - 1], "previous round not decided");
        require(isValidView(W, i), "invalid view");

        int256 computedPrevState = (i == 1) ? s0 : _state[i - 1];
        if (!_hasPreviousState[i]) {
            _previousState[i] = computedPrevState;
            _hasPreviousState[i] = true;
        } else {
            require(_previousState[i] == computedPrevState, "previousState mismatch");
        }

        _mergeView(i, W);
        dispute[i] = true;
    }

    function openDisputeWithProof(SensorMessage[] calldata W, AgreementProof calldata previousProof, uint256 i) external {
        require(i >= 2 && i <= t, "round out of range or has no previous proof: use openDispute for round 1");
        require(block.timestamp >= disputeWindowStart(i) && block.timestamp <= disputeWindowEnd(i), "not in dispute window");
        require(!decided[i], "round already decided");
        // Round i-1 must still be undecided: otherwise state[i-1] is already the authoritative
        // value and this call would be bootstrapping previousState[i] from a proof that may be
        // stale (e.g. if round i-1's dispute fallback in resolve() ended up settling on a
        // different value than the unanimous proof would have).
        require(!decided[i - 1], "previous round already decided: use openDispute");
        require(isValidView(W, i), "invalid view");
        require(isValidProof(previousProof, i - 1), "invalid previous proof");

        if (!_hasPreviousState[i]) {
            _previousState[i] = previousProof.state;
            _hasPreviousState[i] = true;
        } else {
            require(_previousState[i] == previousProof.state, "previousState mismatch");
        }

        _mergeView(i, W);
        dispute[i] = true;
    }

    function prove(AgreementProof calldata proof, uint256 i) external {
        require(i >= 1 && i <= t, "round out of range");
        require(block.timestamp >= proofWindowStart(i) && block.timestamp <= proofWindowEnd(i), "not in proof window");
        require(!decided[i], "round already decided");
        require(isValidProof(proof, i), "invalid proof");

        _hasCertificate[i] = true;
        _certificateState[i] = proof.state;
        _state[i] = proof.state;
        decided[i] = true;
    }

    function resolve(uint256 i) external {
        require(i >= 1 && i <= t, "round out of range");
        require(block.timestamp > proofWindowEnd(i), "proof window not over yet");
        require(!decided[i], "round already decided");
        require(dispute[i], "no dispute was opened and no proof was submitted");
        require(_hasPreviousState[i], "previous state unknown");

        SensorMessage[] memory w = _view[i];
        _state[i] = Aggregator.applyF(w, _previousState[i]);
        decided[i] = true;
    }
}
