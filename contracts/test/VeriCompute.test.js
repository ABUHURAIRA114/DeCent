const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");

describe("DeCent (NodeRegistry + JobMarket)", function () {
  const MIN_STAKE = ethers.parseEther("0.01");
  const MIN_PAYMENT = ethers.parseEther("0.001");
  const JOB_PAYMENT = ethers.parseEther("0.002");
  const JOB_TIMEOUT = 5 * 60;
  const SLASH_NO_RESPONSE = ethers.parseEther("0.001");

  let owner, user, node1, node2, node3, outsider;
  let signers, registry, market;

  async function deployFixture() {
    signers = [owner, user, node1, node2, node3, outsider] = await ethers.getSigners();

    const NodeRegistry = await ethers.getContractFactory("NodeRegistry");
    registry = await NodeRegistry.deploy();
    await registry.waitForDeployment();

    const JobMarket = await ethers.getContractFactory("JobMarket");
    market = await JobMarket.deploy(await registry.getAddress());
    await market.waitForDeployment();
    await registry.setJobMarket(await market.getAddress());
  }

  async function register(signer, endpoint) {
    const tx = await registry.connect(signer).registerNode(endpoint, "qwen2.5:0.5b", {
      value: MIN_STAKE
    });
    const receipt = await tx.wait();
    for (const log of receipt.logs) {
      try {
        const event = registry.interface.parseLog(log);
        if (event?.name === "NodeRegistered") {
          return event.args.nodeId;
        }
      } catch {
        // Ignore logs emitted by other contracts.
      }
    }
    throw new Error("NodeRegistered event missing");
  }

  async function registerAllThreeNodes() {
    return [
      await register(node1, "node-1"),
      await register(node2, "node-2"),
      await register(node3, "node-3")
    ];
  }

  async function signerForNode(nodeId) {
    const nodeInfo = await registry.getNode(nodeId);
    const signer = signers.find(
      (candidate) => candidate.address.toLowerCase() === nodeInfo.owner.toLowerCase()
    );
    if (!signer) throw new Error(`Unknown node owner ${nodeInfo.owner}`);
    return signer;
  }

  beforeEach(async function () {
    await deployFixture();
  });

  it("runs matching node IDs to consensus and pays both owners", async function () {
    await registerAllThreeNodes();
    expect(await registry.getActiveNodeCount()).to.equal(3n);

    const promptHash = ethers.keccak256(ethers.toUtf8Bytes("What is Avalanche?"));
    const resultHash = ethers.keccak256(
      ethers.toUtf8Bytes("Avalanche is a smart contracts platform.")
    );
    await market.connect(user).createJob(promptHash, "qwen2.5:0.5b", { value: JOB_PAYMENT });

    const job = await market.getJob(0);
    expect(job.user).to.equal(user.address);
    expect(job.status).to.equal(1n);
    expect(job.assignedCount).to.equal(2n);
    expect(job.assigned[0]).to.not.equal(job.assigned[1]);

    const nodeIdA = job.assigned[0];
    const nodeIdB = job.assigned[1];
    const signerA = await signerForNode(nodeIdA);
    const signerB = await signerForNode(nodeIdB);
    const balanceABefore = await ethers.provider.getBalance(signerA.address);
    const balanceBBefore = await ethers.provider.getBalance(signerB.address);

    const txA = await market.connect(signerA).submitResult(0, nodeIdA, resultHash);
    const receiptA = await txA.wait();
    const gasA = receiptA.gasUsed * receiptA.gasPrice;
    const txB = await market.connect(signerB).submitResult(0, nodeIdB, resultHash);
    const receiptB = await txB.wait();
    const gasB = receiptB.gasUsed * receiptB.gasPrice;

    await expect(txB).to.emit(market, "JobFinalized").withArgs(0, resultHash, true);

    const finalJob = await market.getJob(0);
    expect(finalJob.status).to.equal(3n);
    expect(finalJob.finalHash).to.equal(resultHash);
    expect((await ethers.provider.getBalance(signerA.address)) - balanceABefore + gasA)
      .to.equal(JOB_PAYMENT / 2n);
    expect((await ethers.provider.getBalance(signerB.address)) - balanceBBefore + gasB)
      .to.equal(JOB_PAYMENT / 2n);

    expect((await registry.getNode(nodeIdA)).jobsCompleted).to.equal(1n);
    expect((await registry.getNode(nodeIdB)).jobsCompleted).to.equal(1n);
    expect((await registry.getNode(nodeIdA)).activeJobs).to.equal(0n);
    expect((await registry.getNode(nodeIdB)).activeJobs).to.equal(0n);
  });

  it("uses a tiebreaker node ID and slashes the dishonest node", async function () {
    await registerAllThreeNodes();

    const honestHash = ethers.keccak256(ethers.toUtf8Bytes("4"));
    const maliciousHash = ethers.keccak256(ethers.toUtf8Bytes("5 [tampered]"));
    await market.connect(user).createJob(
      ethers.keccak256(ethers.toUtf8Bytes("2+2?")),
      "qwen2.5:0.5b",
      { value: JOB_PAYMENT }
    );
    let job = await market.getJob(0);

    const nodeIdA = job.assigned[0];
    const nodeIdB = job.assigned[1];
    const signerA = await signerForNode(nodeIdA);
    const signerB = await signerForNode(nodeIdB);
    await market.connect(signerA).submitResult(0, nodeIdA, honestHash);
    await expect(market.connect(signerB).submitResult(0, nodeIdB, maliciousHash))
      .to.emit(market, "JobDisputed")
      .withArgs(0);

    job = await market.getJob(0);
    expect(job.status).to.equal(2n);
    expect(job.assignedCount).to.equal(3n);
    const tieNodeId = job.assigned[2];
    expect(tieNodeId).to.not.equal(nodeIdA);
    expect(tieNodeId).to.not.equal(nodeIdB);

    const tieSigner = await signerForNode(tieNodeId);
    const balanceABefore = await ethers.provider.getBalance(signerA.address);
    const tieBalanceBefore = await ethers.provider.getBalance(tieSigner.address);
    const resolveTx = await market.connect(tieSigner).submitResult(0, tieNodeId, honestHash);
    const resolveReceipt = await resolveTx.wait();
    await expect(resolveTx).to.emit(market, "JobFinalized").withArgs(0, honestHash, false);

    const expectedSlash = MIN_STAKE / 2n;
    const expectedSlashShare = expectedSlash / 2n;
    const expectedPay = JOB_PAYMENT / 2n;
    expect((await ethers.provider.getBalance(signerA.address)) - balanceABefore)
      .to.equal(expectedPay + expectedSlashShare);
    expect(
      (await ethers.provider.getBalance(tieSigner.address)) -
      tieBalanceBefore +
      resolveReceipt.gasUsed * resolveReceipt.gasPrice
    ).to.equal(expectedPay + expectedSlashShare);

    const badNodeInfo = await registry.getNode(nodeIdB);
    expect(badNodeInfo.stake).to.equal(MIN_STAKE - expectedSlash);
    expect(badNodeInfo.timesSlashed).to.equal(1n);
    expect(badNodeInfo.totalSlashed).to.equal(expectedSlash);
    expect(badNodeInfo.active).to.equal(false);
    expect(badNodeInfo.activeJobs).to.equal(0n);
  });

  it("refunds the user when all three node IDs return different results", async function () {
    const nodeIds = await registerAllThreeNodes();
    await market.connect(user).createJob(
      ethers.keccak256(ethers.toUtf8Bytes("ambiguous")),
      "qwen2.5:0.5b",
      { value: JOB_PAYMENT }
    );
    let job = await market.getJob(0);
    for (let i = 0; i < 2; i++) {
      const nodeId = job.assigned[i];
      await market.connect(await signerForNode(nodeId)).submitResult(
        0,
        nodeId,
        ethers.keccak256(ethers.toUtf8Bytes(`answer-${i}`))
      );
    }

    job = await market.getJob(0);
    const tieNodeId = job.assigned[2];
    const userBalanceBefore = await ethers.provider.getBalance(user.address);
    const tx = await market.connect(await signerForNode(tieNodeId)).submitResult(
      0,
      tieNodeId,
      ethers.keccak256(ethers.toUtf8Bytes("answer-2"))
    );
    await expect(tx).to.emit(market, "JobRefunded").withArgs(0, "no consensus");
    expect((await ethers.provider.getBalance(user.address)) - userBalanceBefore).to.equal(JOB_PAYMENT);
    expect((await market.getJob(0)).status).to.equal(4n);

    for (const nodeId of nodeIds) {
      const info = await registry.getNode(nodeId);
      expect(info.timesSlashed).to.equal(0n);
      expect(info.stake).to.equal(MIN_STAKE);
      expect(info.activeJobs).to.equal(0n);
    }
  });

  it("refunds expired jobs and slashes only non-responding node IDs", async function () {
    await registerAllThreeNodes();
    await market.connect(user).createJob(
      ethers.keccak256(ethers.toUtf8Bytes("timeout prompt")),
      "qwen2.5:0.5b",
      { value: JOB_PAYMENT }
    );
    const job = await market.getJob(0);
    const nodeIdA = job.assigned[0];
    const nodeIdB = job.assigned[1];
    await market.connect(await signerForNode(nodeIdA)).submitResult(
      0,
      nodeIdA,
      ethers.keccak256(ethers.toUtf8Bytes("partial"))
    );

    await expect(market.connect(outsider).refundExpired(0))
      .to.be.revertedWith("Job deadline not reached");
    await time.increase(JOB_TIMEOUT + 1);

    const userBalanceBefore = await ethers.provider.getBalance(user.address);
    const refundTx = await market.connect(outsider).refundExpired(0);
    await expect(refundTx).to.emit(market, "JobRefunded").withArgs(0, "timeout");
    expect((await ethers.provider.getBalance(user.address)) - userBalanceBefore)
      .to.equal(JOB_PAYMENT + SLASH_NO_RESPONSE);
    expect((await registry.getNode(nodeIdA)).timesSlashed).to.equal(0n);
    expect((await registry.getNode(nodeIdA)).activeJobs).to.equal(0n);
    const infoB = await registry.getNode(nodeIdB);
    expect(infoB.timesSlashed).to.equal(1n);
    expect(infoB.totalSlashed).to.equal(SLASH_NO_RESPONSE);
    expect(infoB.stake).to.equal(MIN_STAKE - SLASH_NO_RESPONSE);
    expect(infoB.active).to.equal(false);
    expect(infoB.activeJobs).to.equal(0n);
  });

  it("lets owners withdraw or reactivate slashed inactive nodes", async function () {
    await registerAllThreeNodes();
    await market.connect(user).createJob(
      ethers.keccak256(ethers.toUtf8Bytes("recover inactive nodes")),
      "qwen2.5:0.5b",
      { value: JOB_PAYMENT }
    );
    const job = await market.getJob(0);
    const nodeIdA = job.assigned[0];
    const nodeIdB = job.assigned[1];

    await time.increase(JOB_TIMEOUT + 1);
    await market.connect(outsider).refundExpired(0);

    const remainingStake = MIN_STAKE - SLASH_NO_RESPONSE;
    for (const nodeId of [nodeIdA, nodeIdB]) {
      const info = await registry.getNode(nodeId);
      expect(info.active).to.equal(false);
      expect(info.stake).to.equal(remainingStake);
    }

    const ownerA = await signerForNode(nodeIdA);
    const balanceBefore = await ethers.provider.getBalance(ownerA.address);
    const withdrawTx = await registry.connect(ownerA).unregisterNodes([nodeIdA]);
    const withdrawReceipt = await withdrawTx.wait();
    const gasCost = withdrawReceipt.gasUsed * withdrawReceipt.gasPrice;
    expect((await ethers.provider.getBalance(ownerA.address)) - balanceBefore + gasCost)
      .to.equal(remainingStake);
    expect((await registry.getNode(nodeIdA)).stake).to.equal(0n);

    const ownerB = await signerForNode(nodeIdB);
    const partialTopUp = ethers.parseEther("0.0005");
    await registry.connect(ownerB).addStake(nodeIdB, { value: partialTopUp });
    expect((await registry.getNode(nodeIdB)).active).to.equal(false);
    await registry.connect(ownerB).addStake(nodeIdB, { value: partialTopUp });
    const reactivated = await registry.getNode(nodeIdB);
    expect(reactivated.active).to.equal(true);
    expect(reactivated.stake).to.equal(MIN_STAKE);
  });

  it("rejects low stakes, unauthorized submissions, duplicate submissions and unregistering locked nodes", async function () {
    await expect(
      registry.connect(node1).registerNode("low-stake", "qwen2.5:0.5b", {
        value: ethers.parseEther("0.005")
      })
    ).to.be.revertedWith("Stake below MIN_STAKE");

    const id1 = await register(node1, "node-1");
    const id2 = await register(node2, "node-2");
    await expect(
      market.connect(user).createJob(
        ethers.keccak256(ethers.toUtf8Bytes("hello")),
        "qwen2.5:0.5b",
        { value: JOB_PAYMENT }
      )
    ).to.be.revertedWith("Need at least 3 active nodes");

    const id3 = await register(node3, "node-3");
    await market.connect(user).createJob(
      ethers.keccak256(ethers.toUtf8Bytes("hello")),
      "qwen2.5:0.5b",
      { value: JOB_PAYMENT }
    );
    const job = await market.getJob(0);
    const assigned = [job.assigned[0], job.assigned[1]];
    const unassignedId = [id1, id2, id3].find((id) => !assigned.includes(id));
    const unassignedSigner = await signerForNode(unassignedId);
    await expect(
      market.connect(unassignedSigner).submitResult(
        0,
        unassignedId,
        ethers.keccak256(ethers.toUtf8Bytes("not assigned"))
      )
    ).to.be.revertedWith("Node ID not assigned to job");

    const nodeId = job.assigned[0];
    const nodeSigner = await signerForNode(nodeId);
    const resultHash = ethers.keccak256(ethers.toUtf8Bytes("ok"));
    await market.connect(nodeSigner).submitResult(0, nodeId, resultHash);
    await expect(market.connect(nodeSigner).submitResult(0, nodeId, resultHash))
      .to.be.revertedWith("Node already submitted");
    await expect(registry.connect(nodeSigner).unregisterNodes([nodeId]))
      .to.be.revertedWith("Node has active jobs");
  });

  it("allows one wallet to register and operate multiple distinct node IDs", async function () {
    const nodeIds = [
      await register(node1, "same-owner-1"),
      await register(node1, "same-owner-2"),
      await register(node1, "same-owner-3")
    ];
    expect(new Set(nodeIds.map(String)).size).to.equal(3);
    expect(await registry.getActiveNodeCount()).to.equal(3n);
    for (const nodeId of nodeIds) {
      expect((await registry.getNode(nodeId)).owner).to.equal(node1.address);
    }

    await market.connect(user).createJob(
      ethers.keccak256(ethers.toUtf8Bytes("same wallet test")),
      "qwen2.5:0.5b",
      { value: JOB_PAYMENT }
    );
    const job = await market.getJob(0);
    expect(job.assigned[0]).to.not.equal(job.assigned[1]);
    const resultHash = ethers.keccak256(ethers.toUtf8Bytes("same operator output"));
    await market.connect(node1).submitResult(0, job.assigned[0], resultHash);
    await expect(market.connect(node1).submitResult(0, job.assigned[1], resultHash))
      .to.emit(market, "JobFinalized")
      .withArgs(0, resultHash, true);
  });

  it("bulk unregisters only the caller's nodes, refunds stake, and retains history", async function () {
    const nodeIds = [
      await register(node1, "node-a"),
      await register(node1, "node-b"),
      await register(node1, "node-c")
    ];
    await expect(registry.connect(outsider).unregisterNodes(nodeIds))
      .to.be.revertedWith("Caller is not node owner");

    const balanceBefore = await ethers.provider.getBalance(node1.address);
    const tx = await registry.connect(node1).unregisterNodes(nodeIds);
    const receipt = await tx.wait();
    const gas = receipt.gasUsed * receipt.gasPrice;
    expect((await ethers.provider.getBalance(node1.address)) - balanceBefore + gas)
      .to.equal(MIN_STAKE * 3n);
    expect(await registry.getActiveNodeCount()).to.equal(0n);
    expect(await registry.getAllNodes()).to.have.length(3);
    for (const nodeId of nodeIds) {
      const info = await registry.getNode(nodeId);
      expect(info.active).to.equal(false);
      expect(info.stake).to.equal(0n);
    }
  });

  it("does not partially unregister a batch containing nodes with active jobs", async function () {
    const nodeIds = [
      await register(node1, "node-a"),
      await register(node1, "node-b"),
      await register(node1, "node-c")
    ];
    await market.connect(user).createJob(
      ethers.keccak256(ethers.toUtf8Bytes("locked batch")),
      "qwen2.5:0.5b",
      { value: JOB_PAYMENT }
    );
    await expect(registry.connect(node1).unregisterNodes(nodeIds))
      .to.be.revertedWith("Node has active jobs");
    expect(await registry.getActiveNodeCount()).to.equal(3n);
    for (const nodeId of nodeIds) {
      expect((await registry.getNode(nodeId)).active).to.equal(true);
    }
  });
});
