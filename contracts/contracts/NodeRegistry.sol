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

    mapping(address => Node) public nodes;
    address[] public nodeList;
    address public jobMarket;

    event JobMarketSet(address indexed jobMarket);
    event NodeRegistered(address indexed node, string endpoint, string model, uint256 stake);
    event StakeAdded(address indexed node, uint256 amount, uint256 newStake);
    event NodeUnregistered(address indexed node, uint256 stakeReturned);
    event NodeSlashed(address indexed node, uint256 amount, string reason);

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

    function registerNode(string calldata endpoint, string calldata model) external payable nonReentrant {
        require(msg.value >= MIN_STAKE, "Stake below MIN_STAKE");
        Node storage n = nodes[msg.sender];
        require(!n.active, "Node already registered");

        if (n.registeredAt == 0) {
            nodeList.push(msg.sender);
        }

        n.owner = msg.sender;
        n.endpoint = endpoint;
        n.model = model;
        n.stake += msg.value;
        n.active = true;
        n.registeredAt = block.timestamp;

        emit NodeRegistered(msg.sender, endpoint, model, msg.value);
    }

    function addStake() external payable nonReentrant {
        Node storage n = nodes[msg.sender];
        require(n.active, "Node not active");
        require(msg.value > 0, "Stake amount must be positive");
        n.stake += msg.value;
        emit StakeAdded(msg.sender, msg.value, n.stake);
    }

    function unregisterNode() external nonReentrant {
        Node storage n = nodes[msg.sender];
        require(n.active, "Node not active");
        require(n.activeJobs == 0, "Node has active jobs");

        uint256 refund = n.stake;
        n.stake = 0;
        n.active = false;

        if (refund > 0) {
            (bool ok, ) = payable(msg.sender).call{value: refund}("");
            require(ok, "Stake refund failed");
        }

        emit NodeUnregistered(msg.sender, refund);
    }

    function lockNode(address node) external onlyMarket {
        Node storage n = nodes[node];
        require(n.active, "Node not active");
        n.activeJobs += 1;
    }

    function unlockNode(address node) external onlyMarket {
        Node storage n = nodes[node];
        require(n.activeJobs > 0, "No active jobs to unlock");
        n.activeJobs -= 1;
    }

    function recordCompletion(address node) external onlyMarket {
        nodes[node].jobsCompleted += 1;
    }

    function slash(
        address node,
        uint256 amount,
        address payable recipientA,
        address payable recipientB
    ) external onlyMarket nonReentrant {
        Node storage n = nodes[node];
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
            emit NodeSlashed(node, slashed, "timeout");
        } else {
            uint256 halfA = slashed / 2;
            uint256 halfB = slashed - halfA;
            (bool okA, ) = recipientA.call{value: halfA}("");
            require(okA, "Slash transfer A failed");
            (bool okB, ) = recipientB.call{value: halfB}("");
            require(okB, "Slash transfer B failed");
            emit NodeSlashed(node, slashed, "mismatch");
        }
    }

    function getNode(address node) external view returns (Node memory) {
        return nodes[node];
    }

    function getActiveNodes() external view returns (address[] memory) {
        uint256 count = getActiveNodeCount();
        address[] memory activeNodes = new address[](count);
        uint256 idx = 0;
        for (uint256 i = 0; i < nodeList.length; i++) {
            if (nodes[nodeList[i]].active) {
                activeNodes[idx++] = nodeList[i];
            }
        }
        return activeNodes;
    }

    function getActiveNodeCount() public view returns (uint256) {
        uint256 count = 0;
        for (uint256 i = 0; i < nodeList.length; i++) {
            if (nodes[nodeList[i]].active) {
                count++;
            }
        }
        return count;
    }

    function getAllNodes() external view returns (address[] memory) {
        return nodeList;
    }
}
