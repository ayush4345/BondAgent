/**
 * Hedera testnet deploy via raw transactions (eth_sendRawTransaction).
 *
 * On Hedera hashio, the sender is resolved from the signature's public key
 * (→ account lookup), NOT from the `from` field. So we sign with the ECDSA
 * key and send raw — the long-zero EVM address gets debited.
 *
 *   HEDERA_PRIVATE_KEY=0x... node scripts/deploy-hedera-raw.js
 */
const { ethers } = require("ethers");
const path = require("path");
const fs = require("fs");

const RPC = process.env.HEDERA_RPC || "https://testnet.hashio.io/api";
const PK = process.env.HEDERA_PRIVATE_KEY;
if (!PK) { console.error("Set HEDERA_PRIVATE_KEY"); process.exit(1); }

const wallet = new ethers.Wallet(PK);
const provider = new ethers.JsonRpcProvider(RPC, 296, { staticNetwork: true });

const BLOX = path.join(__dirname, "..", "node_modules", "@bloxchain", "contracts", "artifacts");
const loadArtifact = (n) => JSON.parse(fs.readFileSync(path.join(BLOX, n + ".json"), "utf8"));
const ART = (n) => {
  const a = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "artifacts", "contracts", n + ".sol", n + ".json"), "utf8"));
  return { abi: a.abi, bytecode: a.bytecode };
};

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

let nonce = 0;
let gasPrice = 0n;

// Gas limits per operation type (Hedera estimateGas fails for contract creation)
const GAS = { deploy: 1_000_000, library: 3_000_000, bigDeploy: 8_000_000, call: 500_000 };

async function sendTx(tx, gasLimit) {
  if (!gasPrice) gasPrice = (await provider.getFeeData()).gasPrice || 1_800_000_000_000n;
  const signed = await wallet.signTransaction({
    ...tx,
    nonce: nonce++,
    chainId: 296,
    gasLimit: gasLimit || GAS.deploy,
    gasPrice,
    type: 0,
  });
  const hash = await provider.send("eth_sendRawTransaction", [signed]);
  console.log("  tx:", hash, `(gas: ${gasLimit || GAS.deploy})`);
  // Poll for receipt manually (Hedera can be slow)
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 3000));
    const rc = await provider.getTransactionReceipt(hash).catch(() => null);
    if (rc) {
      if (rc.status !== 1) throw new Error(`tx failed: ${hash}`);
      return rc;
    }
  }
  throw new Error(`tx timeout: ${hash}`);
}

async function deployContract(abi, bytecode, gasLimit, ...args) {
  const factory = new ethers.ContractFactory(abi, bytecode, wallet);
  const deployTx = factory.getDeployTransaction(...args);
  const rc = await sendTx(deployTx, gasLimit);
  return { address: rc.contractAddress, rc };
}

async function call(contract, method, ...args) {
  const tx = await contract[method].populateTransaction(...args);
  const rc = await sendTx(tx, GAS.call);
  return rc;
}

async function main() {
  console.log("Deployer key address:", wallet.address);
  const bal = await provider.getBalance("0x0000000000000000000000000000000000967bb5").catch(() => 0n);
  // Get actual balance from the account that owns this key
  const myBal = await provider.getBalance(wallet.address).catch(() => 0n);
  console.log("RPC chainId:", (await provider.getNetwork()).chainId);
  console.log("Starting nonce:", await provider.getTransactionCount(wallet.address, "pending"));
  nonce = await provider.getTransactionCount(wallet.address, "pending");

  // 1. Deploy MockUSDC
  console.log("\n1. Deploying MockUSDC...");
  const usdc = ART("MockUSDC");
  const { address: tokenAddr } = await deployContract(usdc.abi, usdc.bytecode, GAS.deploy);
  console.log("  MockUSDC:", tokenAddr);

  // 2. Deploy BondMarket
  console.log("\n2. Deploying BondMarket...");
  const bm = ART("BondMarket");
  const { address: marketAddr } = await deployContract(bm.abi, bm.bytecode, GAS.bigDeploy, tokenAddr, wallet.address);
  console.log("  BondMarket:", marketAddr);

  // 3. Mint USDC to deployer
  console.log("\n3. Minting 10M USDC to deployer...");
  const token = new ethers.Contract(tokenAddr, usdc.abi, wallet);
  await call(token, "mint", wallet.address, 10_000_000n * 1_000_000n);
  console.log("  minted");

  // 4. Deploy Bloxchain libraries
  console.log("\n4. Deploying Bloxchain libraries...");
  const libNames = ["EngineBlox", "SecureOwnableDefinitions", "RuntimeRBACDefinitions", "GuardControllerDefinitions"];
  const libAddresses = {};
  for (const name of libNames) {
    const art = loadArtifact(name);
    const { address } = await deployContract(art.abi, art.bytecode, GAS.library);
    libAddresses[name] = address;
    console.log(`  ${name}:`, address);
  }

  // 5. Deploy BasicAccount impl (linked)
  console.log("\n5. Deploying BasicAccount implementation...");
  const accountArt = loadArtifact("BasicAccount");
  const linked = linkBytecode(accountArt.bytecode, accountArt.linkReferences, libAddresses);
  const { address: implAddr } = await deployContract(accountArt.abi, linked, GAS.bigDeploy);
  console.log("  impl:", implAddr);

  // 6. Deploy BasicFactory
  console.log("\n6. Deploying BasicFactory...");
  const factoryArt = loadArtifact("BasicFactory");
  const { address: factoryAddr } = await deployContract(factoryArt.abi, factoryArt.bytecode, GAS.deploy, implAddr);
  console.log("  factory:", factoryAddr);

  // 7. Clone BasicAccount
  console.log("\n7. Cloning BasicAccount (timelock 1 day)...");
  const factory = new ethers.Contract(factoryAddr, factoryArt.abi, wallet);
  const cloneTx = await factory.cloneBlox.populateTransaction(wallet.address, wallet.address, wallet.address, 86400);
  const rc = await sendTx(cloneTx, GAS.bigDeploy);
  // Parse clone address from logs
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
  console.log("  clone:", cloneAddr);

  // 8. setGuard
  console.log("\n8. Wiring guard...");
  const market = new ethers.Contract(marketAddr, bm.abi, wallet);
  await call(market, "setGuard", cloneAddr);
  console.log("  guard set to:", cloneAddr);

  console.log("\n=== DEPLOYED ON HEDERA TESTNET ===");
  console.log("TOKEN_ADDRESS=" + tokenAddr);
  console.log("CONTRACT_ADDRESS=" + marketAddr);
  console.log("BLOXCHAIN_GUARD=" + cloneAddr);
  console.log("BLOXCHAIN_FACTORY=" + factoryAddr);
  console.log("DEPLOYER=" + wallet.address);
}

main().catch((e) => { console.error(e); process.exit(1); });
