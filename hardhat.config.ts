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
