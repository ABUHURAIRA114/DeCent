const fs = require("fs");
const path = require("path");
const hre = require("hardhat");

async function main() {
  const deploymentPath = path.resolve(__dirname, "../../shared/deployments/local.json");
  if (!fs.existsSync(deploymentPath)) {
    throw new Error("shared/deployments/local.json not found. Run deploy:local first.");
  }

  const deployment = JSON.parse(fs.readFileSync(deploymentPath, "utf8"));
  if (Number(deployment.schemaVersion) !== 2) {
    throw new Error("Local deployment uses an incompatible node schema. Run deploy:local first.");
  }
  const registryAbi = JSON.parse(
    fs.readFileSync(path.resolve(__dirname, "../../shared/abi/NodeRegistry.json"), "utf8")
  );
  const signers = await hre.ethers.getSigners();
  const model = process.env.MODEL || "qwen2.5:0.5b";

  for (let index = 1; index <= 3; index++) {
    const wallet = signers[index];
    const registry = new hre.ethers.Contract(deployment.nodeRegistry, registryAbi, wallet);
    const ownerNodeIds = await registry.getNodeIdsByOwner(wallet.address);
    let activeNodeId = null;
    for (const nodeId of ownerNodeIds) {
      const info = await registry.getNode(nodeId);
      if (info.active) {
        activeNodeId = nodeId;
        break;
      }
    }
    if (activeNodeId !== null) {
      console.log(`[node-${index}] Already registered as node #${activeNodeId}`);
      continue;
    }

    const tx = await registry.registerNode(`node-${index}`, model, {
      value: hre.ethers.parseEther("0.01")
    });
    const receipt = await tx.wait();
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
      throw new Error(`NodeRegistered event missing for node-${index}`);
    }
    console.log(`[node-${index}] Registered as node #${event.args.nodeId}`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
