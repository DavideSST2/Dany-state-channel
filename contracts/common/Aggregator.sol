// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {SensorMessage} from "./Types.sol";

/// The concrete state machine SM = (S, 2^M, f, s_0, S_F) shared by both protocols.
///
/// S = int256 (a running aggregate). M = the set of all possible SensorMessages.
/// f(W, prevState) = prevState + sum(value in W), applied to the deduplicated set W.
/// S_F = S: every reachable value counts as final, so "state[t] in S_F" holds trivially.
library Aggregator {
    function applyF(SensorMessage[] memory messages, int256 prevState) internal pure returns (int256 newState) {
        newState = prevState;
        for (uint256 i = 0; i < messages.length; i++) {
            newState += messages[i].value;
        }
    }

    /// Identifies a sensor reading instance for set-membership/deduplication purposes.
    /// Two messages with the same (sensor, value, timestamp) are the same reading.
    function digest(SensorMessage memory m) internal pure returns (bytes32) {
        return keccak256(abi.encode(m.sensor, m.value, m.timestamp));
    }
}
