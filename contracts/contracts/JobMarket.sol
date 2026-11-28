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
        address[3] assigned;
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
    event JobAssigned(uint256 indexed jobId, address indexed node);
    event ResultSubmitted(uint256 indexed jobId, address indexed node, bytes32 resultHash);
    event JobDisputed(uint256 indexed jobId);
    event JobFinalized(uint256 indexed jobId, bytes32 finalHash, bool unanimous);
    event JobRefunded(uint256 indexed jobId, string reason);

    constructor(address _registry) {
        require(_registry != address(0), "Invalid registry address");
        registry = NodeRegistry(_registry);
    }

    function createJob(bytes32 promptHash, string calldata model) external payable nonReentrant returns (uint256 jobId) {
        require(msg.value >= MIN_PAYMENT, "Payment below MIN_PAYMENT");
        address[] memory activeNodes = registry.getActiveNodes();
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
        uint256 idx2 = (idx1 + offset) % len;

        address node1 = activeNodes[idx1];
        address node2 = activeNodes[idx2];

        Job storage job = jobs[jobId];
        job.user = msg.sender;
        job.promptHash = promptHash;
        job.model = model;
        job.payment = msg.value;
        job.createdAt = block.timestamp;
        job.deadline = block.timestamp + JOB_TIMEOUT;
        job.status = Status.Pending;
        job.assigned[0] = node1;
        job.assigned[1] = node2;
        job.assignedCount = 2;

        userJobs[msg.sender].push(jobId);

        registry.lockNode(node1);
        registry.lockNode(node2);

        emit JobCreated(jobId, msg.sender, promptHash, model, msg.value);
        emit JobAssigned(jobId, node1);
        emit JobAssigned(jobId, node2);
    }

    function submitResult(uint256 jobId, bytes32 resultHash) external nonReentrant {
        Job storage job = jobs[jobId];
        require(job.status == Status.Pending || job.status == Status.Disputed, "Job not active");
        require(block.timestamp <= job.deadline, "Job deadline passed");

        uint8 slot = type(uint8).max;
        for (uint8 i = 0; i < job.assignedCount; i++) {
            if (job.assigned[i] == msg.sender) {
                slot = i;
                break;
            }
        }
        require(slot != type(uint8).max, "Caller not assigned to job");
        require(!job.submitted[slot], "Node already submitted");

        job.submitted[slot] = true;
        job.resultHashes[slot] = resultHash;

        emit ResultSubmitted(jobId, msg.sender, resultHash);

        if (job.status == Status.Pending) {
            if (job.submitted[0] && job.submitted[1]) {
                if (job.resultHashes[0] == job.resultHashes[1]) {
                    _finalize(jobId, job.assigned[0], job.assigned[1], job.resultHashes[0], true);
                } else {
                    _handleDispute(jobId);
                }
            }
        } else if (job.status == Status.Disputed) {
            // Node at slot 2 is the tiebreaker
            bytes32 h0 = job.resultHashes[0];
            bytes32 h1 = job.resultHashes[1];
            bytes32 h2 = job.resultHashes[2];

            if (h2 == h0) {
                _slashAndFinalize(jobId, job.assigned[1], job.assigned[0], job.assigned[2], h2);
            } else if (h2 == h1) {
                _slashAndFinalize(jobId, job.assigned[0], job.assigned[1], job.assigned[2], h2);
            } else {
                // All 3 differ: refund user in full, unlock all, do not slash anyone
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
            address node = job.assigned[i];
            registry.unlockNode(node);
            if (!job.submitted[i]) {
                registry.slash(node, SLASH_NO_RESPONSE, payable(job.user), payable(job.user));
            }
        }

        (bool ok, ) = payable(job.user).call{value: job.payment}("");
        require(ok, "Refund failed");

        emit JobRefunded(jobId, "timeout");
    }

    function _handleDispute(uint256 jobId) internal {
        Job storage job = jobs[jobId];
        address[] memory activeNodes = registry.getActiveNodes();

        address[] memory candidates = new address[](activeNodes.length);
        uint256 count = 0;
        for (uint256 i = 0; i < activeNodes.length; i++) {
            address candidate = activeNodes[i];
            if (
                candidate != job.assigned[0] &&
                candidate != job.assigned[1] &&
                candidate != job.user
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
        address thirdNode = candidates[uint256(seed) % count];

        job.status = Status.Disputed;
        job.assigned[2] = thirdNode;
        job.assignedCount = 3;
        job.deadline += JOB_TIMEOUT;

        registry.lockNode(thirdNode);

        emit JobDisputed(jobId);
        emit JobAssigned(jobId, thirdNode);
    }

    function _slashAndFinalize(
        uint256 jobId,
        address dishonestNode,
        address honestA,
        address honestB,
        bytes32 finalHash
    ) internal {
        NodeRegistry.Node memory dishonestInfo = registry.getNode(dishonestNode);
        uint256 slashAmount = (dishonestInfo.stake * SLASH_MISMATCH_BPS) / 10000;

        registry.unlockNode(dishonestNode);
        registry.slash(dishonestNode, slashAmount, payable(honestA), payable(honestB));

        _finalize(jobId, honestA, honestB, finalHash, false);
    }

    function _finalize(
        uint256 jobId,
        address honestA,
        address honestB,
        bytes32 finalHash,
        bool unanimous
    ) internal {
        Job storage job = jobs[jobId];
        job.status = Status.Completed;
        job.finalHash = finalHash;

        registry.recordCompletion(honestA);
        registry.recordCompletion(honestB);
        registry.unlockNode(honestA);
        registry.unlockNode(honestB);

        uint256 halfA = job.payment / 2;
        uint256 halfB = job.payment - halfA;

        (bool okA, ) = payable(honestA).call{value: halfA}("");
        require(okA, "Payment A failed");
        (bool okB, ) = payable(honestB).call{value: halfB}("");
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
