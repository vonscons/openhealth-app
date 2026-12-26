// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {Vm} from "forge-std/Vm.sol";
import {LeakageBase} from "./LeakageBase.sol";
import {OpenHealthLeakageCourt} from "../contracts/OpenHealthLeakageCourt.sol";
import {IArbitrator, IArbitrable, IEvidence} from "../contracts/IArbitration.sol";

/// A court whose fee and rulings the test sets, at the real 1-juror price to begin with.
contract TestCourt is IArbitrator {
    uint256 public fee = 0.75 ether;
    address[] public arbitrables;

    function setFee(uint256 _fee) external {
        fee = _fee;
    }

    function arbitrationCost(bytes calldata) external view returns (uint256) {
        return fee;
    }

    function createDispute(uint256 _choices, bytes calldata) external payable returns (uint256 id) {
        require(msg.value == fee && _choices == 2, "Bad dispute");
        id = arbitrables.length;
        arbitrables.push(msg.sender);
        emit DisputeCreation(id, IArbitrable(msg.sender));
    }

    function giveRuling(uint256 _id, uint256 _ruling) external {
        IArbitrable(arbitrables[_id]).rule(_id, _ruling);
    }
}

/// A hunter whose wallet refuses money, or tries to be paid twice.
contract BadHunter {
    OpenHealthLeakageCourt immutable leak;
    uint256 immutable grantId;
    bool immutable reenter;
    uint256 public tries;

    constructor(OpenHealthLeakageCourt _leak, uint256 _grantId, bool _reenter) payable {
        (leak, grantId, reenter) = (_leak, _grantId, _reenter);
    }

    function commit(bytes32 h) external {
        leak.commitReport(grantId, h);
    }

    function report(bytes16 c, bytes32 secret, string calldata uri, uint256 fee) external {
        leak.reportLeak{value: fee}(grantId, c, secret, uri);
    }

    function withdraw(address payable to) external {
        leak.withdraw(to);
    }

    receive() external payable {
        require(reenter, "No thanks");
        tries++;
        (bool again,) = address(leak).call(abi.encodeCall(leak.settleProven, (grantId)));
        (bool out,) = address(leak).call(abi.encodeCall(leak.withdraw, (payable(address(this)))));
        require(!again && !out, "Paid twice");
    }
}

