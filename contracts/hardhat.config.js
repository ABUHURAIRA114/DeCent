require("@nomicfoundation/hardhat-toolbox");
const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "../.env") });

const FUJI_RPC_URL = process.env.FUJI_RPC_URL || "https://api.avax-test.network/ext/bc/C/rpc";
const PRIVATE_KEY = process.env.PRIVATE_KEY;
const LOCAL_MNEMONIC = "test test test test test test test test test test test junk";
const LOCAL_ACCOUNTS = {
  mnemonic: LOCAL_MNEMONIC,
  path: "m/44'/60'/0'/0",
  initialIndex: 0,
  count: 20
};
const hasFujiPrivateKey =
  /^0x[0-9a-fA-F]{64}$/.test(PRIVATE_KEY || "") && !/^0x0+$/.test(PRIVATE_KEY || "");

const accounts = hasFujiPrivateKey ? [PRIVATE_KEY] : [];

/** @type import('hardhat/config').HardhatUserConfig */
module.exports = {
  solidity: {
    version: "0.8.24",
    settings: {
      evmVersion: "paris",
      optimizer: {
        enabled: true,
        runs: 200
      }
    }
  },
  networks: {
    hardhat: {
      chainId: 31337,
      accounts: {
        ...LOCAL_ACCOUNTS,
        accountsBalance: "10000000000000000000000"
      }
    },
    localhost: {
      url: "http://127.0.0.1:8545",
      chainId: 31337,
      accounts: LOCAL_ACCOUNTS
    },
    fuji: {
      url: FUJI_RPC_URL,
      chainId: 43113,
      accounts
    }
  },
  paths: {
    sources: "./contracts",
    tests: "./test",
    cache: "./cache",
    artifacts: "./artifacts"
  }
};
