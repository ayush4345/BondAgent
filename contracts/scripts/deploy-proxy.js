const { ethers } = require("hardhat");
async function main() {
  const impl = "0xcc7b17561bF0C07aE706Dc0DA53fFc9D3070a1e3";
  const Proxy = await ethers.getContractFactory("SimpleProxy");
  const proxy = await Proxy.deploy(impl);
  await proxy.waitForDeployment();
  console.log("PROXY:", await proxy.getAddress());
  
  // Initialize through proxy
  const fs = require("fs");
  const path = require("path");
  const accountArt = JSON.parse(fs.readFileSync(path.join("node_modules", "@bloxchain", "contracts", "artifacts", "BasicAccount.json"), "utf8"));
  const [signer] = await ethers.getSigners();
  const blox = new ethers.Contract(await proxy.getAddress(), accountArt.abi, signer);
  const tx = await blox.initialize(signer.address, signer.address, signer.address, 86400, ethers.ZeroAddress);
  const rc = await tx.wait();
  console.log("INITIALIZED, gas:", rc.gasUsed.toString(), "status:", rc.status);
  console.log("timelock:", (await blox.getTimeLockPeriodSec()).toString());
  console.log("BLOXCHAIN_ACCOUNT:", await proxy.getAddress());
}
main().catch(e => { console.error(e.message); process.exit(1); });