contract LeakageTest is LeakageBase {
    TestCourt court;
    uint256 constant F = 0.75 ether;
    string constant CID0 = "QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG";
    string constant CID1 = "bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi";

    function setUp() public override {
        super.setUp();
        court = new TestCourt();
        leak = new OpenHealthLeakageCourt(court, abi.encode(21, 1), META, F);
    }

    function _rule(uint256 reportId, uint256 ruling) internal {
        court.giveRuling(leak.getReport(reportId).disputeID, ruling);
    }

    // ---- rulings

    function test_ruling1_honestHunterGetsTheBounty() public {
        _start();
        uint256 id = _commitAndReport(hunter);
        _assertNet(hunter, -_i(F));
        _rule(id, 1);
        assertEq(address(leak).balance, bond + R); // a ruling moves no money
        vm.prank(stranger);
        leak.settleProven(grantId);
        _assertNet(hunter, _i(R));
        _assertNet(patient, -_i(R));
        _assertNet(agent, -_i(bond));
        _assertBurned(bond - F);
        assertEq(address(leak).balance, 0);
        _assertStatus(OpenHealthLeakageCourt.Status.Settled);
    }

    function _notProven(uint256 ruling) internal {
        _start();
        uint256 id = _commitAndReport(hunter);
        _rule(id, ruling);
        _assertStatus(OpenHealthLeakageCourt.Status.Accepted);
        assertEq(address(leak).balance, bond + R);
        vm.expectRevert("Wrong status");
        leak.settleProven(grantId);
        vm.warp(_windowEnd());
        vm.expectRevert("Report window open");
        leak.release(grantId);
        vm.warp(_windowEnd() + 1);
        leak.release(grantId);
        _assertNet(hunter, -_i(F));
        _assertNet(patient, 0);
        _assertNet(agent, 0);
        _assertBurned(0);
        assertEq(address(leak).balance, 0);
    }

    function test_ruling2_moneyStaysLockedUntilTheWindowEnds() public {
        _notProven(2);
    }

    function test_ruling0_moneyStaysLockedUntilTheWindowEnds() public {
        _notProven(0);
    }

    function test_rulingGuards() public {
        _start();
        uint256 id = _commitAndReport(hunter);
        vm.expectRevert("Only arbitrator");
        leak.rule(0, 1);
        vm.startPrank(address(court));
        vm.expectRevert("No such option");
        leak.rule(0, 3);
        vm.expectRevert("No such dispute");
        leak.rule(1, 1);
        leak.rule(0, 2);
        vm.expectRevert("No such dispute");
        leak.rule(0, 1);
        vm.stopPrank();
        assertEq(leak.getReport(id).ruling, 2);
    }

    // ---- no report

    function test_cleanExpiry() public {
        _start();
        vm.warp(_windowEnd());
        vm.expectRevert("Report window open");
        leak.release(grantId);
        vm.warp(_windowEnd() + 1);
        vm.prank(stranger);
        leak.release(grantId);
        _assertNet(patient, 0);
        _assertNet(agent, 0);
        assertEq(address(leak).balance, 0);
        _assertStatus(OpenHealthLeakageCourt.Status.Settled);
    }

    function test_cancelledGrant() public {
        _open();
        vm.prank(agent);
        vm.expectRevert("Only patient");
        leak.cancelGrant(grantId);
        vm.prank(patient);
        leak.cancelGrant(grantId);
        _assertNet(patient, 0);
        vm.prank(agent);
        vm.expectRevert("Wrong status");
        leak.acceptGrant{value: bond}(grantId, ROOT);
    }

    // ---- who gains what: wallets that secretly belong together count as one

    function test_net_patientFakingALeakGainsNothing() public {
        _start();
        _rule(_commitAndReport(hunter), 1); // the hunter is the patient's second wallet
        leak.settleProven(grantId);
        assertEq(_net(patient) + _net(hunter), 0);
    }

    function test_net_agentReportingItselfLosesBondLessBounty() public {
        _start();
        _rule(_commitAndReport(hunter), 1); // the hunter is the agent's second wallet
        leak.settleProven(grantId);
        assertEq(_net(agent) + _net(hunter), _i(R) - _i(bond));
        assertEq(_net(agent) + _net(hunter), -2.5 ether);
    }

    function test_net_agentReportingItselfFromSeveralWalletsLosesTheSame() public {
        _start();
        uint256 a = _commitAndReport(hunter);
        uint256 b = _commitAndReport(hunter2);
        _rule(a, 1);
        _rule(b, 1);
        leak.settleProven(grantId);
        assertEq(_net(agent) + _net(hunter) + _net(hunter2), _i(R) - _i(bond));
    }

    function test_net_patientAndAgentTogetherLoseTheBond() public {
        _start();
        _rule(_commitAndReport(hunter), 1);
        leak.settleProven(grantId);
        assertEq(_net(patient) + _net(agent) + _net(hunter), -_i(bond));
    }

    /// The agent reports itself, loses on purpose, and hopes to leave with the bond. A real report still wins.
    function test_falseSelfReportNeverFreesTheBondEarly() public {
        _start();
        address agentWallet = hunter2;
        _rule(_commitAndReport(agentWallet), 2);
        vm.prank(agent);
        vm.expectRevert("Report window open");
        leak.release(grantId);
        _rule(_commitAndReport(hunter), 1);
        vm.warp(_windowEnd() + 1);
        vm.prank(agent);
        vm.expectRevert("Wrong status");
        leak.release(grantId);
        leak.settleProven(grantId);
        _assertNet(hunter, _i(R));
        assertEq(_net(agent) + _net(agentWallet), -_i(bond + F));
        _assertBurned(bond - F);
    }

    // ---- several reports

    function test_twoDisputesAtOnce_paymentWaitsForBoth() public {
        _start();
        uint256 a = _commitAndReport(hunter);
        uint256 b = _commitAndReport(hunter2);
        assertEq(leak.getGrant(grantId).openDisputes, 2);
        _rule(a, 1);
        vm.expectRevert("Dispute open");
        leak.settleProven(grantId);
        _rule(b, 2);
        _assertStatus(OpenHealthLeakageCourt.Status.Proven);
        leak.settleProven(grantId);
        _assertNet(hunter, _i(R));
        _assertNet(hunter2, -_i(F));
        _assertBurned(bond - F);
        assertEq(address(leak).balance, 0);
    }

    function test_releaseWaitsForAnOpenDispute() public {
        _start();
        uint256 id = _commitAndReport(hunter);
        vm.warp(_windowEnd() + 30 days);
        vm.expectRevert("Dispute open");
        leak.release(grantId);
        _rule(id, 2);
        leak.release(grantId);
        _assertNet(agent, 0);
    }

    /// The copycat reads the first report on chain, files its own, and is even ruled first.
    function test_copycatRuledFirstGetsNoBounty() public {
        _start();
        uint256 real = _commitAndReport(hunter);
        uint256 copy = _commitAndReport(hunter2);
        _rule(copy, 1);
        _rule(real, 1);
        leak.settleProven(grantId);
        _assertNet(hunter, _i(R));
        _assertNet(hunter2, 0);
        _assertBurned(bond - 2 * F);
        assertEq(address(leak).balance, 0);
    }

    function test_commitmentsInOneBlockAreRankedByOrder() public {
        _start();
        _commit(hunter);
        _commit(hunter2);
        vm.warp(block.timestamp + 1 minutes);
        uint256 second = _report(hunter2); // opened first, committed second
        uint256 first = _report(hunter);
        _rule(second, 1);
        _rule(first, 1);
        leak.settleProven(grantId);
        _assertNet(hunter, _i(R));
        _assertNet(hunter2, 0);
    }

    function test_copiedReportCannotBeOpened() public {
        _start();
        _commit(hunter);
        bytes32 stolen = _reportHash(hunter, SECRET, PROOF);
        vm.prank(hunter2);
        leak.commitReport(grantId, stolen); // the hash names the first hunter, so it is useless to anyone else
        vm.warp(block.timestamp + 1 minutes);
        vm.prank(hunter2);
        vm.expectRevert("No such commitment");
        leak.reportLeak{value: F}(grantId, canary, SECRET, PROOF);
        _report(hunter);
        vm.prank(hunter); // one commitment opens one report
        vm.expectRevert("No such commitment");
        leak.reportLeak{value: F}(grantId, canary, SECRET, PROOF);
    }

    /// Five proven reports at different fees cost more than the bond, so it is shared by the fees paid.
    function test_bondSharedBetweenSeveralProvenReports() public {
        _start();
        uint256[5] memory fees = [uint256(0.75 ether), 0.75 ether, 1 ether, 0.8 ether, 0.7 ether + 1];
        address[5] memory wallets;
        uint256 total;
        for (uint256 i; i < 5; i++) {
            court.setFee(fees[i]);
            wallets[i] = _newWallet();
            _commitAndReport(wallets[i]);
            total += fees[i];
        }
        assertGt(total, bond);
        for (uint256 i = 5; i > 0; i--) {
            _rule(i, 1);
        }
        leak.settleProven(grantId);
        uint256 refunded;
        for (uint256 i; i < 5; i++) {
            uint256 share = bond * fees[i] / total;
            assertLt(share, fees[i]);
            refunded += share;
            _assertNet(wallets[i], _i(share) - _i(fees[i]) + (i == 0 ? _i(R) : _i(0)));
        }
        _assertBurned(bond - refunded); // rounding dust only
        assertLt(bond - refunded, 5);
        assertEq(address(leak).balance, 0);
    }

    /// Any mix of fees, rulings and commitment order: all money leaves, and nobody gains more than the bounty.
    /// forge-config: default.fuzz.runs = 64
    function testFuzz_moneyAlwaysAddsUp(uint256 seed) public {
        _start();
        address payable[4] memory who;
        uint256 count = 1 + seed % 4;
        for (uint256 i; i < count; i++) {
            // The same four wallets each run: random ones repeat, and new ones would flood the public RPC.
            who[i] = payable(vm.addr(uint256(keccak256(abi.encode("hunter", i))) >> 1));
            vm.deal(who[i], START);
            court.setFee(bound(uint256(keccak256(abi.encode(seed, "fee", i))), 1, bond));
            _commitAndReport(who[i]);
        }
        uint256 provenFees;
        address first;
        for (uint256 i; i < count; i++) {
            uint256 ruling = uint256(keccak256(abi.encode(seed, "ruling", i))) % 3;
            _rule(i + 1, ruling);
            if (ruling != 1) continue;
            provenFees += leak.getReport(i + 1).fee;
            if (first == address(0)) first = who[i];
        }
        if (first == address(0)) {
            _releaseAfterWindow();
            _assertNet(patient, 0);
            _assertNet(agent, 0);
            _assertBurned(0);
        } else {
            leak.settleProven(grantId);
            _assertNet(patient, -_i(R));
            _assertNet(agent, -_i(bond));
            assertGe(BURN.balance - burnedBefore, provenFees < bond ? bond - provenFees : 0);
        }
        for (uint256 i; i < count; i++) {
            assertLe(_net(who[i]), who[i] == first ? _i(R) : _i(0));
        }
        assertEq(address(leak).balance, 0);
    }

    function test_twoGrantsKeepTheirMoneyApart() public {
        _start();
        uint256 one = grantId;
        _rule(_commitAndReport(hunter), 1);
        _newCanary();
        _start();
        assertEq(grantId, 2);
        leak.settleProven(one);
        assertEq(address(leak).balance, bond + R);
        _releaseAfterWindow();
        assertEq(address(leak).balance, 0);
        _assertNet(agent, -_i(bond));
        _assertNet(patient, -_i(R));
    }

    // ---- commitments and the report window

    function test_commitmentAge() public {
        _start();
        _commit(hunter);
        uint256 at = block.timestamp;
        vm.warp(at + 1 minutes - 1);
        vm.prank(hunter);
        vm.expectRevert("Commitment too new");
        leak.reportLeak{value: F}(grantId, canary, SECRET, PROOF);
        vm.warp(at + 1 hours + 1);
        vm.prank(hunter);
        vm.expectRevert("Commitment expired");
        leak.reportLeak{value: F}(grantId, canary, SECRET, PROOF);
        _commit(hunter); // a new commitment takes a new place in the queue
        vm.warp(block.timestamp + 1 hours);
        uint256 id = _report(hunter);
        assertEq(leak.getReport(id).committedAt, at + 1 hours + 1);
    }

    /// Holding the first place needs a fresh commitment every hour, and each one goes to the back.
    function test_expiredCommitmentLosesItsPlace() public {
        _start();
        _commit(hunter2);
        vm.warp(block.timestamp + 1 hours + 1);
        uint256 real = _commitAndReport(hunter);
        uint256 late = _commitAndReport(hunter2);
        _rule(late, 1);
        _rule(real, 1);
        leak.settleProven(grantId);
        _assertNet(hunter, _i(R));
        _assertNet(hunter2, 0);
    }

    function test_commitWindowEdges() public {
        _start();
        uint256 end = leak.getGrant(grantId).deadline + 24 hours;
        vm.warp(end);
        _commit(hunter);
        vm.warp(end + 1);
        bytes32 h = _reportHash(hunter2, SECRET, PROOF);
        vm.prank(hunter2);
        vm.expectRevert("Commit window over");
        leak.commitReport(grantId, h);
        vm.warp(end + 1 hours); // the last second of the report window
        assertEq(block.timestamp, _windowEnd());
        vm.expectRevert("Report window open");
        leak.release(grantId);
        uint256 id = _report(hunter);
        _rule(id, 1);
        leak.settleProven(grantId);
        _assertNet(hunter, _i(R));
    }

    function test_reportChecks() public {
        _start();
        _commit(hunter);
        vm.warp(block.timestamp + 1 minutes);
        vm.startPrank(hunter);
        vm.expectRevert("Wrong canary");
        leak.reportLeak{value: F}(grantId, ~canary, SECRET, PROOF);
        vm.expectRevert("No such commitment");
        leak.reportLeak{value: F}(grantId, canary, keccak256("other"), PROOF);
        vm.expectRevert("No such commitment");
        leak.reportLeak{value: F}(grantId, canary, SECRET, string.concat(PROOF, "/other"));
        vm.expectRevert("Send exactly arbitrationCost");
        leak.reportLeak{value: F - 1}(grantId, canary, SECRET, PROOF);
        vm.expectRevert("Send exactly arbitrationCost");
        leak.reportLeak{value: F + 1}(grantId, canary, SECRET, PROOF);
        court.setFee(bond + 1);
        vm.expectRevert("Fee above bond");
        leak.reportLeak{value: bond + 1}(grantId, canary, SECRET, PROOF);
        court.setFee(bond);
        leak.reportLeak{value: bond}(grantId, canary, SECRET, PROOF); // a refused try does not use up the commitment
        vm.stopPrank();
    }

    function test_feeRisesBetweenCommitAndReport() public {
        _start();
        _commit(hunter);
        vm.warp(block.timestamp + 1 minutes);
        vm.startPrank(hunter);
        court.setFee(bond + 1);
        vm.expectRevert("Send exactly arbitrationCost"); // the old fee
        leak.reportLeak{value: F}(grantId, canary, SECRET, PROOF);
        vm.expectRevert("Fee above bond");
        leak.reportLeak{value: bond + 1}(grantId, canary, SECRET, PROOF);
        court.setFee(1 ether);
        vm.expectRevert("Send exactly arbitrationCost");
        leak.reportLeak{value: F}(grantId, canary, SECRET, PROOF);
        uint256 id = leak.reportLeak{value: 1 ether}(grantId, canary, SECRET, PROOF);
        vm.stopPrank();
        _rule(id, 1);
        leak.settleProven(grantId);
        _assertNet(hunter, _i(R)); // the refund is the fee actually paid
        _assertBurned(bond - 1 ether);
    }

    function _tryFile(string memory uri, bool accepted) internal {
        bytes32 h = _reportHash(hunter, SECRET, uri);
        vm.deal(hunter, START);
        vm.prank(hunter);
        leak.commitReport(grantId, h);
        vm.warp(block.timestamp + 1 minutes);
        vm.prank(hunter);
        if (!accepted) vm.expectRevert("Evidence must be an /ipfs/ address");
        leak.reportLeak{value: F}(grantId, canary, SECRET, uri);
    }

    function test_reportFileAddressesAccepted() public {
        _start();
        string memory v0 = string.concat("/ipfs/", CID0);
        string memory v1 = string.concat("/ipfs/", CID1);
        _tryFile(v0, true);
        _tryFile(v1, true);
        _tryFile(string.concat(v0, "/report.json"), true);
        _tryFile(string.concat(v1, "/case-1/leak_report.v2.json"), true);
        assertEq(leak.reportCount(), 4);
    }

    function test_reportFileAddressesRefused() public {
        _start();
        string memory v0 = string.concat("/ipfs/", CID0);
        string memory ipnsName = "k51qzi5uqu5dlvj2baxnqndepeb86cbk3ng7n3i46uzyxzyqj2xjonzllnv0v8";
        _tryFile("", false);
        _tryFile("/ipfs/", false);
        _tryFile("/ipfs/short", false);
        _tryFile("/ipfs/QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbd", false); // one letter short
        _tryFile(string.concat("ipfs://", CID0), false);
        _tryFile(string.concat("/IPFS/", CID0), false);
        _tryFile(string.concat("/ipns/", ipnsName), false);
        _tryFile(string.concat("https://example.com/ipfs/", CID0), false);
        _tryFile(string.concat("/ipfs/../ipns/", ipnsName), false);
        _tryFile(string.concat("/ipfs//../ipns/", ipnsName), false);
        _tryFile(string.concat("/ipfs/%2e%2e/ipns/", ipnsName), false);
        _tryFile(string.concat(v0, "/../../ipns/", ipnsName), false);
        _tryFile(string.concat(v0, "/a/.."), false);
        _tryFile(string.concat(v0, "/%2e%2e/%2e%2e/ipns/", ipnsName), false);
        _tryFile(string.concat(v0, "..", "/ipns/", ipnsName), false);
        _tryFile(string.concat(v0, ".json"), false); // a path starts with a slash
        _tryFile(string.concat(v0, "?a=b"), false);
        _tryFile(string.concat(v0, "/a?b"), false);
        _tryFile(string.concat(v0, "/a#b"), false);
        _tryFile(string.concat(v0, "/a\\b"), false);
        _tryFile(string.concat(v0, "/a b"), false);
        _tryFile(string.concat(v0, "/a%20b"), false);
        _tryFile(string.concat(v0, "/", unicode"é"), false);
        _tryFile(string.concat(v0, "/a\n"), false);
        assertEq(leak.reportCount(), 0);
    }

    /// The attack: hold an earlier commitment to an empty file, wait for an honest report, then file its proof late.
    /// The contract records which file came with the report. The case file tells jurors to judge only that one.
    function test_placeholderReportCannotPassOffALateProofAsItsOwn() public {
        string memory empty = string.concat("/ipfs/", CID1, "/empty");
        string memory proof = string.concat("/ipfs/", CID1, "/real-proof");
        _start();
        bytes32 h = _reportHash(hunter2, SECRET, empty);
        vm.prank(hunter2);
        leak.commitReport(grantId, h);
        h = _reportHash(hunter, SECRET, proof);
        vm.prank(hunter);
        leak.commitReport(grantId, h);
        vm.warp(block.timestamp + 1 minutes);

        // The committed file cannot be swapped for the real one.
        vm.prank(hunter2);
        vm.expectRevert("No such commitment");
        leak.reportLeak{value: F}(grantId, canary, SECRET, proof);

        vm.recordLogs();
        vm.prank(hunter2);
        uint256 fake = leak.reportLeak{value: F}(grantId, canary, SECRET, empty);
        assertEq(_onlyEvidence(fake), empty); // filed with the report
        vm.prank(hunter);
        uint256 real = leak.reportLeak{value: F}(grantId, canary, SECRET, proof);
        assertEq(_onlyEvidence(real), proof);
        vm.prank(hunter2);
        leak.submitEvidence(fake, proof);
        assertEq(_onlyEvidence(fake), proof); // visible, but only as a later file
        assertLt(leak.getReport(fake).commitOrder, leak.getReport(real).commitOrder);

        _rule(fake, 2); // what the case file tells jurors to do
        _rule(real, 1);
        leak.settleProven(grantId);
        _assertNet(hunter, _i(R));
        _assertNet(hunter2, -_i(F));
        _assertBurned(bond - F);
    }

    /// Reads and clears the recorded logs, and returns the one evidence file among them.
    function _onlyEvidence(uint256 reportId) internal returns (string memory uri) {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 found;
        for (uint256 i; i < logs.length; i++) {
            if (logs[i].topics[0] != IEvidence.Evidence.selector) continue;
            assertEq(uint256(logs[i].topics[2]), reportId, "evidence group");
            uri = abi.decode(logs[i].data, (string));
            found++;
        }
        assertEq(found, 1, "one evidence file");
    }

    // ---- opening and accepting

    function test_canaryCannotBeReusedByTheSamePatient() public {
        _start();
        _rule(_commitAndReport(hunter), 1);
        leak.settleProven(grantId);
        bytes32 used = _canaryHash(canary);
        vm.prank(patient);
        vm.expectRevert("Canary already used");
        leak.openGrant{value: R}(agent, used, ROOT, bond, DURATION);
        _newCanary();
        _open();
        vm.prank(patient);
        leak.cancelGrant(grantId);
        used = _canaryHash(canary);
        vm.prank(patient);
        vm.expectRevert("Canary already used"); // cancelling does not free it either
        leak.openGrant{value: R}(agent, used, ROOT, bond, DURATION);
    }

    function test_strangerCopyingACommitmentBlocksNobody() public {
        bytes32 copied = _canaryHash(canary);
        vm.prank(stranger);
        uint256 strangers = leak.openGrant{value: R}(agent, copied, ROOT, bond, DURATION);
        _start(); // the patient still opens a grant with it
        uint256 real = grantId;
        vm.prank(agent);
        leak.acceptGrant{value: bond}(strangers, ROOT);

        // The copy names another patient, so no canary opens it and it cannot cost the agent a second bond.
        grantId = strangers;
        _commit(hunter);
        vm.warp(block.timestamp + 1 minutes);
        vm.prank(hunter);
        vm.expectRevert("Wrong canary");
        leak.reportLeak{value: F}(strangers, canary, SECRET, PROOF);
        grantId = real;
        _commitAndReport(hunter);
    }

    function test_acceptChecks() public {
        _open();
        vm.prank(stranger);
        vm.expectRevert("Only agent");
        leak.acceptGrant{value: bond}(grantId, ROOT);
        vm.startPrank(agent);
        vm.expectRevert("Wrong packet root");
        leak.acceptGrant{value: bond}(grantId, keccak256("other"));
        vm.expectRevert("Bond below minimum");
        leak.acceptGrant{value: bond - 1}(grantId, ROOT);
        court.setFee(bond / 2 + 1);
        vm.expectRevert("Bond below twice the fee");
        leak.acceptGrant{value: bond}(grantId, ROOT);
        court.setFee(bond / 2);
        leak.acceptGrant{value: bond}(grantId, ROOT);
        vm.stopPrank();
        assertEq(leak.getGrant(grantId).deadline, block.timestamp + DURATION);
        assertEq(leak.getGrant(grantId).bond, bond);
    }

    function test_bondMustExceedTheBounty() public {
        vm.prank(patient);
        grantId = leak.openGrant{value: 2 ether}(agent, keccak256("c"), ROOT, 0, DURATION);
        vm.startPrank(agent);
        vm.expectRevert("Bond must exceed bounty");
        leak.acceptGrant{value: 2 ether}(grantId, ROOT);
        leak.acceptGrant{value: 2 ether + 1}(grantId, ROOT);
        vm.stopPrank();
    }

    function test_openChecks() public {
        bytes32 c = keccak256("c");
        vm.startPrank(patient);
        vm.expectRevert("Bad agent");
        leak.openGrant{value: R}(address(0), c, ROOT, bond, DURATION);
        vm.expectRevert("Bad agent");
        leak.openGrant{value: R}(patient, c, ROOT, bond, DURATION);
        vm.expectRevert("Canary commitment missing");
        leak.openGrant{value: R}(agent, 0, ROOT, bond, DURATION);
        vm.expectRevert("Packet root missing");
        leak.openGrant{value: R}(agent, c, 0, bond, DURATION);
        vm.expectRevert("Duration out of range");
        leak.openGrant{value: R}(agent, c, ROOT, bond, 0);
        vm.expectRevert("Duration out of range");
        leak.openGrant{value: R}(agent, c, ROOT, bond, 30 days + 1);
        vm.expectRevert("Bounty missing");
        leak.openGrant(agent, c, ROOT, bond, DURATION);
        leak.openGrant{value: R}(agent, c, ROOT, bond, 30 days);
        vm.stopPrank();
    }

    function test_deploymentRefusesTheWrongFee() public {
        vm.expectRevert("Unexpected arbitration fee"); // what a fallback to court 0 would look like
        new OpenHealthLeakageCourt(court, abi.encode(999, 1), META, 0.7 ether);
        vm.expectRevert("Arbitrator has no code");
        new OpenHealthLeakageCourt(IArbitrator(stranger), "", META, F);
    }

    // ---- every function in every wrong state

    function _refused(string memory why, bool open, bool accepted, bool proven) internal {
        vm.deal(patient, START);
        vm.deal(agent, START);
        vm.deal(hunter, START);
        if (open) {
            vm.prank(patient);
            vm.expectRevert(bytes(why));
            leak.cancelGrant(grantId);
            vm.prank(agent);
            vm.expectRevert(bytes(why));
            leak.acceptGrant{value: bond}(grantId, ROOT);
        }
        if (accepted) {
            vm.prank(hunter);
            vm.expectRevert(bytes(why));
            leak.commitReport(grantId, keccak256("report"));
            vm.prank(hunter);
            vm.expectRevert(bytes(why));
            leak.reportLeak{value: F}(grantId, canary, SECRET, PROOF);
            vm.expectRevert(bytes(why));
            leak.release(grantId);
        }
        if (proven) {
            vm.expectRevert(bytes(why));
            leak.settleProven(grantId);
        }
    }

    function test_wrongState_beforeAndAfterCancel() public {
        grantId = 1;
        _refused("Wrong status", false, true, true); // no such grant
        vm.prank(patient);
        vm.expectRevert("Only patient");
        leak.cancelGrant(1);
        vm.prank(agent);
        vm.expectRevert("Only agent");
        leak.acceptGrant{value: bond}(1, ROOT);
        _open();
        _refused("Wrong status", false, true, true);
        vm.prank(patient);
        leak.cancelGrant(grantId);
        _refused("Wrong status", true, true, true);
    }

    function test_wrongState_acceptedAndReleased() public {
        _start();
        _refused("Wrong status", true, false, true);
        _releaseAfterWindow();
        _refused("Wrong status", true, true, true);
    }

    function test_wrongState_provenAndPaid() public {
        _start();
        _rule(_commitAndReport(hunter), 1);
        _commitRefusedWhileProven();
        vm.warp(_windowEnd() + 1); // a leaking agent cannot wait and release instead
        _refused("Wrong status", true, true, false);
        leak.settleProven(grantId);
        _refused("Wrong status", true, true, true);
    }

    function _commitRefusedWhileProven() internal {
        _assertStatus(OpenHealthLeakageCourt.Status.Proven);
        vm.prank(hunter2);
        vm.expectRevert("Wrong status");
        leak.commitReport(grantId, keccak256("late"));
    }

    // ---- payments that fail

    function test_walletThatRejectsMoneyCannotBlockASettlement() public {
        _start();
        BadHunter bad = new BadHunter{value: F}(leak, grantId, false);
        bad.commit(_reportHash(address(bad), SECRET, PROOF));
        vm.warp(block.timestamp + 1 minutes);
        bad.report(canary, SECRET, PROOF, F);
        uint256 other = _commitAndReport(hunter);
        _rule(1, 1);
        _rule(other, 1);
        leak.settleProven(grantId);
        _assertNet(hunter, 0);
        _assertBurned(bond - 2 * F);
        assertEq(leak.withdrawable(address(bad)), F + R);
        assertEq(address(leak).balance, F + R);
        vm.expectRevert("Transfer failed");
        bad.withdraw(payable(address(bad)));
        vm.expectRevert("Bad address");
        bad.withdraw(payable(address(0)));
        bad.withdraw(payable(stranger));
        assertEq(stranger.balance, START + F + R);
        assertEq(address(leak).balance, 0);
        vm.expectRevert("Nothing to withdraw");
        bad.withdraw(payable(stranger));
    }

    function test_hunterCannotBePaidTwice() public {
        _start();
        BadHunter bad = new BadHunter{value: F}(leak, grantId, true);
        bad.commit(_reportHash(address(bad), SECRET, PROOF));
        vm.warp(block.timestamp + 1 minutes);
        bad.report(canary, SECRET, PROOF, F);
        _newCanary();
        _start(); // money of a second grant that must stay untouched
        _rule(1, 1);
        leak.settleProven(1);
        assertEq(bad.tries(), 1);
        assertEq(address(bad).balance, F + R);
        assertEq(address(leak).balance, bond + R);
    }

    // ---- evidence

    function test_erc1497EventsAndEvidence() public {
        vm.expectEmit(true, true, true, true);
        emit IEvidence.MetaEvidence(0, META);
        leak = new OpenHealthLeakageCourt(court, abi.encode(21, 1), META, F);
        _start();
        _commit(hunter);
        vm.warp(block.timestamp + 1 minutes);
        vm.expectEmit(true, true, true, true, address(leak));
        emit IEvidence.Dispute(IArbitrator(address(court)), 0, 0, 1);
        vm.expectEmit(true, true, true, true, address(leak));
        emit IEvidence.Evidence(IArbitrator(address(court)), 1, hunter, PROOF);
        uint256 id = _report(hunter);
        assertEq(leak.reportOfDispute(0), id);

        vm.expectEmit(true, true, true, true, address(leak));
        emit IEvidence.Evidence(IArbitrator(address(court)), 1, agent, "/ipfs/reply");
        vm.prank(agent);
        leak.submitEvidence(id, "/ipfs/reply");
        vm.prank(patient);
        leak.submitEvidence(id, PROOF);
        vm.prank(hunter);
        leak.submitEvidence(id, PROOF);
        vm.prank(hunter);
        vm.expectRevert("Evidence missing");
        leak.submitEvidence(id, "");
        vm.prank(hunter2);
        vm.expectRevert("Only a side");
        leak.submitEvidence(id, PROOF);
        _rule(id, 2);
        vm.prank(agent);
        vm.expectRevert("Already ruled");
        leak.submitEvidence(id, PROOF);
    }
}
