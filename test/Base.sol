// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {HealthPromise} from "../contracts/HealthPromise.sol";
import {IArbitrator} from "../contracts/IArbitration.sol";

/// A fork of Gnosis with new wallets.
abstract contract ForkBase is Test {
    string constant META = "/ipfs/meta";
    string constant PROOF = "/ipfs/QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG";
    uint256 constant START = 10 ether;

    address payable patient;
    address payable agent;
    address stranger;

    /// Every test runs on a Gnosis fork, with keys generated for that test only.
    function setUp() public virtual {
        vm.createSelectFork("gnosis", vm.envUint("FORK_BLOCK"));
        assertEq(block.chainid, 100);
        patient = _newWallet();
        agent = _newWallet();
        stranger = _newWallet();
    }

    function _newWallet() internal returns (address payable a) {
        a = payable(vm.addr(vm.randomUint(1, type(uint248).max)));
        assertEq(a.balance, 0);
        assertEq(vm.getNonce(a), 0);
        vm.deal(a, START);
    }
}

abstract contract Base is ForkBase {
    HealthPromise promise_;
    uint256 deadline; // set by the contract at the hire
    uint256 caseID;
    uint256 constant DURATION = 30 minutes;
    uint256 constant MIN_WORK = 20 minutes; // the least time the agent accepts
    uint256 constant MAX_WORK = 1 hours; // the most time it lets one job hold its deposit
    uint256 constant OFFER = 2 hours; // how long the agent's offer stands

    function _create(IArbitrator arb, bytes memory extra) internal {
        promise_ = new HealthPromise(arb, extra, META, patient, agent);
    }

    function _hire() internal {
        vm.prank(agent);
        caseID = promise_.deposit{value: 3 ether}(MIN_WORK, MAX_WORK, OFFER);
        vm.prank(patient);
        promise_.hire{value: 1 ether}(caseID, keccak256("packet"), DURATION);
        deadline = promise_.getCase(caseID).deadline;
    }

    function _deliver() internal {
        vm.prank(agent);
        promise_.deliver(caseID, keccak256("report"), PROOF);
    }

    /// Checks where the 4 xDAI went. `payer` also spent `fee` on the dispute.
    function _assertPaid(uint256 toPatient, uint256 toAgent, address payer, uint256 fee) internal view {
        assertEq(uint256(promise_.getCase(caseID).status), uint256(HealthPromise.Status.Settled));
        assertEq(patient.balance, START - 1 ether + toPatient - (payer == patient ? fee : 0), "patient");
        assertEq(agent.balance, START - 3 ether + toAgent - (payer == agent ? fee : 0), "agent");
        assertEq(address(promise_).balance, 0, "contract empty");
    }
}

interface IKleros is IArbitrator {
    function phase() external view returns (uint8);
    function RNBlock() external view returns (uint256);
    function RNGenerator() external view returns (address);
    function minStakingTime() external view returns (uint256);
    function lastPhaseChange() external view returns (uint256);
    function passPhase() external;
    function passPeriod(uint256) external;
    function drawJurors(uint256, uint256) external;
    function castCommit(uint256, uint256[] calldata, bytes32) external;
    function castVote(uint256, uint256[] calldata, uint256, uint256) external;
    function executeRuling(uint256) external;
    function appeal(uint256, bytes calldata) external payable;
    function appealCost(uint256, bytes calldata) external view returns (uint256);
    function getVote(uint256, uint256, uint256) external view returns (address, bytes32, uint256, bool);
    function getSubcourt(uint96) external view returns (uint256[] memory, uint256[4] memory);
    function disputes(uint256)
        external
        view
        returns (uint96, address, uint256, uint8, uint256, uint256, uint256, bool);
}

/// The live Kleros contract on a Gnosis fork: real fee, real stakers drawn, real vote count and execution.
/// Only the readiness of the chain's random number is mocked, and the drawn jurors are impersonated.
abstract contract LiveCourt is ForkBase {
    IKleros constant KLEROS = IKleros(0x9C1dA9A04925bDfDedf0f6421bC7EEa8305F9002);
    uint256 constant SALT = 42;

    function _draw(uint256 id, uint256 jurors) internal {
        address rng = KLEROS.RNGenerator();
        vm.mockCall(rng, abi.encodeWithSignature("isCommitPhase()"), abi.encode(true));
        for (uint256 i; KLEROS.phase() != 2 && i < 4; i++) {
            if (KLEROS.phase() == 0) vm.warp(block.timestamp + KLEROS.minStakingTime());
            else if (block.number < KLEROS.RNBlock()) vm.roll(KLEROS.RNBlock());
            KLEROS.passPhase();
        }
        assertEq(KLEROS.phase(), 2, "drawing phase");
        KLEROS.drawJurors(id, jurors);
    }

    function _vote(uint256 id, uint256 jurors, uint256 ruling) internal {
        _nextPeriod(id, 0); // evidence -> commit
        for (uint256 v; v < jurors; v++) {
            (address juror,,,) = KLEROS.getVote(id, 0, v);
            assertTrue(juror != address(0), "juror drawn");
            vm.prank(juror);
            KLEROS.castCommit(id, _one(v), keccak256(abi.encodePacked(ruling, SALT)));
        }
        KLEROS.passPeriod(id); // commit -> vote
        for (uint256 v; v < jurors; v++) {
            (address juror,,,) = KLEROS.getVote(id, 0, v);
            vm.prank(juror);
            KLEROS.castVote(id, _one(v), ruling, SALT);
        }
        KLEROS.passPeriod(id); // vote -> appeal
    }

    function _nextPeriod(uint256 id, uint256 period) internal {
        (, uint256[4] memory times) = KLEROS.getSubcourt(21);
        vm.warp(block.timestamp + times[period]);
        KLEROS.passPeriod(id);
    }

    function _one(uint256 v) internal pure returns (uint256[] memory a) {
        a = new uint256[](1);
        a[0] = v;
    }
}
