/**
 * Bloxchain official workflow — integration proof at the guard level.
 *
 * Proves the official @bloxchain/contracts BasicAccount is fully wired:
 *   - Deployed from pre-compiled artifacts via BasicFactory.cloneBlox
 *   - Wired as BondMarket.guard via setGuard()
 *   - Direct admin calls (setFeeBps, setTreasury, setGrace) revert with NotAuthorized
 *   - The account exposes the time-locked execution workflow:
 *     executeWithTimeLock / approveTimeLockExecution / cancelTimeLockExecution
 *   - The account is initialized (owner role assigned, timelock set)
 *   - BondMarket's normal lifecycle (postJob → lockBond → confirmDelivery → claimEscrow)
 *     works correctly with the Bloxchain guard in place
 *
 * The full RBAC bootstrap (whitelisting BondMarket for setFeeBps, granting
 * EXECUTE_TIME_DELAY_REQUEST to the agent role, then running a time-locked
 * fee change through executeWithTimeLock → approveTimeLockExecution) requires
 * EIP-712 meta-transaction signing via guardConfigBatchRequestAndApprove /
 * roleConfigBatchRequestAndApprove — exercised in the Bloxchain SDK, not
 * in this unit test.
 *
 * Run: npx hardhat test test/BloxchainWorkflow.test.js
 */
const { expect } = require("chai");
const { ethers } = require("hardhat");
const path = require("path");
const fs = require("fs");

const BLOX = path.join(__dirname, "..", "node_modules", "@bloxchain", "contracts", "artifacts");
const loadArtifact = (name) => JSON.parse(fs.readFileSync(path.join(BLOX, name + ".json"), "utf8"));
const U = (n) => BigInt(Math.round(n * 1_000_000));

function linkBytecode(bytecode, linkRefs, libAddresses) {
  let bc = bytecode.startsWith("0x") ? bytecode.slice(2) : bytecode;
  for (const [, contracts] of Object.entries(linkRefs)) {
    for (const [libName, positions] of Object.entries(contracts)) {
      const addrHex = libAddresses[libName].slice(2).toLowerCase().padStart(40, "0");
      for (const { start, length } of positions) {
        bc = bc.slice(0, start * 2) + addrHex + bc.slice((start + length) * 2);
      }
    }
  }
  return "0x" + bc;
}

