// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {WindowedChannel} from "../common/WindowedChannel.sol";
import {SensorMessage} from "../common/Types.sol";
import {Aggregator} from "../common/Aggregator.sol";

/// SC(D, P, SM, t): the ODFS construction of the paper (Figure 2), with the schedule of
/// Section 4.1: L_ODFS = w_c + g + w_s + w_r and
/// SubmissionWindow(i) = [a_i + w_c + g, a_i + w_c + g + w_s).
contract OFDSChannel is WindowedChannel {
    /// g: reception grace after the collection window.
    uint256 public immutable graceDuration;
    /// w_s: submission-window duration.
    uint256 public immutable submissionDuration;
    /// w_r: resolution reserve (finalisation and observation before the next run).
    uint256 public immutable reserveDuration;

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
        uint256 _graceDuration,
        uint256 _submissionDuration,
        uint256 _reserveDuration,
        uint256 _maxViewSize
    ) WindowedChannel(_sensors, _participants, _t, _s0, _genesisTime, _collectionDuration, _maxViewSize) {
        require(_submissionDuration > 0, "submission window must be positive");
        require(_reserveDuration > 0, "resolution reserve must be positive");
        graceDuration = _graceDuration;
        submissionDuration = _submissionDuration;
        reserveDuration = _reserveDuration;
    }

    function roundDuration() public view override returns (uint256) {
        return collectionDuration + graceDuration + submissionDuration + reserveDuration;
    }

    function submissionWindowStart(uint256 i) public view returns (uint256) {
        return collectionWindowEnd(i) + graceDuration;
    }

    /// end(SubmissionWindow(i)); the window is half-open.
    function submissionDeadline(uint256 i) public view returns (uint256) {
        return submissionWindowStart(i) + submissionDuration;
    }

    function submitView(SensorMessage[] calldata W, uint256 i) external {
        require(i >= 1 && i <= t, "round out of range");
        require(isParticipant[msg.sender], "not a participant");
        require(!decided[i], "round already finalized");
        require(!hasSubmitted[i][msg.sender], "already submitted this round");
        require(block.timestamp >= submissionWindowStart(i), "submission window not open yet");
        require(block.timestamp < submissionDeadline(i), "submission deadline passed");
        require(isValidView(W, i), "invalid view");

        _mergeView(i, W);
        hasSubmitted[i][msg.sender] = true;
        submittedCount[i] += 1;
    }

    /// Permissionless. Requires state[i-1] to be decided so runs are finalised in order.
    function finalize(uint256 i) external {
        require(i >= 1 && i <= t, "round out of range");
        require(!decided[i], "round already finalized");
        require(i == 1 || decided[i - 1], "previous round not finalized yet");
        require(
            block.timestamp >= submissionDeadline(i) || submittedCount[i] == participants.length,
            "round still open: not all participants submitted and deadline has not passed"
        );

        int256 prevState = i == 1 ? s0 : _state[i - 1];
        _state[i] = Aggregator.applyF(_view[i], prevState);
        decided[i] = true;
    }

    /// Returns state[i]. Callers must check decided(i) first: an undecided round reads back as
    /// 0, which is indistinguishable from a genuinely decided value of 0 otherwise.
    function getState(uint256 i) external view returns (int256) {
        return _state[i];
    }
}
