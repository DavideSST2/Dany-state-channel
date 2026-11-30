// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";
import {WindowedChannel} from "../common/WindowedChannel.sol";
import {SensorMessage, ProofOfParticipation, AgreementProof} from "../common/Types.sol";
import {Aggregator} from "../common/Aggregator.sol";

/// Durations of the Dany schedule (paper, Section 4.1): L = w_c + w_o + w_d + w_p + w_r.
struct DanySchedule {
    uint256 collection; // w_c
    uint256 offchain; // w_o: post-collection off-chain processing (grace, VIEW and PP exchange)
    uint256 dispute; // w_d
    uint256 proof; // w_p
    uint256 reserve; // w_r: resolution reserve
}

/// SC(D, P, SM, t, Chid, schedule): the Dany adjudication contract of the paper (Figures 4-5).
/// Chid = (block.chainid, address(this)) is bound into every proof-piece signature.
contract DanyChannel is WindowedChannel {
    uint256 public immutable offchainDuration;
    uint256 public immutable disputeDuration;
    uint256 public immutable proofDuration;
    uint256 public immutable reserveDuration;

    mapping(uint256 => int256) private _state; // state[i]
    mapping(uint256 => bool) public decided; // decided[i]
    mapping(uint256 => bool) public dispute; // dispute[i]
    mapping(uint256 => bool) public certified; // certified[i]

    mapping(uint256 => int256) private _previousState; // previousState[i] = s_{i-1}
    mapping(uint256 => bool) private _hasPreviousState; // previousState[i] != ⊥

    /// submitted[i] as a bitmap over 1-based participant indices.
    mapping(uint256 => uint256) private _submitted;

    bytes32 private constant PP_TAG = keccak256("PP");

    constructor(
        address[] memory _sensors,
        address[] memory _participants,
        uint256 _t,
        int256 _s0,
        uint256 _genesisTime,
        DanySchedule memory _schedule,
        uint256 _maxViewSize
    ) WindowedChannel(_sensors, _participants, _t, _s0, _genesisTime, _schedule.collection, _maxViewSize) {
        require(_schedule.offchain > 0, "w_o must be positive");
        require(_schedule.dispute > 0, "dispute window must be positive");
        require(_schedule.proof > 0, "proof window must be positive");
        require(_schedule.reserve > 0, "resolution reserve must be positive");
        offchainDuration = _schedule.offchain;
        disputeDuration = _schedule.dispute;
        proofDuration = _schedule.proof;
        reserveDuration = _schedule.reserve;
    }

    function roundDuration() public view override returns (uint256) {
        return collectionDuration + offchainDuration + disputeDuration + proofDuration + reserveDuration;
    }

    /// T_i^disp = a_i + w_c + w_o.
    function disputeWindowStart(uint256 i) public view returns (uint256) {
        return collectionWindowEnd(i) + offchainDuration;
    }

    /// T_i^proof = T_i^disp + w_d (end of the half-open DisputeWindow(i)).
    function disputeWindowEnd(uint256 i) public view returns (uint256) {
        return disputeWindowStart(i) + disputeDuration;
    }

    function proofWindowStart(uint256 i) public view returns (uint256) {
        return disputeWindowEnd(i);
    }

    /// T_i^res = T_i^proof + w_p (end of the half-open ProofWindow(i)).
    function proofWindowEnd(uint256 i) public view returns (uint256) {
        return proofWindowStart(i) + proofDuration;
    }

    // ---- public queries ----

    function disputeOpened(uint256 i) external view returns (bool) {
        return dispute[i];
    }

    /// Returns state[i]. Callers must check decided(i) first.
    function getState(uint256 i) external view returns (int256) {
        return _state[i];
    }

    /// <certified[i], state[i]>: the state is certified only if the flag is true.
    function certificateOf(uint256 i) external view returns (bool, int256) {
        return (certified[i], _state[i]);
    }

    function hasSubmitted(uint256 i, address p) external view returns (bool) {
        uint256 idx1 = participantIndex1[p];
        return idx1 != 0 && (_submitted[i] & (1 << (idx1 - 1))) != 0;
    }

    /// Digest signed by a participant for <PP, Chid, i, h_W, h_s>.
    function ppDigest(uint256 round, bytes32 viewHash, bytes32 stateHash) public view returns (bytes32) {
        return MessageHashUtils.toEthSignedMessageHash(
            keccak256(abi.encode(PP_TAG, block.chainid, address(this), round, viewHash, stateHash))
        );
    }

    // ---- ValidProof (Figure 5) ----

    /// ppSet must carry exactly one correctly signed proof-piece from every participant in P, all
    /// with tag PP, domain Chid, run i, a common view hash and the hash of the supplied state.
    function isValidProof(AgreementProof calldata proof, uint256 i) public view returns (bool) {
        uint256 n = participants.length;
        if (proof.ppSet.length != n) return false;

        uint256 seen = 0;
        for (uint256 a = 0; a < n; a++) {
            uint256 idx1 = participantIndex1[proof.ppSet[a].participant];
            if (idx1 == 0) return false; // not a registered participant
            uint256 bit = 1 << (idx1 - 1);
            if (seen & bit != 0) return false; // signer already appeared in ppSet
            seen |= bit;
        }

        bytes32 stateHash = keccak256(abi.encode(proof.state));
        bytes32 sharedViewHash = proof.ppSet[0].viewHash;

        for (uint256 a = 0; a < n; a++) {
            ProofOfParticipation calldata pp = proof.ppSet[a];
            if (pp.round != i) return false;
            if (pp.stateHash != stateHash) return false;
            if (pp.viewHash != sharedViewHash) return false;

            (address recovered, ECDSA.RecoverError err, ) =
                ECDSA.tryRecover(ppDigest(pp.round, pp.viewHash, pp.stateHash), pp.signature);
            if (err != ECDSA.RecoverError.NoError || recovered != pp.participant) return false;
        }
        return true;
    }

    // ---- internal helpers (Figure 5) ----

    /// CheckContribution(W, i): registered caller, no earlier accepted contribution by that caller
    /// in run i, undecided in-range run, t_now in DisputeWindow(i), ValidView(W, i).
    function _checkContribution(SensorMessage[] calldata W, uint256 i) private view returns (uint256 bit) {
        require(i >= 1 && i <= t, "round out of range");
        uint256 idx1 = participantIndex1[msg.sender];
        require(idx1 != 0, "not a participant");
        bit = 1 << (idx1 - 1);
        require(_submitted[i] & bit == 0, "already contributed to this dispute");
        require(!decided[i], "round already decided");
        require(block.timestamp >= disputeWindowStart(i) && block.timestamp < disputeWindowEnd(i), "not in dispute window");
        require(isValidView(W, i), "invalid view");
    }

    /// BindPrevious(i, s).
    function _bindPrevious(uint256 i, int256 s) private {
        if (_hasPreviousState[i]) {
            require(_previousState[i] == s, "previousState mismatch");
        } else {
            _previousState[i] = s;
            _hasPreviousState[i] = true;
        }
    }

    /// RecordContribution(W, i).
    function _recordContribution(SensorMessage[] calldata W, uint256 i, uint256 bit) private {
        _mergeView(i, W);
        _submitted[i] |= bit;
        dispute[i] = true;
    }

    // ---- externally callable methods (Figure 4) ----

    /// openDispute(W, i): predecessor already known on-chain (i = 1 or state[i-1] decided).
    function openDispute(SensorMessage[] calldata W, uint256 i) external {
        uint256 bit = _checkContribution(W, i);
        require(i == 1 || decided[i - 1], "previous round not decided: use openDisputeWithProof");
        _bindPrevious(i, i == 1 ? s0 : _state[i - 1]);
        _recordContribution(W, i, bit);
    }

    /// openDispute(W, previousProof, i): predecessor still off-chain; certified by previousProof.
    function openDisputeWithProof(SensorMessage[] calldata W, AgreementProof calldata previousProof, uint256 i)
        external
    {
        uint256 bit = _checkContribution(W, i);
        require(i > 1 && !decided[i - 1], "previous round decided: use openDispute");
        require(isValidProof(previousProof, i - 1), "invalid previous proof");
        _bindPrevious(i, previousProof.state);
        _recordContribution(W, i, bit);
    }

    /// prove(proof, i): accepted only in ProofWindow(i), for an undecided run that is either the
    /// final run or has an open dispute.
    function prove(AgreementProof calldata proof, uint256 i) external {
        require(i >= 1 && i <= t, "round out of range");
        require(block.timestamp >= proofWindowStart(i) && block.timestamp < proofWindowEnd(i), "not in proof window");
        require(!decided[i], "round already decided");
        require(i == t || dispute[i], "prove only for the final run or a disputed run");
        require(isValidProof(proof, i), "invalid proof");

        certified[i] = true;
        _state[i] = proof.state;
        decided[i] = true;
    }

    /// resolve(i): callable by anyone once ProofWindow(i) has ended (t_now >= T_i^res).
    function resolve(uint256 i) external {
        require(i >= 1 && i <= t, "round out of range");
        require(block.timestamp >= proofWindowEnd(i), "proof window not over yet");
        require(!decided[i], "round already decided");
        require(dispute[i], "no dispute was opened");
        require(_hasPreviousState[i], "previous state unknown");

        _state[i] = Aggregator.applyF(_view[i], _previousState[i]);
        decided[i] = true;
    }
}