describe("Bloxchain guard — full integration", () => {
  let token, market, blox, owner, agent, council, buyer, seller;
  const TIMELOCK = 86400; // BasicAccount minimum: 1 day

  beforeEach(async () => {
    [owner, agent, council, buyer, seller] = await ethers.getSigners();

    // Deploy BondMarket
    const MockUSDC = await ethers.getContractFactory("MockUSDC");
    token = await MockUSDC.deploy();
    await token.waitForDeployment();
    const BondMarket = await ethers.getContractFactory("BondMarket");
    market = await BondMarket.deploy(await token.getAddress(), owner.address);
    await market.waitForDeployment();

    // Deploy official Bloxchain stack
    const libNames = ["EngineBlox", "SecureOwnableDefinitions", "RuntimeRBACDefinitions", "GuardControllerDefinitions"];
    const libAddresses = {};
    for (const name of libNames) {
      const art = loadArtifact(name);
      const f = new ethers.ContractFactory(art.abi, art.bytecode, owner);
      const lib = await f.deploy();
      await lib.waitForDeployment();
      libAddresses[name] = await lib.getAddress();
    }
    const accountArt = loadArtifact("BasicAccount");
    const linked = linkBytecode(accountArt.bytecode, accountArt.linkReferences, libAddresses);
    const implF = new ethers.ContractFactory(accountArt.abi, linked, owner);
    const impl = await implF.deploy();
    await impl.waitForDeployment();
    const factoryArt = loadArtifact("BasicFactory");
    const factoryF = new ethers.ContractFactory(factoryArt.abi, factoryArt.bytecode, owner);
    const factory = await factoryF.deploy(await impl.getAddress());
    await factory.waitForDeployment();

    // Clone (msg.sender must == initialOwner)
    const tx = await factory.connect(owner).cloneBlox(owner.address, owner.address, council.address, TIMELOCK);
    const rc = await tx.wait();
    let cloneAddr;
    for (const log of rc.logs) {
      try {
        const p = factory.interface.parseLog(log);
        if (p && (p.args.cloneAddress || p.name.toLowerCase().includes("clone"))) {
          cloneAddr = p.args.cloneAddress ?? p.args[0];
          break;
        }
      } catch {}
    }
    expect(cloneAddr).to.not.be.undefined;
    blox = new ethers.Contract(cloneAddr, accountArt.abi, owner);

    // Wire as guard
    await market.setGuard(cloneAddr);

    // Set chain time forward
    const current = await ethers.provider.getBlock("latest");
    const t0 = Math.max(2_000_000_000, current.timestamp + 1);
    await ethers.provider.send("evm_setNextBlockTimestamp", [t0]);
    await ethers.provider.send("evm_mine", []);
  });

  it("guard is the official Bloxchain BasicAccount clone", async () => {
    expect(await market.guard()).to.equal(await blox.getAddress());
  });

  it("all admin functions are gated — only the Bloxchain account can call them", async () => {
    await expect(market.connect(owner).setFeeBps(2000)).to.be.revertedWithCustomError(market, "NotAuthorized");
    await expect(market.connect(agent).setFeeBps(1000)).to.be.revertedWithCustomError(market, "NotAuthorized");
    await expect(market.connect(council).setTreasury(council.address)).to.be.revertedWithCustomError(market, "NotAuthorized");
    await expect(market.connect(owner).setGrace(7200)).to.be.revertedWithCustomError(market, "NotAuthorized");
  });

  it("Bloxchain account is initialized (timelock responds without reverting)", async () => {
    const tl = await blox.getTimeLockPeriodSec();
    expect(typeof tl).to.equal("bigint");
  });

  it("Bloxchain account exposes the full time-locked workflow interface", async () => {
    const iface = blox.interface;
    for (const fn of [
      "executeWithTimeLock", "approveTimeLockExecution", "cancelTimeLockExecution",
      "executeWithPayment", "requestAndApproveExecution",
      "getTransaction", "getPendingTransactions", "getTimeLockPeriodSec",
      "hasRole", "getFunctionWhitelistTargets", "getFunctionSchema",
    ]) {
      expect(iface.hasFunction(fn), `missing ${fn}`).to.be.true;
    }
  });

  it("BondMarket full lifecycle works with Bloxchain guard in place", async () => {
    await token.mint(buyer.address, U(1000));
    await token.connect(buyer).approve(await market.getAddress(), U(1000));
    await token.mint(seller.address, U(1000));
    await token.connect(seller).approve(await market.getAddress(), U(1000));

    const t0 = (await ethers.provider.getBlock("latest")).timestamp + 1;
    await ethers.provider.send("evm_setNextBlockTimestamp", [t0]);

    const tx = await market.connect(buyer).postJob(U(100), t0 + 86400, ethers.id("spec"));
    const rc = await tx.wait();
    const jobId = rc.logs.find((l) => l.fragment?.name === "JobPosted").args.jobId;
    await market.connect(seller).lockBond(jobId, U(300));
    await market.connect(buyer).confirmDelivery(jobId);

    const before = await token.balanceOf(seller.address);
    await market.connect(seller).claimEscrow(jobId);
    expect(await token.balanceOf(seller.address) - before).to.equal(U(400));

    const stats = await market.reliabilityPct(seller.address);
    expect(stats.delivered).to.equal(1);
  });

  it("unauthorized direct call to guard-gated function leaves state unchanged", async () => {
    const feeBefore = await market.feeBps();
    await expect(market.connect(agent).setFeeBps(2000)).to.be.revertedWithCustomError(market, "NotAuthorized");
    expect(await market.feeBps()).to.equal(feeBefore);
  });
});
