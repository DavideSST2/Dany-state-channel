// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";
import {SensorMessage} from "./Types.sol";
import {Aggregator} from "./Aggregator.sol";

/// Shared state, sets D and P, and the ValidView predicate/CollectionWindow(i) schedule common
/// to both OFDS and Dany. See OFDS/DanyChannel for the protocol-specific methods.
abstract contract WindowedChannel {
    uint256 public immutable t;
    int256 public immutable s0;
    uint256 public immutable genesisTime;
    uint256 public immutable collectionDuration;

    address[] public sensors;
    mapping(address => bool) public isSensor;

    address[] public participants;
    mapping(address => bool) public isParticipant;
    /// Each participant's fixed position in `participants`, 1-based (0 = not a participant).
    /// Lets subclasses do O(1) participant-identity checks (e.g. bitmap-based duplicate
    /// detection) instead of scanning `participants` linearly.
    mapping(address => uint256) internal participantIndex1;

    /// Deduplicated set of sensor messages accepted so far for round i (view[i] in the pseudocode).
    mapping(uint256 => SensorMessage[]) internal _view;
    mapping(uint256 => mapping(bytes32 => bool)) private _seen;

    constructor(
        address[] memory _sensors,
        address[] memory _participants,
        uint256 _t,
        int256 _s0,
        uint256 _genesisTime,
        uint256 _collectionDuration
    ) {
        require(_sensors.length > 0, "D empty");
        require(_participants.length > 0, "P empty");
        require(_t > 0, "t must be positive");
        require(_collectionDuration > 0, "collection window must be positive");

        for (uint256 i = 0; i < _sensors.length; i++) {
            require(_sensors[i] != address(0), "zero address sensor");
            require(!isSensor[_sensors[i]], "duplicate sensor");
            isSensor[_sensors[i]] = true;
        }
        sensors = _sensors;

        for (uint256 i = 0; i < _participants.length; i++) {
            require(_participants[i] != address(0), "zero address participant");
            require(!isParticipant[_participants[i]], "duplicate participant");
            isParticipant[_participants[i]] = true;
            participantIndex1[_participants[i]] = i + 1;
        }
        participants = _participants;

        t = _t;
        s0 = _s0;
        genesisTime = _genesisTime;
        collectionDuration = _collectionDuration;
    }

    function numParticipants() external view returns (uint256) {
        return participants.length;
    }

    function viewOf(uint256 i) external view returns (SensorMessage[] memory) {
        return _view[i];
    }

    /// Full duration of a single round; each protocol defines what phases make it up.
    function roundDuration() public view virtual returns (uint256);

    function collectionWindowStart(uint256 i) public view returns (uint256) {
        return genesisTime + (i - 1) * roundDuration();
    }

    function collectionWindowEnd(uint256 i) public view returns (uint256) {
        return collectionWindowStart(i) + collectionDuration;
    }

    /// ValidView(W, i): every message in W must come from a registered sensor, be correctly
    /// signed by that sensor, and carry a timestamp inside round i's collection window.
    ///
    /// Both ends are inclusive. This is safe from cross-round double-counting because
    /// collectionWindowStart(i+1) = collectionWindowEnd(i) + <the rest of round i's duration>,
    /// and both subclasses require that remaining duration to be strictly positive -- so
    /// consecutive rounds' collection windows never actually touch, let alone overlap.
    function isValidView(SensorMessage[] calldata W, uint256 i) public view returns (bool) {
        uint256 start = collectionWindowStart(i);
        uint256 end = collectionWindowEnd(i);
        for (uint256 k = 0; k < W.length; k++) {
            SensorMessage calldata m = W[k];
            if (!isSensor[m.sensor]) return false;
            if (m.timestamp < start || m.timestamp > end) return false;

            bytes32 digest = MessageHashUtils.toEthSignedMessageHash(
                keccak256(abi.encode(address(this), m.sensor, m.value, m.timestamp))
            );
            (address recovered, ECDSA.RecoverError err, ) = ECDSA.tryRecover(digest, m.signature);
            if (err != ECDSA.RecoverError.NoError || recovered != m.sensor) return false;
        }
        return true;
    }

    /// Merges W into view[i], keeping set semantics: a reading already present (whether it
    /// arrived via a different submitter/disputer) is not counted twice.
    function _mergeView(uint256 i, SensorMessage[] calldata W) internal {
        for (uint256 k = 0; k < W.length; k++) {
            bytes32 h = Aggregator.digest(W[k]);
            if (!_seen[i][h]) {
                _seen[i][h] = true;
                _view[i].push(W[k]);
            }
        }
    }
}
