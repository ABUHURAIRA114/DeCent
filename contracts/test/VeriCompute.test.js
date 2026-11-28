const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");

describe("VeriCompute (NodeRegistry + JobMarket)", function () {
  const MIN_STAKE = ethers.parseEther("0.01");
  const MIN_PAYMENT = ethers.parseEther("0.001");
  const JOB_PAYMENT = ethers.parseEther("0.002");
  const JOB_TIMEOUT = 5 * 60;
  const SLASH_NO_RESPONSE = ethers.parseEther("0.001");

  let owner, user, node1, node2, node3, outsider;
  let registry, market;

  async function deployFixture() {
    [owner, user, node1, node2, node3, outsider] = await ethers.getSigners();

    const NodeRegistry = await ethers.getContractFactory("NodeRegistry");
    registry = await NodeRegistry.deploy();
    await registry.waitForDeployment();

    const JobMarket = await ethers.getContractFactory("JobMarket");
    market = await JobMarket.deploy(await registry.getAddress());
    await market.waitForDeployment();

    await registry.setJobMarket(await market.getAddress());
  }

  async function registerAllThreeNodes() {
    await registry.connect(node1).registerNode("node-1", "qwen2.5:0.5b", { value: MIN_STAKE });
    await registry.connect(node2).registerNode("node-2", "qwen2.5:0.5b", { value: MIN_STAKE });
    await registry.connect(node3).registerNode("node-3", "qwen2.5:0.5b", { value: MIN_STAKE });
  }

  function signerFor(addr) {
    const all = [owner, user, node1, node2, node3, outsider];
    const match = all.find((s) => s.address.toLowerCase() === addr.toLowerCase());
    if (!match) throw new Error(`Unknown address ${addr}`);
    return match;
  }

  beforeEach(async function () {
    await deployFixture();
  });

  it("1. Happy path: 3 nodes registered, 2 assigned submit matching hashes, job Completed & nodes paid", async function () {
    await registerAllThreeNodes();
    expect(await registry.getActiveNodeCount()).to.equal(3n);

    const promptHash = ethers.keccak256(ethers.toUtf8Bytes("What is Avalanche?"));
    const resultHash = ethers.keccak256(ethers.toUtf8Bytes("Avalanche is a smart contracts platform."));

    const tx = await market.connect(user).createJob(promptHash, "qwen2.5:0.5b", { value: JOB_PAYMENT });
    const receipt = await tx.wait();
    expect(receipt.status).to.equal(1);

    const job = await market.getJob(0);
    expect(job.user).to.equal(user.address);
    expect(job.status).to.equal(1n); // Pending
    expect(job.assignedCount).to.equal(2n);

    const assignedA = signerFor(job.assigned[0]);
    const assignedB = signerFor(job.assigned[1]);
    expect(assignedA.address).to.not.equal(assignedB.address);

    const balABefore = await ethers.provider.getBalance(assignedA.address);
    const balBBefore = await ethers.provider.getBalance(assignedB.address);

    const txA = await market.connect(assignedA).submitResult(0, resultHash);
    const recA = await txA.wait();
    const gasA = recA.gasUsed * recA.gasPrice;

    const txB = await market.connect(assignedB).submitResult(0, resultHash);
    const recB = await txB.wait();
    const gasB = recB.gasUsed * recB.gasPrice;

    await expect(txB)
      .to.emit(market, "JobFinalized")
      .withArgs(0, resultHash, true);

    const finalJob = await market.getJob(0);
    expect(finalJob.status).to.equal(3n); // Completed
    expect(finalJob.finalHash).to.equal(resultHash);

    const balAAfter = await ethers.provider.getBalance(assignedA.address);
    const balBAfter = await ethers.provider.getBalance(assignedB.address);
    expect(balAAfter - balABefore + gasA).to.equal(JOB_PAYMENT / 2n);
    expect(balBAfter - balBBefore + gasB).to.equal(JOB_PAYMENT / 2n);

    const infoA = await registry.getNode(assignedA.address);
    const infoB = await registry.getNode(assignedB.address);
    expect(infoA.jobsCompleted).to.equal(1n);
    expect(infoB.jobsCompleted).to.equal(1n);
    expect(infoA.activeJobs).to.equal(0n);
    expect(infoB.activeJobs).to.equal(0n);
  });

  it("2. Mismatch path: differing hashes trigger 3rd node tiebreaker, odd node slashed 50%, honest nodes get payment + slash share", async function () {
    await registerAllThreeNodes();

    const promptHash = ethers.keccak256(ethers.toUtf8Bytes("2+2?"));
    const honestHash = ethers.keccak256(ethers.toUtf8Bytes("4"));
    const maliciousHash = ethers.keccak256(ethers.toUtf8Bytes("5 [tampered]"));

    await market.connect(user).createJob(promptHash, "qwen2.5:0.5b", { value: JOB_PAYMENT });
    let job = await market.getJob(0);

    const assigned0 = signerFor(job.assigned[0]);
    const assigned1 = signerFor(job.assigned[1]);

    await market.connect(assigned0).submitResult(0, honestHash);
    const disputeTx = await market.connect(assigned1).submitResult(0, maliciousHash);
    await expect(disputeTx).to.emit(market, "JobDisputed").withArgs(0);

    job = await market.getJob(0);
    expect(job.status).to.equal(2n); // Disputed
    expect(job.assignedCount).to.equal(3n);

    const tiebreaker = signerFor(job.assigned[2]);
    expect(tiebreaker.address).to.not.equal(assigned0.address);
    expect(tiebreaker.address).to.not.equal(assigned1.address);

    const bal0Before = await ethers.provider.getBalance(assigned0.address);
    const balTieBefore = await ethers.provider.getBalance(tiebreaker.address);

    const resolveTx = await market.connect(tiebreaker).submitResult(0, honestHash);
    const resolveRec = await resolveTx.wait();
    const tieGas = resolveRec.gasUsed * resolveRec.gasPrice;

    await expect(resolveTx)
      .to.emit(market, "JobFinalized")
      .withArgs(0, honestHash, false);

    const expectedSlash = (MIN_STAKE * 5000n) / 10000n; // 0.005 AVAX
    const expectedSlashShare = expectedSlash / 2n; // 0.0025 AVAX
    const expectedPay = JOB_PAYMENT / 2n; // 0.001 AVAX

    const bal0After = await ethers.provider.getBalance(assigned0.address);
    const balTieAfter = await ethers.provider.getBalance(tiebreaker.address);

    expect(bal0After - bal0Before).to.equal(expectedPay + expectedSlashShare);
    expect(balTieAfter - balTieBefore + tieGas).to.equal(expectedPay + expectedSlashShare);

    const badNodeInfo = await registry.getNode(assigned1.address);
    expect(badNodeInfo.stake).to.equal(MIN_STAKE - expectedSlash);
    expect(badNodeInfo.timesSlashed).to.equal(1n);
    expect(badNodeInfo.totalSlashed).to.equal(expectedSlash);
    expect(badNodeInfo.active).to.equal(false); // 0.005 < MIN_STAKE (0.01)
    expect(badNodeInfo.activeJobs).to.equal(0n);
  });

  it("3. All 3 differ: user refunded in full, no slashing", async function () {
    await registerAllThreeNodes();

    const promptHash = ethers.keccak256(ethers.toUtf8Bytes("ambiguous"));
    await market.connect(user).createJob(promptHash, "qwen2.5:0.5b", { value: JOB_PAYMENT });
    let job = await market.getJob(0);

    const n0 = signerFor(job.assigned[0]);
    const n1 = signerFor(job.assigned[1]);
    await market.connect(n0).submitResult(0, ethers.keccak256(ethers.toUtf8Bytes("ans-0")));
    await market.connect(n1).submitResult(0, ethers.keccak256(ethers.toUtf8Bytes("ans-1")));

    job = await market.getJob(0);
    const n2 = signerFor(job.assigned[2]);

    const userBalBefore = await ethers.provider.getBalance(user.address);
    const tx = await market.connect(n2).submitResult(0, ethers.keccak256(ethers.toUtf8Bytes("ans-2")));
    await expect(tx).to.emit(market, "JobRefunded").withArgs(0, "no consensus");

    const userBalAfter = await ethers.provider.getBalance(user.address);
    expect(userBalAfter - userBalBefore).to.equal(JOB_PAYMENT);

    const finalJob = await market.getJob(0);
    expect(finalJob.status).to.equal(4n); // Refunded

    for (const addr of [n0.address, n1.address, n2.address]) {
      const info = await registry.getNode(addr);
      expect(info.timesSlashed).to.equal(0n);
      expect(info.stake).to.equal(MIN_STAKE);
      expect(info.activeJobs).to.equal(0n);
    }
  });

  it("4. Timeout: refundExpired refunds user and slashes non-responders", async function () {
    await registerAllThreeNodes();

    const promptHash = ethers.keccak256(ethers.toUtf8Bytes("timeout prompt"));
    await market.connect(user).createJob(promptHash, "qwen2.5:0.5b", { value: JOB_PAYMENT });
    const job = await market.getJob(0);

    const n0 = signerFor(job.assigned[0]);
    const n1 = signerFor(job.assigned[1]);

    // Only n0 submits; n1 stalls
    await market.connect(n0).submitResult(0, ethers.keccak256(ethers.toUtf8Bytes("partial")));

    await expect(market.connect(outsider).refundExpired(0)).to.be.revertedWith("Job deadline not reached");

    await time.increase(JOB_TIMEOUT + 1);

    const userBalBefore = await ethers.provider.getBalance(user.address);
    const refundTx = await market.connect(outsider).refundExpired(0);
    await expect(refundTx).to.emit(market, "JobRefunded").withArgs(0, "timeout");

    const userBalAfter = await ethers.provider.getBalance(user.address);
    expect(userBalAfter - userBalBefore).to.equal(JOB_PAYMENT + SLASH_NO_RESPONSE);

    const info0 = await registry.getNode(n0.address);
    const info1 = await registry.getNode(n1.address);
    expect(info0.timesSlashed).to.equal(0n);
    expect(info0.activeJobs).to.equal(0n);
    expect(info1.timesSlashed).to.equal(1n);
    expect(info1.totalSlashed).to.equal(SLASH_NO_RESPONSE);
    expect(info1.stake).to.equal(MIN_STAKE - SLASH_NO_RESPONSE);
    expect(info1.active).to.equal(false);
    expect(info1.activeJobs).to.equal(0n);
  });

  it("5. Reverts on invalid actions (low stake, non-assigned submit, double submit, <3 active nodes, unregister with active jobs)", async function () {
    // Stake below minimum
    await expect(
      registry.connect(node1).registerNode("node-1", "qwen2.5:0.5b", { value: ethers.parseEther("0.005") })
    ).to.be.revertedWith("Stake below MIN_STAKE");

    // Register only 2 nodes -> creating job reverts
    await registry.connect(node1).registerNode("node-1", "qwen2.5:0.5b", { value: MIN_STAKE });
    await registry.connect(node2).registerNode("node-2", "qwen2.5:0.5b", { value: MIN_STAKE });

    const promptHash = ethers.keccak256(ethers.toUtf8Bytes("hello"));
    await expect(
      market.connect(user).createJob(promptHash, "qwen2.5:0.5b", { value: JOB_PAYMENT })
    ).to.be.revertedWith("Need at least 3 active nodes");

    // Register 3rd node and create job
    await registry.connect(node3).registerNode("node-3", "qwen2.5:0.5b", { value: MIN_STAKE });
    await market.connect(user).createJob(promptHash, "qwen2.5:0.5b", { value: JOB_PAYMENT });

    const job = await market.getJob(0);
    const assignedSet = new Set([job.assigned[0].toLowerCase(), job.assigned[1].toLowerCase()]);
    const unassigned = [node1, node2, node3].find((n) => !assignedSet.has(n.address.toLowerCase()));

    // Non-assigned node submitting
    await expect(
      market.connect(unassigned).submitResult(0, ethers.keccak256(ethers.toUtf8Bytes("x")))
    ).to.be.revertedWith("Caller not assigned to job");

    // Double submit
    const n0 = signerFor(job.assigned[0]);
    const resHash = ethers.keccak256(ethers.toUtf8Bytes("ok"));
    await market.connect(n0).submitResult(0, resHash);
    await expect(market.connect(n0).submitResult(0, resHash)).to.be.revertedWith("Node already submitted");

    // Unregistering with active jobs
    await expect(registry.connect(n0).unregisterNode()).to.be.revertedWith("Node has active jobs");
  });
});
