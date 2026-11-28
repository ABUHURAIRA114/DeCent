import { Wallet } from "ethers";

const roles = [
  { label: "DEPLOYER (PRIVATE_KEY)", envKey: "PRIVATE_KEY" },
  { label: "NODE 1 (NODE1_PRIVATE_KEY)", envKey: "NODE1_PRIVATE_KEY" },
  { label: "NODE 2 (NODE2_PRIVATE_KEY)", envKey: "NODE2_PRIVATE_KEY" },
  { label: "NODE 3 (NODE3_PRIVATE_KEY)", envKey: "NODE3_PRIVATE_KEY" }
];

console.log("=== VeriCompute Fresh Avalanche Fuji Wallets ===\n");

const envLines = [];
for (const role of roles) {
  const wallet = Wallet.createRandom();
  console.log(`${role.label}`);
  console.log(`  Address:     ${wallet.address}`);
  console.log(`  Private Key: ${wallet.privateKey}\n`);
  envLines.push(`${role.envKey}=${wallet.privateKey}`);
}

console.log("Paste these into your root .env file:");
console.log("--------------------------------------");
console.log(envLines.join("\n"));
console.log("--------------------------------------");
console.log("\nNext step: Fund the DEPLOYER address (and/or node addresses) with test AVAX at:");
console.log("https://faucet.avax.network\n");
