// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IERC20 {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
}

/**
 * BondMarket — a reliability market for bonded AI agents.
 *
 * Lifecycle (identical to agent/src/settlement.js, verified in demo/sim.js):
 *
 *   buyer  --postJob------>  OPEN      (price pulled into escrow)
 *   seller --lockBond----->  LOCKED    (bond pulled; stakes open until deadline)
 *   seller --submitProof-->  proofHash recorded (HCS-anchored evidence)
 *   buyer  --confirmDelivery-> outcome = DELIVERED
 *   anyone --claimTimeout----> outcome = MISSED (after deadline + grace)
 *   seller/buyer --claimEscrow->  price + bond
 *   winning stakers --claimWinnings-> principal + pro-rata share of the
 *                                        losing pool, minus feeBps on winnings
 *
 * Settlement math (executable spec in agent/src/settlement.js):
 *   - Parimutuel: winners split the losing pool pro-rata, minus feeBps on
 *     winnings. No losers -> principal back, no fee. No winners -> the losing
 *     pool becomes protocol funds (see KNOWN_LIMITATIONS: unclaimed sweep is
 *     manual in this hackathon build).
 *   - DELIVERED: seller receives price + bond.
 *   - MISSED:   buyer receives price + bond (refund + compensation).
 *
 * Hedera note: block.timestamp on Hedera EVM is consensus time (aBFT
 * finality), which is what makes the on-chain deadline check a neutral clock.
 *
 * Governance note: setFeeBps / setTreasury / setGrace are ONLY callable by
 * `guard` (CouncilGuard, or a Bloxchain governed account after the swap).
 * The market agent can propose; it can never execute its own proposal.
 */
