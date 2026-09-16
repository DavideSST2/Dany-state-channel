// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {WindowedChannel} from "../common/WindowedChannel.sol";
import {SensorMessage} from "../common/Types.sol";
import {Aggregator} from "../common/Aggregator.sol";

/// SC(D, P, SM, t): the OFDS state-channel construction (see README.md).
contract OFDSChannel is WindowedChannel {
    uint256 public immutable submissionGraceDuration;

    mapping(uint256 => int256) private _state; // state[i]; use decided[i] to tell ⊥ from a real 0
    mapping(uint256 => bool) public decided;
    mapping(uint256 => mapping(address => bool)) public hasSubmitted;
    mapping(uint256 => uint256) public submittedCount;

    constructor(
        address[] memory _sensors,
        address[] memory _participants,
        uint256 _t,
        int256 _s0,
        uint256 _genesisTime,
        uint256 _collectionDuration,
        uint256 _submissionGraceDuration
    ) WindowedChannel(_sensors, _participants, _t, _s0, _genesisTime, _collectionDuration) {
        require(_submissionGraceDuration > 0, "grace period must be positive");
        submissionGraceDuration = _submissionGraceDuration;
    }

    function roundDuration() public view override returns (uint256) {
        return collectionDuration + submissionGraceDuration;
    }

    function submissionDeadline(uint256 i) public view returns (uint256) {
        return collectionWindowEnd(i) + submissionGraceDuration;
    }

    function submitView(SensorMessage[] calldata W, uint256 i) external {
        require(i >= 1 && i <= t, "round out of range");
        require(isParticipant[msg.sender], "not a participant");
        require(!hasSubmitted[i][msg.sender], "already submitted this round");
        require(block.timestamp >= collectionWindowStart(i), "collection window not open yet");
        require(block.timestamp <= submissionDeadline(i), "submission deadline passed");
        require(isValidView(W, i), "invalid view");

        _mergeView(i, W);
        hasSubmitted[i][msg.sender] = true;
        submittedCount[i] += 1;
    }

    /// Permissionless; replaces the original pseudocode's implicit
    /// "for i <- 1 to t: wait ...; computeState(i)" loop with an explicit, individually
    /// triggerable step. Requires state[i-1] to already be decided so rounds can't be
    /// finalized out of order.
    function finalize(uint256 i) external {
        require(i >= 1 && i <= t, "round out of range");
        require(!decided[i], "round already finalized");
        require(i == 1 || decided[i - 1], "previous round not finalized yet");
        require(
            block.timestamp > submissionDeadline(i) || submittedCount[i] == participants.length,
            "round still open: not all participants submitted and deadline has not passed"
        );

        int256 prevState = i == 1 ? s0 : _state[i - 1];
        SensorMessage[] memory w = _view[i];
        _state[i] = Aggregator.applyF(w, prevState);
        decided[i] = true;
    }

    /// Returns state[i]. Callers must check decided(i) first: an undecided round reads back as
    /// 0, which is indistinguishable from a genuinely decided value of 0 otherwise.
    function getState(uint256 i) external view returns (int256) {
        return _state[i];
    }
}
