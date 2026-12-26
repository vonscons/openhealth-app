// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {Base, LiveCourt} from "./Base.sol";

/// HealthPromise on the live Kleros contract.
contract KlerosTest is Base, LiveCourt {
    function _toRuling(uint256 jurors, uint256 ruling, address payer) internal returns (uint256 fee) {
        bytes memory extra = abi.encode(21, jurors);
        if (address(promise_) == address(0)) _create(KLEROS, extra);
        fee = promise_.arbitrationCost();
        assertEq(fee, KLEROS.arbitrationCost(extra));
        assertEq(fee, jurors * 0.75 ether);
        _hire();
        _deliver();

        vm.prank(payer);
        vm.expectRevert("Send exactly arbitrationCost");
        promise_.dispute{value: fee + 1}(caseID, PROOF);
        vm.prank(payer);
        promise_.dispute{value: fee}(caseID, PROOF);

        uint256 id = promise_.getCase(caseID).disputeID;
        (uint96 court, address arbitrated, uint256 choices,,,,,) = KLEROS.disputes(id);
        assertEq(court, 21);
        assertEq(arbitrated, address(promise_));
        assertEq(choices, 2);

        _draw(id, jurors);
        _vote(id, jurors, ruling);

        // No appeals: Kleros only takes one from our contract, which has no way to ask.
        uint256 cost = KLEROS.appealCost(id, extra);
        vm.deal(stranger, cost);
        vm.prank(stranger);
        vm.expectRevert();
        KLEROS.appeal{value: cost}(id, extra);

        _nextPeriod(id, 3); // appeal -> execution
        KLEROS.executeRuling(id);
    }

    /// Two real Kleros cases, one after the other, on one deployment.
    function test_kleros1_twoCasesOneContract() public {
        uint256 fee = _toRuling(1, 1, patient);
        fee += _toRuling(1, 2, patient);
        assertEq(caseID, 2);
        assertEq(patient.balance, START - 2 ether + 4 ether - fee);
        assertEq(agent.balance, START - 6 ether + 4 ether);
        assertEq(address(promise_).balance, 0);
    }

    /// The only juror stays silent: Kleros rules 0. Anyone can make every step after the dispute, but none before its time.
    function test_kleros1_jurorNeverVotes() public {
        _create(KLEROS, abi.encode(21, 1));
        uint256 fee = promise_.arbitrationCost();
        _hire();
        _deliver();
        vm.prank(patient);
        promise_.dispute{value: fee}(caseID, PROOF);
        uint256 id = promise_.getCase(caseID).disputeID;
        vm.startPrank(stranger);
        _draw(id, 1);
        for (uint256 period; period < 4; period++) {
            if (period > 0) vm.expectRevert(); // waiting for the draw already took longer than the evidence time
            if (period > 0) KLEROS.passPeriod(id);
            _nextPeriod(id, period);
        }
        KLEROS.executeRuling(id);
        vm.stopPrank();
        _assertPaid(1 ether, 3 ether, patient, fee);
    }

    function test_kleros1_ruling0() public {
        uint256 fee = _toRuling(1, 0, patient);
        _assertPaid(1 ether, 3 ether, patient, fee);
    }

    function test_kleros1_ruling1() public {
        uint256 fee = _toRuling(1, 1, patient);
        _assertPaid(4 ether, 0, patient, fee);
    }

    function test_kleros1_ruling2() public {
        uint256 fee = _toRuling(1, 2, agent);
        _assertPaid(0, 4 ether, agent, fee);
    }

    function test_kleros3_ruling0() public {
        uint256 fee = _toRuling(3, 0, agent);
        _assertPaid(1 ether, 3 ether, agent, fee);
    }

    function test_kleros3_ruling1() public {
        uint256 fee = _toRuling(3, 1, patient);
        _assertPaid(4 ether, 0, patient, fee);
    }

    function test_kleros3_ruling2() public {
        uint256 fee = _toRuling(3, 2, patient);
        _assertPaid(0, 4 ether, patient, fee);
    }
}
