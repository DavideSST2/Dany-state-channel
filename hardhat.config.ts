import { HardhatUserConfig } from "hardhat/config";
import "@nomicfoundation/hardhat-toolbox";

const config: HardhatUserConfig = {
  solidity: {
    version: "0.8.24",
    settings: {
      optimizer: { enabled: true, runs: 200 },
      evmVersion: "cancun",
    },
  },
  networks: {
    hardhat: {
      // Pinned explicitly so the measurement setup is documented rather than inherited from the
      // Hardhat version's defaults: execution under the Osaka rules, a 60M block gas limit, and a
      // per-transaction gas limit of 2^24 = 16,777,216 (the EIP-7825 cap enforced on Ethereum
      // mainnet since the Fusaka upgrade). A transaction needing more gas than this fails with
      // "out of gas"; the eval suite reports such points as failures instead of dropping them.
      hardfork: "osaka",
      blockGasLimit: 60_000_000,
      gas: 16_777_216,
      allowUnlimitedContractSize: true,
      accounts: {
        // Default is 20; the gas evaluation suite sweeps participant counts up to 20 and edge-case
        // tests go a bit beyond that, so this gives headroom without needing per-test overrides.
        count: 50,
      },
    },
  },
  mocha: {
    timeout: 120000,
  },
};

export default config;
