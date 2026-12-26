// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {IArbitrator, IArbitrable} from "./IArbitration.sol";

/// Rehearsal only: the wallet that deploys this gives the ruling. It is not a court.
contract PlaceholderArbitrator is IArbitrator {
    uint256 public constant COST = 0.01 ether;
    address payable public immutable judge = payable(msg.sender);

    struct Case {
        IArbitrable arbitrable;
        uint256 choices;
        bool ruled;
    }

    Case[] public cases;

    function arbitrationCost(bytes calldata) public pure returns (uint256) {
        return COST;
    }

    function createDispute(uint256 _choices, bytes calldata) external payable returns (uint256 id) {
        require(msg.value == COST, "Wrong fee");
        id = cases.length;
        cases.push(Case(IArbitrable(msg.sender), _choices, false));
        emit DisputeCreation(id, IArbitrable(msg.sender));
    }

    function giveRuling(uint256 _id, uint256 _ruling) external {
        require(msg.sender == judge, "Only judge");
        Case storage c = cases[_id];
        require(!c.ruled, "Already ruled");
        require(_ruling <= c.choices, "No such option");
        c.ruled = true;
        c.arbitrable.rule(_id, _ruling);
        // A failed fee refund must not block the ruling.
        (bool ok,) = judge.call{value: COST}("");
        ok;
    }
}
