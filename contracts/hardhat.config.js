require("@nomicfoundation/hardhat-toolbox");

/** Contracts target Hedera EVM (testnet chain 296). Local: npx hardhat test. */
module.exports = {
  solidity: {
    version: "0.8.24",
    settings: { optimizer: { enabled: true, runs: 200 } },
  },
  defaultNetwork: "hardhat",
  networks: {
    // Live deploy: npx hardhat run scripts/deploy.js --network hedera
    hedera: {
      url: process.env.HEDERA_RPC || "https://testnet.hashio.io/api",
      accounts: process.env.HEDERA_PRIVATE_KEY ? [process.env.HEDERA_PRIVATE_KEY] : [],
      chainId: 296,
    },
  },
};
