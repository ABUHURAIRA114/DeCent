const fs = require("fs");
const path = require("path");
const hre = require("hardhat");

async function main() {
  const deploymentPath = path.resolve(__dirname, "../../shared/deployments/local.json");
  if (!fs.existsSync(deploymentPath)) {
    throw new Error("shared/deployments/local.json not found. Run deploy:local first.");
  }

  const deployment = JSON.parse(fs.readFileSync(deploymentPath, "utf8"));
  const registryAbi = JSON.parse(
    fs.readFileSync(path.resolve(__dirname, "../../shared/abi/NodeRegistry.json"), "utf8")
  );
  const signers = await hre.ethers.getSigners();
  const model = process.env.MODEL || "qwen2.5:0.5b";

  for (let index = 1; index <= 3; index++) {
    const wallet = signers[index];
    const registry = new hre.ethers.Contract(deployment.nodeRegistry, registryAbi, wallet);
    const info = await registry.getNode(wallet.address);
    if (info.active) {
      console.log(`[node-${index}] Already registered at ${wallet.address}`);
      continue;
    }

    const tx = await registry.registerNode(`node-${index}`, model, {
      value: hre.ethers.parseEther("0.01")
    });
    await tx.wait();
    console.log(`[node-${index}] Registered ${wallet.address}`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
