// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {IArbitrator, IArbitrable, IEvidence} from "./IArbitration.sol";

/// Promises between one patient and one agent. Each case is one promise with its own money and its own clock:
/// the agent stakes 3 xDAI, the patient pays 1 xDAI, and the deadline is set when the patient hires.
/// Undisputed for one hour, a case settles on its own facts. Disputed, the ruling moves the money.
///   Ruling 0: each side gets its own xDAI back.
///   Ruling 1: patient gets the 1 xDAI refund plus the 3 xDAI deposit.
///   Ruling 2: agent gets the 1 xDAI payment plus the 3 xDAI deposit.
/// Whoever disputes pays the arbitration fee and never gets it back. There are no appeals.
contract HealthPromise is IArbitrable, IEvidence {
    enum Status {
        None,
        AwaitingHire,
        Active,
        Disputed,
        Settled
    }

    struct Case {
        Status status;
        uint256 deadline;
        uint256 deliveredAt;
        uint256 revokedAt;
        uint256 disputeID;
        bytes32 packetHash; // SHA-256 of the exact packet bytes the agent receives
        bytes32 reportHash; // SHA-256 of the returned JSON report
        uint256 minDuration; // the least time the agent accepts, in seconds
        uint256 offerExpiresAt; // the last second the patient can hire
        uint256 maxDuration; // the most time the agent's deposit can be tied to one job, in seconds
    }

    uint256 public constant PRICE = 1 ether;
    uint256 public constant DEPOSIT = 3 ether;
    uint256 public constant DISPUTE_WINDOW = 1 hours;
    /// Without a floor, a patient could hire with a one-second deadline and take the deposit.
    uint256 public constant MIN_DURATION = 10 minutes;
    uint256 public constant MAX_DURATION = 30 days;
    uint256 public constant MIN_OFFER_PERIOD = 10 minutes;
    uint256 public constant MAX_OFFER_PERIOD = 30 days;
    uint256 public constant CHOICES = 2;
    uint256 private constant META_EVIDENCE_ID = 0;

    IArbitrator public immutable arbitrator;
    address payable public immutable patient;
    address payable public immutable agent;

    bytes public arbitratorExtraData;
    string public metaEvidenceURI;

    /// Cases are numbered from 1. The case number is also its evidence group.
    uint256 public caseCount;
    mapping(uint256 => Case) private cases;
    mapping(uint256 => uint256) public caseOfDispute;

    /// Only used when a direct payment fails, so a broken wallet cannot block a ruling.
    mapping(address => uint256) public withdrawable;

    event Deposited(uint256 indexed caseID);
    event Hired(uint256 indexed caseID, bytes32 packetHash, uint256 deadline);
    event ConsentRevoked(uint256 indexed caseID, uint256 timestamp);
    event Delivered(uint256 indexed caseID, bytes32 reportHash, uint256 timestamp);
    event Settled(uint256 indexed caseID, uint256 toPatient, uint256 toAgent);

    constructor(
        IArbitrator _arbitrator,
        bytes memory _extraData,
        string memory _metaEvidenceURI,
        address payable _patient,
        address payable _agent
    ) {
        require(address(_arbitrator).code.length > 0, "Arbitrator has no code");
        require(_patient != address(0) && _agent != address(0) && _patient != _agent, "Bad parties");
        arbitrator = _arbitrator;
        arbitratorExtraData = _extraData;
        metaEvidenceURI = _metaEvidenceURI;
        patient = _patient;
        agent = _agent;
        emit MetaEvidence(META_EVIDENCE_ID, _metaEvidenceURI);
    }

    function getCase(uint256 _caseID) external view returns (Case memory) {
        return cases[_caseID];
    }

    // ---------------------------------------------------------------- the deal

    /// Opens a new case. The agent sets the least and the most time for the job and how long the offer stands, all in
    /// seconds. Without them a patient could hire while the agent is offline, or lock the deposit for 30 days.
    function deposit(uint256 _minDuration, uint256 _maxDuration, uint256 _offerPeriod)
        external
        payable
        returns (uint256 caseID)
    {
        require(msg.sender == agent, "Only agent");
        require(msg.value == DEPOSIT, "Send exactly 3 xDAI");
        require(_minDuration >= MIN_DURATION, "Minimum duration out of range");
        require(_maxDuration >= _minDuration && _maxDuration <= MAX_DURATION, "Maximum duration out of range");
        require(_offerPeriod >= MIN_OFFER_PERIOD && _offerPeriod <= MAX_OFFER_PERIOD, "Offer period out of range");
        caseID = ++caseCount;
        Case storage c = cases[caseID];
        c.status = Status.AwaitingHire;
        c.minDuration = _minDuration;
        c.offerExpiresAt = block.timestamp + _offerPeriod;
        c.maxDuration = _maxDuration;
        emit Deposited(caseID);
    }

    /// The agent can leave until the patient hires, before or after the offer expires.
    function withdrawDeposit(uint256 _caseID) external {
        require(msg.sender == agent, "Only agent");
        require(cases[_caseID].status == Status.AwaitingHire, "Wrong status");
        _settle(_caseID, 0, DEPOSIT);
    }

    /// Starts the clock: the agent has `_duration` seconds from now.
    function hire(uint256 _caseID, bytes32 _packetHash, uint256 _duration) external payable {
        Case storage c = cases[_caseID];
        require(msg.sender == patient, "Only patient");
        require(c.status == Status.AwaitingHire, "Wrong status");
        require(block.timestamp <= c.offerExpiresAt, "Offer expired");
        require(_duration >= c.minDuration && _duration <= c.maxDuration, "Duration out of range");
        require(_packetHash != 0, "Packet hash missing");
        require(msg.value == PRICE, "Send exactly 1 xDAI");
        c.status = Status.Active;
        c.packetHash = _packetHash;
        c.deadline = block.timestamp + _duration;
        emit Hired(_caseID, _packetHash, c.deadline);
    }

    /// Records the time consent ended. Before delivery it also blocks delivery.
    function revokeConsent(uint256 _caseID) external {
        Case storage c = cases[_caseID];
        require(msg.sender == patient, "Only patient");
        require(c.status == Status.Active && c.revokedAt == 0, "Wrong status");
        require(c.deliveredAt != 0 || block.timestamp <= c.deadline, "Deadline passed");
        c.revokedAt = block.timestamp;
        emit ConsentRevoked(_caseID, block.timestamp);
    }

    function deliver(uint256 _caseID, bytes32 _reportHash, string calldata _evidenceURI) external {
        Case storage c = cases[_caseID];
        require(msg.sender == agent, "Only agent");
        require(c.status == Status.Active && c.deliveredAt == 0, "Wrong status");
        require(c.revokedAt == 0, "Consent revoked");
        require(block.timestamp <= c.deadline, "Deadline passed");
        require(_reportHash != 0, "Report hash missing");
        c.deliveredAt = block.timestamp;
        c.reportHash = _reportHash;
        emit Delivered(_caseID, _reportHash, block.timestamp);
        _evidence(_caseID, _evidenceURI);
    }

    /// The hour starts at delivery, else at a revocation before delivery, else one second after the deadline,
    /// so a dispute can never beat a delivery made in the deadline's own second. Zero before the hire.
    function windowStart(uint256 _caseID) public view returns (uint256) {
        Case storage c = cases[_caseID];
        if (c.deadline == 0) return 0;
        if (c.deliveredAt != 0) return c.deliveredAt;
        if (c.revokedAt != 0) return c.revokedAt;
        return c.deadline + 1;
    }

    /// No dispute within the hour. Anyone can call this; the money can only go to the two sides.
    function settle(uint256 _caseID) external {
        Case storage c = cases[_caseID];
        require(c.status == Status.Active, "Wrong status");
        require(block.timestamp > windowStart(_caseID) + DISPUTE_WINDOW, "Dispute window open");
        if (c.deliveredAt != 0) _settle(_caseID, 0, PRICE + DEPOSIT);
        else if (c.revokedAt != 0) _settle(_caseID, PRICE, DEPOSIT);
        else _settle(_caseID, PRICE + DEPOSIT, 0);
    }

    // ------------------------------------------------------------- the dispute

    function arbitrationCost() public view returns (uint256) {
        return arbitrator.arbitrationCost(arbitratorExtraData);
    }

    /// Either side, within the hour. Evidence can go in the same transaction.
    function dispute(uint256 _caseID, string calldata _evidenceURI) external payable {
        Case storage c = cases[_caseID];
        require(msg.sender == patient || msg.sender == agent, "Only a side");
        require(c.status == Status.Active, "Wrong status");
        uint256 start = windowStart(_caseID);
        require(block.timestamp >= start && block.timestamp <= start + DISPUTE_WINDOW, "Not in dispute window");
        // Kleros keeps any excess and seats extra jurors with it, so the value must match exactly.
        require(msg.value == arbitrationCost(), "Send exactly arbitrationCost");
        c.status = Status.Disputed;
        uint256 disputeID = arbitrator.createDispute{value: msg.value}(CHOICES, arbitratorExtraData);
        require(caseOfDispute[disputeID] == 0, "Dispute ID reused");
        c.disputeID = disputeID;
        caseOfDispute[disputeID] = _caseID;
        emit Dispute(arbitrator, disputeID, META_EVIDENCE_ID, _caseID);
        _evidence(_caseID, _evidenceURI);
    }

    function submitEvidence(uint256 _caseID, string calldata _evidenceURI) external {
        Status status = cases[_caseID].status;
        require(msg.sender == patient || msg.sender == agent, "Only a side");
        require(status == Status.Active || status == Status.Disputed, "Wrong status");
        require(bytes(_evidenceURI).length > 0, "Evidence missing");
        _evidence(_caseID, _evidenceURI);
    }

    function rule(uint256 _disputeID, uint256 _ruling) external {
        uint256 caseID = caseOfDispute[_disputeID];
        Case storage c = cases[caseID];
        require(msg.sender == address(arbitrator), "Only arbitrator");
        require(c.status == Status.Disputed && c.disputeID == _disputeID, "No such dispute");
        require(_ruling <= CHOICES, "No such option");
        emit Ruling(arbitrator, _disputeID, _ruling);
        if (_ruling == 1) _settle(caseID, PRICE + DEPOSIT, 0);
        else if (_ruling == 2) _settle(caseID, 0, PRICE + DEPOSIT);
        else _settle(caseID, PRICE, DEPOSIT);
    }

    // --------------------------------------------------------------- the money

    /// Sends a failed payment to any address its owner picks, since their own wallet refused it.
    function withdraw(address payable _to) external {
        require(_to != address(0), "Bad address");
        uint256 amount = withdrawable[msg.sender];
        require(amount > 0, "Nothing to withdraw");
        withdrawable[msg.sender] = 0;
        (bool ok,) = _to.call{value: amount}("");
        require(ok, "Transfer failed");
    }

    function _settle(uint256 _caseID, uint256 _toPatient, uint256 _toAgent) private {
        cases[_caseID].status = Status.Settled;
        emit Settled(_caseID, _toPatient, _toAgent);
        _pay(patient, _toPatient);
        _pay(agent, _toAgent);
    }

    function _pay(address payable _to, uint256 _amount) private {
        if (_amount == 0) return;
        (bool ok,) = _to.call{value: _amount, gas: 50_000}("");
        if (!ok) withdrawable[_to] += _amount;
    }

    function _evidence(uint256 _caseID, string calldata _evidenceURI) private {
        if (bytes(_evidenceURI).length > 0) {
            emit Evidence(arbitrator, _caseID, msg.sender, _evidenceURI);
        }
    }
}
