// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * CouncilGuard — two-phase human authority over the market agent.
 *
 * STAND-IN NOTICE (Particle CS / Bloxchain):
 *   This contract implements the same operating model as Bloxchain Protocol
 *   (request now, approve later, intervention window, signer != executor) so
 *   the demo works end-to-end today. After a smoke test of the official
 *   Bloxchain contracts (npm package "bloxchain/contracts") on Hedera EVM,
 *   swap CouncilGuard for the Bloxchain governed account: BondMarket only
 *   requires the guard address to call its admin functions.
 *   Ref: github.com/PracticalParticle/Bloxchain-Protocol (MPL-2.0)
 *
 * Model:
 *   - The MARKET AGENT proposes operations (it is a proposer, never an executor).
 *   - A human COUNCIL member must approve within the intervention window.
 *   - After quorum + time-lock, anyone can execute. Any member can veto.
 *   - Every operation progresses PENDING -> READY | CANCELLED -> EXECUTED,
 *     mirroring the Bloxchain lifecycle.
 */

contract CouncilGuard {
    enum OpState { NONE, PENDING, READY, EXECUTED, CANCELLED }

    struct Op {
        address target;   // contract to call (e.g. BondMarket)
        bytes data;        // calldata (e.g. setFeeBps(uint256))
        uint64 eta;        // earliest execution time (time-lock)
        OpState state;
        uint256 approvals;
        mapping(address => bool) approvedBy;
    }

    address public agent;                       // the market agent (proposer)
    mapping(address => bool) public council;    // human members
    uint256 public councilSize;
    uint256 public quorum;                      // approvals required
    uint64 public interventionWindow;           // min delay before execution

    uint256 public opCount;
    mapping(uint256 => Op) public ops;

    event Proposed(uint256 indexed opId, address target, bytes data, uint64 eta);
    event Approved(uint256 indexed opId, address indexed member);
    event Vetoed(uint256 indexed opId, address indexed member);
    event Executed(uint256 indexed opId, address indexed target);

    error NotAgent();
    error NotCouncil();
    error BadState(OpState have, OpState want);
    error TooEarly();
    error AlreadyApproved();

    modifier onlyAgent() { if (msg.sender != agent) revert NotAgent(); _; }
    modifier onlyCouncil() { if (!council[msg.sender]) revert NotCouncil(); _; }

    constructor(address agent_, address[] memory council_, uint256 quorum_, uint64 interventionWindow_) {
        require(quorum_ > 0 && quorum_ <= council_.length, "bad quorum");
        agent = agent_;
        quorum = quorum_;
        interventionWindow = interventionWindow_;
        for (uint256 i = 0; i < council_.length; i++) {
            council[council_[i]] = true;
        }
        councilSize = council_.length;
    }

    /// The agent proposes a sensitive operation. The agent can never execute.
    function propose(address target, bytes calldata data) external onlyAgent returns (uint256 opId) {
        opId = opCount++;
        Op storage op = ops[opId];
        op.target = target;
        op.data = data;
        op.eta = uint64(block.timestamp) + interventionWindow;
        op.state = OpState.PENDING;
        emit Proposed(opId, target, data, op.eta);
    }

    /// Human council approves. No quorum before the window ends -> no execution.
    function approve(uint256 opId) external onlyCouncil {
        Op storage op = ops[opId];
        if (op.state != OpState.PENDING) revert BadState(op.state, OpState.PENDING);
        if (op.approvedBy[msg.sender]) revert AlreadyApproved();
        op.approvedBy[msg.sender] = true;
        op.approvals++;
        if (op.approvals >= quorum) op.state = OpState.READY;
        emit Approved(opId, msg.sender);
    }

    /// Any council member can veto inside the intervention window. "The agent
    /// can move prices, not rules."
    function veto(uint256 opId) external onlyCouncil {
        Op storage op = ops[opId];
        if (op.state == OpState.EXECUTED || op.state == OpState.CANCELLED)
            revert BadState(op.state, OpState.PENDING);
        op.state = OpState.CANCELLED;
        emit Vetoed(opId, msg.sender);
    }

    /// Anyone can execute once quorum is met AND the time-lock has passed.
    function execute(uint256 opId) external {
        Op storage op = ops[opId];
        if (op.state != OpState.READY) revert BadState(op.state, OpState.READY);
        if (block.timestamp < op.eta) revert TooEarly();
        op.state = OpState.EXECUTED;
        (bool ok, ) = op.target.call(op.data);
        require(ok, "call failed");
        emit Executed(opId, op.target);
    }

    function opState(uint256 opId) external view returns (OpState) {
        return ops[opId].state;
    }
}
