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
  const balances = [];
  for (const cfg of nodeConfigs) {
    if (!cfg.key || /^0x0+$/.test(cfg.key)) {
      throw new Error(`Missing private key for ${cfg.endpoint} in .env`);
    }
    const w = new hre.ethers.Wallet(cfg.key, provider);
    const bal = await provider.getBalance(w.address);
    balances.push({ cfg, wallet: w, bal });
    if (bal < minBalance) {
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

  for (const { cfg, wallet: nodeWallet, bal } of balances) {
    let currentBal = bal;
    console.log(`\n[${cfg.endpoint}] ${nodeWallet.address} balance: ${hre.ethers.formatEther(currentBal)} AVAX`);

    if (currentBal < minBalance) {
      console.log(`  Funding ${cfg.endpoint} with 0.05 AVAX from deployer (ethers default fee data)...`);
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
    const info = await registry.getNode(nodeWallet.address);
    if (info.active) {
      console.log(`  Already registered and active (stake=${hre.ethers.formatEther(info.stake)} AVAX)`);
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
    await regTx.wait();
    console.log(`  Registered tx: https://testnet.snowtrace.io/tx/${regTx.hash}`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
