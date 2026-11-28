// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/access/Ownable.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

contract NodeRegistry is Ownable, ReentrancyGuard {
    uint256 public constant MIN_STAKE = 0.01 ether;

    struct Node {
        address owner;
        string endpoint;
        string model;
        uint256 stake;
        bool active;
        uint256 activeJobs;
        uint256 jobsCompleted;
        uint256 timesSlashed;
        uint256 totalSlashed;
        uint256 registeredAt;
    }

    mapping(uint256 => Node) public nodes;
    mapping(address => uint256[]) private ownerNodeIds;
    uint256[] private nodeIds;
    uint256 public nextNodeId = 1;
    address public jobMarket;

    event JobMarketSet(address indexed jobMarket);
    event NodeRegistered(
        uint256 indexed nodeId,
        address indexed owner,
        string endpoint,
        string model,
        uint256 stake
    );
    event StakeAdded(uint256 indexed nodeId, uint256 amount, uint256 newStake);
    event NodeUnregistered(uint256 indexed nodeId, address indexed owner, uint256 stakeReturned);
    event NodeSlashed(uint256 indexed nodeId, uint256 amount, string reason);

    modifier onlyMarket() {
        require(msg.sender == jobMarket, "Caller is not JobMarket");
        _;
    }

    constructor() Ownable(msg.sender) {}

    function setJobMarket(address _jobMarket) external onlyOwner {
        require(jobMarket == address(0), "JobMarket already set");
        require(_jobMarket != address(0), "Invalid JobMarket address");
        jobMarket = _jobMarket;
        emit JobMarketSet(_jobMarket);
    }

    function registerNode(
        string calldata endpoint,
        string calldata model
    ) external payable nonReentrant returns (uint256 nodeId) {
        require(msg.value >= MIN_STAKE, "Stake below MIN_STAKE");

        nodeId = nextNodeId++;
        nodeIds.push(nodeId);
        ownerNodeIds[msg.sender].push(nodeId);

        Node storage n = nodes[nodeId];
        n.owner = msg.sender;
        n.endpoint = endpoint;
        n.model = model;
        n.stake = msg.value;
        n.active = true;
        n.registeredAt = block.timestamp;

        emit NodeRegistered(nodeId, msg.sender, endpoint, model, msg.value);
    }

    function addStake(uint256 nodeId) external payable nonReentrant {
        Node storage n = nodes[nodeId];
        require(n.owner == msg.sender, "Caller is not node owner");
        require(n.stake > 0, "Node has no stake");
        require(msg.value > 0, "Stake amount must be positive");
        n.stake += msg.value;
        if (n.stake >= MIN_STAKE) {
            n.active = true;
        }
        emit StakeAdded(nodeId, msg.value, n.stake);
    }

    function unregisterNodes(uint256[] calldata ids) external nonReentrant {
        require(ids.length > 0, "No nodes provided");

        uint256 refund;
        for (uint256 i = 0; i < ids.length; i++) {
            uint256 nodeId = ids[i];
            Node storage n = nodes[nodeId];
            require(n.owner == msg.sender, "Caller is not node owner");
            require(n.stake > 0, "Node has no stake");
            require(n.activeJobs == 0, "Node has active jobs");

            uint256 nodeRefund = n.stake;
            n.stake = 0;
            n.active = false;
            refund += nodeRefund;
            emit NodeUnregistered(nodeId, msg.sender, nodeRefund);
        }

        if (refund > 0) {
            (bool ok, ) = payable(msg.sender).call{value: refund}("");
            require(ok, "Stake refund failed");
        }
    }

    function lockNode(uint256 nodeId) external onlyMarket {
        Node storage n = nodes[nodeId];
        require(n.active, "Node not active");
        n.activeJobs += 1;
    }

    function unlockNode(uint256 nodeId) external onlyMarket {
        Node storage n = nodes[nodeId];
        require(n.activeJobs > 0, "No active jobs to unlock");
        n.activeJobs -= 1;
    }

    function recordCompletion(uint256 nodeId) external onlyMarket {
        nodes[nodeId].jobsCompleted += 1;
    }

    function slash(
        uint256 nodeId,
        uint256 amount,
        address payable recipientA,
        address payable recipientB
    ) external onlyMarket nonReentrant {
        Node storage n = nodes[nodeId];
        uint256 slashed = amount > n.stake ? n.stake : amount;
        if (slashed == 0) {
            return;
        }

        n.stake -= slashed;
        n.timesSlashed += 1;
        n.totalSlashed += slashed;

        if (n.stake < MIN_STAKE) {
            n.active = false;
        }

        if (recipientB == address(0) || recipientA == recipientB) {
            (bool ok, ) = recipientA.call{value: slashed}("");
            require(ok, "Slash transfer failed");
            emit NodeSlashed(nodeId, slashed, "timeout");
        } else {
            uint256 halfA = slashed / 2;
            uint256 halfB = slashed - halfA;
            (bool okA, ) = recipientA.call{value: halfA}("");
            require(okA, "Slash transfer A failed");
            (bool okB, ) = recipientB.call{value: halfB}("");
            require(okB, "Slash transfer B failed");
            emit NodeSlashed(nodeId, slashed, "mismatch");
        }
    }

    function getNode(uint256 nodeId) external view returns (Node memory) {
        return nodes[nodeId];
    }

    function getNodeIdsByOwner(address nodeOwner) external view returns (uint256[] memory) {
        return ownerNodeIds[nodeOwner];
    }

    function getActiveNodes() external view returns (uint256[] memory) {
        uint256 count = getActiveNodeCount();
        uint256[] memory activeIds = new uint256[](count);
        uint256 idx;
        for (uint256 i = 0; i < nodeIds.length; i++) {
            if (nodes[nodeIds[i]].active) {
                activeIds[idx++] = nodeIds[i];
            }
        }
        return activeIds;
    }

    function getActiveNodeCount() public view returns (uint256 count) {
        for (uint256 i = 0; i < nodeIds.length; i++) {
            if (nodes[nodeIds[i]].active) {
                count++;
            }
        }
    }

    function getAllNodes() external view returns (uint256[] memory) {
        return nodeIds;
    }
}
