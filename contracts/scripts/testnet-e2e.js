const { ethers } = require("hardhat");

async function main() {
  const [signer] = await ethers.getSigners();
  const marketAddr = "0xdDbCeC387c6A496855298B34B2e3BD871c2934AA";
  const tokenAddr = "0x2953F76FeeF038EE6D1E088A946D0f8A8a9bFE27";

  const market = await ethers.getContractAt("BondMarket", marketAddr);
  const token = await ethers.getContractAt("MockUSDC", tokenAddr);

  const U = (n) => BigInt(Math.round(n * 1_000_000));
  console.log("Signer:", signer.address);

  // Mint USDC to signer
  await (await token.mint(signer.address, U(10000))).wait();
  await (await token.approve(marketAddr, U(10000))).wait();
  console.log("Minted 10000 USDC, approved market");

  // Post a job
  const deadline = Math.floor(Date.now() / 1000) + 3600;
  const tx = await market.postJob(U(100), deadline, ethers.id("testnet-e2e"));
  const rc = await tx.wait();
  const jobId = rc.logs.find(l => l.fragment?.name === "JobPosted").args.jobId;
  console.log("Job posted, id:", jobId.toString());

  // Lock bond
  await (await market.lockBond(jobId, U(300))).wait();
  console.log("Bond locked: 300 USDC");

  // Confirm delivery
  await (await market.confirmDelivery(jobId)).wait();
  console.log("Delivery confirmed");

  // Claim escrow
  const before = await token.balanceOf(signer.address);
  await (await market.claimEscrow(jobId)).wait();
  const after = await token.balanceOf(signer.address);
  console.log("Claimed escrow:", (after - before).toString(), "units =", Number(after - before) / 1e6, "USDC");

  // Check stats
  const stats = await market.reliabilityPct(signer.address);
  console.log("Stats: delivered =", stats.delivered.toString());
  console.log("\nE2E ON HEDERA TESTNET: PASS");
}
main().catch(e => { console.error(e); process.exit(1); });
