// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {ForkBase} from "./Base.sol";
import {OpenHealthLeakageCourt} from "../contracts/OpenHealthLeakageCourt.sol";
import {IArbitrator} from "../contracts/IArbitration.sol";

/// The demo grant: 0.5 xDAI bounty, 3 xDAI bond. Every test makes its own random canary and never prints it.
abstract contract LeakageBase is ForkBase {
    uint256 constant R = 0.5 ether;
    uint256 constant DURATION = 30 minutes;
    bytes32 constant ROOT = keccak256("packet root");
    bytes32 constant SECRET = keccak256("secret");
    address payable constant BURN = payable(0x000000000000000000000000000000000000dEaD);

    OpenHealthLeakageCourt leak;
    address payable hunter;
    address payable hunter2;
    bytes16 canary;
    uint256 bond = 3 ether; // B
    uint256 grantId;
    uint256 burnedBefore;

    function setUp() public virtual override {
        super.setUp();
        hunter = _newWallet();
        hunter2 = _newWallet();
        _newCanary();
        burnedBefore = BURN.balance;
    }

    function _newCanary() internal {
        canary = bytes16(uint128(vm.randomUint(1, type(uint128).max)));
    }

    function _status() internal view returns (OpenHealthLeakageCourt.Status) {
        return leak.getGrant(grantId).status;
    }

    function _assertStatus(OpenHealthLeakageCourt.Status expected) internal view {
        assertEq(uint256(_status()), uint256(expected), "status");
    }

    function _canaryHash(bytes16 c) internal view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(leak), patient, agent, c));
    }

    function _open() internal {
        bytes32 commitment = _canaryHash(canary);
        vm.prank(patient);
        grantId = leak.openGrant{value: R}(agent, commitment, ROOT, bond, DURATION);
    }

    function _accept() internal {
        vm.prank(agent);
        leak.acceptGrant{value: bond}(grantId, ROOT);
    }

    function _start() internal {
        _open();
        _accept();
    }

    function _reportHash(address who, bytes32 secret, string memory uri) internal view returns (bytes32) {
        return keccak256(abi.encode(grantId, who, canary, secret, uri));
    }

    function _commit(address who) internal {
        bytes32 h = _reportHash(who, SECRET, PROOF);
        vm.prank(who);
        leak.commitReport(grantId, h);
    }

    function _report(address who) internal returns (uint256 reportId) {
        uint256 fee = leak.arbitrationCost();
        vm.prank(who);
        return leak.reportLeak{value: fee}(grantId, canary, SECRET, PROOF);
    }

    function _commitAndReport(address who) internal returns (uint256 reportId) {
        _commit(who);
        vm.warp(block.timestamp + 1 minutes);
        return _report(who);
    }

    function _windowEnd() internal view returns (uint256) {
        return leak.getGrant(grantId).deadline + 25 hours;
    }

    function _releaseAfterWindow() internal {
        if (block.timestamp <= _windowEnd()) vm.warp(_windowEnd() + 1);
        leak.release(grantId);
    }

    function _assertBurned(uint256 amount) internal view {
        assertEq(BURN.balance - burnedBefore, amount, "burned");
    }

    /// Amounts here are a few xDAI, far below the limit.
    function _i(uint256 amount) internal pure returns (int256) {
        // forge-lint: disable-next-line(unsafe-typecast)
        return int256(amount);
    }

    /// Net result of a wallet since the start of the test.
    function _net(address who) internal view returns (int256) {
        return _i(who.balance) - _i(START);
    }

    function _assertNet(address who, int256 expected) internal view {
        assertEq(_net(who), expected, "net result");
    }
}
