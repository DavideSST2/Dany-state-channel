// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {SensorMessage, StoredMessage} from "./Types.sol";

/// The concrete state machine SM = (S, 2^M, f, s_0, S_F) shared by both protocols.
///
/// S = int256 (a running aggregate). M = the set of all possible SensorMessages.
/// f(W, prevState) = prevState + sum(value in W), applied to the deduplicated set W.
/// S_F = S: every reachable value counts as final, so "state[t] in S_F" holds trivially.
library Aggregator {
    function applyF(StoredMessage[] storage messages, int256 prevState) internal view returns (int256 newState) {
        newState = prevState;
        uint256 len = messages.length;
        for (uint256 i = 0; i < len; i++) {
            newState += int256(messages[i].value);
        }
    }

    /// Authenticated identifier of a reading, used for deduplication: (device, sequence).
    /// Injective packing of (160-bit address, 64-bit sequence) into one word; no hashing needed.
    function id(address sensor, uint64 sequence) internal pure returns (uint256) {
        return (uint256(uint160(sensor)) << 64) | uint256(sequence);
    }
}
