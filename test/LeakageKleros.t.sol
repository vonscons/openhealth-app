// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {LiveCourt, ForkBase} from "./Base.sol";
import {LeakageBase} from "./LeakageBase.sol";
import {OpenHealthLeakageCourt} from "../contracts/OpenHealthLeakageCourt.sol";

/// OpenHealthLeakageCourt on the live Kleros contract, from the grant to the last payment.
contract LeakageKlerosTest is LeakageBase, LiveCourt {
    function setUp() public override(LeakageBase, ForkBase) {
        LeakageBase.setUp();
    }

    function _create(uint256 jurors) internal returns (uint256 fee) {
        bytes memory extra = abi.encode(21, jurors);
        fee = jurors * 0.75 ether;
        leak = new OpenHealthLeakageCourt(KLEROS, extra, META, fee);
        assertEq(KLEROS.arbitrationCost(extra), fee);
    }

    /// Draws, votes and executes on the real court.
    function _toRuling(uint256 reportId, uint256 jurors, uint256 ruling) internal {
        uint256 id = leak.getReport(reportId).disputeID;
        (uint96 court, address arbitrated, uint256 choices,,,,,) = KLEROS.disputes(id);
        assertEq(court, 21);
        assertEq(arbitrated, address(leak));
        assertEq(choices, 2);
        _draw(id, jurors);
        _vote(id, jurors, ruling);
        _nextPeriod(id, 3); // appeal -> execution
        KLEROS.executeRuling(id);
        assertTrue(leak.getReport(reportId).ruled);
        assertEq(leak.getReport(reportId).ruling, ruling);
    }

    function test_kleros1_ruling1_leakProven() public {
        uint256 fee = _create(1);
        _start();
        _toRuling(_commitAndReport(hunter), 1, 1);
        _assertStatus(OpenHealthLeakageCourt.Status.Proven);
        leak.settleProven(grantId);
        _assertNet(hunter, _i(R));
        _assertNet(patient, -_i(R));
        _assertNet(agent, -_i(bond));
        _assertBurned(bond - fee);
        assertEq(address(leak).balance, 0);
    }

    function test_kleros3_ruling1_leakProven() public {
        uint256 fee = _create(3);
        bond = 5 ether;
        _start();
        _toRuling(_commitAndReport(hunter), 3, 1);
        leak.settleProven(grantId);
        _assertNet(hunter, _i(R));
        _assertNet(agent, -_i(bond));
        _assertBurned(bond - fee);
        assertEq(address(leak).balance, 0);
    }

    function test_kleros1_ruling0_moneyWaitsForTheWindow() public {
        uint256 fee = _create(1);
        _start();
        _toRuling(_commitAndReport(hunter), 1, 0);
        vm.expectRevert("Report window open");
        leak.release(grantId);
        _releaseAfterWindow();
        _assertNet(hunter, -_i(fee));
        _assertNet(patient, 0);
        _assertNet(agent, 0);
        _assertBurned(0);
        assertEq(address(leak).balance, 0);
    }

    /// The agent reports itself falsely and fails. A real report on the same grant still wins.
    function test_kleros1_realReportWinsAfterAFailedOne() public {
        uint256 fee = _create(1);
        _start();
        address payable agentWallet = _newWallet();
        _toRuling(_commitAndReport(agentWallet), 1, 2);
        _assertStatus(OpenHealthLeakageCourt.Status.Accepted);
        _toRuling(_commitAndReport(hunter), 1, 1);
        leak.settleProven(grantId);
        _assertNet(hunter, _i(R));
        _assertNet(agentWallet, -_i(fee));
        _assertNet(agent, -_i(bond));
        _assertBurned(bond - fee);
        assertEq(address(leak).balance, 0);
    }
}
