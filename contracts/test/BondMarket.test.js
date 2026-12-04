/**
 * BondMarket tests — these MUST mirror the numbers verified in demo/sim.js
 * (the executable spec). All amounts in 6-decimal USDC base units.
 */
const { expect } = require("chai");
const { ethers } = require("hardhat");

const U = (n) => BigInt(Math.round(n * 1_000_000)); // 6-decimal units; rounds 47.5 -> 47500000
const DAY = 86_400;

/** Fast-forward the chain to a unix timestamp (hardhat evm_setNextBlockTimestamp). */
async function setTime(ts) {
  await ethers.provider.send("evm_setNextBlockTimestamp", [ts]);
}

describe("BondMarket", () => {
  let token, market, guard, t0;
  let deployer, buyer, seller, bull, bull2, hedger, insurer, fan, council, otherCouncil;

  const T0 = 1_800_000_000;

  beforeEach(async () => {
    [deployer, buyer, seller, bull, bull2, hedger, insurer, fan, council, otherCouncil] =
      await ethers.getSigners();

    const MockUSDC = await ethers.getContractFactory("MockUSDC");
    token = await MockUSDC.deploy();
    await token.waitForDeployment();

    const BondMarket = await ethers.getContractFactory("BondMarket");
    market = await BondMarket.deploy(await token.getAddress(), deployer.address);
    await market.waitForDeployment();

    const CouncilGuard = await ethers.getContractFactory("CouncilGuard");
    guard = await CouncilGuard.deploy(
      deployer.address,                              // the agent proposes
      [council.address, otherCouncil.address],       // humans approve
      2,                                             // quorum: both members
      3600                                           // 1h intervention window
    );
    await guard.waitForDeployment();
    await market.setGuard(await guard.getAddress());

    // wallets: 10_000 USDC each, approved to the market
    for (const s of [buyer, seller, bull, bull2, hedger, insurer, fan]) {
      await token.mint(s.address, U(10_000));
      await token.connect(s).approve(await market.getAddress(), U(10_000));
    }

    // Set chain time forward (must be >= current block timestamp across tests).
    const current = await ethers.provider.getBlock("latest");
    t0 = Math.max(T0, current.timestamp + 1);
    await ethers.provider.send("evm_setNextBlockTimestamp", [t0]);
    await ethers.provider.send("evm_mine", []);
  });

  async function openBondedJob(price, bond) {
    const tx = await market.connect(buyer).postJob(price, t0 + DAY, ethers.id("spec"));
    const rc = await tx.wait();
    const jobId = rc.logs.find((l) => l.fragment && l.fragment.name === "JobPosted").args.jobId;
    await market.connect(seller).lockBond(jobId, bond);
    return jobId;
  }

  it("Scene 1: delivered — seller escrow + parimutuel DELIVER winners", async () => {
    const jobId = await openBondedJob(U(100), U(300));
    await market.connect(bull).stake(jobId, 0, U(100));   // DELIVER
    await market.connect(bull2).stake(jobId, 0, U(50));   // DELIVER
    await market.connect(hedger).stake(jobId, 1, U(50));  // MISS
    await market.connect(seller).submitProof(jobId, ethers.id("report"));
    await market.connect(buyer).confirmDelivery(jobId);

    // escrow: price + bond to the seller
    const sellerBefore = await token.balanceOf(seller.address);
    await market.connect(seller).claimEscrow(jobId);
    expect(await token.balanceOf(seller.address) - sellerBefore).to.equal(U(400));

    // winnings: 50 USDC loser pool, 5% fee -> 47.5 prize split 2:1
    const bullBefore = await token.balanceOf(bull.address);
    await market.connect(bull).claimWinnings(jobId);
    expect(await token.balanceOf(bull.address) - bullBefore).to.equal(U(100) + U(47.5) * 100n / 150n);

    const bull2Before = await token.balanceOf(bull2.address);
    await market.connect(bull2).claimWinnings(jobId);
    expect(await token.balanceOf(bull2.address) - bull2Before).to.equal(U(50) + U(47.5) * 50n / 150n);

    // loser has nothing to claim
    await expect(market.connect(hedger).claimWinnings(jobId)).to.be.revertedWithCustomError(market, "NothingToClaim");

    // fee (2.5 USDC) + 1 unit of truncation dust remains as protocol funds
    expect(await token.balanceOf(await market.getAddress())).to.equal(U(2.5) + 1n);

    // stats
    const stats = await market.reliabilityPct(seller.address);
    expect(stats.delivered).to.equal(1);
  });

  it("Scene 2: timed out — buyer refunded + bond, MISS stakers win", async () => {
    const jobId = await openBondedJob(U(100), U(300));
    await market.connect(insurer).stake(jobId, 1, U(60)); // MISS
    await market.connect(fan).stake(jobId, 0, U(40));    // DELIVER

    await setTime(t0 + DAY + 7200); // deadline + grace
    await market.connect(fan).claimTimeout(jobId); // anyone, keeperless

    const buyerBefore = await token.balanceOf(buyer.address);
    await market.connect(buyer).claimEscrow(jobId);
    expect(await token.balanceOf(buyer.address) - buyerBefore).to.equal(U(400));

    const insurerBefore = await token.balanceOf(insurer.address);
    await market.connect(insurer).claimWinnings(jobId);
    expect(await token.balanceOf(insurer.address) - insurerBefore).to.equal(U(98)); // 60 + 38

    await expect(market.connect(fan).claimWinnings(jobId)).to.be.revertedWithCustomError(market, "NothingToClaim");
    const stats = await market.reliabilityPct(seller.address);
    expect(stats.missed).to.equal(1);
  });

  it("edge: no losers -> stakers get principal back, no fee", async () => {
    const jobId = await openBondedJob(U(10), U(20));
    await market.connect(bull).stake(jobId, 0, U(30));
    await market.connect(buyer).confirmDelivery(jobId);
    const before = await token.balanceOf(bull.address);
    await market.connect(bull).claimWinnings(jobId);
    expect(await token.balanceOf(bull.address) - before).to.equal(U(30));
    expect(await token.balanceOf(await market.getAddress())).to.equal(U(30)); // escrow still owed to seller
  });

  it("stakes are refused after the deadline", async () => {
    const jobId = await openBondedJob(U(10), U(20));
    await setTime(t0 + DAY + 1);
    await expect(market.connect(bull).stake(jobId, 0, U(30))).to.be.revertedWithCustomError(market, "BadState");
  });

  it("timeout cannot fire inside the grace window", async () => {
    const jobId = await openBondedJob(U(10), U(20));
    await setTime(t0 + DAY + 1); // inside 1h grace
    await expect(market.connect(bull).claimTimeout(jobId)).to.be.revertedWithCustomError(market, "BadState");
  });

  it("governance: fee changes need council quorum + timelock; veto cancels", async () => {
    // direct call by anyone is refused
    await expect(market.connect(deployer).setFeeBps(2000)).to.be.revertedWithCustomError(market, "NotAuthorized");

    // agent proposes, one council member vetoes -> CANCELLED, cannot execute
    const data = market.interface.encodeFunctionData("setFeeBps", [2000]);
    await guard.connect(deployer).propose(await market.getAddress(), data);
    await guard.connect(council).veto(0);
    await expect(guard.connect(council).execute(0)).to.be.reverted;

    // second proposal goes through: both approve, then wait the timelock
    await guard.connect(deployer).propose(await market.getAddress(), data);
    await guard.connect(council).approve(1);
    await guard.connect(otherCouncil).approve(1);
    await setTime(t0 + 7200);
    await guard.connect(bull).execute(1);
    expect(await market.feeBps()).to.equal(2000);
  });
});
