const fs = require("fs");
const path = require("path");
const hre = require("hardhat");
const CONTRACT_SCHEMA_VERSION = 3;

async function main() {
  const [deployer] = await hre.ethers.getSigners();
  if (!deployer) {
    throw new Error("No deployer account configured. Set PRIVATE_KEY in the root .env to a valid 32-byte wallet key.");
  }
  const network = await hre.ethers.provider.getNetwork();
  const chainId = Number(network.chainId);

  const sharedDir = path.resolve(__dirname, "../../shared");
  const deploymentsDir = path.join(sharedDir, "deployments");
  const abiDir = path.join(sharedDir, "abi");
  const deploymentPath = path.join(deploymentsDir, chainId === 31337 ? "local.json" : "fuji.json");

  // Guard against duplicate deployment and incompatible contract versions.
  if (chainId === 43113 && fs.existsSync(deploymentPath)) {
    const existing = JSON.parse(fs.readFileSync(deploymentPath, "utf8"));
    if (
      existing.nodeRegistry &&
      existing.nodeRegistry !== hre.ethers.ZeroAddress &&
      existing.jobMarket &&
      existing.jobMarket !== hre.ethers.ZeroAddress
    ) {
      const [regCode, mktCode] = await Promise.all([
        hre.ethers.provider.getCode(existing.nodeRegistry),
        hre.ethers.provider.getCode(existing.jobMarket)
      ]);
      if (regCode !== "0x" && mktCode !== "0x") {
        if (
          Number(existing.schemaVersion) === CONTRACT_SCHEMA_VERSION &&
          process.env.FORCE_REDEPLOY !== "true"
        ) {
          console.log("Current contracts are already deployed on Fuji (skipping duplicate deploy):");
          console.log(`  NodeRegistry: ${existing.nodeRegistry}`);
          console.log(`  JobMarket:    ${existing.jobMarket}`);
          return;
        }
        if (
          Number(existing.schemaVersion) !== CONTRACT_SCHEMA_VERSION &&
          process.env.FORCE_REDEPLOY !== "true"
        ) {
          throw new Error(
            `Existing Fuji contracts use schema ${existing.schemaVersion ?? "unknown"}; this code requires schema ${CONTRACT_SCHEMA_VERSION}. Review existing stakes, then set FORCE_REDEPLOY=true to deploy the current contracts. Existing contract state and stakes will not migrate.`
          );
        }
      }
    }
  }

  console.log(`Deploying VeriCompute contracts to chainId=${chainId} with ${deployer.address}`);

  const balanceBefore = await hre.ethers.provider.getBalance(deployer.address);
  console.log(`Deployer balance: ${hre.ethers.formatEther(balanceBefore)} AVAX`);

  const minRecommended = hre.ethers.parseEther("0.08");
  if (balanceBefore === 0n) {
    throw new Error("Deployer balance is 0 AVAX. Fund it at https://faucet.avax.network before deploying.");
  }
  if (balanceBefore < minRecommended) {
    console.warn(
      `WARNING: Deployer balance (${hre.ethers.formatEther(balanceBefore)} AVAX) is low; recommended >= 0.08 AVAX for deploy + node setup.`
    );
  }

  let totalGasUsed = 0n;
  let totalGasCostWei = 0n;

  function recordReceiptGas(receipt) {
    if (!receipt) return;
    const gasUsed = receipt.gasUsed ?? 0n;
    const gasPrice = receipt.gasPrice ?? receipt.effectiveGasPrice ?? 0n;
    totalGasUsed += gasUsed;
    totalGasCostWei += gasUsed * gasPrice;
  }

  // Rely strictly on ethers default fee data (no manual gas price overpaying)
  const NodeRegistry = await hre.ethers.getContractFactory("NodeRegistry");
  const nodeRegistry = await NodeRegistry.deploy();
  await nodeRegistry.waitForDeployment();
  const regDeployTx = nodeRegistry.deploymentTransaction();
  const regReceipt = regDeployTx ? await regDeployTx.wait() : null;
  recordReceiptGas(regReceipt);
  const nodeRegistryAddress = await nodeRegistry.getAddress();
  console.log(`NodeRegistry deployed at: ${nodeRegistryAddress}`);

  const JobMarket = await hre.ethers.getContractFactory("JobMarket");
  const jobMarket = await JobMarket.deploy(nodeRegistryAddress);
  await jobMarket.waitForDeployment();
  const mktDeployTx = jobMarket.deploymentTransaction();
  const mktReceipt = mktDeployTx ? await mktDeployTx.wait() : null;
  recordReceiptGas(mktReceipt);
  const jobMarketAddress = await jobMarket.getAddress();
  console.log(`JobMarket deployed at: ${jobMarketAddress}`);

  const setTx = await nodeRegistry.setJobMarket(jobMarketAddress);
  const setReceipt = await setTx.wait();
  recordReceiptGas(setReceipt);
  const deployBlock = setReceipt.blockNumber;
  console.log(`NodeRegistry.setJobMarket confirmed in block ${deployBlock}`);

  fs.mkdirSync(deploymentsDir, { recursive: true });
  fs.mkdirSync(abiDir, { recursive: true });

  const deploymentInfo = {
    schemaVersion: CONTRACT_SCHEMA_VERSION,
    chainId,
    nodeRegistry: nodeRegistryAddress,
    jobMarket: jobMarketAddress,
    deployBlock
  };

  fs.writeFileSync(deploymentPath, JSON.stringify(deploymentInfo, null, 2));

  const nodeRegistryArtifact = await hre.artifacts.readArtifact("NodeRegistry");
  const jobMarketArtifact = await hre.artifacts.readArtifact("JobMarket");

  fs.writeFileSync(
    path.join(abiDir, "NodeRegistry.json"),
    JSON.stringify(nodeRegistryArtifact.abi, null, 2)
  );
  fs.writeFileSync(
    path.join(abiDir, "JobMarket.json"),
    JSON.stringify(jobMarketArtifact.abi, null, 2)
  );

  const balanceAfter = await hre.ethers.provider.getBalance(deployer.address);
  console.log(`\nWritten shared/deployments/${path.basename(deploymentPath)} and shared/abi/*.json`);
  console.log(`Total gas used: ${totalGasUsed.toString()} units`);
  console.log(`Total gas spent: ${hre.ethers.formatEther(totalGasCostWei)} AVAX`);
  console.log(`Deployer remaining balance: ${hre.ethers.formatEther(balanceAfter)} AVAX`);
  if (chainId === 43113) {
    console.log("\nSnowtrace links:");
    console.log(`NodeRegistry: https://testnet.snowtrace.io/address/${nodeRegistryAddress}`);
    console.log(`JobMarket:    https://testnet.snowtrace.io/address/${jobMarketAddress}`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
