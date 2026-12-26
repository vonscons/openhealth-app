// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {Base} from "./Base.sol";
import {HealthPromise} from "../contracts/HealthPromise.sol";
import {PlaceholderArbitrator} from "../contracts/PlaceholderArbitrator.sol";
import {IArbitrator, IEvidence} from "../contracts/IArbitration.sol";

contract RejectsMoney {
    HealthPromise p;

    function set(HealthPromise _p) external {
        p = _p;
    }

    function deposit() external payable {
        p.deposit{value: msg.value}(20 minutes, 1 hours, 2 hours);
    }

    function withdraw(address payable to) external {
        p.withdraw(to);
    }
}

contract PlaceholderTest is Base {
    PlaceholderArbitrator court;
    address judge;
    uint256 fee;

    function setUp() public override {
        super.setUp();
        judge = _newWallet();
        vm.prank(judge);
        court = new PlaceholderArbitrator();
        fee = court.COST();
        _create(court, abi.encode(21, 3));
    }

    function _ruled(uint256 ruling, address payer) internal {
        _hire();
        _deliver();
        vm.prank(payer);
        promise_.dispute{value: fee}(caseID, PROOF);
        vm.prank(judge);
        court.giveRuling(0, ruling);
        assertEq(judge.balance, START + fee);
    }

    // ---- rulings, each paid for by each side

    function test_ruling0_patientDisputes() public {
        _ruled(0, patient);
        _assertPaid(1 ether, 3 ether, patient, fee);
    }

    function test_ruling1_patientDisputes() public {
        _ruled(1, patient);
        _assertPaid(4 ether, 0, patient, fee);
    }

    function test_ruling2_patientDisputes() public {
        _ruled(2, patient);
        _assertPaid(0, 4 ether, patient, fee);
    }

    function test_ruling0_agentDisputes() public {
        _ruled(0, agent);
        _assertPaid(1 ether, 3 ether, agent, fee);
    }

    function test_ruling1_agentDisputes() public {
        _ruled(1, agent);
        _assertPaid(4 ether, 0, agent, fee);
    }

    function test_ruling2_agentDisputes() public {
        _ruled(2, agent);
        _assertPaid(0, 4 ether, agent, fee);
    }

    function test_rulingCannotRepeatOrComeFromAnyoneElse() public {
        _hire();
        _deliver();
        vm.prank(patient);
        promise_.dispute{value: fee}(caseID, "");
        vm.expectRevert("Only arbitrator");
        promise_.rule(0, 1);
        vm.prank(stranger);
        vm.expectRevert("Only judge");
        court.giveRuling(0, 1);
        vm.startPrank(judge);
        vm.expectRevert("No such option");
        court.giveRuling(0, 3);
        court.giveRuling(0, 1);
        vm.expectRevert("Already ruled");
        court.giveRuling(0, 2);
        vm.stopPrank();
        vm.prank(address(court));
        vm.expectRevert("No such dispute");
        promise_.rule(0, 2);
    }

    // ---- no dispute

    function test_noDispute_deliveredPaysAgentAfterOneHour() public {
        _hire();
        _deliver();
        vm.warp(promise_.getCase(caseID).deliveredAt + 1 hours);
        vm.expectRevert("Dispute window open");
        promise_.settle(caseID);
        vm.warp(promise_.getCase(caseID).deliveredAt + 1 hours + 1);
        vm.prank(stranger);
        promise_.settle(caseID);
        _assertPaid(0, 4 ether, address(0), 0);
        vm.expectRevert("Wrong status");
        promise_.settle(caseID);
    }

    function test_noDispute_notDeliveredRefundsAndSlashes() public {
        _hire();
        vm.warp(deadline + 1 + 1 hours);
        vm.expectRevert("Dispute window open");
        promise_.settle(caseID);
        vm.warp(deadline + 1 hours + 2);
        promise_.settle(caseID);
        _assertPaid(4 ether, 0, address(0), 0);
    }

    function test_noDispute_revokedBeforeDeliveryReturnsEachOwn() public {
        _hire();
        vm.prank(patient);
        promise_.revokeConsent(caseID);
        assertEq(promise_.getCase(caseID).revokedAt, block.timestamp);
        vm.prank(agent);
        vm.expectRevert("Consent revoked");
        promise_.deliver(caseID, keccak256("report"), PROOF);
        vm.warp(block.timestamp + 1 hours + 1);
        promise_.settle(caseID);
        _assertPaid(1 ether, 3 ether, address(0), 0);
    }

    function test_revokedAfterDeliveryIsRecordedButStillPays() public {
        _hire();
        _deliver();
        vm.warp(block.timestamp + 10 minutes);
        vm.prank(patient);
        promise_.revokeConsent(caseID);
        assertEq(promise_.getCase(caseID).revokedAt, promise_.getCase(caseID).deliveredAt + 10 minutes);
        vm.warp(promise_.getCase(caseID).deliveredAt + 1 hours + 1);
        promise_.settle(caseID);
        _assertPaid(0, 4 ether, address(0), 0);
    }

    function test_agentLeavesBeforeHire() public {
        vm.startPrank(agent);
        caseID = promise_.deposit{value: 3 ether}(MIN_WORK, MAX_WORK, OFFER);
        promise_.withdrawDeposit(caseID);
        vm.stopPrank();
        assertEq(agent.balance, START);
        vm.prank(patient);
        vm.expectRevert("Wrong status");
        promise_.hire{value: 1 ether}(caseID, keccak256("packet"), DURATION);
    }

    // ---- limits

    function test_disputeWindowEdges() public {
        _hire();
        vm.prank(patient);
        vm.expectRevert("Not in dispute window");
        promise_.dispute{value: fee}(caseID, "");
        _deliver();
        uint256 end = promise_.getCase(caseID).deliveredAt + 1 hours;
        vm.warp(end + 1);
        vm.prank(patient);
        vm.expectRevert("Not in dispute window");
        promise_.dispute{value: fee}(caseID, "");
        vm.warp(end);
        vm.prank(patient);
        promise_.dispute{value: fee}(caseID, "");
        vm.warp(end + 1);
        vm.expectRevert("Wrong status");
        promise_.settle(caseID);
    }

    function test_agentCanDisputeMissedDeadline() public {
        _hire();
        vm.warp(deadline + 1);
        vm.prank(agent);
        promise_.dispute{value: fee}(caseID, PROOF);
        vm.prank(judge);
        court.giveRuling(0, 2);
        _assertPaid(0, 4 ether, agent, fee);
    }

    function test_feeMustBeExact() public {
        _hire();
        _deliver();
        vm.startPrank(patient);
        vm.expectRevert("Send exactly arbitrationCost");
        promise_.dispute{value: fee - 1}(caseID, "");
        vm.expectRevert("Send exactly arbitrationCost");
        promise_.dispute{value: fee + 1}(caseID, "");
        vm.stopPrank();
    }

    function test_wrongCallersAndAmounts() public {
        vm.prank(patient);
        vm.expectRevert("Only agent");
        promise_.deposit{value: 3 ether}(MIN_WORK, MAX_WORK, OFFER);
        vm.prank(agent);
        vm.expectRevert("Send exactly 3 xDAI");
        promise_.deposit{value: 2 ether}(MIN_WORK, MAX_WORK, OFFER);
        vm.prank(patient);
        vm.expectRevert("Wrong status");
        promise_.hire{value: 1 ether}(caseID, keccak256("packet"), DURATION);
        vm.prank(agent);
        caseID = promise_.deposit{value: 3 ether}(MIN_WORK, MAX_WORK, OFFER);
        vm.prank(patient);
        vm.expectRevert("Send exactly 1 xDAI");
        promise_.hire{value: 2 ether}(caseID, keccak256("packet"), DURATION);
        vm.prank(patient);
        promise_.hire{value: 1 ether}(caseID, keccak256("packet"), DURATION);
        vm.startPrank(stranger);
        vm.expectRevert("Only agent");
        promise_.deliver(caseID, keccak256("report"), "");
        vm.expectRevert("Only patient");
        promise_.revokeConsent(caseID);
        vm.expectRevert("Only a side");
        promise_.submitEvidence(caseID, PROOF);
        vm.deal(stranger, 1 ether);
        vm.expectRevert("Only a side");
        promise_.dispute{value: fee}(caseID, "");
        vm.stopPrank();
    }

    function test_durationHasLimits() public {
        vm.prank(agent);
        caseID = promise_.deposit{value: 3 ether}(MIN_WORK, MAX_WORK, OFFER);
        assertEq(promise_.getCase(caseID).minDuration, MIN_WORK);
        vm.startPrank(patient);
        vm.expectRevert("Duration out of range");
        promise_.hire{value: 1 ether}(caseID, keccak256("packet"), MIN_WORK - 1);
        vm.expectRevert("Duration out of range");
        promise_.hire{value: 1 ether}(caseID, keccak256("packet"), MAX_WORK + 1);
        promise_.hire{value: 1 ether}(caseID, keccak256("packet"), MIN_WORK);
        vm.stopPrank();
        assertEq(promise_.getCase(caseID).deadline, block.timestamp + MIN_WORK);
    }

    function test_longestDurationIsAccepted() public {
        vm.prank(agent);
        caseID = promise_.deposit{value: 3 ether}(MIN_WORK, MAX_WORK, OFFER);
        assertEq(promise_.getCase(caseID).maxDuration, MAX_WORK);
        vm.prank(patient);
        promise_.hire{value: 1 ether}(caseID, keccak256("packet"), MAX_WORK);
        assertEq(promise_.getCase(caseID).deadline, block.timestamp + MAX_WORK);
    }

    /// The attack: hire with no packet and a 30-day deadline, so the deposit is stuck and the agent must come back.
    function test_patientCannotLockTheDepositFor30Days() public {
        vm.prank(agent);
        caseID = promise_.deposit{value: 3 ether}(MIN_WORK, MAX_WORK, OFFER);
        vm.prank(patient);
        vm.expectRevert("Duration out of range");
        promise_.hire{value: 1 ether}(caseID, keccak256("nothing"), 30 days);
        vm.prank(agent);
        promise_.withdrawDeposit(caseID);
        assertEq(agent.balance, START);
    }

    function test_offerTermsHaveLimits() public {
        vm.startPrank(agent);
        vm.expectRevert("Minimum duration out of range");
        promise_.deposit{value: 3 ether}(10 minutes - 1, MAX_WORK, OFFER);
        vm.expectRevert("Maximum duration out of range"); // the least time is above the most
        promise_.deposit{value: 3 ether}(MAX_WORK + 1, MAX_WORK, OFFER);
        vm.expectRevert("Maximum duration out of range");
        promise_.deposit{value: 3 ether}(MIN_WORK, 30 days + 1, OFFER);
        vm.expectRevert("Offer period out of range");
        promise_.deposit{value: 3 ether}(MIN_WORK, MAX_WORK, 10 minutes - 1);
        vm.expectRevert("Offer period out of range");
        promise_.deposit{value: 3 ether}(MIN_WORK, MAX_WORK, 30 days + 1);
        promise_.deposit{value: 3 ether}(10 minutes, 10 minutes, 10 minutes);
        promise_.deposit{value: 3 ether}(30 days, 30 days, 30 days);
        vm.stopPrank();
        assertEq(promise_.caseCount(), 2);
    }

    function test_offerExpires() public {
        vm.startPrank(agent);
        uint256 first = promise_.deposit{value: 3 ether}(MIN_WORK, MAX_WORK, OFFER);
        uint256 second = promise_.deposit{value: 3 ether}(MIN_WORK, MAX_WORK, OFFER);
        vm.stopPrank();
        uint256 end = block.timestamp + OFFER;
        assertEq(promise_.getCase(first).offerExpiresAt, end);
        vm.warp(end);
        vm.prank(patient);
        promise_.hire{value: 1 ether}(first, keccak256("packet"), DURATION);
        vm.warp(end + 1);
        vm.prank(patient);
        vm.expectRevert("Offer expired");
        promise_.hire{value: 1 ether}(second, keccak256("packet"), DURATION);
        vm.prank(agent);
        promise_.withdrawDeposit(second);
        assertEq(agent.balance, START - 3 ether);
        assertEq(address(promise_).balance, 4 ether);
    }

    /// The attack: wait until the agent is offline, hire with no packet and the shortest deadline, take the deposit.
    function test_patientCannotHireAnAbsentAgentAndTakeTheDeposit() public {
        vm.prank(agent);
        caseID = promise_.deposit{value: 3 ether}(MIN_WORK, MAX_WORK, OFFER);
        vm.startPrank(patient);
        vm.expectRevert("Duration out of range"); // while the offer stands, the agent keeps its own minimum
        promise_.hire{value: 1 ether}(caseID, keccak256("nothing"), 10 minutes);
        vm.warp(block.timestamp + 1 days);
        vm.expectRevert("Offer expired");
        promise_.hire{value: 1 ether}(caseID, keccak256("nothing"), 10 minutes);
        vm.expectRevert("Offer expired");
        promise_.hire{value: 1 ether}(caseID, keccak256("nothing"), 30 days);
        vm.expectRevert("Wrong status");
        promise_.settle(caseID);
        vm.stopPrank();
        assertEq(patient.balance, START);
        vm.prank(agent);
        promise_.withdrawDeposit(caseID);
        assertEq(agent.balance, START);
        assertEq(address(promise_).balance, 0);
    }

    function test_clockStartsAtTheHire() public {
        vm.prank(agent);
        caseID = promise_.deposit{value: 3 ether}(MIN_WORK, MAX_WORK, OFFER);
        vm.warp(block.timestamp + 1 hours);
        vm.prank(patient);
        promise_.hire{value: 1 ether}(caseID, keccak256("packet"), DURATION);
        assertEq(promise_.getCase(caseID).deadline, block.timestamp + DURATION);
        _deliver();
    }

    /// Case 1, case 2 and a demo a day later, on one deployment, ruled out of order.
    function test_manyCasesOnOneContractKeepTheirMoneyApart() public {
        for (uint256 i; i < 2; i++) {
            _hire();
            _deliver();
            vm.prank(patient);
            promise_.dispute{value: fee}(caseID, PROOF);
        }
        assertEq(caseID, 2);
        assertEq(address(promise_).balance, 8 ether);
        vm.prank(judge);
        court.giveRuling(1, 2); // case 2: agent gets 4
        assertEq(uint256(promise_.getCase(1).status), uint256(HealthPromise.Status.Disputed));
        assertEq(address(promise_).balance, 4 ether);
        assertEq(agent.balance, START - 6 ether + 4 ether);
        vm.warp(block.timestamp + 1 days);
        _hire();
        assertEq(caseID, 3);
        vm.prank(judge);
        court.giveRuling(0, 1); // case 1: patient gets 4
        assertEq(address(promise_).balance, 4 ether);
        vm.warp(deadline + 1 hours + 2);
        promise_.settle(3); // case 3: never delivered, patient gets 4
        assertEq(patient.balance, START - 3 ether - 2 * fee + 8 ether);
        assertEq(agent.balance, START - 9 ether + 4 ether);
        assertEq(address(promise_).balance, 0);
    }

    function test_lateDeliveryRefused() public {
        _hire();
        vm.warp(deadline + 1);
        vm.prank(agent);
        vm.expectRevert("Deadline passed");
        promise_.deliver(caseID, keccak256("report"), PROOF);
    }

    function test_walletThatRejectsMoneyCannotBlockARuling() public {
        RejectsMoney bad = new RejectsMoney();
        promise_ = new HealthPromise(court, "", META, patient, payable(address(bad)));
        bad.set(promise_);
        bad.deposit{value: 3 ether}();
        caseID = 1;
        vm.prank(patient);
        promise_.hire{value: 1 ether}(caseID, keccak256("packet"), DURATION);
        vm.warp(promise_.getCase(caseID).deadline + 1);
        vm.prank(patient);
        promise_.dispute{value: fee}(caseID, "");
        vm.prank(judge);
        court.giveRuling(0, 0);
        assertEq(patient.balance, START - fee);
        assertEq(promise_.withdrawable(address(bad)), 3 ether);
        assertEq(address(promise_).balance, 3 ether);
        vm.expectRevert("Transfer failed");
        bad.withdraw(payable(address(bad)));
        uint256 before = stranger.balance;
        bad.withdraw(payable(stranger));
        assertEq(stranger.balance, before + 3 ether);
        assertEq(address(promise_).balance, 0);
        vm.expectRevert("Nothing to withdraw");
        bad.withdraw(payable(stranger));
    }

    function test_disputeCannotBeatDeliveryAtTheDeadline() public {
        _hire();
        vm.warp(deadline);
        vm.prank(patient);
        vm.expectRevert("Not in dispute window");
        promise_.dispute{value: fee}(caseID, "");
        _deliver();
        assertEq(promise_.windowStart(caseID), deadline);
    }

    function test_erc1497Events() public {
        vm.expectEmit(true, true, true, true);
        emit IEvidence.MetaEvidence(0, META);
        _create(court, "");
        _hire();
        _deliver();
        vm.expectEmit(true, true, true, true, address(promise_));
        emit IEvidence.Dispute(IArbitrator(address(court)), 0, 0, 1);
        vm.expectEmit(true, true, true, true, address(promise_));
        emit IEvidence.Evidence(IArbitrator(address(court)), 1, patient, PROOF);
        vm.prank(patient);
        promise_.dispute{value: fee}(caseID, PROOF);
    }
}
