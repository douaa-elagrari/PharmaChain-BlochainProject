// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {MerkleProof} from "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";

/**
 * @title PharmaChain — pharmaceutical anti-counterfeit registry
 * @notice Medicine batches are registered on-chain by licensed manufacturers.
 *         Every box serial number is committed through a Merkle root (one 32-byte
 *         value covers 50 000+ serials), custody moves through two-step
 *         (send → accept) shipments, recalls are public and irreversible, and
 *         each serial can be dispensed exactly once — a second scan of a cloned
 *         serial is detected immediately.
 *
 * Roles
 *  - DEFAULT_ADMIN_ROLE : bootstrap account, can appoint regulators
 *  - REGULATOR_ROLE     : health authority; licenses participants, can recall any batch
 *  - MANUFACTURER_ROLE  : registers batches, recalls own batches
 *  - DISTRIBUTOR_ROLE   : receives and forwards stock
 *  - PHARMACY_ROLE      : receives stock and dispenses individual boxes to patients
 */
contract PharmaChain is AccessControl {
    // ───────────────────────────── Roles ─────────────────────────────
    bytes32 public constant REGULATOR_ROLE = keccak256("REGULATOR_ROLE");
    bytes32 public constant MANUFACTURER_ROLE = keccak256("MANUFACTURER_ROLE");
    bytes32 public constant DISTRIBUTOR_ROLE = keccak256("DISTRIBUTOR_ROLE");
    bytes32 public constant PHARMACY_ROLE = keccak256("PHARMACY_ROLE");

    // ───────────────────────────── Types ─────────────────────────────
    enum BatchStatus {
        None,
        Active,
        Recalled
    }

    enum ShipmentStatus {
        None,
        Pending,
        Accepted,
        Rejected,
        Cancelled
    }

    enum EventKind {
        Registered,
        Shipped,
        Received,
        Rejected,
        Cancelled,
        Dispensed,
        Recalled,
        Reported
    }

    struct Participant {
        string name;
        string location;
        bytes32 role;
        bool active;
        uint64 licensedAt;
    }

    struct BatchInput {
        string productName; // e.g. "Paracetamol 500 mg tablets"
        string gtin; // GS1 product code
        string batchNumber; // lot number printed on the box
        uint64 manufacturedAt;
        uint64 expiresAt;
        uint32 quantity; // number of boxes
        bytes32 serialsRoot; // Merkle root of all box serial numbers
        bytes32 docHash; // keccak256 of the Certificate of Analysis file
        string metadataURI; // optional off-chain metadata (IPFS, https…)
    }

    struct Batch {
        bytes32 id;
        string productName;
        string gtin;
        string batchNumber;
        address manufacturer;
        uint64 manufacturedAt;
        uint64 expiresAt;
        uint64 registeredAt;
        uint32 quantity;
        uint32 dispensedCount;
        bytes32 serialsRoot;
        bytes32 docHash;
        string metadataURI;
        BatchStatus status;
        string recallReason;
        address recalledBy;
        uint64 recalledAt;
        uint32 reportCount;
    }

    struct Shipment {
        uint256 id;
        bytes32 batchId;
        address from;
        address to;
        uint32 quantity;
        ShipmentStatus status;
        uint64 createdAt;
        uint64 resolvedAt;
        string note;
    }

    struct CustodyEvent {
        EventKind kind;
        address actor;
        address counterparty;
        uint32 quantity;
        uint64 timestamp;
        uint256 shipmentId;
        string note;
    }

    struct Dispensation {
        address pharmacy;
        uint64 timestamp;
    }

    struct Report {
        bytes32 batchId;
        address reporter;
        uint64 timestamp;
        string note;
    }

    // ───────────────────────────── Storage ─────────────────────────────
    mapping(address => Participant) private _participants;
    address[] private _participantList;

    mapping(bytes32 => Batch) private _batches;
    bytes32[] private _batchIds;
    mapping(address => bytes32[]) private _batchesByManufacturer;

    /// batchId => holder => boxes currently held (excluding boxes in transit)
    mapping(bytes32 => mapping(address => uint256)) public holdings;
    mapping(bytes32 => address[]) private _holders;
    mapping(bytes32 => mapping(address => bool)) private _isHolder;

    Shipment[] private _shipments; // index 0 unused so ids start at 1
    mapping(address => uint256[]) private _shipmentsByParty;
    mapping(bytes32 => uint256[]) private _shipmentsByBatch;

    mapping(bytes32 => CustodyEvent[]) private _history;

    /// batchId => keccak256(serial) => dispensation record
    mapping(bytes32 => mapping(bytes32 => Dispensation)) private _dispensed;

    Report[] private _reports;
    uint256 public recallCount;

    // ───────────────────────────── Events ─────────────────────────────
    event ParticipantLicensed(address indexed account, bytes32 indexed role, string name, string location);
    event ParticipantSuspended(address indexed account, bytes32 indexed role);
    event BatchRegistered(
        bytes32 indexed batchId,
        address indexed manufacturer,
        string productName,
        string batchNumber,
        uint32 quantity
    );
    event ShipmentCreated(
        uint256 indexed shipmentId,
        bytes32 indexed batchId,
        address indexed from,
        address to,
        uint32 quantity
    );
    event ShipmentAccepted(uint256 indexed shipmentId, bytes32 indexed batchId, address indexed to);
    event ShipmentRejected(uint256 indexed shipmentId, bytes32 indexed batchId, address indexed to, string reason);
    event ShipmentCancelled(uint256 indexed shipmentId, bytes32 indexed batchId, address indexed from);
    event BatchRecalled(bytes32 indexed batchId, address indexed by, string reason);
    event SerialDispensed(bytes32 indexed batchId, bytes32 indexed serialHash, address indexed pharmacy);
    event CounterfeitReported(uint256 indexed reportId, bytes32 indexed batchId, address indexed reporter, string note);

    // ───────────────────────────── Errors ─────────────────────────────
    error InvalidRole();
    error InvalidAddress();
    error EmptyField();
    error InvalidDates();
    error InvalidQuantity();
    error BatchAlreadyExists(bytes32 batchId);
    error UnknownBatch(bytes32 batchId);
    error BatchIsRecalled(bytes32 batchId);
    error BatchIsExpired(bytes32 batchId);
    error AlreadyRecalled(bytes32 batchId);
    error NotAuthorized();
    error InsufficientHoldings(uint256 available, uint256 requested);
    error InvalidRecipient();
    error UnknownShipment(uint256 shipmentId);
    error ShipmentNotPending(uint256 shipmentId);
    error InvalidSerialProof();
    error SerialAlreadyDispensed(address pharmacy, uint64 timestamp);
    /// The admin only appoints regulators; it may never also be a licensed participant (conflict of interest).
    error AdminCannotHoldLicence();

    constructor(address admin) {
        if (admin == address(0)) revert InvalidAddress();
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        // Regulators administer every operational role.
        _setRoleAdmin(MANUFACTURER_ROLE, REGULATOR_ROLE);
        _setRoleAdmin(DISTRIBUTOR_ROLE, REGULATOR_ROLE);
        _setRoleAdmin(PHARMACY_ROLE, REGULATOR_ROLE);
        _shipments.push(); // burn id 0
    }

    // ═════════════════════════ Separation of powers ═════════════════════════

    /// @dev Every role grant passes through here, including AccessControl's public grantRole.
    ///      The admin role and an active participant licence are mutually exclusive.
    function _grantRole(bytes32 role, address account) internal override returns (bool) {
        if (role == DEFAULT_ADMIN_ROLE ? _participants[account].active : hasRole(DEFAULT_ADMIN_ROLE, account)) {
            revert AdminCannotHoldLicence();
        }
        return super._grantRole(role, account);
    }

    // ═════════════════════════ Participants ═════════════════════════

    /**
     * @notice License a participant: grants the role and records a public profile.
     * @dev Regulators are appointed by the admin; every other role by a regulator
     *      (enforced through AccessControl role admins).
     */
    function licenseParticipant(address account, bytes32 role, string calldata name, string calldata location)
        external
        onlyRole(getRoleAdmin(role))
    {
        if (account == address(0)) revert InvalidAddress();
        if (!_isOperationalRole(role)) revert InvalidRole();
        if (hasRole(DEFAULT_ADMIN_ROLE, account)) revert AdminCannotHoldLicence();
        if (bytes(name).length == 0) revert EmptyField();

        Participant storage p = _participants[account];
        if (p.licensedAt == 0) _participantList.push(account);
        if (p.active && p.role != role) {
            _checkRole(getRoleAdmin(p.role)); // changing a role needs authority over the old one too
            _revokeRole(p.role, account); // one role per account
        }

        p.name = name;
        p.location = location;
        p.role = role;
        p.active = true;
        p.licensedAt = uint64(block.timestamp);
        _grantRole(role, account);

        emit ParticipantLicensed(account, role, name, location);
    }

    /// @notice Suspend a participant's licence. Their history stays on-chain.
    function suspendParticipant(address account) external {
        Participant storage p = _participants[account];
        if (!p.active) revert InvalidAddress();
        _checkRole(getRoleAdmin(p.role));
        p.active = false;
        _revokeRole(p.role, account);
        emit ParticipantSuspended(account, p.role);
    }

    // ═════════════════════════ Batches ═════════════════════════

    /// @notice Deterministic batch id: one manufacturer can't reuse a lot number for the same product.
    function computeBatchId(address manufacturer, string calldata gtin, string calldata batchNumber)
        public
        pure
        returns (bytes32)
    {
        return keccak256(abi.encode(manufacturer, gtin, batchNumber));
    }

    function registerBatch(BatchInput calldata input) external onlyRole(MANUFACTURER_ROLE) returns (bytes32 batchId) {
        if (bytes(input.productName).length == 0 || bytes(input.batchNumber).length == 0 || bytes(input.gtin).length == 0)
        {
            revert EmptyField();
        }
        if (input.expiresAt <= input.manufacturedAt || input.expiresAt <= block.timestamp) revert InvalidDates();
        if (input.manufacturedAt > block.timestamp + 1 days) revert InvalidDates();
        if (input.quantity == 0) revert InvalidQuantity();
        if (input.serialsRoot == bytes32(0)) revert EmptyField();

        batchId = computeBatchId(msg.sender, input.gtin, input.batchNumber);
        if (_batches[batchId].status != BatchStatus.None) revert BatchAlreadyExists(batchId);

        Batch storage b = _batches[batchId];
        b.id = batchId;
        b.productName = input.productName;
        b.gtin = input.gtin;
        b.batchNumber = input.batchNumber;
        b.manufacturer = msg.sender;
        b.manufacturedAt = input.manufacturedAt;
        b.expiresAt = input.expiresAt;
        b.registeredAt = uint64(block.timestamp);
        b.quantity = input.quantity;
        b.serialsRoot = input.serialsRoot;
        b.docHash = input.docHash;
        b.metadataURI = input.metadataURI;
        b.status = BatchStatus.Active;

        _batchIds.push(batchId);
        _batchesByManufacturer[msg.sender].push(batchId);
        _credit(batchId, msg.sender, input.quantity);
        _log(batchId, EventKind.Registered, msg.sender, address(0), input.quantity, 0, "");

        emit BatchRegistered(batchId, msg.sender, input.productName, input.batchNumber, input.quantity);
    }

    /**
     * @notice Recall a batch. Irreversible and visible to everyone.
     *         Callable by the batch's manufacturer or any regulator.
     */
    function recallBatch(bytes32 batchId, string calldata reason) external {
        Batch storage b = _existing(batchId);
        if (msg.sender != b.manufacturer && !hasRole(REGULATOR_ROLE, msg.sender)) revert NotAuthorized();
        if (b.status == BatchStatus.Recalled) revert AlreadyRecalled(batchId);
        if (bytes(reason).length == 0) revert EmptyField();

        b.status = BatchStatus.Recalled;
        b.recallReason = reason;
        b.recalledBy = msg.sender;
        b.recalledAt = uint64(block.timestamp);
        recallCount++;

        _log(batchId, EventKind.Recalled, msg.sender, address(0), 0, 0, reason);
        emit BatchRecalled(batchId, msg.sender, reason);
    }

    // ═════════════════════════ Custody (two-step handover) ═════════════════════════

    /**
     * @notice Ship boxes to another licensed party. Boxes are held in escrow until
     *         the recipient accepts (custody moves) or rejects (custody returns).
     *
     * Allowed routes:
     *   manufacturer → distributor
     *   distributor  → distributor | pharmacy
     *   pharmacy     → distributor (returns)
     *   anyone       → batch manufacturer (returns — the only route once recalled)
     */
    function createShipment(bytes32 batchId, address to, uint32 quantity, string calldata note)
        external
        returns (uint256 shipmentId)
    {
        Batch storage b = _existing(batchId);
        if (quantity == 0) revert InvalidQuantity();
        if (to == msg.sender || to == address(0)) revert InvalidRecipient();

        bool isReturnToMaker = (to == b.manufacturer);
        if (!isReturnToMaker) {
            if (b.status == BatchStatus.Recalled) revert BatchIsRecalled(batchId);
            if (block.timestamp >= b.expiresAt) revert BatchIsExpired(batchId);
            if (!_routeAllowed(msg.sender, to)) revert InvalidRecipient();
        }

        uint256 available = holdings[batchId][msg.sender];
        if (available < quantity) revert InsufficientHoldings(available, quantity);
        holdings[batchId][msg.sender] = available - quantity; // escrow

        shipmentId = _shipments.length;
        _shipments.push(
            Shipment({
                id: shipmentId,
                batchId: batchId,
                from: msg.sender,
                to: to,
                quantity: quantity,
                status: ShipmentStatus.Pending,
                createdAt: uint64(block.timestamp),
                resolvedAt: 0,
                note: note
            })
        );
        _shipmentsByParty[msg.sender].push(shipmentId);
        _shipmentsByParty[to].push(shipmentId);
        _shipmentsByBatch[batchId].push(shipmentId);

        _log(batchId, EventKind.Shipped, msg.sender, to, quantity, shipmentId, note);
        emit ShipmentCreated(shipmentId, batchId, msg.sender, to, quantity);
    }

    /// @notice Recipient confirms reception — custody officially changes hands.
    function acceptShipment(uint256 shipmentId, string calldata note) external {
        Shipment storage s = _pending(shipmentId);
        if (msg.sender != s.to) revert NotAuthorized();
        // Recipient must still be licensed (unless it's a return to the manufacturer).
        if (msg.sender != _batches[s.batchId].manufacturer && !_participants[msg.sender].active) revert NotAuthorized();

        s.status = ShipmentStatus.Accepted;
        s.resolvedAt = uint64(block.timestamp);
        _credit(s.batchId, s.to, s.quantity);

        _log(s.batchId, EventKind.Received, s.to, s.from, s.quantity, shipmentId, note);
        emit ShipmentAccepted(shipmentId, s.batchId, s.to);
    }

    /// @notice Recipient refuses the goods (damaged, wrong count, cold-chain breach…).
    function rejectShipment(uint256 shipmentId, string calldata reason) external {
        Shipment storage s = _pending(shipmentId);
        if (msg.sender != s.to) revert NotAuthorized();
        if (bytes(reason).length == 0) revert EmptyField();

        s.status = ShipmentStatus.Rejected;
        s.resolvedAt = uint64(block.timestamp);
        holdings[s.batchId][s.from] += s.quantity;

        _log(s.batchId, EventKind.Rejected, s.to, s.from, s.quantity, shipmentId, reason);
        emit ShipmentRejected(shipmentId, s.batchId, s.to, reason);
    }

    /// @notice Sender withdraws a shipment that hasn't been accepted yet.
    function cancelShipment(uint256 shipmentId) external {
        Shipment storage s = _pending(shipmentId);
        if (msg.sender != s.from) revert NotAuthorized();

        s.status = ShipmentStatus.Cancelled;
        s.resolvedAt = uint64(block.timestamp);
        holdings[s.batchId][s.from] += s.quantity;

        _log(s.batchId, EventKind.Cancelled, s.from, s.to, s.quantity, shipmentId, "");
        emit ShipmentCancelled(shipmentId, s.batchId, s.from);
    }

    // ═════════════════════════ Dispensing (serial level) ═════════════════════════

    /**
     * @notice A pharmacy hands one box to a patient. The serial must belong to the
     *         batch (Merkle proof) and must never have been dispensed before — a
     *         second dispensation of the same serial means a cloned box.
     */
    function dispense(bytes32 batchId, string calldata serial, bytes32[] calldata proof)
        external
        onlyRole(PHARMACY_ROLE)
    {
        Batch storage b = _existing(batchId);
        if (b.status == BatchStatus.Recalled) revert BatchIsRecalled(batchId);
        if (block.timestamp >= b.expiresAt) revert BatchIsExpired(batchId);
        if (!MerkleProof.verifyCalldata(proof, b.serialsRoot, _leaf(serial))) revert InvalidSerialProof();

        bytes32 serialHash = keccak256(bytes(serial));
        Dispensation storage d = _dispensed[batchId][serialHash];
        if (d.timestamp != 0) revert SerialAlreadyDispensed(d.pharmacy, d.timestamp);

        uint256 held = holdings[batchId][msg.sender];
        if (held == 0) revert InsufficientHoldings(0, 1);

        holdings[batchId][msg.sender] = held - 1;
        d.pharmacy = msg.sender;
        d.timestamp = uint64(block.timestamp);
        b.dispensedCount++;

        _log(batchId, EventKind.Dispensed, msg.sender, address(0), 1, 0, "");
        emit SerialDispensed(batchId, serialHash, msg.sender);
    }

    // ═════════════════════════ Public reporting ═════════════════════════

    /// @notice Anyone (patient, pharmacist, inspector) can flag a suspicious product.
    function reportSuspicious(bytes32 batchId, string calldata note) external returns (uint256 reportId) {
        if (bytes(note).length == 0) revert EmptyField();
        reportId = _reports.length;
        _reports.push(Report({batchId: batchId, reporter: msg.sender, timestamp: uint64(block.timestamp), note: note}));
        if (_batches[batchId].status != BatchStatus.None) {
            _batches[batchId].reportCount++;
            _log(batchId, EventKind.Reported, msg.sender, address(0), 0, 0, note);
        }
        emit CounterfeitReported(reportId, batchId, msg.sender, note);
    }

    // ═════════════════════════ Views ═════════════════════════

    function getBatch(bytes32 batchId) external view returns (Batch memory) {
        return _batches[batchId];
    }

    function batchExists(bytes32 batchId) external view returns (bool) {
        return _batches[batchId].status != BatchStatus.None;
    }

    function isExpired(bytes32 batchId) public view returns (bool) {
        Batch storage b = _batches[batchId];
        return b.status != BatchStatus.None && block.timestamp >= b.expiresAt;
    }

    function getHistory(bytes32 batchId) external view returns (CustodyEvent[] memory) {
        return _history[batchId];
    }

    function getHolders(bytes32 batchId) external view returns (address[] memory holders, uint256[] memory amounts) {
        holders = _holders[batchId];
        amounts = new uint256[](holders.length);
        for (uint256 i; i < holders.length; i++) {
            amounts[i] = holdings[batchId][holders[i]];
        }
    }

    /**
     * @notice Full public check of one physical box.
     * @return inBatch    serial is part of the batch the manufacturer registered
     * @return dispensed  serial was already handed to a patient
     * @return pharmacy   who dispensed it (if any)
     * @return dispensedAt when it was dispensed (if any)
     */
    function verifySerial(bytes32 batchId, string calldata serial, bytes32[] calldata proof)
        external
        view
        returns (bool inBatch, bool dispensed, address pharmacy, uint64 dispensedAt)
    {
        Batch storage b = _batches[batchId];
        if (b.status == BatchStatus.None) return (false, false, address(0), 0);
        inBatch = MerkleProof.verifyCalldata(proof, b.serialsRoot, _leaf(serial));
        Dispensation storage d = _dispensed[batchId][keccak256(bytes(serial))];
        return (inBatch, d.timestamp != 0, d.pharmacy, d.timestamp);
    }

    function getParticipant(address account) external view returns (Participant memory) {
        return _participants[account];
    }

    function getParticipants() external view returns (address[] memory accounts, Participant[] memory profiles) {
        accounts = _participantList;
        profiles = new Participant[](accounts.length);
        for (uint256 i; i < accounts.length; i++) {
            profiles[i] = _participants[accounts[i]];
        }
    }

    function getAllBatchIds() external view returns (bytes32[] memory) {
        return _batchIds;
    }

    function getBatchesByManufacturer(address manufacturer) external view returns (bytes32[] memory) {
        return _batchesByManufacturer[manufacturer];
    }

    function getShipment(uint256 shipmentId) external view returns (Shipment memory) {
        if (shipmentId == 0 || shipmentId >= _shipments.length) revert UnknownShipment(shipmentId);
        return _shipments[shipmentId];
    }

    function getShipmentsFor(address party) external view returns (Shipment[] memory list) {
        return _collect(_shipmentsByParty[party]);
    }

    function getShipmentsForBatch(bytes32 batchId) external view returns (Shipment[] memory) {
        return _collect(_shipmentsByBatch[batchId]);
    }

    function getReports() external view returns (Report[] memory) {
        return _reports;
    }

    function stats()
        external
        view
        returns (uint256 batches, uint256 shipments, uint256 recalls, uint256 reports, uint256 participants)
    {
        return (_batchIds.length, _shipments.length - 1, recallCount, _reports.length, _participantList.length);
    }

    // ═════════════════════════ Internals ═════════════════════════

    /// @dev Same leaf encoding as OpenZeppelin's StandardMerkleTree with leaf type ["string"].
    function _leaf(string calldata serial) private pure returns (bytes32) {
        return keccak256(bytes.concat(keccak256(abi.encode(serial))));
    }

    function _existing(bytes32 batchId) private view returns (Batch storage b) {
        b = _batches[batchId];
        if (b.status == BatchStatus.None) revert UnknownBatch(batchId);
    }

    function _pending(uint256 shipmentId) private view returns (Shipment storage s) {
        if (shipmentId == 0 || shipmentId >= _shipments.length) revert UnknownShipment(shipmentId);
        s = _shipments[shipmentId];
        if (s.status != ShipmentStatus.Pending) revert ShipmentNotPending(shipmentId);
    }

    function _routeAllowed(address from, address to) private view returns (bool) {
        if (!_participants[to].active) return false;
        bool toDistributor = hasRole(DISTRIBUTOR_ROLE, to);
        bool toPharmacy = hasRole(PHARMACY_ROLE, to);
        if (hasRole(MANUFACTURER_ROLE, from)) return toDistributor;
        if (hasRole(DISTRIBUTOR_ROLE, from)) return toDistributor || toPharmacy;
        if (hasRole(PHARMACY_ROLE, from)) return toDistributor;
        return false;
    }

    function _isOperationalRole(bytes32 role) private pure returns (bool) {
        return role == REGULATOR_ROLE || role == MANUFACTURER_ROLE || role == DISTRIBUTOR_ROLE || role == PHARMACY_ROLE;
    }

    function _credit(bytes32 batchId, address holder, uint256 amount) private {
        holdings[batchId][holder] += amount;
        if (!_isHolder[batchId][holder]) {
            _isHolder[batchId][holder] = true;
            _holders[batchId].push(holder);
        }
    }

    function _log(
        bytes32 batchId,
        EventKind kind,
        address actor,
        address counterparty,
        uint32 quantity,
        uint256 shipmentId,
        string memory note
    ) private {
        _history[batchId].push(
            CustodyEvent({
                kind: kind,
                actor: actor,
                counterparty: counterparty,
                quantity: quantity,
                timestamp: uint64(block.timestamp),
                shipmentId: shipmentId,
                note: note
            })
        );
    }

    function _collect(uint256[] storage ids) private view returns (Shipment[] memory list) {
        list = new Shipment[](ids.length);
        for (uint256 i; i < ids.length; i++) {
            list[i] = _shipments[ids[i]];
        }
    }
}
