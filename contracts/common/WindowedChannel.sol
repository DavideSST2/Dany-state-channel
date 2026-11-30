// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";
import {SensorMessage, StoredMessage} from "./Types.sol";
import {Aggregator} from "./Aggregator.sol";

/// Shared state, the sets D and P, the ValidView predicate and the CollectionWindow(i) schedule
/// common to both ODFS and Dany (paper, Section 4). See OFDS/DanyChannel for the protocol-specific
/// methods and the rest of each schedule.
abstract contract WindowedChannel {
    uint256 public immutable t;
    int256 public immutable s0;
    /// T_0: start of run 1 (a_1 = T_0).
    uint256 public immutable genesisTime;
    /// w_c: collection-window duration.
    uint256 public immutable collectionDuration;
    /// w_max: maximum number of messages in a single admissible view.
    uint256 public immutable maxViewSize;

    address[] public sensors;
    mapping(address => bool) public isSensor;

    address[] public participants;
    mapping(address => bool) public isParticipant;
    /// Each participant's fixed position in `participants`, 1-based (0 = not a participant).
    /// Used for O(1) bitmap-based duplicate detection (at most 256 participants).
    mapping(address => uint256) internal participantIndex1;

    /// view[i]: deduplicated set of accepted sensor messages for run i (without signatures).
    mapping(uint256 => StoredMessage[]) internal _view;
    /// Identifiers (device, sequence) already present in view[i].
    mapping(uint256 => mapping(uint256 => bool)) private _seen;

    bytes32 private constant SENSOR_TAG = keccak256("SENSOR");

    constructor(
        address[] memory _sensors,
        address[] memory _participants,
        uint256 _t,
        int256 _s0,
        uint256 _genesisTime,
        uint256 _collectionDuration,
        uint256 _maxViewSize
    ) {
        require(_sensors.length > 0, "D empty");
        require(_participants.length > 0, "P empty");
        require(_participants.length <= 256, "too many participants for bitmap dedup");
        require(_t > 0, "t must be positive");
        require(_collectionDuration > 0, "collection window must be positive");
        require(_maxViewSize > 0, "w_max must be positive");
        require(_genesisTime >= block.timestamp, "T_0 must not be in the past");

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
        maxViewSize = _maxViewSize;
    }

    function numParticipants() external view returns (uint256) {
        return participants.length;
    }

    function viewOf(uint256 i) external view returns (StoredMessage[] memory) {
        return _view[i];
    }

    /// Run length L (Dany) or L_ODFS; each protocol defines its phases.
    function roundDuration() public view virtual returns (uint256);

    /// a_i = T_0 + (i-1) L.
    function collectionWindowStart(uint256 i) public view returns (uint256) {
        return genesisTime + (i - 1) * roundDuration();
    }

    /// a_i + w_c, i.e. end(CollectionWindow(i)); the window itself is half-open [a_i, a_i + w_c).
    function collectionWindowEnd(uint256 i) public view returns (uint256) {
        return collectionWindowStart(i) + collectionDuration;
    }

    /// The device-signed payload digest of a sensor message (EIP-191 prefixed).
    function sensorDigest(SensorMessage calldata m) public pure returns (bytes32) {
        return MessageHashUtils.toEthSignedMessageHash(
            keccak256(abi.encode(SENSOR_TAG, m.sensor, m.sequence, m.timestamp, m.value))
        );
    }

    /// ValidView(W, i) (paper, Figures 2 and 5): |W| <= w_max; W is canonically encoded, i.e.
    /// strictly increasing in the order (timestamp, device, sequence), which also rules out
    /// duplicate identifiers inside W; and every m in W satisfies BelongsToWindow(m, i): it comes
    /// from a registered device, carries a valid device signature and a timestamp in the half-open
    /// interval [a_i, a_i + w_c).
    function isValidView(SensorMessage[] calldata W, uint256 i) public view returns (bool) {
        if (W.length > maxViewSize) return false;
        uint256 start = collectionWindowStart(i);
        uint256 end = collectionWindowEnd(i);
        for (uint256 k = 0; k < W.length; k++) {
            SensorMessage calldata m = W[k];
            if (!isSensor[m.sensor]) return false;
            if (m.timestamp < start || m.timestamp >= end) return false;
            if (k > 0 && !_strictlyAfter(m, W[k - 1])) return false;

            (address recovered, ECDSA.RecoverError err, ) = ECDSA.tryRecover(sensorDigest(m), m.signature);
            if (err != ECDSA.RecoverError.NoError || recovered != m.sensor) return false;
        }
        return true;
    }

    /// Canonical order (timestamp, device, sequence): true iff a > b.
    function _strictlyAfter(SensorMessage calldata a, SensorMessage calldata b) private pure returns (bool) {
        if (a.timestamp != b.timestamp) return a.timestamp > b.timestamp;
        if (a.sensor != b.sensor) return uint160(a.sensor) > uint160(b.sensor);
        return a.sequence > b.sequence;
    }

    /// view[i] <- view[i] U W, deduplicating by the authenticated identifier (device, sequence).
    function _mergeView(uint256 i, SensorMessage[] calldata W) internal {
        for (uint256 k = 0; k < W.length; k++) {
            SensorMessage calldata m = W[k];
            uint256 key = Aggregator.id(m.sensor, m.sequence);
            if (!_seen[i][key]) {
                _seen[i][key] = true;
                _view[i].push(StoredMessage(m.sensor, m.sequence, m.timestamp, m.value));
            }
        }
    }
}