contract BondMarket {
    enum Side { DELIVER, MISS }
    enum Status { OPEN, LOCKED, DELIVERED, MISSED }

    struct Job {
        address buyer;
        address seller;
        uint256 price;
        uint256 bond;
        uint64 deadline;
        uint64 grace;          // confirm window after deadline
        bytes32 specURIHash;   // hash of the job spec (spec lives in HCS/IPFS)
        Status status;
        bytes32 proofHash;     // HCS message hash of the delivery proof
        bool proofSubmitted;
        uint256 poolDeliver;
        uint256 poolMiss;
    }

    struct Stake {
        uint256 deliver;
        uint256 miss;
        bool escrowClaimed;    // buyer/seller principal claim
        bool marketClaimed;    // staker winnings claim (a party can be both)
    }

    struct AgentStats {
        uint32 delivered;
        uint32 missed;
        uint256 bondTotal;     // total collateral ever posted
    }

    IERC20 public immutable token;
    address public guard;            // CouncilGuard or Bloxchain governed account
    address public treasury;
    uint256 public feeBps = 500;     // 5% on winnings
    uint64 public defaultGrace = 1 hours;

    uint256 public jobCount;
    mapping(uint256 => Job) public jobs;
    mapping(uint256 => mapping(address => Stake)) public stakes;
    mapping(address => AgentStats) public agentStats;

    event JobPosted(uint256 indexed jobId, address indexed buyer, uint256 price, uint64 deadline, bytes32 specURIHash);
    event BondLocked(uint256 indexed jobId, address indexed seller, uint256 bond);
    event Staked(uint256 indexed jobId, address indexed staker, Side side, uint256 amount);
    event ProofSubmitted(uint256 indexed jobId, bytes32 proofHash);
    event Delivered(uint256 indexed jobId, address indexed buyer);
    event Missed(uint256 indexed jobId);
    event EscrowClaimed(uint256 indexed jobId, address indexed who, uint256 amount);
    event WinningsClaimed(uint256 indexed jobId, address indexed who, uint256 amount);
    event FeeBpsSet(uint256 feeBps);

    error BadState();
    error NotParty();
    error NotAuthorized();
    error NothingToClaim();

    constructor(address token_, address treasury_) {
        token = IERC20(token_);
        treasury = treasury_;
        guard = msg.sender; // replaced via setGuard by the deploy script
    }

    function setGuard(address guard_) external {
        if (msg.sender != guard) revert NotAuthorized();
        guard = guard_;
    }

    // ---------------- job lifecycle ----------------

    /// Buyer posts a job and escrows the price. Seller unknown yet.
    function postJob(uint256 price, uint64 deadline, bytes32 specURIHash) external returns (uint256 jobId) {
        require(deadline > block.timestamp, "deadline in past");
        token.transferFrom(msg.sender, address(this), price);
        jobId = jobCount++;
        Job storage j = jobs[jobId];
        j.buyer = msg.sender;
        j.price = price;
        j.deadline = deadline;
        j.grace = defaultGrace;
        j.specURIHash = specURIHash;
        j.status = Status.OPEN;
        emit JobPosted(jobId, msg.sender, price, deadline, specURIHash);
    }

    /// Seller accepts by locking a bond. The bond is sized by the agent's own
    /// reliability record (see agent/src/bondPricing.js): worse record, bigger
    /// bond. Skin in the game is how a new agent bootstraps trust.
    function lockBond(uint256 jobId, uint256 bond) external {
        Job storage j = jobs[jobId];
        if (j.status != Status.OPEN) revert BadState();
        j.seller = msg.sender;
        j.bond = bond;
        j.status = Status.LOCKED;
        agentStats[msg.sender].bondTotal += bond;
        token.transferFrom(msg.sender, address(this), bond);
        emit BondLocked(jobId, msg.sender, bond);
    }

    /// Stake on DELIVER or MISS before the deadline. Stakes after the
    /// deadline would be free money (outcome already known), so refused.
    function stake(uint256 jobId, Side side, uint256 amount) external {
        Job storage j = jobs[jobId];
        if (j.status != Status.LOCKED) revert BadState();
        if (block.timestamp > j.deadline) revert BadState();
        require(amount > 0, "zero stake");
        token.transferFrom(msg.sender, address(this), amount);
        Stake storage s = stakes[jobId][msg.sender];
        if (side == Side.DELIVER) { s.deliver += amount; j.poolDeliver += amount; }
        else { s.miss += amount; j.poolMiss += amount; }
        emit Staked(jobId, msg.sender, side, amount);
    }

    /// Seller records the delivery proof hash (anchored to HCS by the agent
    /// service). Evidence, not resolution: only the buyer (or a timeout)
    /// resolves the job. No quality disputes in scope.
    function submitProof(uint256 jobId, bytes32 proofHash) external {
        Job storage j = jobs[jobId];
        if (msg.sender != j.seller) revert NotParty();
        if (j.status != Status.LOCKED) revert BadState();
        if (block.timestamp > j.deadline) revert BadState();
        j.proofHash = proofHash;
        j.proofSubmitted = true;
        emit ProofSubmitted(jobId, proofHash);
    }

    /// Buyer confirms delivery (any time before deadline + grace).
    function confirmDelivery(uint256 jobId) external {
        Job storage j = jobs[jobId];
        if (msg.sender != j.buyer) revert NotParty();
        if (j.status != Status.LOCKED) revert BadState();
        if (block.timestamp > j.deadline + j.grace) revert BadState();
        j.status = Status.DELIVERED;
        agentStats[j.seller].delivered++;
        emit Delivered(jobId, msg.sender);
    }

    /// Anyone can trigger the timeout after the grace window: pull-based,
    /// keeperless resolution to MISSED. The buyer's refund + bond is then a
    /// claim away, not a bot away.
    function claimTimeout(uint256 jobId) external {
        Job storage j = jobs[jobId];
        if (j.status != Status.LOCKED) revert BadState();
        if (block.timestamp <= j.deadline + j.grace) revert BadState();
        j.status = Status.MISSED;
        agentStats[j.seller].missed++;
        emit Missed(jobId);
    }

    // ---------------- claims (pull-based) ----------------

    /// Seller (if DELIVERED) or buyer (if MISSED) claims price + bond.
    function claimEscrow(uint256 jobId) external {
        Job storage j = jobs[jobId];
        if (j.status != Status.DELIVERED && j.status != Status.MISSED) revert BadState();
        Stake storage s = stakes[jobId][msg.sender];
        if (s.escrowClaimed) revert BadState();
        address who = msg.sender;
        s.escrowClaimed = true;
        uint256 amount = j.price + j.bond;
        if (j.status == Status.DELIVERED) {
            if (who != j.seller) revert NotParty();
        } else {
            if (who != j.buyer) revert NotParty(); // refund + bond compensation
        }
        token.transfer(who, amount);
        emit EscrowClaimed(jobId, who, amount);
    }

    /// A winning staker claims principal + pro-rata share of the losing pool
    /// (minus feeBps on winnings). Losing stakes forfeit to the winning pool.
    function claimWinnings(uint256 jobId) external {
        Job storage j = jobs[jobId];
        if (j.status != Status.DELIVERED && j.status != Status.MISSED) revert BadState();
        Stake storage s = stakes[jobId][msg.sender];
        if (s.marketClaimed) revert BadState();
        s.marketClaimed = true;

        bool deliverWon = j.status == Status.DELIVERED;
        uint256 mine = deliverWon ? s.deliver : s.miss;
        if (mine == 0) revert NothingToClaim();

        uint256 winPool = deliverWon ? j.poolDeliver : j.poolMiss;
        uint256 losePool = deliverWon ? j.poolMiss : j.poolDeliver;

        uint256 payout = mine;
        if (losePool > 0 && winPool > 0) {
            uint256 fee = losePool * feeBps / 10_000;
            uint256 prize = losePool - fee;
            payout += mine * prize / winPool; // fee stays as protocol funds
        }
        // losePool > 0 && winPool == 0 is impossible: a winner is claiming,
        // so winPool > 0 here. Empty-pool cases reduce to principal back.
        token.transfer(msg.sender, payout);
        emit WinningsClaimed(jobId, msg.sender, payout);
    }

    // ---------------- views (dashboard / agent / ENS) ----------------

    function reliabilityPct(address agent) external view
        returns (uint256 pctBps, uint32 delivered, uint32 missed)
    {
        AgentStats memory a = agentStats[agent];
        uint32 total = a.delivered + a.missed;
        pctBps = total == 0 ? 5_000 : a.delivered * 10_000 / total; // bps of 10k
        delivered = a.delivered;
        missed = a.missed;
    }

    function pools(uint256 jobId) external view returns (uint256 deliver, uint256 miss) {
        return (jobs[jobId].poolDeliver, jobs[jobId].poolMiss);
    }

    function impliedOdds(uint256 jobId) external view returns (uint256 deliverPct, uint256 missPct) {
        Job storage j = jobs[jobId];
        uint256 total = j.poolDeliver + j.poolMiss;
        if (total == 0) return (50, 50);
        deliverPct = j.poolDeliver * 100 / total;
        missPct = 100 - deliverPct;
    }

    // ---------------- governance (guard-gated) ----------------

    function setFeeBps(uint256 feeBps_) external {
        if (msg.sender != guard) revert NotAuthorized(); // CouncilGuard / Bloxchain
        require(feeBps_ <= 2_000, "cap 20%");
        feeBps = feeBps_;
        emit FeeBpsSet(feeBps_);
    }

    function setTreasury(address treasury_) external {
        if (msg.sender != guard) revert NotAuthorized();
        treasury = treasury_;
    }

    function setGrace(uint64 grace_) external {
        if (msg.sender != guard) revert NotAuthorized();
        require(grace_ <= 48 hours, "cap 48h");
        defaultGrace = grace_;
    }
}
