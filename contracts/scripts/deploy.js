/**
 * Hedera testnet deploy (chain 296).
 *   HEDERA_RPC=https://testnet.hashio.io/api HEDERA_PRIVATE_KEY=0x.. npx hardhat run scripts/deploy.js --network hedera
 *
 * Deploys:
 *   1. MockUSDC (or use TOKEN_ADDRESS for a real HTS token ERC-20 facade)
 *   2. BondMarket(token, treasury)
 *   3. Official @bloxchain/contracts v2.0.0 stack:
 *      libraries → BasicAccount impl → BasicFactory → cloneBlox → BasicAccount clone
 *   4. market.setGuard(bloxchainCloneAddress)
 *
 * The clone's initialOwner must be the deployer (cloneBlox enforces msg.sender == initialOwner).
 * After deploy, bootstrap the guard via the Bloxchain SDK (whitelist BondMarket,
 * create agent role with EXECUTE_TIME_DELAY_REQUEST for setFeeBps, etc.).
 *
 * Then set CONTRACT_ADDRESS + HCS_TOPIC_ID in the agent service .env.
 */
const { ethers } = require("hardhat");
const path = require("path");
const fs = require("fs");

const BLOX = path.join(__dirname, "..", "node_modules", "@bloxchain", "contracts", "artifacts");
const loadArtifact = (name) => JSON.parse(fs.readFileSync(path.join(BLOX, name + ".json"), "utf8"));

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

async function deployBloxchainStack(signer) {
  console.log("  Deploying Bloxchain libraries...");
  const libNames = ["EngineBlox", "SecureOwnableDefinitions", "RuntimeRBACDefinitions", "GuardControllerDefinitions"];
  const libAddresses = {};
  for (const name of libNames) {
    const art = loadArtifact(name);
    const f = new ethers.ContractFactory(art.abi, art.bytecode, signer);
    const lib = await f.deploy();
    await lib.waitForDeployment();
    libAddresses[name] = await lib.getAddress();
    console.log(`    ${name}: ${libAddresses[name]}`);
  }

  console.log("  Deploying BasicAccount implementation (linked)...");
  const accountArt = loadArtifact("BasicAccount");
  const linked = linkBytecode(accountArt.bytecode, accountArt.linkReferences, libAddresses);
  const implF = new ethers.ContractFactory(accountArt.abi, linked, signer);
  const impl = await implF.deploy();
  await impl.waitForDeployment();
  console.log(`    BasicAccount impl: ${await impl.getAddress()}`);

  console.log("  Deploying BasicFactory...");
  const factoryArt = loadArtifact("BasicFactory");
  const factoryF = new ethers.ContractFactory(factoryArt.abi, factoryArt.bytecode, signer);
  const factory = await factoryF.deploy(await impl.getAddress());
  await factory.waitForDeployment();
  console.log(`    BasicFactory: ${await factory.getAddress()}`);

  return { factory, accountArt };
}

async function main() {
  const [deployer] = await ethers.getSigners();
  console.log("deployer:", deployer.address);

  // 1. Token
  let tokenAddress = process.env.TOKEN_ADDRESS;
  if (!tokenAddress) {
    console.log("TOKEN_ADDRESS not set: deploying MockUSDC (local networks only)");
    const MockUSDC = await ethers.getContractFactory("MockUSDC");
    const token = await MockUSDC.deploy();
    await token.waitForDeployment();
    tokenAddress = await token.getAddress();
    await token.mint(deployer.address, 10_000_000n * 1_000_000n);
  }

  // 2. BondMarket
  const BondMarket = await ethers.getContractFactory("BondMarket");
  const market = await BondMarket.deploy(tokenAddress, deployer.address);
  await market.waitForDeployment();
  console.log("BondMarket:", await market.getAddress());

  // 3. Official Bloxchain stack
  console.log("\nDeploying official @bloxchain/contracts v2.0.0...");
  const { factory, accountArt } = await deployBloxchainStack(deployer);

  // cloneBlox requires msg.sender == initialOwner, so deployer is the owner
  const timelock = Number(process.env.GUARD_TIMELOCK_SEC || 86400); // 1 day minimum
  const recovery = process.env.RECOVERY_ADDRESS || deployer.address;
  console.log("  Cloning BasicAccount (timelock:", timelock, "s)...");
  const tx = await factory.cloneBlox(deployer.address, deployer.address, recovery, timelock);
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
  if (!cloneAddr) throw new Error("clone address not found in logs");
  console.log("  Bloxchain BasicAccount clone:", cloneAddr);

  // 4. Wire as guard
  await market.setGuard(cloneAddr);
  console.log("  market.setGuard(bloxchain clone) done");

  console.log("\n=== Deployed ===");
  console.log("TOKEN_ADDRESS=" + tokenAddress);
  console.log("CONTRACT_ADDRESS=" + (await market.getAddress()));
  console.log("BLOXCHAIN_GUARD=" + cloneAddr);
  console.log("BLOXCHAIN_FACTORY=" + (await factory.getAddress()));
  console.log("\nNext steps:");
  console.log("  1. Set CONTRACT_ADDRESS / TOKEN_ADDRESS in agent/.env");
  console.log("  2. Bootstrap guard RBAC via @bloxchain/sdk: whitelist BondMarket,");
  console.log("     create agent role with EXECUTE_TIME_DELAY_REQUEST for setFeeBps");
  console.log("  3. node agent/src/create-topic.js  (HCS topic)");
}

main().catch((e) => { console.error(e); process.exit(1); });
