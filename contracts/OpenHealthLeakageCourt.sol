// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {IArbitrator, IArbitrable, IEvidence} from "./IArbitration.sol";

/// A bounty for proving that an agent leaked a patient's packet, backed by the agent's own bond.
/// The patient locks the bounty R, the agent locks the bond B, and a hunter pays the arbitration fee F to report.
///   Ruling 1, leak proven: the hunter gets F + R, and B - F is burned.
///   Ruling 2 or 0: the hunter loses F. R and B stay locked until the report window is over.
/// Nobody profits from faking a leak: no part of B reaches the patient or a hunter, except refunds of fees they paid.
///
/// Known limits:
/// - The canary proves the packet got out, not who leaked it. Jurors weigh the likely source.
/// - A hostile patient can cost the agent its bond, and the patient gets no damages.
/// - The first report makes the canary public. Any new packet needs a new grant and a new canary.
/// - Reports stop if the arbitration fee rises above the bond. Leaks found after the report window go unpunished.
/// - If the arbitrator never rules, the money of that grant stays locked.
/// - About 200 proven reports on one grant could exceed the block gas limit and lock its money. Each report costs
///   0.75 xDAI or more.
/// - A patient with a second wallet can offer the same packet or canary again. An agent should accept grants only from
///   patients it knows, and never the same packet twice.
contract OpenHealthLeakageCourt is IArbitrable, IEvidence {
    enum Status {
        None,
        Open,
        Accepted,
        Proven,
        Settled
    }

    struct Grant {
        Status status;
        address payable patient;
        address payable agent;
        bytes32 canaryCommitment; // keccak256(abi.encode(chain ID, this contract, patient, agent, bytes16 canary))
        bytes32 packetRoot; // Merkle root of the exact packet sent
        uint256 bounty; // R
        uint256 minBond;
        uint256 bond; // B
        uint256 duration;
        uint256 deadline; // set when the agent accepts
        uint256 openDisputes;
        uint256 provenFees; // the fees of all proven reports, added up
    }

    struct Commitment {
        uint256 timestamp;
        uint256 order; // decides who was first, even inside one block
    }

    struct Report {
        uint256 grantId;
        address payable hunter;
        uint256 fee; // F, as this hunter paid it
        uint256 committedAt;
        uint256 commitOrder;
        uint256 disputeID;
        bool ruled;
        uint256 ruling;
    }

    uint256 public constant MAX_DURATION = 30 days;
    uint256 public constant MIN_COMMIT_AGE = 1 minutes;
    uint256 public constant MAX_COMMIT_AGE = 1 hours;
    /// Both windows count from the deadline. The second covers a commitment made in the last second of the first.
    /// They are short for the demo; production needs weeks.
    uint256 public constant COMMIT_WINDOW = 24 hours;
    uint256 public constant REPORT_WINDOW = COMMIT_WINDOW + MAX_COMMIT_AGE;
    uint256 public constant CHOICES = 2;
    /// Burned, not donated: a charity or team wallet could pay some of it back to one side.
    address payable public constant BURN = payable(0x000000000000000000000000000000000000dEaD);
    uint256 private constant META_EVIDENCE_ID = 0;

    IArbitrator public immutable arbitrator;
    bytes public arbitratorExtraData;
    string public metaEvidenceURI;

    /// Grants and reports are numbered from 1. The report number is also its evidence group.
    uint256 public grantCount;
    uint256 public reportCount;
    uint256 private commitCount;
    mapping(uint256 => Grant) private grants;
    mapping(uint256 => Report) private reports;
    mapping(uint256 => uint256[]) private provenReports;
    mapping(uint256 => uint256) public reportOfDispute;
    /// Patient, then canary commitment. Kept per patient, so a stranger who copies a commitment blocks nobody.
    mapping(address => mapping(bytes32 => bool)) public usedCommitments;
    /// Grant, then hunter, then report hash. Nobody can touch another hunter's commitment.
    mapping(uint256 => mapping(address => mapping(bytes32 => Commitment))) public commitments;

    /// Only used when a direct payment fails, so a broken wallet cannot block a settlement.
    mapping(address => uint256) public withdrawable;

    event GrantOpened(uint256 indexed grantId, address indexed patient, address indexed agent, uint256 bounty);
    event GrantCancelled(uint256 indexed grantId);
    event GrantAccepted(uint256 indexed grantId, bytes32 packetRoot, uint256 bond, uint256 deadline);
    event ReportCommitted(uint256 indexed grantId, address indexed hunter, bytes32 reportHash);
    event LeakReported(uint256 indexed grantId, uint256 indexed reportId, address indexed hunter, uint256 disputeID);
    event GrantReleased(uint256 indexed grantId);
    event LeakSettled(uint256 indexed grantId, uint256 indexed bountyReportId, uint256 feesRefunded, uint256 burned);

    /// Kleros sends an invalid court number to court 0, at a far higher fee. `_expectedFee` catches that here.
    constructor(
        IArbitrator _arbitrator,
        bytes memory _extraData,
        string memory _metaEvidenceURI,
        uint256 _expectedFee
    ) {
        require(address(_arbitrator).code.length > 0, "Arbitrator has no code");
        require(_arbitrator.arbitrationCost(_extraData) == _expectedFee, "Unexpected arbitration fee");
        arbitrator = _arbitrator;
        arbitratorExtraData = _extraData;
        metaEvidenceURI = _metaEvidenceURI;
        emit MetaEvidence(META_EVIDENCE_ID, _metaEvidenceURI);
    }

    function getGrant(uint256 _grantId) external view returns (Grant memory) {
        return grants[_grantId];
    }

    function getReport(uint256 _reportId) external view returns (Report memory) {
        return reports[_reportId];
    }

    // --------------------------------------------------------------- the grant

    /// The patient locks the bounty and sets the smallest bond they accept. `_duration` is in seconds.
    /// Compute the canary commitment offline: a node asked to do it would learn the canary.
    function openGrant(
        address _agent,
        bytes32 _canaryCommitment,
        bytes32 _packetRoot,
        uint256 _minBond,
        uint256 _duration
    ) external payable returns (uint256 grantId) {
        require(_agent != address(0) && _agent != msg.sender, "Bad agent");
        require(_canaryCommitment != 0, "Canary commitment missing");
        // One leak must not cost the same agent two bonds.
        require(!usedCommitments[msg.sender][_canaryCommitment], "Canary already used");
        require(_packetRoot != 0, "Packet root missing");
        require(_duration > 0 && _duration <= MAX_DURATION, "Duration out of range");
        require(msg.value > 0, "Bounty missing");
        usedCommitments[msg.sender][_canaryCommitment] = true;
        grantId = ++grantCount;
        Grant storage g = grants[grantId];
        g.status = Status.Open;
        g.patient = payable(msg.sender);
        g.agent = payable(_agent);
        g.canaryCommitment = _canaryCommitment;
        g.packetRoot = _packetRoot;
        g.bounty = msg.value;
        g.minBond = _minBond;
        g.duration = _duration;
        emit GrantOpened(grantId, msg.sender, _agent, msg.value);
    }

    /// The patient can leave until the agent accepts.
    function cancelGrant(uint256 _grantId) external {
        Grant storage g = grants[_grantId];
        require(msg.sender == g.patient, "Only patient");
        require(g.status == Status.Open, "Wrong status");
        g.status = Status.Settled;
        emit GrantCancelled(_grantId);
        _pay(g.patient, g.bounty);
    }

    /// The agent locks its bond and confirms which packet it takes on. The clock starts now.
    function acceptGrant(uint256 _grantId, bytes32 _packetRoot) external payable {
        Grant storage g = grants[_grantId];
        require(msg.sender == g.agent, "Only agent");
        require(g.status == Status.Open, "Wrong status");
        require(_packetRoot == g.packetRoot, "Wrong packet root");
        require(msg.value >= g.minBond, "Bond below minimum");
        require(msg.value >= 2 * arbitrationCost(), "Bond below twice the fee");
        // Otherwise an agent could leak, report itself and come out ahead.
        require(msg.value > g.bounty, "Bond must exceed bounty");
        g.status = Status.Accepted;
        g.bond = msg.value;
        g.deadline = block.timestamp + g.duration;
        emit GrantAccepted(_grantId, _packetRoot, msg.value, g.deadline);
    }

    /// Nobody proved a leak: each side gets its own money back. Anyone can call this.
    function release(uint256 _grantId) external {
        Grant storage g = grants[_grantId];
        require(g.status == Status.Accepted, "Wrong status");
        require(block.timestamp > g.deadline + REPORT_WINDOW, "Report window open");
        require(g.openDisputes == 0, "Dispute open");
        g.status = Status.Settled;
        emit GrantReleased(_grantId);
        _pay(g.agent, g.bond);
        _pay(g.patient, g.bounty);
    }

    // -------------------------------------------------------------- the report

    function arbitrationCost() public view returns (uint256) {
        return arbitrator.arbitrationCost(arbitratorExtraData);
    }

    /// Step 1 of a report. `_reportHash` is keccak256(abi.encode(grantId, hunter, canary, secret, evidenceURI)).
    /// Committing first means nobody can copy a report out of the open and take the bounty.
    function commitReport(uint256 _grantId, bytes32 _reportHash) external {
        Grant storage g = grants[_grantId];
        require(g.status == Status.Accepted, "Wrong status");
        require(block.timestamp <= g.deadline + COMMIT_WINDOW, "Commit window over");
        commitments[_grantId][msg.sender][_reportHash] = Commitment(block.timestamp, ++commitCount);
        emit ReportCommitted(_grantId, msg.sender, _reportHash);
    }

    /// Step 2, open to anyone. Opens the Kleros dispute with its evidence in the same transaction.
    function reportLeak(uint256 _grantId, bytes16 _canary, bytes32 _secret, string calldata _evidenceURI)
        external
        payable
        returns (uint256 reportId)
    {
        Grant storage g = grants[_grantId];
        require(g.status == Status.Accepted, "Wrong status");
        // Jurors judge the file filed here, so it must be one that nobody can change later.
        require(_isIpfsAddress(bytes(_evidenceURI)), "Evidence must be an /ipfs/ address");
        bytes32 canaryHash = keccak256(abi.encode(block.chainid, address(this), g.patient, g.agent, _canary));
        require(canaryHash == g.canaryCommitment, "Wrong canary");

        bytes32 reportHash = keccak256(abi.encode(_grantId, msg.sender, _canary, _secret, _evidenceURI));
        Commitment memory commitment = commitments[_grantId][msg.sender][reportHash];
        require(commitment.timestamp != 0, "No such commitment");
        require(block.timestamp >= commitment.timestamp + MIN_COMMIT_AGE, "Commitment too new");
        require(block.timestamp <= commitment.timestamp + MAX_COMMIT_AGE, "Commitment expired");
        delete commitments[_grantId][msg.sender][reportHash];

        // Kleros keeps any excess and seats extra jurors with it, so the value must match exactly.
        require(msg.value == arbitrationCost(), "Send exactly arbitrationCost");
        require(msg.value <= g.bond, "Fee above bond");

        g.openDisputes++;
        reportId = ++reportCount;
        uint256 disputeID = arbitrator.createDispute{value: msg.value}(CHOICES, arbitratorExtraData);
        require(reportOfDispute[disputeID] == 0, "Dispute ID reused");
        reportOfDispute[disputeID] = reportId;
        Report storage r = reports[reportId];
        r.grantId = _grantId;
        r.hunter = payable(msg.sender);
        r.fee = msg.value;
        r.committedAt = commitment.timestamp;
        r.commitOrder = commitment.order;
        r.disputeID = disputeID;
        emit LeakReported(_grantId, reportId, msg.sender, disputeID);
        emit Dispute(arbitrator, disputeID, META_EVIDENCE_ID, reportId);
        emit Evidence(arbitrator, reportId, msg.sender, _evidenceURI);
    }

    /// Lets each side explain or answer while the dispute is open. The case file tells jurors that nothing filed here
    /// can supply a proof missing from the report's own file. Otherwise an empty report could borrow another's proof.
    function submitEvidence(uint256 _reportId, string calldata _evidenceURI) external {
        Report storage r = reports[_reportId];
        Grant storage g = grants[r.grantId];
        require(msg.sender == g.patient || msg.sender == g.agent || msg.sender == r.hunter, "Only a side");
        require(!r.ruled, "Already ruled");
        require(bytes(_evidenceURI).length > 0, "Evidence missing");
        emit Evidence(arbitrator, _reportId, msg.sender, _evidenceURI);
    }

    /// "/ipfs/", a content ID of at least 46 letters and digits, then an optional plain path. Refuses ".." and escapes,
    /// because some gateways would follow "/ipfs/../ipns/..." to content that can change.
    function _isIpfsAddress(bytes calldata _uri) private pure returns (bool) {
        if (_uri.length < 52 || bytes6(_uri[:6]) != "/ipfs/") return false;
        bool inPath;
        for (uint256 i = 6; i < _uri.length; i++) {
            bytes1 c = _uri[i];
            if ((c >= "0" && c <= "9") || (c >= "A" && c <= "Z") || (c >= "a" && c <= "z")) continue;
            if (!inPath) {
                if (c != "/" || i < 52) return false; // 52 is the prefix plus the shortest content ID
                inPath = true;
            } else if (c == ".") {
                if (_uri[i - 1] == ".") return false;
            } else if (c != "/" && c != "_" && c != "-") {
                return false;
            }
        }
        return true;
    }

    // -------------------------------------------------------------- the ruling

    /// Only records the ruling. Money waits until every open dispute on the grant is ruled.
    function rule(uint256 _disputeID, uint256 _ruling) external {
        require(msg.sender == address(arbitrator), "Only arbitrator");
        uint256 reportId = reportOfDispute[_disputeID];
        Report storage r = reports[reportId];
        require(reportId != 0 && !r.ruled, "No such dispute");
        require(_ruling <= CHOICES, "No such option");
        r.ruled = true;
        r.ruling = _ruling;
        Grant storage g = grants[r.grantId];
        g.openDisputes--;
        if (_ruling == 1) {
            g.status = Status.Proven;
            g.provenFees += r.fee;
            provenReports[r.grantId].push(reportId);
        }
        emit Ruling(arbitrator, _disputeID, _ruling);
    }

    /// Pays the bounty to the earliest commitment, refunds fees out of the bond, burns the rest. Anyone can call this.
    function settleProven(uint256 _grantId) external {
        Grant storage g = grants[_grantId];
        require(g.status == Status.Proven, "Wrong status");
        require(g.openDisputes == 0, "Dispute open");
        g.status = Status.Settled;

        uint256[] memory proven = provenReports[_grantId];
        uint256 winner = proven[0];
        for (uint256 i = 1; i < proven.length; i++) {
            if (reports[proven[i]].commitOrder < reports[winner].commitOrder) winner = proven[i];
        }

        (uint256 bond, uint256 fees) = (g.bond, g.provenFees);
        uint256 refunded;
        for (uint256 i; i < proven.length; i++) {
            Report storage r = reports[proven[i]];
            // A bond too small for every fee is shared in proportion to the fees paid. Rounding dust is burned.
            uint256 refund = fees <= bond ? r.fee : bond * r.fee / fees;
            refunded += refund;
            _pay(r.hunter, proven[i] == winner ? refund + g.bounty : refund);
        }
        emit LeakSettled(_grantId, winner, refunded, bond - refunded);
        _pay(BURN, bond - refunded);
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

    function _pay(address payable _to, uint256 _amount) private {
        if (_amount == 0) return;
        (bool ok,) = _to.call{value: _amount, gas: 50_000}("");
        if (!ok) withdrawable[_to] += _amount;
    }
}
