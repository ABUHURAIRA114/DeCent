// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "./NodeRegistry.sol";

contract JobMarket is ReentrancyGuard {
    uint256 public constant MIN_PAYMENT = 0.001 ether;
    uint256 public constant JOB_TIMEOUT = 5 minutes;
    uint256 public constant SLASH_MISMATCH_BPS = 5000;
    uint256 public constant SLASH_NO_RESPONSE = 0.001 ether;
    uint256 public constant MIN_ACTIVE_NODES_FOR_JOB = 3;

    enum Status {
        None,
        Pending,
        Disputed,
        Completed,
        Refunded
    }

    struct Job {
        address user;
        bytes32 promptHash;
        string model;
        uint256 payment;
        uint256 createdAt;
        uint256 deadline;
        Status status;
        uint256[3] assigned;
        uint8 assignedCount;
        bytes32[3] resultHashes;
        bool[3] submitted;
        bytes32 finalHash;
    }

    NodeRegistry public immutable registry;
    uint256 public nextJobId;

    mapping(uint256 => Job) private jobs;
    mapping(address => uint256[]) private userJobs;

    event JobCreated(
        uint256 indexed jobId,
        address indexed user,
        bytes32 promptHash,
        string model,
        uint256 payment
    );
    event JobAssigned(uint256 indexed jobId, uint256 indexed nodeId, address indexed owner);
    event ResultSubmitted(
        uint256 indexed jobId,
        uint256 indexed nodeId,
        address indexed owner,
        bytes32 resultHash
    );
    event JobDisputed(uint256 indexed jobId);
    event JobFinalized(uint256 indexed jobId, bytes32 finalHash, bool unanimous);
    event JobRefunded(uint256 indexed jobId, string reason);

    constructor(address _registry) {
        require(_registry != address(0), "Invalid registry address");
        registry = NodeRegistry(_registry);
    }

    function createJob(
        bytes32 promptHash,
        string calldata model
    ) external payable nonReentrant returns (uint256 jobId) {
        require(msg.value >= MIN_PAYMENT, "Payment below MIN_PAYMENT");
        uint256[] memory activeNodes = registry.getActiveNodes();
        require(activeNodes.length >= MIN_ACTIVE_NODES_FOR_JOB, "Need at least 3 active nodes");

        jobId = nextJobId++;

        // NOTE: Pseudo-random selection using blockhash/timestamp is NOT secure against
        // validator/miner manipulation. Production deployments should use Chainlink VRF
        // or a commit-reveal scheme.
        bytes32 seed = keccak256(
            abi.encodePacked(blockhash(block.number - 1), block.timestamp, jobId, msg.sender)
        );
        uint256 len = activeNodes.length;
        uint256 idx1 = uint256(seed) % len;
        uint256 offset = 1 + (uint256(keccak256(abi.encodePacked(seed, uint256(1)))) % (len - 1));
        uint256 nodeId1 = activeNodes[idx1];
        uint256 nodeId2 = activeNodes[(idx1 + offset) % len];

        Job storage job = jobs[jobId];
        job.user = msg.sender;
        job.promptHash = promptHash;
        job.model = model;
        job.payment = msg.value;
        job.createdAt = block.timestamp;
        job.deadline = block.timestamp + JOB_TIMEOUT;
        job.status = Status.Pending;
        job.assigned[0] = nodeId1;
        job.assigned[1] = nodeId2;
        job.assignedCount = 2;

        userJobs[msg.sender].push(jobId);

        registry.lockNode(nodeId1);
        registry.lockNode(nodeId2);

        emit JobCreated(jobId, msg.sender, promptHash, model, msg.value);
        emit JobAssigned(jobId, nodeId1, registry.getNode(nodeId1).owner);
        emit JobAssigned(jobId, nodeId2, registry.getNode(nodeId2).owner);
    }

    function submitResult(uint256 jobId, uint256 nodeId, bytes32 resultHash) external nonReentrant {
        Job storage job = jobs[jobId];
        require(job.status == Status.Pending || job.status == Status.Disputed, "Job not active");
        require(block.timestamp <= job.deadline, "Job deadline passed");

        uint8 slot = type(uint8).max;
        for (uint8 i = 0; i < job.assignedCount; i++) {
            if (job.assigned[i] == nodeId) {
                slot = i;
                break;
            }
        }
        require(slot != type(uint8).max, "Node ID not assigned to job");
        require(registry.getNode(nodeId).owner == msg.sender, "Caller is not node owner");
        require(!job.submitted[slot], "Node already submitted");

        job.submitted[slot] = true;
        job.resultHashes[slot] = resultHash;

        emit ResultSubmitted(jobId, nodeId, msg.sender, resultHash);

        if (job.status == Status.Pending) {
            if (job.submitted[0] && job.submitted[1]) {
                if (job.resultHashes[0] == job.resultHashes[1]) {
                    _finalize(jobId, job.assigned[0], job.assigned[1], job.resultHashes[0], true);
                } else {
                    _handleDispute(jobId);
                }
            }
        } else if (job.status == Status.Disputed) {
            bytes32 h0 = job.resultHashes[0];
            bytes32 h1 = job.resultHashes[1];
            bytes32 h2 = job.resultHashes[2];

            if (h2 == h0) {
                _slashAndFinalize(jobId, job.assigned[1], job.assigned[0], job.assigned[2], h2);
            } else if (h2 == h1) {
                _slashAndFinalize(jobId, job.assigned[0], job.assigned[1], job.assigned[2], h2);
            } else {
                job.status = Status.Refunded;
                registry.unlockNode(job.assigned[0]);
                registry.unlockNode(job.assigned[1]);
                registry.unlockNode(job.assigned[2]);

                (bool ok, ) = payable(job.user).call{value: job.payment}("");
                require(ok, "Refund failed");

                emit JobRefunded(jobId, "no consensus");
            }
        }
    }

    function refundExpired(uint256 jobId) external nonReentrant {
        Job storage job = jobs[jobId];
        require(job.status == Status.Pending || job.status == Status.Disputed, "Job not refundable");
        require(block.timestamp > job.deadline, "Job deadline not reached");

        job.status = Status.Refunded;

        for (uint8 i = 0; i < job.assignedCount; i++) {
            uint256 nodeId = job.assigned[i];
            registry.unlockNode(nodeId);
            if (!job.submitted[i]) {
                registry.slash(nodeId, SLASH_NO_RESPONSE, payable(job.user), payable(job.user));
            }
        }

        (bool ok, ) = payable(job.user).call{value: job.payment}("");
        require(ok, "Refund failed");

        emit JobRefunded(jobId, "timeout");
    }

    function _handleDispute(uint256 jobId) internal {
        Job storage job = jobs[jobId];
        uint256[] memory activeNodes = registry.getActiveNodes();

        uint256[] memory candidates = new uint256[](activeNodes.length);
        uint256 count;
        for (uint256 i = 0; i < activeNodes.length; i++) {
            uint256 candidate = activeNodes[i];
            address candidateOwner = registry.getNode(candidate).owner;
            if (
                candidate != job.assigned[0] &&
                candidate != job.assigned[1] &&
                candidateOwner != job.user
            ) {
                candidates[count++] = candidate;
            }
        }

        if (count == 0) {
            job.status = Status.Refunded;
            registry.unlockNode(job.assigned[0]);
            registry.unlockNode(job.assigned[1]);

            (bool ok, ) = payable(job.user).call{value: job.payment}("");
            require(ok, "Refund failed");

            emit JobRefunded(jobId, "no tiebreaker available");
            return;
        }

        // NOTE: Pseudo-random tiebreaker selection (not VRF-secure).
        bytes32 seed = keccak256(
            abi.encodePacked(blockhash(block.number - 1), block.timestamp, jobId, uint256(3))
        );
        uint256 thirdNodeId = candidates[uint256(seed) % count];

        job.status = Status.Disputed;
        job.assigned[2] = thirdNodeId;
        job.assignedCount = 3;
        job.deadline += JOB_TIMEOUT;

        registry.lockNode(thirdNodeId);

        emit JobDisputed(jobId);
        emit JobAssigned(jobId, thirdNodeId, registry.getNode(thirdNodeId).owner);
    }

    function _slashAndFinalize(
        uint256 jobId,
        uint256 dishonestNodeId,
        uint256 honestNodeA,
        uint256 honestNodeB,
        bytes32 finalHash
    ) internal {
        NodeRegistry.Node memory dishonestInfo = registry.getNode(dishonestNodeId);
        NodeRegistry.Node memory honestInfoA = registry.getNode(honestNodeA);
        NodeRegistry.Node memory honestInfoB = registry.getNode(honestNodeB);
        uint256 slashAmount = (dishonestInfo.stake * SLASH_MISMATCH_BPS) / 10000;

        registry.unlockNode(dishonestNodeId);
        registry.slash(
            dishonestNodeId,
            slashAmount,
            payable(honestInfoA.owner),
            payable(honestInfoB.owner)
        );

        _finalize(jobId, honestNodeA, honestNodeB, finalHash, false);
    }

    function _finalize(
        uint256 jobId,
        uint256 honestNodeA,
        uint256 honestNodeB,
        bytes32 finalHash,
        bool unanimous
    ) internal {
        Job storage job = jobs[jobId];
        job.status = Status.Completed;
        job.finalHash = finalHash;

        NodeRegistry.Node memory nodeA = registry.getNode(honestNodeA);
        NodeRegistry.Node memory nodeB = registry.getNode(honestNodeB);
        registry.recordCompletion(honestNodeA);
        registry.recordCompletion(honestNodeB);
        registry.unlockNode(honestNodeA);
        registry.unlockNode(honestNodeB);

        uint256 halfA = job.payment / 2;
        uint256 halfB = job.payment - halfA;

        (bool okA, ) = payable(nodeA.owner).call{value: halfA}("");
        require(okA, "Payment A failed");
        (bool okB, ) = payable(nodeB.owner).call{value: halfB}("");
        require(okB, "Payment B failed");

        emit JobFinalized(jobId, finalHash, unanimous);
    }

    function getJob(uint256 jobId) external view returns (Job memory) {
        return jobs[jobId];
    }

    function getJobsByUser(address user) external view returns (uint256[] memory) {
        return userJobs[user];
    }

    function getRecentJobs(uint256 count) external view returns (Job[] memory) {
        uint256 total = nextJobId;
        uint256 resultLen = count > total ? total : count;
        Job[] memory recent = new Job[](resultLen);
        for (uint256 i = 0; i < resultLen; i++) {
            recent[i] = jobs[total - 1 - i];
        }
        return recent;
    }
}
