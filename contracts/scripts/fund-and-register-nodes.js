const fs = require("fs");
const path = require("path");
const hre = require("hardhat");
require("dotenv").config({ path: path.resolve(__dirname, "../../.env") });

async function main() {
  const deploymentPath = path.resolve(__dirname, "../../shared/deployments/fuji.json");
  if (!fs.existsSync(deploymentPath)) {
    throw new Error("shared/deployments/fuji.json not found. Run deploy:fuji first.");
  }
  const deployment = JSON.parse(fs.readFileSync(deploymentPath, "utf8"));
  if (Number(deployment.schemaVersion) !== 2) {
    throw new Error(
      "Fuji deployment uses an incompatible node schema. Recover old stakes, then deploy the node-ID contracts first."
    );
  }
  const model = process.env.MODEL || "qwen2.5:0.5b";

  const [deployer] = await hre.ethers.getSigners();
  if (!deployer) {
    throw new Error("No deployer account configured. Set PRIVATE_KEY in the root .env to a valid 32-byte wallet key.");
  }
  const provider = hre.ethers.provider;
  const registryAbi = JSON.parse(
    fs.readFileSync(path.resolve(__dirname, "../../shared/abi/NodeRegistry.json"), "utf8")
  );

  const nodeConfigs = [
    { key: process.env.NODE1_PRIVATE_KEY, endpoint: "node-1" },
    { key: process.env.NODE2_PRIVATE_KEY, endpoint: "node-2" },
    { key: process.env.NODE3_PRIVATE_KEY, endpoint: "node-3" }
  ];

  const minBalance = hre.ethers.parseEther("0.04");
  const fundAmount = hre.ethers.parseEther("0.05");
  const stakeAmount = hre.ethers.parseEther("0.01");

  const deployerBalance = await provider.getBalance(deployer.address);
  console.log(`Deployer ${deployer.address} balance: ${hre.ethers.formatEther(deployerBalance)} AVAX`);

  // Pre-check how much funding is required before sending any transaction
  let neededFunding = 0n;
  const walletsByAddress = new Map();
  for (const cfg of nodeConfigs) {
    if (!cfg.key || /^0x0+$/.test(cfg.key)) {
      throw new Error(`Missing private key for ${cfg.endpoint} in .env`);
    }
    const w = new hre.ethers.Wallet(cfg.key, provider);
    const key = w.address.toLowerCase();
    const existing = walletsByAddress.get(key);
    if (existing) {
      existing.configs.push(cfg);
    } else {
      walletsByAddress.set(key, { wallet: w, configs: [cfg] });
    }
  }

  for (const group of walletsByAddress.values()) {
    group.balance = await provider.getBalance(group.wallet.address);
    if (group.balance < minBalance) {
      neededFunding += fundAmount;
    }
  }

  const gasBuffer = hre.ethers.parseEther("0.01");
  if (neededFunding > 0n && deployerBalance < neededFunding + gasBuffer) {
    console.warn(
      `WARNING: Deployer balance (${hre.ethers.formatEther(deployerBalance)} AVAX) may be too low to fund nodes (needs ~${hre.ethers.formatEther(neededFunding + gasBuffer)} AVAX including gas).`
    );
    if (deployerBalance < neededFunding) {
      throw new Error("Insufficient deployer AVAX balance to fund node wallets.");
    }
  }

  for (const { wallet: nodeWallet, configs, balance } of walletsByAddress.values()) {
    let currentBal = balance;
    console.log(`\n[${configs.map((cfg) => cfg.endpoint).join(", ")}] ${nodeWallet.address} balance: ${hre.ethers.formatEther(currentBal)} AVAX`);

    if (currentBal < minBalance) {
      console.log(`  Funding wallet with 0.05 AVAX from deployer (ethers default fee data)...`);
      const fundTx = await deployer.sendTransaction({
        to: nodeWallet.address,
        value: fundAmount
      });
      await fundTx.wait();
      console.log(`  Funded tx: https://testnet.snowtrace.io/tx/${fundTx.hash}`);
      currentBal = await provider.getBalance(nodeWallet.address);
    } else {
      console.log(`  Skipping fund (balance >= 0.04 AVAX)`);
    }

    const registry = new hre.ethers.Contract(deployment.nodeRegistry, registryAbi, nodeWallet);
    for (const cfg of configs) {
      const ownedIds = await registry.getNodeIdsByOwner(nodeWallet.address);
      let existingNodeId = null;
      for (const nodeId of ownedIds) {
        const info = await registry.getNode(nodeId);
        if (info.active && info.endpoint === cfg.endpoint) {
          existingNodeId = nodeId;
          break;
        }
      }
      if (existingNodeId !== null) {
        console.log(`  ${cfg.endpoint} already active as node #${existingNodeId}`);
        continue;
      }

      if (currentBal < stakeAmount + hre.ethers.parseEther("0.005")) {
        console.warn(
          `  WARNING: [${cfg.endpoint}] balance (${hre.ethers.formatEther(currentBal)} AVAX) is too low to stake 0.01 AVAX + gas.`
        );
        continue;
      }

      console.log(`  Registering ${cfg.endpoint} with 0.01 AVAX stake, model=${model}...`);
      const regTx = await registry.registerNode(cfg.endpoint, model, { value: stakeAmount });
      const receipt = await regTx.wait();
      const event = receipt.logs
        .map((log) => {
          try {
            return registry.interface.parseLog(log);
          } catch {
            return null;
          }
        })
        .find((parsed) => parsed?.name === "NodeRegistered");
      if (!event) {
        throw new Error(`NodeRegistered event missing for ${cfg.endpoint}`);
      }
      console.log(`  Registered node #${event.args.nodeId}`);
      console.log(`  Registered tx: https://testnet.snowtrace.io/tx/${regTx.hash}`);
      currentBal = await provider.getBalance(nodeWallet.address);
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
